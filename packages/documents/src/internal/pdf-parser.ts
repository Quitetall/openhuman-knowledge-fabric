import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { isAbsolute } from 'node:path';
import { digestBytes } from '@kf/canonicalization';
import {
  documentConversionLossDigest,
  documentProjectionDigest,
  type DocumentAtom,
  type DocumentParseLoss,
  type DocumentParser,
  type ParsedDocument,
} from './parse-contract.js';
import { NUL_REPLACED_LOSS_CODE, NUL_REPLACEMENT } from './pandoc-nul.js';
import { createAtom, parseLoss } from './pandoc-text.js';

/**
 * A PDF's text, read by poppler's `pdftotext` (SAS §52).
 *
 * Until 2026-12-24 the parser read docx, odt, Markdown and plain text only, so a PDF that entered
 * through `kf ingest` or `POST /ingest` was kept as bytes and found by its title alone; its text
 * reached search only when somebody extracted it outside the Fabric and attached the extraction as
 * a second artifact (`derived_from`). This reads the text layer the PDF already carries. It does
 * not recognise text in images: a scanned PDF with no text layer still has no text here (§100.74).
 *
 * WHAT A PDF THAT CANNOT BE READ GETS. Not a refusal. A PDF is evidence a person is keeping, and
 * "its text could not be read" is a fact about our reader, not a reason to turn the file away: an
 * image-only scan, a damaged file, one whose owner forbade copying its text, one that hit a limit
 * below — each is kept, with NO parse recorded, and the caller says plainly that its text could not
 * be read (`parsedTextState`). No parse rather than an empty one, because a parse receipt claims
 * "these are the words of these bytes". An empty receipt written for a deadline that passed on a
 * loaded host would claim a fact about the document that is really a fact about that minute, and
 * it would sit in the record as the document's text for good; with no receipt, a later reader (or
 * OCR, if that is ever decided) adds the first one.
 *
 * WHAT IS ENFORCED ON THE CHILD, and what is not:
 *
 *   binary      KF_PDFTOTEXT_PATH (absolute, else refused) or the first of /usr/local/bin,
 *               /usr/bin, /bin — never the inherited PATH, for the reason pandoc-parser.ts gives.
 *   source      at most KF_PDFTOTEXT_MAX_SOURCE_BYTES (20 MiB, pandoc's cap), else not read.
 *   pages       only the first KF_PDFTOTEXT_MAX_PAGES (500) are read; a longer PDF is parsed to
 *               that page and the cut is recorded as conversion loss.
 *   time        a wall-clock deadline (KF_PDFTOTEXT_TIMEOUT_MS, 30 000) that SIGKILLs the child.
 *   memory      an address-space ceiling (KF_PDFTOTEXT_MAX_MEMORY_MIB, 512), set by `/bin/sh`'s
 *               `ulimit -v` immediately before it execs pdftotext, so the limit is the kernel's
 *               RLIMIT_AS on the pdftotext process itself. `ulimit -v` is not POSIX but dash and
 *               bash both have it; a shell that cannot set it exits 125 and the parse FAILS — it
 *               never runs unbounded. (prlimit would do the same; the shell is on every host.)
 *   output      stdout above KF_PDFTOTEXT_MAX_OUTPUT_BYTES (16 MiB) kills the child; stderr is
 *               kept to KF_PDFTOTEXT_MAX_STDERR_BYTES (64 KiB) and the rest discarded.
 *   environment empty; cwd `/`; stdin, stdout and stderr are pipes and no other descriptor is
 *               passed (Node opens its own descriptors close-on-exec).
 *   network     NOT sandboxed. pdftotext has no network client — poppler reads the bytes it is
 *               given and resolves no remote reference — so there is nothing to deny; unlike
 *               pandoc, which can fetch includes and needs `--sandbox`. Filesystem access is not
 *               confined either: the source arrives on stdin, and poppler opens only its own
 *               configuration and font files.
 */

export const PDFTOTEXT_PROJECTION_CONTRACT = 'kf.pdftotext-atoms.v1';
export const PDF_MEDIA_TYPE = 'application/pdf';
export const PDF_PAGES_NOT_READ_LOSS_CODE = 'pdf_pages_not_read';
export const INVALID_UTF8_LOSS_CODE = 'invalid_utf8_replaced';

const DEFAULT_MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_PAGES = 500;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_MEMORY_MIB = 512;
const DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;

const TRUSTED_BINARY_DIRECTORIES = ['/usr/local/bin', '/usr/bin', '/bin'] as const;

/** Sets the ceiling, then becomes pdftotext. Exit 125 is "the ceiling could not be set". */
const SHELL = '/bin/sh';
const LIMIT_SCRIPT = 'ulimit -v "$1" || exit 125; shift; exec "$@"';
const LIMIT_UNAVAILABLE = 125;
/**
 * The shell's "could not run it" (126) and "not found" (127), which the dynamic loader also uses
 * when a library cannot be mapped under the ceiling. All three happen before pdftotext reads a
 * byte of the PDF, so they are faults of the host — never an unreadable document.
 */
const HOST_FAULTS = new Map([
  [
    LIMIT_UNAVAILABLE,
    'the pdftotext memory ceiling could not be set (ulimit -v failed in /bin/sh)',
  ],
  [126, 'pdftotext could not be executed'],
  [
    127,
    'pdftotext could not be started (not found, or its libraries do not fit the memory ceiling)',
  ],
]);

export interface PdftotextParserOptions {
  /** Absolute path to pdftotext. Defaults to `KF_PDFTOTEXT_PATH`, else the first trusted dir. */
  readonly pdftotextPath?: string;
  /** A source larger than this is kept and not read. */
  readonly maxSourceBytes?: number;
  /** Pages read from the front of the document; the rest are recorded as not read. */
  readonly maxPages?: number;
  /** Wall-clock deadline per parse; the child is SIGKILLed when it passes. */
  readonly timeoutMs?: number;
  /** Address-space ceiling on the child (RLIMIT_AS), in MiB. */
  readonly maxMemoryMiB?: number;
  /** stdout beyond this kills the child, and the PDF is treated as unreadable. */
  readonly maxOutputBytes?: number;
  /** stderr kept for diagnostics; the rest is discarded, never buffered. */
  readonly maxStderrBytes?: number;
}

interface PdftotextLimits {
  readonly pdftotextPath: string;
  readonly maxSourceBytes: number;
  readonly maxPages: number;
  readonly timeoutMs: number;
  readonly maxMemoryMiB: number;
  readonly maxOutputBytes: number;
  readonly maxStderrBytes: number;
}

function positive(value: number | undefined, envName: string, fallback: number): number {
  const fromEnv = process.env[envName];
  const selected = value ?? (fromEnv === undefined ? fallback : Number(fromEnv));
  if (!Number.isSafeInteger(selected) || selected <= 0) {
    throw new Error(`${envName} must be a positive integer`);
  }
  return selected;
}

function resolvePdftotextPath(configured: string | undefined): string {
  const explicit = configured ?? process.env['KF_PDFTOTEXT_PATH'];
  if (explicit !== undefined) {
    if (!isAbsolute(explicit)) throw new Error('KF_PDFTOTEXT_PATH must be an absolute path');
    return explicit;
  }
  for (const directory of TRUSTED_BINARY_DIRECTORIES) {
    const candidate = `${directory}/pdftotext`;
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here; try the next trusted directory.
    }
  }
  throw new Error(
    `pdftotext not found in ${TRUSTED_BINARY_DIRECTORIES.join(':')}; install poppler-utils or set KF_PDFTOTEXT_PATH to its absolute path`,
  );
}

/** The media type without parameters, lowercased: `Application/PDF; x=1` is `application/pdf`. */
function bareMediaType(mediaType: string): string {
  return (mediaType.split(';', 1)[0] ?? '').trim().toLowerCase();
}

export function isPdfMediaType(mediaType: string): boolean {
  return bareMediaType(mediaType) === PDF_MEDIA_TYPE;
}

type PdftotextRun =
  | { readonly kind: 'exited'; readonly code: number | null; readonly signal: string | null }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'output_limit' };

interface PdftotextResult {
  readonly run: PdftotextRun;
  readonly stdout: Buffer;
  readonly stderr: string;
}

/**
 * Run pdftotext once under every limit. Settles exactly once: whichever of close, error, the
 * output cap or the deadline arrives first decides, and the rest are ignored. A spawn error (no
 * /bin/sh) rejects: that is the host, not the document.
 */
function runPdftotext(
  limits: PdftotextLimits,
  args: readonly string[],
  input?: Buffer,
): Promise<PdftotextResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      SHELL,
      [
        '-c',
        LIMIT_SCRIPT,
        'kf-pdftotext',
        String(limits.maxMemoryMiB * 1024),
        limits.pdftotextPath,
        ...args,
      ],
      { cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    const settle = (run: PdftotextRun): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve({
        run,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr).toString('utf8').trim(),
      });
    };
    const stop = (run: PdftotextRun): void => {
      child.kill('SIGKILL');
      settle(run);
    };
    const deadline = setTimeout(() => stop({ kind: 'timeout' }), limits.timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      outputBytes += chunk.length;
      if (outputBytes > limits.maxOutputBytes) {
        stop({ kind: 'output_limit' });
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const room = limits.maxStderrBytes - stderrBytes;
      if (room <= 0) return;
      const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
      stderr.push(kept);
      stderrBytes += kept.length;
    });
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      reject(error);
    });
    child.once('close', (code, signal) => settle({ kind: 'exited', code, signal }));
    // A child killed mid-write closes stdin under us; that EPIPE is the kill, not a new fault.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

function hostFault(run: PdftotextRun, stderr: string): Error | undefined {
  if (run.kind !== 'exited' || run.code === null) return undefined;
  const fault = HOST_FAULTS.get(run.code);
  return fault === undefined ? undefined : new Error(`${fault}: ${stderr.slice(0, 200)}`);
}

/**
 * The pdftotext binary version, `pdftotext version 26.12.0` → `26.12.0`. Run under the same
 * ceilings as a parse, so a host whose limits are too tight to start pdftotext at all fails HERE,
 * loudly, rather than reporting every PDF as unreadable. Cached per path AND ceiling, because the
 * check proves both; a failure is not cached.
 */
const cachedVersions = new Map<string, Promise<string>>();

function pdftotextVersion(limits: PdftotextLimits): Promise<string> {
  const key = `${limits.pdftotextPath}\u0000${String(limits.maxMemoryMiB)}`;
  const cached = cachedVersions.get(key);
  if (cached !== undefined) return cached;
  const pending = runPdftotext(limits, ['-v']).then(({ run, stdout, stderr }) => {
    const fault = hostFault(run, stderr);
    if (fault !== undefined) throw fault;
    // poppler prints its version to stderr and has exited 0 or 99 for -v across releases, so
    // the version line, not the status, is the evidence.
    const text = `${stderr}\n${stdout.toString('utf8')}`;
    const version = /pdftotext version (\S+)/.exec(text)?.[1];
    if (version === undefined) {
      throw new Error(
        `pdftotext -v did not report a version (${run.kind === 'exited' ? `exit ${String(run.code)}` : run.kind}): ${text.trim().slice(0, 200)}`,
      );
    }
    return version;
  });
  cachedVersions.set(key, pending);
  pending.catch(() => cachedVersions.delete(key));
  return pending;
}

/** UTF-8 as decoded, with every invalid sequence replaced and the replacement recorded. */
function decodeOutput(stdout: Buffer, losses: DocumentParseLoss[]): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(stdout);
  } catch {
    parseLoss(
      losses,
      INVALID_UTF8_LOSS_CODE,
      '/text',
      'pdftotext output was not valid UTF-8; each invalid sequence was replaced by U+FFFD',
      { replacement: 'U+FFFD', encoding: 'utf-8' },
    );
    return new TextDecoder('utf-8').decode(stdout);
  }
}

/**
 * U+0000 replaced by U+FFFD, recorded as pandoc-nul.ts records it: PostgreSQL holds no NUL, and a
 * receipt carrying one is refused before it is stored. Ranges are code points of the text pdftotext
 * produced for that page.
 */
function withoutNul(page: string, pageNumber: number, losses: DocumentParseLoss[]): string {
  if (!page.includes('\u0000')) return page;
  const ranges: [number, number][] = [];
  let index = 0;
  for (const character of page) {
    if (character === '\u0000') {
      const last = ranges.at(-1);
      if (last !== undefined && last[0] + last[1] === index) last[1] += 1;
      else ranges.push([index, 1]);
    }
    index += 1;
  }
  parseLoss(
    losses,
    NUL_REPLACED_LOSS_CODE,
    `/pages/${String(pageNumber)}`,
    'U+0000 cannot be stored as text; each was replaced by U+FFFD at the recorded code-point ranges',
    { replacement: 'U+FFFD', ranges },
  );
  return page.replaceAll('\u0000', NUL_REPLACEMENT);
}

/**
 * pdftotext's text as atoms: pages are separated by form feeds (each page ENDS with one), a block
 * is a run of non-blank lines, and each block is one `paragraph` atom carrying its page number,
 * its lines joined by a space. An atom never spans pages. Deterministic for one pdftotext; two
 * poppler releases may lay out the same page differently, and the parser version records which
 * one ran.
 */
export function atomsFromPdftotext(
  output: string,
  maxPages: number,
): {
  readonly atoms: readonly DocumentAtom[];
  readonly conversionLoss: readonly DocumentParseLoss[];
} {
  const losses: DocumentParseLoss[] = [];
  const atoms: DocumentAtom[] = [];
  const parts = output.split('\f');
  // Every page ends with a form feed, so the last part is what follows the last page: nothing.
  if (parts.length > 1 && parts.at(-1)?.trim() === '') parts.pop();
  let pages = parts;
  if (pages.length > maxPages) {
    parseLoss(
      losses,
      PDF_PAGES_NOT_READ_LOSS_CODE,
      '/pages',
      `the document has more than ${String(maxPages)} pages; only the first ${String(maxPages)} were read`,
      { maxPages, pagesRead: maxPages },
    );
    pages = pages.slice(0, maxPages);
  }
  for (const [index, raw] of pages.entries()) {
    const pageNumber = index + 1;
    const page = withoutNul(raw, pageNumber, losses);
    let block: string[] = [];
    const flush = (): void => {
      if (block.length > 0)
        createAtom(atoms, 'paragraph', block.join(' '), null, { page: pageNumber });
      block = [];
    };
    for (const line of page.split('\n')) {
      if (line.trim() === '') flush();
      else block.push(line.trim());
    }
    flush();
  }
  return { atoms, conversionLoss: losses };
}

export class PdftotextDocumentParser implements DocumentParser {
  readonly #options: PdftotextParserOptions;
  #limits: PdftotextLimits | undefined;

  constructor(options: PdftotextParserOptions = {}) {
    this.#options = options;
  }

  /** Resolved on first parse, not at construction: a host that never parses needs no pdftotext. */
  #resolvedLimits(): PdftotextLimits {
    const o = this.#options;
    this.#limits ??= Object.freeze({
      pdftotextPath: resolvePdftotextPath(o.pdftotextPath),
      maxSourceBytes: positive(
        o.maxSourceBytes,
        'KF_PDFTOTEXT_MAX_SOURCE_BYTES',
        DEFAULT_MAX_SOURCE_BYTES,
      ),
      maxPages: positive(o.maxPages, 'KF_PDFTOTEXT_MAX_PAGES', DEFAULT_MAX_PAGES),
      timeoutMs: positive(o.timeoutMs, 'KF_PDFTOTEXT_TIMEOUT_MS', DEFAULT_TIMEOUT_MS),
      maxMemoryMiB: positive(o.maxMemoryMiB, 'KF_PDFTOTEXT_MAX_MEMORY_MIB', DEFAULT_MAX_MEMORY_MIB),
      maxOutputBytes: positive(
        o.maxOutputBytes,
        'KF_PDFTOTEXT_MAX_OUTPUT_BYTES',
        DEFAULT_MAX_OUTPUT_BYTES,
      ),
      maxStderrBytes: positive(
        o.maxStderrBytes,
        'KF_PDFTOTEXT_MAX_STDERR_BYTES',
        DEFAULT_MAX_STDERR_BYTES,
      ),
    });
    return this.#limits;
  }

  /**
   * The PDF's text, or `undefined` when it has none we can read — never a refusal (see above).
   * Throws only for the host: no pdftotext, no shell, a ceiling the shell cannot set or one too
   * low for pdftotext to start under. pdftotext's own failures (exit 1 to 3, 99, a signal) are
   * the document's, and keep it unread.
   */
  async parse(bytes: Buffer, mediaType: string): Promise<ParsedDocument | undefined> {
    if (!isPdfMediaType(mediaType)) return undefined;
    if (bytes.length === 0) throw new Error('document source is empty');
    const limits = this.#resolvedLimits();
    if (bytes.length > limits.maxSourceBytes) return undefined;
    const version = await pdftotextVersion(limits);
    // One page past the cap, so a document that HAS more pages says so rather than looking whole.
    const { run, stdout, stderr } = await runPdftotext(
      limits,
      ['-q', '-enc', 'UTF-8', '-f', '1', '-l', String(limits.maxPages + 1), '-', '-'],
      bytes,
    );
    const fault = hostFault(run, stderr);
    if (fault !== undefined) throw fault;
    // A damaged or encrypted file, a ceiling hit, a deadline passed: kept, and not read.
    if (run.kind !== 'exited' || run.code !== 0) return undefined;
    const decodeLosses: DocumentParseLoss[] = [];
    const text = decodeOutput(stdout, decodeLosses);
    const projection = atomsFromPdftotext(text, limits.maxPages);
    const atoms = projection.atoms;
    if (!atoms.some((atom) => atom.text !== '')) return undefined;
    const conversionLoss = Object.freeze([...decodeLosses, ...projection.conversionLoss]);
    const claims = atoms.map(({ digest: _digest, ...claim }) => claim);
    return {
      parser: 'pdftotext',
      parserVersion: version,
      projectionContract: PDFTOTEXT_PROJECTION_CONTRACT,
      sourceDigest: digestBytes(bytes),
      atoms,
      conversionLoss,
      lossDigest: documentConversionLossDigest(conversionLoss),
      contentDigest: documentProjectionDigest(
        PDFTOTEXT_PROJECTION_CONTRACT,
        claims,
        conversionLoss,
      ),
    };
  }
}
