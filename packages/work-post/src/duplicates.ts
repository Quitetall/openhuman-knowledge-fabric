/**
 * Possible duplicates (KF-ADR-0044): whether an item just filed, or just moved with `at:`, looks
 * like an item already open on its list. The answer is a warning with the one line that merges
 * them, never a refusal and never a guess: the item is filed either way, and whoever reads the
 * answer decides. So people and agents post first, without reading the list to check.
 *
 * Either of two signals is enough:
 *   - the same pin: both `at:` values name a part.pin in common. `U45.48`, `U45 pin 48` and
 *     `U45 pad 48` are all U45.48; a pin after a list of parts belongs to each of them
 *     (`U16, U35, U36 and U45 pad 64` is U16.64, U35.64, U36.64 and U45.64). A part with no pin
 *     (`at: U45`) names no pin: two findings on one chip are often two defects.
 *   - a near-identical title: the Jaccard index of the titles' words is at least 0.6, after
 *     lowercasing, dropping accents and dropping stop-words.
 *
 * The merge line always closes the newer item (the higher number) as a duplicate of the older,
 * so two people who filed the same defect at once are both told the same line, and the second
 * to post it is told it is already so. Pure: rows in, words out.
 */

/** Titles whose word sets overlap at least this much (Jaccard) are near-identical. */
export const TITLE_SIMILARITY = 0.6;

/** At most this many candidates get a warning of their own; the rest are named in one more. */
export const MAX_DUPLICATE_WARNINGS = 3;

/** A reference designator: one to three letters, then digits (U45, J2, TP3, U4A). */
const PART = /^[A-Z]{1,3}\d{1,4}[A-Z]?$/;
/** A numbered pin or pad: digits. */
const PIN_NUMBER = /^\d{1,4}$/;
/** A ball of a grid array: letters, then digits (A12). */
const BALL = /^[A-Z]{1,2}\d{1,3}$/;
const PIN_WORDS: ReadonlyMap<string, 'number' | 'ball'> = new Map([
  ['PIN', 'number'],
  ['PINS', 'number'],
  ['PAD', 'number'],
  ['PADS', 'number'],
  ['BALL', 'ball'],
  ['BALLS', 'ball'],
]);
/** Words that join parts, or pins, into one list. */
const JOINERS = new Set([',', '/', '&', '+', 'AND']);

/** `048` → `48`; a ball name as it is. */
function pinName(pin: string): string {
  return PIN_NUMBER.test(pin) ? String(Number(pin)) : pin;
}

/**
 * The part.pin tokens a location names, sorted and without repeats: `U45 pin 48` → `['U45.48']`.
 * Anything it cannot read as a part and a pin names none; nothing is guessed.
 */
export function locationPins(location: string | null | undefined): string[] {
  if (location === null || location === undefined) return [];
  const words = location.toUpperCase().match(/[A-Z0-9]+(?:\.[A-Z0-9]+)?|[,/&+]/g) ?? [];
  const found = new Set<string>();
  let parts: string[] = [];
  let pins: string[] | undefined;
  let kind: 'number' | 'ball' = 'number';
  const flush = () => {
    if (pins !== undefined) {
      for (const part of parts) for (const pin of pins) found.add(`${part}.${pinName(pin)}`);
      parts = [];
    }
    pins = undefined;
  };
  for (const word of words) {
    const dot = word.indexOf('.');
    if (dot > 0) {
      flush();
      const [part, pin] = [word.slice(0, dot), word.slice(dot + 1)];
      if (PART.test(part) && (PIN_NUMBER.test(pin) || BALL.test(pin))) {
        found.add(`${part}.${pinName(pin)}`);
      } else {
        parts = [];
      }
    } else if (PIN_WORDS.has(word)) {
      flush();
      pins = [];
      kind = PIN_WORDS.get(word)!;
    } else if (pins !== undefined && (kind === 'number' ? PIN_NUMBER : BALL).test(word)) {
      pins.push(word);
    } else if (JOINERS.has(word)) {
      continue;
    } else if (PART.test(word)) {
      flush();
      parts.push(word);
    } else {
      flush();
      parts = [];
    }
  }
  flush();
  return [...found].sort();
}

/** Words that say nothing about which defect a title means. */
const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'in',
  'into',
  'is',
  'it',
  'its',
  'of',
  'on',
  'onto',
  'or',
  'per',
  'the',
  'to',
  'via',
  'was',
  'were',
  'with',
]);

/** A title's words: lowercase, without accents or stop-words. `U45.48` and `3.3` stay one word. */
export function titleWords(title: string): Set<string> {
  const words =
    title
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+)*/gu) ?? [];
  return new Set(words.filter((word) => !STOP_WORDS.has(word)));
}

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  const all = left.size + right.size - shared;
  return all === 0 ? 0 : shared / all;
}

/** The Jaccard index of two titles' words: shared words over all words; 0 when neither has one. */
export function titleSimilarity(a: string, b: string): number {
  return jaccard(titleWords(a), titleWords(b));
}

/** What the check needs of an item: an open item of the same list, or the one being checked. */
export interface DuplicateCandidate {
  readonly ref: string;
  readonly number: number;
  readonly title: string;
  readonly location: string | null;
}

export interface PossibleDuplicate {
  readonly ref: string;
  readonly number: number;
  /** The part.pin tokens both locations name. */
  readonly pins: readonly string[];
  /** Whether the titles are near-identical. */
  readonly title: boolean;
}

/** Each candidate's pins and words, read once however many items it is compared with. */
const features = new WeakMap<
  DuplicateCandidate,
  { readonly pins: readonly string[]; readonly words: ReadonlySet<string> }
>();
function featuresOf(item: DuplicateCandidate) {
  let found = features.get(item);
  if (found === undefined) {
    found = { pins: locationPins(item.location), words: titleWords(item.title) };
    features.set(item, found);
  }
  return found;
}

/**
 * The open items `item` may repeat, most likely first: a shared pin before a title alone, both
 * before either, then by number. `open` may include `item` itself; it is never its own duplicate.
 */
export function possibleDuplicates(
  item: DuplicateCandidate,
  open: readonly DuplicateCandidate[],
): PossibleDuplicate[] {
  const mine = featuresOf(item);
  const pins = new Set(mine.pins);
  const found: PossibleDuplicate[] = [];
  for (const other of open) {
    if (other.ref === item.ref) continue;
    const theirs = featuresOf(other);
    const shared = theirs.pins.filter((pin) => pins.has(pin));
    const title = jaccard(mine.words, theirs.words) >= TITLE_SIMILARITY;
    if (shared.length > 0 || title) {
      found.push({ ref: other.ref, number: other.number, pins: shared, title });
    }
  }
  const strength = (d: PossibleDuplicate) => (d.pins.length > 0 ? 2 : 0) + (d.title ? 1 : 0);
  return found.sort((a, b) => strength(b) - strength(a) || a.number - b.number);
}

/**
 * The warnings a post result carries for `item`: one per likely duplicate, each with why and the
 * exact line that merges the two (the newer closed as a duplicate of the older):
 * `possible duplicate of SOMA-18: same U45.48 — to merge: SOMA-20 dup SOMA-18`.
 */
export function duplicateWarnings(
  item: DuplicateCandidate,
  open: readonly DuplicateCandidate[],
): string[] {
  const found = possibleDuplicates(item, open);
  const warnings = found.slice(0, MAX_DUPLICATE_WARNINGS).map((d) => {
    const why =
      d.pins.length === 0
        ? 'near-identical title'
        : `same ${d.pins.slice(0, 3).join(', ')}${d.title ? ' and a near-identical title' : ''}`;
    const [newer, older] = d.number > item.number ? [d.ref, item.ref] : [item.ref, d.ref];
    return `possible duplicate of ${d.ref}: ${why} — to merge: ${newer} dup ${older}`;
  });
  const rest = found.slice(MAX_DUPLICATE_WARNINGS);
  if (rest.length > 0) {
    warnings.push(
      `${String(rest.length)} more possible duplicate${rest.length === 1 ? '' : 's'}: ` +
        rest.map((d) => d.ref).join(', '),
    );
  }
  return warnings;
}
