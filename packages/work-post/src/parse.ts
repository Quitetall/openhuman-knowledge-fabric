export type Category = 'A' | 'B' | 'C';
export interface ItemRef {
  listKey?: string;
  number: number;
}

export type Op =
  | { op: 'close' | 'fixed' | 'wontfix'; evidence: string }
  | { op: 'dup'; ref: ItemRef }
  | { op: 'withdraw' | 'reopen'; reason: string }
  | { op: 'note'; text: string }
  | { op: 'assign'; person: string }
  | { op: 'category'; category: Category }
  | { op: 'location'; text: string }
  | { op: 'evidence'; text: string };

type LineBody =
  | {
      kind: 'open';
      title: string;
      category?: Category;
      assignee?: string;
      location?: string;
      evidence?: string;
    }
  | { kind: 'update'; ref: ItemRef; ops: Op[] }
  | { kind: 'error'; message: string };

export type ParsedLine = { line: number; raw: string } & LineBody;
export interface ParseOptions {
  defaultListKey?: string;
}

export const HELP_TEXT = [
  'One line per operation. Blank lines and lines starting with # are ignored.',
  'New item:   [A|B|C] title [@person] [at: place] [ev: evidence]',
  '            A Loose connector on board 2 @me at: bench 4 ev: photo',
  'Update:     KEY-N verb ...   (inside the current list a bare number works: 12 close: ...)',
  '  close: evidence   fixed: evidence   wontfix: evidence   (evidence is required)',
  '  dup KEY-M         withdraw: reason  reopen: reason      note: text',
  '  @person (assign)  cat A|B|C         at: place           ev: evidence',
  'Several verbs may share a line: SOMA-3 cat A @me note: needs a new part',
  'close, fixed, wontfix, withdraw, reopen, note and ev: take everything to the end of the line.',
  'at: runs to the next @person, verb or cat. A leading A, B or C needs a space.',
  '@person is @me, a handle or a name of up to 4 words (@Pauline Besson at: U55), ended by a verb.',
  'A new item whose @person matches nobody is still filed, unassigned, with a warning.',
  'Verbs are not case sensitive and the colon may be left out; "- " bullets are fine.',
  'A line that cannot be read exactly is refused with a reason; nothing is guessed.',
  'Post findings straight away: the answer flags likely duplicates, with the line that merges them.',
].join('\n');

const KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;
const KEY_SHAPED = /^([A-Z][A-Z0-9]*)-(\d+)$/;

type VerbName =
  | 'close'
  | 'fixed'
  | 'wontfix'
  | 'dup'
  | 'withdraw'
  | 'reopen'
  | 'note'
  | 'category'
  | 'location'
  | 'evidence';

const VERBS: Record<string, VerbName> = {
  close: 'close',
  closed: 'close',
  done: 'close',
  fixed: 'fixed',
  wontfix: 'wontfix',
  dup: 'dup',
  dupe: 'dup',
  duplicate: 'dup',
  withdraw: 'withdraw',
  withdrawn: 'withdraw',
  reopen: 'reopen',
  reopened: 'reopen',
  note: 'note',
  cat: 'category',
  category: 'category',
  at: 'location',
  loc: 'location',
  location: 'location',
  ev: 'evidence',
  evidence: 'evidence',
};
const RESOLUTIONS = new Set<VerbName>(['close', 'fixed', 'wontfix', 'dup', 'withdraw', 'reopen']);

/** Lowercase, drop apostrophes and hyphens: "Won't-Fix" -> "wontfix". */
function verbKey(word: string): string {
  return word.toLowerCase().replace(/['’-]/g, '');
}

const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', ')']);

function withoutTrailingPunctuation(text: string): string {
  // A linear walk, not /[...]+$/: that regex is quadratic on a long run of punctuation.
  let end = text.length;
  while (end > 0 && TRAILING_PUNCTUATION.has(text[end - 1]!)) end--;
  return text.slice(0, end);
}

function cleanAssignee(word: string): string | undefined {
  const w = withoutTrailingPunctuation(word);
  return /^@[^\s@]+$/.test(w) ? w.slice(1) : undefined;
}

/** A name is at most this many words: `@Anne Marie de Vries`. */
export const MAX_NAME_WORDS = 4;

function isCategory(word: string | undefined): word is string {
  return word !== undefined && /^[ABCabc]$/.test(word);
}

type Result<T> = { ok: true; value: T } | { ok: false; message: string };
const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

function parseRef(token: string, defaultListKey: string | undefined): Result<ItemRef> | undefined {
  const t = token.replace(/:$/, '');
  const keyed = KEY_SHAPED.exec(t);
  if (keyed) {
    const key = keyed[1]!;
    if (key.length > 10) {
      return fail(
        `The list key "${key}" is too long; keys are 2 to 10 characters (uppercase letters and digits, starting with a letter).`,
      );
    }
    if (!KEY_PATTERN.test(key)) {
      return fail(
        `"${key}" is not a valid list key; keys are 2 to 10 characters (uppercase letters and digits, starting with a letter).`,
      );
    }
    const n = Number(keyed[2]);
    if (!Number.isSafeInteger(n) || n < 1) {
      return fail(`"${t}" is not an item number; numbers start at 1.`);
    }
    return { ok: true, value: { listKey: key, number: n } };
  }
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    if (!Number.isSafeInteger(n) || n < 1) {
      return fail(`"${t}" is not an item number; numbers start at 1.`);
    }
    if (defaultListKey === undefined) {
      return fail(
        `"${t}" is a bare number and there is no current list. Write it with its list key, for example KEY-${t}.`,
      );
    }
    return { ok: true, value: { listKey: defaultListKey, number: n } };
  }
  return undefined;
}

interface Word {
  text: string;
  start: number;
  end: number;
}

function words(s: string): Word[] {
  const out: Word[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  }
  // "won't fix" typed as two words reads as one verb. Positions stay put, so free text is intact.
  // One pass into a new array (splicing in place is quadratic on a long line).
  const merged: Word[] = [];
  for (let i = 0; i < out.length; i++) {
    const a = out[i]!;
    const b = out[i + 1];
    if (b !== undefined && /^won['’]?t$/i.test(a.text) && /^fix(:|$)/i.test(b.text)) {
      merged.push({ text: `wontfix${b.text.slice(3)}`, start: a.start, end: b.end });
      i++;
    } else {
      merged.push(a);
    }
  }
  return merged;
}

/** Verb at the start of a word, with an optional attached colon: "close:", "ev:text". */
function leadingVerb(word: string): { verb: VerbName; rest: string; colon: boolean } | undefined {
  const m = /^([A-Za-z][A-Za-z'’-]*)(:?)/.exec(word);
  if (!m) return undefined;
  const colon = m[2] === ':';
  const rest = word.slice(m[0].length);
  if (!colon && rest !== '') return undefined;
  const verb = VERBS[verbKey(m[1]!)];
  return verb === undefined ? undefined : { verb, rest, colon };
}

/** Reads one update line's verbs. `s` is everything after the ref. */
function parseOps(s: string, defaultListKey: string | undefined, refText: string): Result<Op[]> {
  const ws = words(s);
  const ops: Op[] = [];
  const seen = new Set<string>();
  const mark = (name: string, label: string): string | undefined => {
    if (seen.has(name)) return `${label} is given twice on the line for ${refText}.`;
    seen.add(name);
    return undefined;
  };
  if (ws.length === 0) {
    return fail(
      `${refText} has no verb after it. Add one such as close: <evidence>, note: <text> or @person.`,
    );
  }
  let i = 0;
  let resolution: VerbName | undefined;
  while (i < ws.length) {
    const w = ws[i]!;
    const who = cleanAssignee(w.text);
    if (who !== undefined) {
      const dup = mark('assign', 'An assignee');
      if (dup) return fail(dup);
      const name = nameAt(s, ws, i);
      if (!name.ok) return name;
      ops.push({ op: 'assign', person: name.value.name });
      i = name.value.next;
      continue;
    }
    if (w.text.startsWith('@')) {
      return fail(`"${w.text}" is not a usable @name.`);
    }
    const lv = leadingVerb(w.text);
    if (lv === undefined) {
      return fail(
        `"${w.text}" after ${refText} is not a verb I know. Verbs: close, fixed, wontfix, dup, withdraw, reopen, note, cat, at, ev, or @person. ` +
          `(If this was meant as a new item, it cannot start with something that looks like KEY-N or a number.)`,
      );
    }
    const textStart = w.end - lv.rest.length;
    const verb = lv.verb;
    if (RESOLUTIONS.has(verb)) {
      if (resolution !== undefined) {
        return fail(
          `${refText} has two outcomes (${resolution} and ${verb}) on one line; send them as separate lines.`,
        );
      }
      resolution = verb;
    }
    if (verb === 'close' || verb === 'fixed' || verb === 'wontfix') {
      const text = s.slice(textStart).trim();
      if (text === '') {
        return fail(
          `${refText} ${verb}: needs evidence after it, for example ${verb}: tested on the bench.`,
        );
      }
      ops.push({ op: verb, evidence: text });
      i = ws.length;
    } else if (verb === 'withdraw' || verb === 'reopen') {
      const text = s.slice(textStart).trim();
      if (text === '') return fail(`${refText} ${verb}: needs a reason after it.`);
      ops.push({ op: verb, reason: text });
      i = ws.length;
    } else if (verb === 'note' || verb === 'evidence') {
      const dup = mark(verb, verb === 'note' ? 'A note' : 'Evidence');
      if (dup) return fail(dup);
      const text = s.slice(textStart).trim();
      if (text === '') {
        return fail(`${refText} ${verb === 'note' ? 'note:' : 'ev:'} needs some text after it.`);
      }
      ops.push(verb === 'note' ? { op: 'note', text } : { op: 'evidence', text });
      i = ws.length;
    } else if (verb === 'dup') {
      let tok = lv.rest;
      i++;
      if (tok === '') {
        tok = ws[i]?.text ?? '';
        if (tok !== '') i++;
      }
      if (tok === '') {
        return fail(`${refText} dup needs the item it duplicates, for example dup KEY-12.`);
      }
      const r = parseRef(tok, defaultListKey);
      if (r === undefined) {
        return fail(`${refText} dup needs an item such as KEY-12, not "${tok}".`);
      }
      if (!r.ok) return r;
      ops.push({ op: 'dup', ref: r.value });
      continue;
    } else if (verb === 'category') {
      const dup = mark('category', 'A category');
      if (dup) return fail(dup);
      i++;
      let tok = lv.rest;
      if (tok === '') {
        tok = ws[i]?.text ?? '';
        if (tok !== '') i++;
      }
      if (!isCategory(tok)) {
        return fail(`${refText} cat needs A, B or C${tok ? `, not "${tok}"` : ''}.`);
      }
      ops.push({ op: 'category', category: tok.toUpperCase() as Category });
      continue;
    } else {
      // location: runs to the next recognised token.
      const dup = mark('location', 'A location');
      if (dup) return fail(dup);
      i++;
      const from = lv.rest !== '' ? textStart : (ws[i]?.start ?? s.length);
      while (i < ws.length && !isStopper(ws, i)) i++;
      const endPos = i < ws.length ? ws[i]!.start : s.length;
      const text = s.slice(from, endPos).trim();
      if (text === '') return fail(`${refText} at: needs a place after it.`);
      ops.push({ op: 'location', text });
      continue;
    }
  }
  return { ok: true, value: ops };
}

/** Does the word at ws[i] start a new recognised token (ends an "at:" text)? */
function isStopper(ws: Word[], i: number): boolean {
  const w = ws[i]!.text;
  if (w.startsWith('@') && cleanAssignee(w) !== undefined) return true;
  const lv = leadingVerb(w);
  if (lv !== undefined && (lv.colon || lv.verb === 'dup' || lv.verb === 'category')) {
    if (lv.colon) return true;
    if (lv.verb === 'category') return isCategory(ws[i + 1]?.text);
    if (lv.verb === 'dup') return ws[i + 1] !== undefined && KEY_SHAPED.test(ws[i + 1]!.text);
  }
  return false;
}

/**
 * Does the word at ws[i] end an @name? Another @word, any verb (with or without its colon, as an
 * update line reads verbs), `cat X` and `dup KEY-N` do; a bare `cat` or `dup` without what it
 * takes is part of the name.
 */
function endsName(ws: Word[], i: number): boolean {
  const w = ws[i]!.text;
  if (w.startsWith('@')) return true;
  const lv = leadingVerb(w);
  if (lv === undefined) return false;
  if (lv.colon) return true;
  const next = ws[i + 1]?.text;
  if (lv.verb === 'category') return isCategory(next);
  if (lv.verb === 'dup') return next !== undefined && (KEY_SHAPED.test(next) || /^\d+$/.test(next));
  return true;
}

/**
 * The @name whose first word is ws[i] (already a usable @word): that word and every word after it
 * up to the next word that ends a name, or the end of the line. `@me` is always one word. The
 * name keeps the words' own spelling, single-spaced, without trailing punctuation.
 */
function nameAt(s: string, ws: Word[], i: number): Result<{ name: string; next: number }> {
  const first = cleanAssignee(ws[i]!.text)!;
  let next = i + 1;
  if (first.toLowerCase() !== 'me') {
    while (next < ws.length && !endsName(ws, next)) next++;
  }
  const count = next - i;
  if (count > MAX_NAME_WORDS) {
    const shown = ws
      .slice(i, i + MAX_NAME_WORDS + 1)
      .map((w) => w.text)
      .join(' ');
    const more = count > MAX_NAME_WORDS + 1 ? ' …' : '';
    return fail(
      `"${shown}${more}" is more than ${String(MAX_NAME_WORDS)} words for a name. ` +
        'Put at:, ev: or a verb after the name.',
    );
  }
  if (count === 1) return { ok: true, value: { name: first, next } };
  const raw = s.slice(ws[i]!.start + 1, ws[next - 1]!.end).replace(/\s+/g, ' ');
  return { ok: true, value: { name: withoutTrailingPunctuation(raw), next } };
}

function parseOpen(text: string): LineBody {
  let rest = text;
  let category: Category | undefined;
  const cm = /^(?:\[([ABC])\]|\(([ABC])\)|([ABC])(?::)?)(?:\s+|$)/.exec(rest);
  if (cm) {
    category = (cm[1] ?? cm[2] ?? cm[3]) as Category;
    rest = rest.slice(cm[0].length);
  }
  const ws = words(rest);
  const classify = (w: string): 'person' | 'at' | 'ev' | undefined => {
    if (cleanAssignee(w) !== undefined) return 'person';
    const lv = leadingVerb(w);
    if (lv?.colon && lv.verb === 'location') return 'at';
    if (lv?.colon && lv.verb === 'evidence') return 'ev';
    return undefined;
  };
  let first = ws.findIndex((w) => classify(w.text) !== undefined);
  if (first === -1) first = ws.length;
  const title = rest.slice(0, ws[first]?.start ?? rest.length).trim();
  if (title === '') {
    return {
      kind: 'error',
      message: category
        ? `The new item has a category (${category}) but no title.`
        : 'The new item has no title.',
    };
  }
  const out: LineBody & { kind: 'open' } = { kind: 'open', title };
  if (category) out.category = category;
  let i = first;
  while (i < ws.length) {
    const w = ws[i]!;
    const kind = classify(w.text);
    if (kind === 'person') {
      if (out.assignee !== undefined) {
        return { kind: 'error', message: 'Two people are named with @; an item has one assignee.' };
      }
      const name = nameAt(rest, ws, i);
      if (!name.ok) return { kind: 'error', message: name.message };
      out.assignee = name.value.name;
      i = name.value.next;
    } else if (kind === 'ev') {
      const lv = leadingVerb(w.text)!;
      const ev = rest.slice(w.end - lv.rest.length).trim();
      if (ev === '') return { kind: 'error', message: 'ev: needs the evidence after it.' };
      out.evidence = ev;
      i = ws.length;
    } else if (kind === 'at') {
      if (out.location !== undefined) {
        return { kind: 'error', message: 'at: is given twice; an item has one location.' };
      }
      const lv = leadingVerb(w.text)!;
      const from = w.end - lv.rest.length;
      i++;
      while (i < ws.length && classify(ws[i]!.text) === undefined) i++;
      const loc = rest.slice(from, ws[i]?.start ?? rest.length).trim();
      if (loc === '') return { kind: 'error', message: 'at: needs a place after it.' };
      out.location = loc;
    } else {
      return {
        kind: 'error',
        message: `The text "${w.text}" comes after @${out.assignee ?? 'person'} but is not at: or ev:. Put @person, at: and ev: at the end of the line.`,
      };
    }
  }
  return out;
}

function parseLine(text: string, defaultListKey: string | undefined): LineBody | undefined {
  let t = text.trim();
  if (t === '' || t.startsWith('#')) return undefined;
  t = t.replace(/^[-*•](\s+|$)/, '').trim();
  if (t === '' || t.startsWith('#')) return undefined;

  const firstEnd = t.search(/\s|$/);
  const first = t.slice(0, firstEnd);
  const afterFirst = t.slice(firstEnd);
  const ref = parseRef(first, defaultListKey);
  if (ref !== undefined) {
    if (!ref.ok) return { kind: 'error', message: ref.message };
    const refText = `${ref.value.listKey}-${ref.value.number}`;
    const ops = parseOps(afterFirst, defaultListKey, refText);
    if (!ops.ok) return { kind: 'error', message: ops.message };
    return { kind: 'update', ref: ref.value, ops: ops.value };
  }
  return parseOpen(t);
}

/** A post is typed or pasted by a person or an agent; anything larger is refused, not parsed. */
export const MAX_POST_CHARS = 64_000;
export const MAX_LINE_CHARS = 2_000;

export function parsePost(text: string, options: ParseOptions = {}): ParsedLine[] {
  const out: ParsedLine[] = [];
  if (text.length > MAX_POST_CHARS) {
    return [
      {
        line: 1,
        raw: text.slice(0, 80),
        kind: 'error',
        message: `This post is ${text.length.toLocaleString('en')} characters; the most is ${MAX_POST_CHARS.toLocaleString('en')}. Post it in parts.`,
      },
    ];
  }
  const lines = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (raw.length > MAX_LINE_CHARS) {
      out.push({
        line: i + 1,
        raw: raw.slice(0, 80),
        kind: 'error',
        message: `This line is ${raw.length.toLocaleString('en')} characters; the most is ${MAX_LINE_CHARS.toLocaleString('en')}. Put the detail in a note on its own line.`,
      });
      continue;
    }
    const body = parseLine(raw, options.defaultListKey);
    if (body) out.push({ line: i + 1, raw, ...body });
  }
  return out;
}

function formatOp(op: Op): string {
  switch (op.op) {
    case 'close':
    case 'fixed':
    case 'wontfix':
      return `${op.op}: ${op.evidence}`;
    case 'dup':
      return `dup ${op.ref.listKey ?? ''}-${op.ref.number}`.replace(' -', ' ');
    case 'withdraw':
    case 'reopen':
      return `${op.op}: ${op.reason}`;
    case 'note':
      return `note: ${op.text}`;
    case 'assign':
      return `@${op.person}`;
    case 'category':
      return `cat ${op.category}`;
    case 'location':
      return `at: ${op.text}`;
    case 'evidence':
      return `ev: ${op.text}`;
  }
}

/** Canonical text for a parsed line: what the CLI echoes back. */
export function formatOperation(p: ParsedLine): string {
  if (p.kind === 'error') return p.message;
  if (p.kind === 'open') {
    const parts: string[] = [];
    if (p.category) parts.push(p.category);
    parts.push(p.title);
    if (p.assignee !== undefined) parts.push(`@${p.assignee}`);
    if (p.location !== undefined) parts.push(`at: ${p.location}`);
    if (p.evidence !== undefined) parts.push(`ev: ${p.evidence}`);
    return parts.join(' ');
  }
  const ref = `${p.ref.listKey ?? ''}${p.ref.listKey ? '-' : ''}${p.ref.number}`;
  return [ref, ...p.ops.map(formatOp)].join(' ');
}
