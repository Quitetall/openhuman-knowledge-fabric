/**
 * Titles a person can read, from what a file and its record carry.
 *
 * A record's title is what people find and cite it by. Ingest used to set it to the file's name
 * (`basename`) or, in the fixture loaders, to a label followed by the file's full path — so a
 * reader saw `certificats/electropulse_carbon_trust_2024.pdf` where a person would have written
 * "Electropulse carbon trust 2024". Two functions here, for the two moments that matter:
 *
 *   readableTitle   AT INGEST. The document's own title when it states one (PDF `/Title`, a DOCX
 *                   core title, a markdown heading), else the file's name without its directories
 *                   and extension, separators turned to spaces. The path is not lost: the caller
 *                   keeps it as provenance beside the title (`source_path` on the act).
 *   displayTitle    AT READ TIME, over a title already stored. A stored title is a name somebody
 *                   gave the record and may be fixed for good (KF-SAS-RQ-243), so it is never
 *                   rewritten; this is a projection of it, computed every time it is shown. It
 *                   drops the segments of a title that are file paths and turns a title that is
 *                   nothing but a file name into words. A title with no path in it is returned as
 *                   it was stored.
 *
 * What this does NOT do: translate, summarise, or invent a title from a document's body text
 * beyond its first markdown heading. It does not decide that a word is a "separator" from
 * meaning, only from position: `_` always, `-` and `.` only between two letters, so `AV-3000`,
 * `2024-01-15` and `v1.2` survive. And it cannot tell a file path from prose that merely looks
 * like one: a segment with no spaces and a slash, or one ending in a known file extension, is
 * treated as a path.
 */

/** `core.object.title`'s bound (1 to 240 characters). A candidate beyond it is skipped, never cut. */
export const RECORD_TITLE_MAX_CHARACTERS = 240;

/** Extensions a segment may end in to count as a file name. Lower case, without the dot. */
const FILE_EXTENSIONS = new Set(
  (
    'pdf txt text md markdown rst docx doc docm dotx odt rtf xlsx xls xlsm ods csv tsv pptx ppt ' +
    'odp key pages numbers json xml html htm eml msg mbox png jpg jpeg gif tif tiff webp heic bmp ' +
    'svg zip gz tgz 7z tar step stp iges igs stl dwg dxf sldprt sldasm yaml yml toml ini log ' +
    'mp3 mp4 m4a wav mov avi'
  ).split(' '),
);

const EXTENSION = /\.([A-Za-z0-9]{1,8})$/;

function extensionOf(name: string): string | undefined {
  const ext = EXTENSION.exec(name)?.[1]?.toLowerCase();
  return ext !== undefined && FILE_EXTENSIONS.has(ext) ? ext : undefined;
}

/** A segment that is a file path or a file name rather than words someone wrote. */
export function isPathLike(segment: string): boolean {
  const s = segment.trim();
  if (s === '') return false;
  if (extensionOf(s) !== undefined) return true;
  return !/\s/.test(s) && /[/\\]/.test(s);
}

function normalize(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Upper-case the first letter only when the whole title is lower case (`iPhone` is left alone). */
function sentenceStart(text: string): string {
  if (text !== text.toLocaleLowerCase()) return text;
  const first = text.charAt(0);
  return first.toLocaleUpperCase() + text.slice(1);
}

/**
 * A file's name as words: `contrats/acquired/precistec_accord_2021.pdf` → `Precistec accord 2021`.
 * Directories and a known extension are dropped; `_` becomes a space, and `-` or `.` between two
 * letters does too. Composed to NFC, so a name a Mac wrote decomposed reads the same.
 */
export function titleFromFileName(path: string): string {
  const base =
    path
      .normalize('NFC')
      .split(/[/\\]/)
      .filter((p) => p.trim() !== '')
      .pop() ?? '';
  let name = base.trim();
  if (extensionOf(name) !== undefined) name = name.replace(EXTENSION, '');
  name = name
    .replace(/_+/g, ' ')
    .replace(/(?<=\p{L})[-.]+(?=\p{L})/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return name === '' ? base.trim() : sentenceStart(name);
}

/** A markdown document's first heading (`# Title` or a setext `Title\n=====`), if it has one. */
export function titleFromText(text: string): string | undefined {
  const lines = text.normalize('NFC').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const atx = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (atx !== undefined && atx !== null) return normalize(atx[1]!);
    const next = lines[i + 1];
    if (line.trim() !== '' && next !== undefined && /^ {0,3}(=+|-+)\s*$/.test(next)) {
      return normalize(line);
    }
  }
  return undefined;
}

/** Metadata titles that name the tool or nothing, not the document. */
const PLACEHOLDER_TITLE =
  /^(untitled|sans titre|ohne titel|document\d*|doc\d*|title|titre|microsoft (word|powerpoint|excel) - .*|presentation\d*|présentation\d*|slide \d+)$/i;

function usable(candidate: string | undefined): string | undefined {
  if (candidate === undefined) return undefined;
  const title = normalize(candidate.replace(/\p{Cc}/gu, ' '));
  if (title === '' || !/[\p{L}\p{N}]/u.test(title)) return undefined;
  if (PLACEHOLDER_TITLE.test(title)) return undefined;
  if (isPathLike(title)) return undefined;
  if (title.length > RECORD_TITLE_MAX_CHARACTERS) return undefined;
  return title;
}

export interface TitleSources {
  /** The file's path as given; only its last segment reaches the title. */
  readonly fileName: string;
  /** The document's own title from its metadata (PDF `/Title`, DOCX `dc:title`). */
  readonly metadataTitle?: string;
  /** The document's text, when it is markdown or plain text: its first heading is a title. */
  readonly text?: string;
}

/** The title to record at ingest: the document's own, else its file name as words. */
export function readableTitle(sources: TitleSources): string {
  return (
    usable(sources.metadataTitle) ??
    usable(sources.text === undefined ? undefined : titleFromText(sources.text)) ??
    titleFromFileName(sources.fileName)
  );
}

/**
 * A role assignment recorded before titles were words names its role by its code:
 * `system_administrator assignment (founding)`. Shown with the code in words, as the organization
 * overview already did (organization-overview.ts); the master document, search and every list of
 * records showed the code (kf-vps-1 receipts, 2026-12-25).
 */
const CODED_ASSIGNMENT_TITLE = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)*)( assignment\b.*)$/s;

/** Separators a stored title joins its parts with: ` — `, ` – `, ` · `, ` | `. */
const SEGMENT_SEPARATOR = /(\s+[—–·|]\s+)/;

/**
 * A stored title as a person should read it. Segments that are file paths are dropped; a title
 * that is only a file name or path becomes its name as words. Anything else is returned as stored.
 *
 *   `Rapport RSE — UK · certificats/carbon_trust_2024.pdf`  →  `Rapport RSE — UK`
 *   `bench-note-kevin.txt`                                    →  `Bench note kevin`
 *   `Notes on the a/b test`                                   →  unchanged
 */
export function displayTitle(stored: string): string {
  const coded = CODED_ASSIGNMENT_TITLE.exec(stored);
  if (coded !== null) {
    const words = coded[1]!.replaceAll('_', ' ');
    return `${words[0]!.toUpperCase()}${words.slice(1)}${coded[2]!}`;
  }
  const parts = stored.split(SEGMENT_SEPARATOR);
  // parts alternates: text, separator, text, separator, text…
  const texts = parts.filter((_, i) => i % 2 === 0);
  if (!texts.some(isPathLike)) return stored;
  const kept: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const segment = parts[i]!;
    if (isPathLike(segment) || segment.trim() === '') continue;
    if (kept.length > 0) kept.push(parts[i - 1]!);
    kept.push(segment.trim());
  }
  if (kept.length === 0) {
    const path = texts.find(isPathLike)!;
    return titleFromFileName(path.trim());
  }
  return kept.join('');
}

/** How an extracted text is named beside the record it was extracted from. */
export function extractedTextTitle(sourceTitle: string): string {
  return `Text of ${sourceTitle}`;
}
