/**
 * The master document as one file: Markdown, or PDF made from that Markdown (KF-ADR-0045 decision
 * 7). Both are rendered from the same reading the page renders, so a downloaded file says what the
 * page said: the title block, the overview labelled as generated, every subject and part, every
 * citation with its kind, state, revision, date and who verified it, and its marks.
 *
 * MARKDOWN. Every piece of text a record holds is escaped, so nothing a record says can become
 * markup, a link or HTML in the file. Each citation links to its record at `linkBase` — the web
 * application's own origin, which the caller supplies — so the link works from the file. No id,
 * digest or code is in the text; an id appears only inside a link's target.
 *
 * PDF. Pandoc renders the Markdown through pdflatex, held as the document parser holds pandoc and
 * further: a pinned executable, `--sandbox`, a GHC heap cap; under `prlimit`, a processor-time,
 * address-space and file-size cap on pandoc and on the pdflatex it starts; a deadline that kills
 * the render's whole process group; raw HTML and raw TeX not read from the input; pdflatex with
 * `-no-shell-escape`, opening and writing files only below its working directory, a fresh one
 * removed after the group has gone; a minimal environment; and nothing pandoc or LaTeX prints read
 * or kept, since LaTeX echoes the record text it stopped at. A character pdflatex cannot set is
 * replaced by `?`, and the PDF says how many were; the Markdown file keeps every character. The
 * caller bounds how many render at once (`PdfRenderSlots`).
 */

import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePandocExecutable } from './internal/pandoc-parser.js';
import type {
  MasterDocumentCitation,
  MasterDocumentReading,
  OutlinePart,
  OutlineSubject,
} from './master-document.js';

export const MASTER_DOCUMENT_EXPORT_FORMATS = ['markdown', 'pdf'] as const;
export type MasterDocumentExportFormat = (typeof MASTER_DOCUMENT_EXPORT_FORMATS)[number];

export interface MasterDocumentExportOptions {
  /** The web application's origin, e.g. `https://kf.example`: every citation links below it. */
  readonly linkBase: string;
}

export interface MasterDocumentPdfOptions {
  readonly pandocExecutable?: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly maxHeapMiB?: number;
  readonly maxAddressSpaceMiB?: number;
}

const ORIGIN = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i;

/** An origin the export may link below: scheme, host and port, nothing else. */
export function isExportLinkBase(value: string): boolean {
  return ORIGIN.test(value);
}

const DAY = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const INSTANT = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

function day(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : DAY.format(date);
}

function instant(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : INSTANT.format(date);
}

/**
 * Text as Markdown reads it literally. Line breaks become spaces, so a record's text never starts a
 * line of its own (every use below puts it after a prefix); then every character that could open
 * markup inside a line is backslash-escaped: emphasis and code (`*`, `_`, backtick, `~`), links and
 * images (`[`, `]`), HTML and autolinks (`<`, `>`), entities (`&`), table cells (`|`), a heading's
 * closing sequence (`#`), and the backslash itself.
 */
export function markdownText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>|~&#]/g, (c) => `\\${c}`);
}

function records(n: number): string {
  return n === 1 ? 'one record' : `${n.toLocaleString('en-GB')} records`;
}

const NEEDS: Readonly<Record<NonNullable<MasterDocumentCitation['needs']>, string>> = {
  verify: 'Needs you: to verify',
  proposal: 'Needs you: a proposal',
  assigned: 'Needs you: assigned to you',
};
const CHANGE: Readonly<Record<NonNullable<MasterDocumentCitation['change']>, string>> = {
  new: 'New since you last read',
  changed: 'Changed since you last read',
  added: 'Added to your view since you last read',
};

function marks(c: MasterDocumentCitation): string[] {
  return [
    ...(c.open ? ['Open'] : []),
    ...(c.needs === null ? [] : [NEEDS[c.needs]]),
    ...(c.change === null ? [] : [CHANGE[c.change]]),
  ];
}

function checked(c: MasterDocumentCitation): string {
  const k = c.checked;
  if (!k.verified) return 'Not verified by a person yet';
  return [
    'Verified',
    k.by === null ? null : `by ${k.by}`,
    k.on === null ? null : `on ${day(k.on)}`,
    k.how === null ? null : `(${k.how})`,
  ]
    .filter((w) => w !== null)
    .join(' ');
}

function link(c: MasterDocumentCitation, base: string): string {
  return `[${markdownText(c.displayTitle)}](${base}/objects/${encodeURIComponent(c.objectId)})`;
}

function source(c: MasterDocumentCitation): string {
  return `*${[
    c.kind,
    c.state,
    `Revision ${String(c.revision)}`,
    `Updated ${day(c.updatedAt)}`,
    checked(c),
  ]
    .map(markdownText)
    .join(' · ')}*`;
}

function words(c: MasterDocumentCitation): string[] {
  const out: string[] = [];
  for (const field of c.text)
    out.push(`**${markdownText(field.label)}.** ${markdownText(field.value)}`);
  if (c.facts.length > 0) {
    out.push(c.facts.map((f) => `- ${markdownText(f.label)}: ${markdownText(f.value)}`).join('\n'));
  }
  return out;
}

function cell(text: string): string {
  return markdownText(text);
}

function citationBlock(c: MasterDocumentCitation, base: string): string {
  const m = marks(c);
  return [
    `#### ${link(c, base)}${m.length === 0 ? '' : ` — ${m.map(markdownText).join(' · ')}`}`,
    ...words(c),
    source(c),
  ].join('\n\n');
}

function citationTable(items: readonly MasterDocumentCitation[], base: string): string {
  const rows = items.map((c) => {
    const m = marks(c);
    return `| ${link(c, base)}${m.length === 0 ? '' : ` (${m.map(cell).join(', ')})`} | ${cell(c.kind)} | ${cell(c.state)} | ${String(c.revision)} | ${cell(day(c.updatedAt))} | ${cell(checked(c))} |`;
  });
  return [
    '| Record | Kind | State | Revision | Updated | Checked |',
    '|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

function items(list: readonly MasterDocumentCitation[], base: string): string[] {
  const said = list.filter((c) => c.text.length > 0 || c.facts.length > 0);
  const listed = list.filter((c) => c.text.length === 0 && c.facts.length === 0);
  return [
    ...said.map((c) => citationBlock(c, base)),
    ...(listed.length > 0 ? [citationTable(listed, base)] : []),
  ];
}

function part(subject: OutlineSubject, p: OutlinePart, base: string): string[] {
  const own = subject.subject?.objectId;
  const shown = p.items.filter((c) => c.objectId !== own);
  if (shown.length === 0) return [];
  return [
    `### ${markdownText(p.title)} (${p.count.toLocaleString('en-GB')}${p.open > 0 ? `, ${String(p.open)} open` : ''})`,
    ...items(shown, base),
  ];
}

function subjectBlock(subject: OutlineSubject, base: string): string[] {
  const own = subject.subject;
  const meta = [
    subject.kind === 'company' ? 'The company' : (own?.kind ?? ''),
    ...(own === null ? [] : [own.state]),
    records(subject.count),
    ...(subject.open > 0 ? [`${String(subject.open)} open`] : []),
  ];
  return [
    `## ${own === null ? markdownText(subject.title) : link({ ...own, displayTitle: subject.title }, base)}`,
    `*${meta.map(markdownText).join(' · ')}*`,
    ...(own === null ? [] : [...words(own), source(own)]),
    ...subject.parts.flatMap((p) => part(subject, p, base)),
  ];
}

/** The whole document as Markdown. Refuses a reading that is not a whole, ready outline. */
export function renderMasterDocumentMarkdown(
  reading: MasterDocumentReading,
  options: MasterDocumentExportOptions,
): string {
  if (!isExportLinkBase(options.linkBase)) {
    throw new Error('the export links below an origin: scheme, host and port only');
  }
  if (reading.outline?.status !== 'ready' || reading.claim.status !== 'compiled') {
    throw new Error('only a compiled document with a ready outline is exported');
  }
  const base = options.linkBase.replace(/\/$/, '');
  const { reader, scope, claim } = reading;
  const who = [reader.name ?? 'You', reader.role].filter((w) => w !== null).join(', ');
  const facts: [string, string][] = [
    ['Whose view', who],
    ['As of', instant(reading.asOf)],
    ['Covers', `${records(scope.covers)}, put together ${day(claim.lastCompiledAt)}`],
    [
      'Up to date',
      claim.currency === 'current'
        ? 'Yes — nothing it depends on has changed'
        : 'Not known — records may have changed since',
    ],
    [
      'Withheld',
      scope.withheld === 0
        ? 'None: nothing you could be granted here is left out'
        : `${records(scope.withheld)} you could be granted, and are not — counted, never named`,
    ],
    ...(scope.noLongerInScope > 0
      ? ([
          [
            'No longer yours',
            `${records(scope.noLongerInScope)} put together here you may no longer read — not shown`,
          ],
        ] as [string, string][])
      : []),
    [
      'Open',
      `${reading.open === 0 ? 'Nothing open' : `${String(reading.open)} open`}${reading.needsYou > 0 ? ` · ${String(reading.needsYou)} need you` : ''}`,
    ],
    ...(reading.since === null
      ? []
      : ([
          [
            'Since you last read',
            `${instant(reading.since.cursor)}: ${String(reading.since.changed)} changed, ${String(reading.since.added)} added, ${String(reading.since.left)} left your view`,
          ],
        ] as [string, string][])),
  ];
  const blocks: string[] = [
    `# Master document — ${markdownText(reader.organization ?? 'Your organization')}`,
    ['| | |', '|---|---|', ...facts.map(([k, v]) => `| ${cell(k)} | ${cell(v)} |`)].join('\n'),
    '## Contents',
    reading.outline.subjects
      .map(
        (s, i) =>
          `${String(i + 1)}. ${markdownText(s.title)} — ${s.parts.map((p) => markdownText(p.title)).join(', ')}`,
      )
      .join('\n'),
  ];
  if (reading.overview !== null) {
    const ov = reading.overview;
    blocks.push(`## ${markdownText(ov.overview.title)}`);
    blocks.push(
      '*Generated from the records you can read. Each sentence links to the record it is drawn from.*',
    );
    for (const section of ov.sections) {
      if (section.statements.length === 0) continue;
      blocks.push(`### ${markdownText(section.title)}`);
      blocks.push(
        section.statements
          .map(
            (st) =>
              `- [${markdownText(st.text)}](${base}/objects/${encodeURIComponent(st.objectId)})${st.verification.verified ? ' — verified' : ' — unverified'}`,
          )
          .join('\n'),
      );
    }
  }
  for (const subject of reading.outline.subjects) blocks.push(...subjectBlock(subject, base));
  return `${blocks.join('\n\n')}\n`;
}

/**
 * Characters pdflatex sets with pandoc's default template (`fontenc` T1, `inputenc` utf8,
 * `textcomp`): printable ASCII, Latin-1, the Latin Extended-A letters T1 has a glyph for, and the
 * punctuation listed. The set is what `t1enc.dfu`, `ts1enc.dfu`, `ot1enc.dfu` and `omsenc.dfu`
 * declare; Ħ ħ ĸ Ŀ ŀ ŉ Ŧ ŧ ſ are in the block and not declared, and stop pdflatex with an error,
 * so they are left out. `master-document-export.test.ts` typesets every character of the set in
 * one document when pdflatex is present. Some others are said in ASCII; anything else is `?`.
 */
const PDF_SETS =
  /[\t\n\x20-\x7e\u00a0-\u0125\u0128-\u0137\u0139-\u013e\u0141-\u0148\u014a-\u0165\u0168-\u017e\u2013\u2014\u2018-\u201a\u201c-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]/u;
const PDF_SAYS: Readonly<Record<string, string>> = {
  '\u2002': ' ',
  '\u2003': ' ',
  '\u2007': ' ',
  '\u2009': ' ',
  '\u200a': ' ',
  '\u202f': ' ',
  '\u2011': '-',
  '\u2212': '-',
  '\u2190': '<-',
  '\u2192': '->',
  '\u2264': '<=',
  '\u2265': '>=',
  '\u2260': '!=',
  '\u2248': '~',
  '\u2032': "'",
  '\u2033': '"',
  '\u0126': 'H',
  '\u0127': 'h',
  '\u0166': 'T',
  '\u0167': 't',
  '\u017f': 's',
};

/** Markdown pdflatex can set, and how many characters had to be replaced to make it so. */
export function pdfSafeMarkdown(markdown: string): {
  readonly text: string;
  readonly replaced: number;
} {
  let replaced = 0;
  let text = '';
  for (const c of markdown) {
    if (PDF_SETS.test(c)) text += c;
    else if (PDF_SAYS[c] !== undefined) text += PDF_SAYS[c];
    else if (c === '\r') continue;
    else {
      text += '?';
      replaced += 1;
    }
  }
  return { text, replaced };
}

/**
 * Why a PDF was not made. The message is fixed per reason and carries pandoc's exit code or the
 * signal, never its output: LaTeX echoes the source line it stopped at, which is record text, and
 * an error is logged where more people read than may read the record.
 */
export type MasterDocumentPdfFailure =
  | 'busy'
  | 'timeout'
  | 'cpu_limit'
  | 'output_limit'
  | 'out_of_memory'
  | 'engine_missing'
  | 'latex_error'
  | 'failed';

const FAILURE_MESSAGE: Readonly<Record<MasterDocumentPdfFailure, string>> = {
  busy: 'a PDF of the master document is already being made; try again shortly',
  timeout: 'the PDF took longer than its time limit and was stopped',
  cpu_limit: 'the PDF used more than its processor-time limit and was stopped',
  output_limit: 'the PDF grew past its size limit and was stopped',
  out_of_memory: 'the PDF needed more memory than its limit',
  engine_missing: 'pandoc, pdflatex or prlimit is not installed where the server looks for it',
  latex_error: 'the PDF engine refused the document',
  failed: 'the PDF could not be made',
};

export class MasterDocumentPdfRefused extends Error {
  readonly reason: MasterDocumentPdfFailure;
  /** pandoc's exit code, or the signal that ended it; null when it never ran. */
  readonly exit: number | string | null;
  constructor(reason: MasterDocumentPdfFailure, exit: number | string | null = null) {
    super(
      `master document PDF refused (${reason}${exit === null ? '' : `; exit ${String(exit)}`}): ${FAILURE_MESSAGE[reason]}`,
    );
    this.name = 'MasterDocumentPdfRefused';
    this.reason = reason;
    this.exit = exit;
  }
}

/**
 * At most one PDF per key (a person) and `max` in all at once. A request past either is refused
 * at once — `take` answers undefined — and never queued: a queue a reader can fill holds the
 * process's memory for as long as it is full.
 */
export class PdfRenderSlots {
  readonly #max: number;
  readonly #held = new Set<string>();
  constructor(max: number) {
    if (!Number.isSafeInteger(max) || max <= 0) throw new Error('PDF slots must be positive');
    this.#max = max;
  }
  get inUse(): number {
    return this.#held.size;
  }
  /** A release for the slot taken, or undefined when `key` already holds one or none is free. */
  take(key: string): (() => void) | undefined {
    if (this.#held.has(key) || this.#held.size >= this.#max) return undefined;
    this.#held.add(key);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#held.delete(key);
    };
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_OUTPUT_BYTES = 64 * 1024 * 1024;
const DEFAULT_HEAP_MIB = 512;
/**
 * Address space for each process of the render. It is not the memory the render may use: the
 * heap cap (`-M`) bounds pandoc's heap, and the service's memory limit everything. It must leave
 * room, because GHC's runtime reserves two-thirds of the address-space limit for its heap when it
 * starts, and pandoc also maps its libraries (about 340 MB when dynamically linked). Under 1 GiB a
 * render peaked at 999 of its 1024 MiB, and one that then needed another thread or allocation
 * arena failed (exit 1). 3 GiB leaves about two-thirds of a GiB beyond the heap's reservation.
 */
export const MASTER_DOCUMENT_PDF_ADDRESS_SPACE_MIB = 3072;
const DEFAULT_ADDRESS_SPACE_MIB = MASTER_DOCUMENT_PDF_ADDRESS_SPACE_MIB;
const TRUSTED = ['/usr/bin', '/bin'] as const;

function trusted(name: string): string {
  for (const directory of TRUSTED) {
    const candidate = `${directory}/${name}`;
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here; try the next.
    }
  }
  throw new MasterDocumentPdfRefused('engine_missing');
}

/**
 * pandoc's own exit codes for the PDF writer (43, 47), GHC's for an exhausted heap (251), and
 * prlimit's when it cannot run pandoc (126, 127).
 */
function failureOf(code: number | null, signal: NodeJS.Signals | null): MasterDocumentPdfFailure {
  if (signal === 'SIGXCPU') return 'cpu_limit';
  if (signal === 'SIGXFSZ') return 'output_limit';
  if (code === 251) return 'out_of_memory';
  if (code === 47 || code === 126 || code === 127) return 'engine_missing';
  if (code === 43) return 'latex_error';
  return 'failed';
}

/**
 * The PDF of a document's Markdown, rendered as the module comment says.
 *
 * The render is one process group: pandoc and the pdflatex it starts. `prlimit` caps each of its
 * processes' processor time, address space and file size (they are inherited by pdflatex), and a
 * deadline kills the whole group. Its working directory is removed only after the group has gone.
 * pandoc's output is not read at all: only its exit code and signal say what happened.
 */
export async function renderMasterDocumentPdf(
  markdown: string,
  options: MasterDocumentPdfOptions = {},
): Promise<{ readonly bytes: Buffer; readonly replaced: number }> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES;
  const heap = options.maxHeapMiB ?? DEFAULT_HEAP_MIB;
  const addressSpace = options.maxAddressSpaceMiB ?? DEFAULT_ADDRESS_SPACE_MIB;
  for (const [name, value] of [
    ['timeout', timeoutMs],
    ['output limit', maxOutputBytes],
    ['heap', heap],
    ['address space', addressSpace],
  ] as const) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`master document PDF ${name} must be a positive integer`);
    }
  }
  let executable: string;
  try {
    executable = resolvePandocExecutable(options.pandocExecutable);
  } catch {
    throw new MasterDocumentPdfRefused('engine_missing');
  }
  const prlimit = trusted('prlimit');
  const safe = pdfSafeMarkdown(markdown);
  const input =
    safe.replaced === 0
      ? safe.text
      : `${safe.text}\n*${String(safe.replaced)} ${safe.replaced === 1 ? 'character' : 'characters'} this PDF cannot set ${safe.replaced === 1 ? 'is' : 'are'} shown as ?. The Markdown file keeps every character.*\n`;
  const cpuSeconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  const work = await mkdtemp(join(tmpdir(), 'kf-master-document-'));
  try {
    const output = join(work, 'master-document.pdf');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        prlimit,
        [
          `--cpu=${String(cpuSeconds)}`,
          `--as=${String(addressSpace * 1024 * 1024)}`,
          `--fsize=${String(maxOutputBytes)}`,
          '--core=0',
          '--',
          executable,
          '+RTS',
          `-M${String(heap)}m`,
          '-RTS',
          '--sandbox',
          '--from=commonmark+pipe_tables-raw_html',
          '--to=pdf',
          '--standalone',
          '--pdf-engine=pdflatex',
          '--pdf-engine-opt=-no-shell-escape',
          '-V',
          'papersize=a4',
          '-V',
          'geometry:margin=2cm',
          '-V',
          'colorlinks=true',
          '-V',
          'linkcolor=black',
          '-V',
          'urlcolor=blue',
          '-o',
          output,
        ],
        {
          cwd: work,
          // Its own process group, so the deadline reaches pdflatex too.
          detached: true,
          stdio: ['pipe', 'ignore', 'ignore'],
          env: {
            PATH: '/usr/local/bin:/usr/bin:/bin',
            HOME: work,
            TMPDIR: work,
            TEXMFOUTPUT: work,
            openin_any: 'p',
            openout_any: 'p',
            LANG: 'C.UTF-8',
          },
        },
      );
      let timedOut = false;
      let settled = false;
      const settle = (error?: MasterDocumentPdfRefused): void => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        if (error === undefined) resolve();
        else reject(error);
      };
      const deadline = setTimeout(() => {
        timedOut = true;
        try {
          // The group's leader has not been reaped (no 'exit' yet), so the id is still this one.
          if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }, timeoutMs);
      child.once('error', () => settle(new MasterDocumentPdfRefused('engine_missing')));
      // Settled on 'close', after the process has exited and its pipe closed, never on the
      // deadline itself: the working directory is removed after this, and must outlive the group.
      child.once('close', (code, signal) => {
        if (timedOut) settle(new MasterDocumentPdfRefused('timeout', signal ?? code));
        else if (code === 0) settle();
        else settle(new MasterDocumentPdfRefused(failureOf(code, signal), signal ?? code));
      });
      // pandoc may exit before it reads all of its input; that EPIPE is its exit, said by 'close'.
      child.stdin.on('error', () => undefined);
      child.stdin.end(input, 'utf8');
    });
    let size: number;
    try {
      size = (await stat(output)).size;
    } catch {
      throw new MasterDocumentPdfRefused('failed', 0);
    }
    if (size > maxOutputBytes) throw new MasterDocumentPdfRefused('output_limit', 0);
    const bytes = await readFile(output);
    if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new MasterDocumentPdfRefused('failed', 0);
    }
    return { bytes, replaced: safe.replaced };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
