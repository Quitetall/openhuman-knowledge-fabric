/**
 * The web's forms, written as lines of the post grammar (`@kf/work-post`, HELP_TEXT), and what a
 * post's answer means for the quick-add box.
 *
 * Every change the work pages make is one `POST /work-lists/:key/post`, the endpoint the CLI and
 * an agent use. So a form here never calls an act of its own: it writes the line a person would
 * type, and the API parses it and applies the same rules to it (the evidence a close needs, the
 * independent close, who `@name` is). A builder only refuses what would not be a line at all — an
 * empty field, or text that would read as a second line — and says so in a sentence; everything
 * else is the API's to accept or refuse.
 */

import type { WorkPostOutcome } from '../../lib/api/work';

export type Built =
  { readonly ok: true; readonly line: string } | { readonly ok: false; readonly message: string };

/** The four ways to close an item, by the API's codes. */
export type CloseResolution = 'fixed' | 'wont_fix' | 'duplicate' | 'withdrawn';

export const CLOSE_RESOLUTIONS: readonly CloseResolution[] = [
  'fixed',
  'wont_fix',
  'duplicate',
  'withdrawn',
];

/** Which close field each resolution asks for. */
export const CLOSE_FIELD: Readonly<Record<CloseResolution, 'evidence' | 'duplicateOf' | 'reason'>> =
  {
    fixed: 'evidence',
    wont_fix: 'evidence',
    duplicate: 'duplicateOf',
    withdrawn: 'reason',
  };

export function isCloseResolution(value: unknown): value is CloseResolution {
  return CLOSE_RESOLUTIONS.includes(value as CloseResolution);
}

/**
 * One line of text: a line break inside a field would post a second operation, so every run of
 * whitespace, line breaks included, becomes one space.
 */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const ok = (line: string): Built => ({ ok: true, line });
const refused = (message: string): Built => ({ ok: false, message });

const ITEM_REF = /^([A-Z][A-Z0-9]{1,9})-([1-9][0-9]{0,8})$/;

/** `SOMA-12` → `/work/SOMA/12`; anything that is not a reference leads to the Work page. */
export function itemHref(ref: string): string {
  const match = ITEM_REF.exec(ref);
  return match === null ? '/work' : `/work/${match[1]!}/${match[2]!}`;
}

/**
 * The item a duplicate points at, as `KEY-N`: "SOMA-2", "soma-2", "2" or "#2" (a bare number is
 * in the same list). Anything else is undefined.
 */
export function duplicateRef(text: string, listKey: string): string | undefined {
  const t = text.trim().replace(/^#/, '');
  if (/^[1-9][0-9]{0,8}$/.test(t)) return `${listKey}-${t}`;
  const upper = t.toUpperCase();
  return ITEM_REF.test(upper) ? upper : undefined;
}

export interface CloseFields {
  readonly resolution: CloseResolution;
  readonly evidence: string;
  readonly duplicateOf: string;
  readonly reason: string;
}

/**
 * Close, by resolution:
 *   fixed      `SOMA-3 fixed: <evidence>`
 *   won't fix  `SOMA-3 wontfix: <evidence>`
 *   duplicate  `SOMA-3 dup SOMA-2`
 *   withdrawn  `SOMA-3 withdraw: <reason>`
 */
export function closeLine(ref: string, listKey: string, fields: CloseFields): Built {
  switch (fields.resolution) {
    case 'fixed':
    case 'wont_fix': {
      const evidence = oneLine(fields.evidence);
      if (evidence === '') {
        return refused('Write the evidence: what someone else can check to see it is done.');
      }
      return ok(`${ref} ${fields.resolution === 'fixed' ? 'fixed' : 'wontfix'}: ${evidence}`);
    }
    case 'duplicate': {
      const text = oneLine(fields.duplicateOf);
      if (text === '') return refused(`Name the item ${ref} duplicates, such as ${listKey}-2.`);
      const target = duplicateRef(text, listKey);
      if (target === undefined) {
        return refused(`“${text}” is not an item. Name one such as ${listKey}-2, or just 2.`);
      }
      return ok(`${ref} dup ${target}`);
    }
    case 'withdrawn': {
      const reason = oneLine(fields.reason);
      if (reason === '') return refused('Write why it is withdrawn.');
      return ok(`${ref} withdraw: ${reason}`);
    }
  }
}

/** `SOMA-3 reopen: <reason>`. */
export function reopenLine(ref: string, reason: string): Built {
  const text = oneLine(reason);
  if (text === '') return refused('Write why it needs reopening.');
  return ok(`${ref} reopen: ${text}`);
}

/** `SOMA-3 note: <text>`. */
export function noteLine(ref: string, note: string): Built {
  const text = oneLine(note);
  if (text === '') return refused('Write the note.');
  return ok(`${ref} note: ${text}`);
}

/**
 * `SOMA-3 @me`, `SOMA-3 @pbesson`, or `SOMA-3 @Pauline.Besson` for "Pauline Besson". The grammar
 * names a person in one word; the API matches `@name` ignoring case, accents, spaces, dots,
 * hyphens and underscores (the contract's Deviations), so a full name as a person types it is
 * joined with dots and means the same person. An `@` inside a name, or trailing punctuation the
 * grammar would drop, is refused here rather than posted to be refused.
 */
export function assignLine(ref: string, who: string): Built {
  const name = who.trim().replace(/^@/, '').trim();
  if (name === '') return refused('Write who to assign it to, or choose Assign to me.');
  if (name.includes('@') || /[.,;:!?)]$/.test(name)) {
    return refused('Write their name or username, such as Pauline Besson or pbesson.');
  }
  return ok(`${ref} @${name.split(/\s+/).join('.')}`);
}

/** One line of a post's answer, beside the line the person wrote. */
export interface ResultLine {
  readonly line: number;
  readonly ok: boolean;
  /** What the person wrote on that line. */
  readonly input: string;
  /** The API's summary of what was done, or its sentence saying why not. */
  readonly text: string;
  /** The item the line opened or changed, when the API named it. */
  readonly ref: string | null;
}

export interface PostedLines {
  readonly lines: readonly ResultLine[];
  /** What goes back into the box: every line not confirmed done. */
  readonly remaining: string;
}

/** A line the parser skips: blank, or a `#` comment. */
function ignored(line: string): boolean {
  const t = line.trim();
  return t === '' || t.startsWith('#');
}

/**
 * The quick-add box after a post: one result per line the API answered, and the box keeping
 * every line it did not confirm as done — the refused ones, and any it did not mention — so
 * nothing typed is lost and nothing done is posted twice.
 */
export function postedLines(text: string, outcome: WorkPostOutcome): PostedLines {
  const input = text.split(/\r\n|\r|\n/);
  const lines = outcome.results.map((result): ResultLine => {
    const written = input[result.line - 1] ?? '';
    return {
      line: result.line,
      ok: result.ok,
      input: written.trim(),
      text: result.ok
        ? (result.summary ?? 'Done.')
        : (result.error ?? 'This line was not applied.'),
      ref: result.ref,
    };
  });
  const done = new Set(lines.filter((l) => l.ok).map((l) => l.line));
  const remaining = input
    .filter((line, index) => !done.has(index + 1) && !ignored(line))
    .join('\n');
  return { lines, remaining };
}

/** "Opened 2 · Closed 1 · 1 line not applied". Nothing when nothing was posted. */
export function postSummary(outcome: WorkPostOutcome): string | null {
  const parts = [
    ['Opened', outcome.opened],
    ['Updated', outcome.updated],
    ['Closed', outcome.closed],
    ['Reopened', outcome.reopened],
  ]
    .filter(([, n]) => (n as number) > 0)
    .map(([word, n]) => `${String(word)} ${String(n)}`);
  if (outcome.failed > 0) {
    parts.push(
      outcome.failed === 1 ? '1 line not applied' : `${String(outcome.failed)} lines not applied`,
    );
  }
  return parts.length === 0 ? null : parts.join(' · ');
}
