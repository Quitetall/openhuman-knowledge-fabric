import { describe, expect, it } from 'vitest';
import {
  formatOperation,
  HELP_TEXT,
  MAX_LINE_CHARS,
  MAX_POST_CHARS,
  parsePost,
  type Op,
  type ParsedLine,
  type ParseOptions,
} from './index.js';

const KEY: ParseOptions = { defaultListKey: 'SOMA' };

function one(text: string, options: ParseOptions = KEY): ParsedLine {
  const out = parsePost(text, options);
  expect(out).toHaveLength(1);
  return out[0]!;
}
function ops(text: string, options: ParseOptions = KEY): Op[] {
  const p = one(text, options);
  if (p.kind !== 'update') throw new Error(`expected update, got ${JSON.stringify(p)}`);
  return p.ops;
}
function open(text: string) {
  const p = one(text);
  if (p.kind !== 'open') throw new Error(`expected open, got ${JSON.stringify(p)}`);
  return p;
}
function errorOf(text: string, options: ParseOptions = KEY): string {
  const p = one(text, options);
  if (p.kind !== 'error') throw new Error(`expected error, got ${JSON.stringify(p)}`);
  return p.message;
}

describe('free-text verbs and every alias', () => {
  const cases: [string, Op][] = [
    ['SOMA-3 close: replaced the part', { op: 'close', evidence: 'replaced the part' }],
    ['SOMA-3 closed: replaced the part', { op: 'close', evidence: 'replaced the part' }],
    ['SOMA-3 done: replaced the part', { op: 'close', evidence: 'replaced the part' }],
    ['SOMA-3 fixed: replaced the part', { op: 'fixed', evidence: 'replaced the part' }],
    ['SOMA-3 wontfix: out of scope', { op: 'wontfix', evidence: 'out of scope' }],
    ["SOMA-3 won't fix: out of scope", { op: 'wontfix', evidence: 'out of scope' }],
    ['SOMA-3 wont-fix: out of scope', { op: 'wontfix', evidence: 'out of scope' }],
    [
      'SOMA-3 withdraw: filed twice by mistake',
      { op: 'withdraw', reason: 'filed twice by mistake' },
    ],
    [
      'SOMA-3 withdrawn: filed twice by mistake',
      { op: 'withdraw', reason: 'filed twice by mistake' },
    ],
    ['SOMA-3 reopen: came back', { op: 'reopen', reason: 'came back' }],
    ['SOMA-3 reopened: came back', { op: 'reopen', reason: 'came back' }],
    ['SOMA-3 note: ordered a spare', { op: 'note', text: 'ordered a spare' }],
    ['SOMA-3 ev: photo 12', { op: 'evidence', text: 'photo 12' }],
    ['SOMA-3 evidence: photo 12', { op: 'evidence', text: 'photo 12' }],
    ['SOMA-3 at: bench 4', { op: 'location', text: 'bench 4' }],
    ['SOMA-3 loc: bench 4', { op: 'location', text: 'bench 4' }],
    ['SOMA-3 location: bench 4', { op: 'location', text: 'bench 4' }],
    ['SOMA-3 @jsmith', { op: 'assign', person: 'jsmith' }],
    ['SOMA-3 @me', { op: 'assign', person: 'me' }],
    ['SOMA-3 cat A', { op: 'category', category: 'A' }],
    ['SOMA-3 category: b', { op: 'category', category: 'B' }],
    ['SOMA-3 cat C', { op: 'category', category: 'C' }],
    ['SOMA-3 dup SOMA-2', { op: 'dup', ref: { listKey: 'SOMA', number: 2 } }],
    ['SOMA-3 dup: SOMA-2', { op: 'dup', ref: { listKey: 'SOMA', number: 2 } }],
    ['SOMA-3 duplicate OTHER-9', { op: 'dup', ref: { listKey: 'OTHER', number: 9 } }],
    ['SOMA-3 dupe 2', { op: 'dup', ref: { listKey: 'SOMA', number: 2 } }],
  ];
  it.each(cases)('%s', (text, op) => {
    expect(ops(text)).toEqual([op]);
  });
});

describe('tolerance', () => {
  const cases: [string, Op[]][] = [
    ['SOMA-3 CLOSE: ok', [{ op: 'close', evidence: 'ok' }]],
    ['SOMA-3 Fixed: ok', [{ op: 'fixed', evidence: 'ok' }]],
    ['SOMA-3 close verified on bench', [{ op: 'close', evidence: 'verified on bench' }]],
    ['SOMA-3 fixed replaced the cap', [{ op: 'fixed', evidence: 'replaced the cap' }]],
    ['SOMA-3 note ordered a spare', [{ op: 'note', text: 'ordered a spare' }]],
    ['SOMA-3 done verified', [{ op: 'close', evidence: 'verified' }]],
    ['SOMA-3    close:     lots   of   space   ', [{ op: 'close', evidence: 'lots   of   space' }]],
    ['SOMA-3: close: trailing colon on ref', [{ op: 'close', evidence: 'trailing colon on ref' }]],
    ['- SOMA-3 close: bullet', [{ op: 'close', evidence: 'bullet' }]],
    ['* SOMA-3 close: star bullet', [{ op: 'close', evidence: 'star bullet' }]],
    ['  \t- SOMA-3 @me', [{ op: 'assign', person: 'me' }]],
    ['3 close: bare number', [{ op: 'close', evidence: 'bare number' }]],
    ['SOMA-3 ev:photo', [{ op: 'evidence', text: 'photo' }]],
    ['SOMA-3 @me,', [{ op: 'assign', person: 'me' }]],
  ];
  it.each(cases)('%s', (text, expected) => {
    expect(ops(text)).toEqual(expected);
  });

  it('wait: "close : x" keeps the text after a spaced colon', () => {
    // Documented behaviour: a space before the colon is not a colon, the word "close" then
    // takes ": spaced colon" as its text.
    expect(ops('SOMA-3 close : spaced colon')).toEqual([
      { op: 'close', evidence: ': spaced colon' },
    ]);
  });
});

describe('several verbs on one line', () => {
  const cases: [string, Op[]][] = [
    [
      'SOMA-3 cat A @me note: needs a new part',
      [
        { op: 'category', category: 'A' },
        { op: 'assign', person: 'me' },
        { op: 'note', text: 'needs a new part' },
      ],
    ],
    [
      'SOMA-3 at: bench 4 @jo ev: photo 2',
      [
        { op: 'location', text: 'bench 4' },
        { op: 'assign', person: 'jo' },
        { op: 'evidence', text: 'photo 2' },
      ],
    ],
    [
      'SOMA-3 at: rack 2 cat B note: moved',
      [
        { op: 'location', text: 'rack 2' },
        { op: 'category', category: 'B' },
        { op: 'note', text: 'moved' },
      ],
    ],
    [
      'SOMA-3 dup SOMA-1 note: same fault',
      [
        { op: 'dup', ref: { listKey: 'SOMA', number: 1 } },
        { op: 'note', text: 'same fault' },
      ],
    ],
    [
      'SOMA-3 @me close: done at: bench @x',
      [
        { op: 'assign', person: 'me' },
        { op: 'close', evidence: 'done at: bench @x' },
      ],
    ],
    ['SOMA-3 at: the cat is A problem', [{ op: 'location', text: 'the cat is A problem' }]],
  ];
  it.each(cases)('%s', (text, expected) => {
    expect(ops(text)).toEqual(expected);
  });
});

describe('new items', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['Loose connector', { title: 'Loose connector' }],
    ['A Loose connector', { title: 'Loose connector', category: 'A' }],
    ['B Loose connector', { title: 'Loose connector', category: 'B' }],
    ['C Loose connector', { title: 'Loose connector', category: 'C' }],
    ['A: Loose connector', { title: 'Loose connector', category: 'A' }],
    ['[B] Loose connector', { title: 'Loose connector', category: 'B' }],
    ['Amp gain too low', { title: 'Amp gain too low' }],
    ['Bad solder joint', { title: 'Bad solder joint' }],
    ['a thing in lowercase', { title: 'a thing in lowercase' }],
    ['A thing @me', { title: 'thing', category: 'A', assignee: 'me' }],
    ['Loose connector at: bench 4', { title: 'Loose connector', location: 'bench 4' }],
    ['Loose connector ev: photo 12', { title: 'Loose connector', evidence: 'photo 12' }],
    [
      'A Loose connector @me at: bench 4 ev: photo of it, see also 12',
      {
        title: 'Loose connector',
        category: 'A',
        assignee: 'me',
        location: 'bench 4',
        evidence: 'photo of it, see also 12',
      },
    ],
    [
      'Loose connector at: bench 4 @jo ev: x',
      { title: 'Loose connector', location: 'bench 4', assignee: 'jo', evidence: 'x' },
    ],
    ['- A Loose connector', { title: 'Loose connector', category: 'A' }],
    ['* Loose connector', { title: 'Loose connector' }],
    ['  Loose   connector  ', { title: 'Loose   connector' }],
    ['Loose connector @j.smith.', { title: 'Loose connector', assignee: 'j.smith' }],
    [
      'Loose connector @me ev:photo',
      { title: 'Loose connector', assignee: 'me', evidence: 'photo' },
    ],
    ['Loose connector at:bench', { title: 'Loose connector', location: 'bench' }],
  ];
  it.each(cases)('%s', (text, expected) => {
    const { line: _l, raw: _r, kind, ...fields } = open(text);
    expect(kind).toBe('open');
    expect(fields).toEqual(expected);
  });
});

describe('a name of several words', () => {
  // The live test lost three findings to `@Pauline Besson`: "Besson" was read as stray text.
  const openCases: [string, Record<string, unknown>][] = [
    [
      'A U55 supply reversed @Pauline Besson at: U55',
      { title: 'U55 supply reversed', category: 'A', assignee: 'Pauline Besson', location: 'U55' },
    ],
    [
      'B Fan header @Pauline Besson ev: photo 4',
      { title: 'Fan header', category: 'B', assignee: 'Pauline Besson', evidence: 'photo 4' },
    ],
    [
      'B Fan header @Pauline Besson',
      { title: 'Fan header', category: 'B', assignee: 'Pauline Besson' },
    ],
    ['Fan header @Anne  Marie de Vries.', { title: 'Fan header', assignee: 'Anne Marie de Vries' }],
    [
      'Fan header at: rack 2 @Pauline Besson ev: x',
      { title: 'Fan header', location: 'rack 2', assignee: 'Pauline Besson', evidence: 'x' },
    ],
  ];
  it.each(openCases)('new item: %s', (text, expected) => {
    const { line: _l, raw: _r, kind, ...fields } = open(text);
    expect(kind).toBe('open');
    expect(fields).toEqual(expected);
  });

  const updateCases: [string, Op[]][] = [
    [
      'SOMA-3 @Pauline Besson at: U55',
      [
        { op: 'assign', person: 'Pauline Besson' },
        { op: 'location', text: 'U55' },
      ],
    ],
    [
      'SOMA-3 @Pauline Besson note: please check',
      [
        { op: 'assign', person: 'Pauline Besson' },
        { op: 'note', text: 'please check' },
      ],
    ],
    // A verb ends the name with or without its colon, as an update line reads verbs.
    [
      'SOMA-3 @Pauline Besson close tested on the bench',
      [
        { op: 'assign', person: 'Pauline Besson' },
        { op: 'close', evidence: 'tested on the bench' },
      ],
    ],
    [
      'SOMA-3 @Pauline Besson cat A',
      [
        { op: 'assign', person: 'Pauline Besson' },
        { op: 'category', category: 'A' },
      ],
    ],
    [
      'SOMA-3 @Pauline Besson dup 2',
      [
        { op: 'assign', person: 'Pauline Besson' },
        { op: 'dup', ref: { listKey: 'SOMA', number: 2 } },
      ],
    ],
    ['SOMA-3 @Pauline Besson', [{ op: 'assign', person: 'Pauline Besson' }]],
  ];
  it.each(updateCases)('update: %s', (text, expected) => {
    expect(ops(text)).toEqual(expected);
  });

  it('@me stays one word, so stray text after it is still an error', () => {
    expect(errorOf('Loose @me connector')).toMatch(/^The text "connector" comes after @me/);
    expect(ops('SOMA-3 @me note: x')).toEqual([
      { op: 'assign', person: 'me' },
      { op: 'note', text: 'x' },
    ]);
  });

  it('refuses a name of more than 4 words', () => {
    expect(errorOf('Fan header @Anne Marie de Vries Jansen')).toBe(
      '"@Anne Marie de Vries Jansen" is more than 4 words for a name. Put at:, ev: or a verb after the name.',
    );
    expect(errorOf('SOMA-3 @one two three four five six seven')).toBe(
      '"@one two three four five …" is more than 4 words for a name. Put at:, ev: or a verb after the name.',
    );
    // Four is fine.
    expect(open('Fan header @Anne Marie de Vries').assignee).toBe('Anne Marie de Vries');
  });
});

describe('titles that look like grammar', () => {
  const cases: [string, string, Record<string, unknown>?][] = [
    ['Mail to a@b.com bounces', 'Mail to a@b.com bounces'],
    ['Contact ops@lab.org at: front desk', 'Contact ops@lab.org', { location: 'front desk' }],
    ['Fix: the power rail', 'Fix: the power rail'],
    ['Problem: board 2: power rail', 'Problem: board 2: power rail'],
    ['Rev 2 board has no silkscreen', 'Rev 2 board has no silkscreen'],
    ['Board v2 on rack 12', 'Board v2 on rack 12'],
    ['Check SOMA-3 later', 'Check SOMA-3 later'],
    ['Wi-Fi drops every 12 minutes', 'Wi-Fi drops every 12 minutes'],
    ['3.3V rail sags', '3.3V rail sags'],
    ['Time 10:30 drift', 'Time 10:30 drift'],
    ['A 12 channels dead', '12 channels dead', { category: 'A' }],
    ['dev: build broken', 'dev: build broken'],
    ['Tidy the lab: at the end', 'Tidy the lab: at the end'],
    ['Résumé de la carte électronique défectueuse', 'Résumé de la carte électronique défectueuse'],
    [
      'A Écran fêlé à côté du câble @marie',
      'Écran fêlé à côté du câble',
      { category: 'A', assignee: 'marie' },
    ],
    ['B 日本語のタイトル', '日本語のタイトル', { category: 'B' }],
    ['Close the window', 'Close the window'],
  ];
  it.each(cases)('%s', (text, title, extra) => {
    const p = open(text);
    expect(p.title).toBe(title);
    if (extra) expect(p).toMatchObject(extra);
    if (!extra || !('assignee' in extra)) expect(p.assignee).toBeUndefined();
  });
});

describe('multi-line posts', () => {
  const post = [
    '# triage for Tuesday',
    '',
    'A Loose connector @me at: bench 4',
    '- SOMA-3 close: replaced the part',
    '   ',
    '12 note: waiting on supplier',
    'Rev 2 board has no silkscreen',
    'SOMA-5 dup SOMA-3',
    '#another comment',
  ].join('\n');

  it('keeps one entry per non-blank, non-comment line with line numbers and raw text', () => {
    const out = parsePost(post, KEY);
    expect(out.map((p) => [p.line, p.kind, p.raw])).toEqual([
      [3, 'open', 'A Loose connector @me at: bench 4'],
      [4, 'update', '- SOMA-3 close: replaced the part'],
      [6, 'update', '12 note: waiting on supplier'],
      [7, 'open', 'Rev 2 board has no silkscreen'],
      [8, 'update', 'SOMA-5 dup SOMA-3'],
    ]);
  });

  it('keeps going after a bad line and reports it on its own line', () => {
    const out = parsePost('SOMA-1 close: ok\nSOMA-2\nSOMA-3 note: fine\r\nSOMA-4 frobnicate', KEY);
    expect(out.map((p) => p.kind)).toEqual(['update', 'error', 'update', 'error']);
    expect(out[3]!.line).toBe(4);
  });

  it('handles CRLF and bare CR line endings', () => {
    expect(parsePost('One\r\nTwo\rThree', KEY).map((p) => p.raw)).toEqual(['One', 'Two', 'Three']);
  });
});

describe('KEY-N against plain numbers', () => {
  it('accepts 2 to 10 character keys of uppercase letters and digits', () => {
    for (const key of ['AB', 'SOMA', 'A1', 'ABCDEFGHIJ', 'X9Y9Z9']) {
      const p = one(`${key}-7 note: x`, {});
      expect(p).toMatchObject({ kind: 'update', ref: { listKey: key, number: 7 } });
    }
  });
  it('a bare number means the current list', () => {
    expect(one('12 close: x')).toMatchObject({ ref: { listKey: 'SOMA', number: 12 } });
  });
  it('a key does not need the default list', () => {
    expect(one('OTHER-4 note: x', {})).toMatchObject({ ref: { listKey: 'OTHER', number: 4 } });
  });
  it('a number later in a title is just a title', () => {
    expect(open('Rev 2 board').title).toBe('Rev 2 board');
    expect(open('B 2 boards arrived').category).toBe('B');
  });
});

describe('empty and degenerate input', () => {
  it.each([
    [''],
    ['   '],
    ['\n\n'],
    ['\t \n  \r\n'],
    ['# only a comment'],
    ['- # nothing'],
    ['-  '],
  ])('yields nothing for %j', (text) => {
    expect(parsePost(text, KEY)).toEqual([]);
  });
  it('a lone category letter is an error', () => {
    expect(errorOf('A')).toBe('The new item has a category (A) but no title.');
  });
  it('lines at the length limit parse, and quickly', () => {
    const n = Math.floor((MAX_LINE_CHARS - 40) / 3);
    const long = 'x'.repeat(n);
    const t = Date.now();
    expect(open(`${long} @me at: ${long} ev: ${long}`).title).toHaveLength(n);
    expect(ops(`SOMA-1 close: ${'x'.repeat(MAX_LINE_CHARS - 20)}`)[0]).toMatchObject({
      op: 'close',
    });
    expect(ops(`SOMA-1 at: ${'x'.repeat(MAX_LINE_CHARS - 20)}`)[0]).toMatchObject({
      op: 'location',
    });
    expect(ops(`SOMA-1 note: ${'a '.repeat((MAX_LINE_CHARS - 20) / 2)}`)).toHaveLength(1);
    expect(open(`${'word '.repeat((MAX_LINE_CHARS - 10) / 5)}@me`).assignee).toBe('me');
    expect(Date.now() - t).toBeLessThan(1_000);
  });
});

describe('errors are plain sentences', () => {
  const cases: [string, string][] = [
    [
      'SOMA-3',
      'SOMA-3 has no verb after it. Add one such as close: <evidence>, note: <text> or @person.',
    ],
    [
      'SOMA-3   ',
      'SOMA-3 has no verb after it. Add one such as close: <evidence>, note: <text> or @person.',
    ],
    [
      'SOMA-3 frobnicate',
      '"frobnicate" after SOMA-3 is not a verb I know. Verbs: close, fixed, wontfix, dup, withdraw, reopen, note, cat, at, ev, or @person. (If this was meant as a new item, it cannot start with something that looks like KEY-N or a number.)',
    ],
    ['SOMA-3 dup', 'SOMA-3 dup needs the item it duplicates, for example dup KEY-12.'],
    ['SOMA-3 dup the other one', 'SOMA-3 dup needs an item such as KEY-12, not "the".'],
    [
      'SOMA-3 close',
      'SOMA-3 close: needs evidence after it, for example close: tested on the bench.',
    ],
    [
      'SOMA-3 fixed:',
      'SOMA-3 fixed: needs evidence after it, for example fixed: tested on the bench.',
    ],
    [
      'SOMA-3 wontfix',
      'SOMA-3 wontfix: needs evidence after it, for example wontfix: tested on the bench.',
    ],
    ['SOMA-3 withdraw', 'SOMA-3 withdraw: needs a reason after it.'],
    ['SOMA-3 reopen:', 'SOMA-3 reopen: needs a reason after it.'],
    ['SOMA-3 note:', 'SOMA-3 note: needs some text after it.'],
    ['SOMA-3 ev:', 'SOMA-3 ev: needs some text after it.'],
    ['SOMA-3 at:', 'SOMA-3 at: needs a place after it.'],
    ['SOMA-3 at: @me', 'SOMA-3 at: needs a place after it.'],
    ['SOMA-3 cat', 'SOMA-3 cat needs A, B or C.'],
    ['SOMA-3 cat D', 'SOMA-3 cat needs A, B or C, not "D".'],
    ['SOMA-3 @', '"@" is not a usable @name.'],
    ['SOMA-3 @a @b', 'An assignee is given twice on the line for SOMA-3.'],
    ['SOMA-3 cat A cat B', 'A category is given twice on the line for SOMA-3.'],
    [
      'SOMA-3 dup SOMA-2 close: x',
      'SOMA-3 has two outcomes (dup and close) on one line; send them as separate lines.',
    ],
    [
      'ABCDEFGHIJK-3 close: x',
      'The list key "ABCDEFGHIJK" is too long; keys are 2 to 10 characters (uppercase letters and digits, starting with a letter).',
    ],
    [
      'A-3 close: x',
      '"A" is not a valid list key; keys are 2 to 10 characters (uppercase letters and digits, starting with a letter).',
    ],
    ['SOMA-0 close: x', '"SOMA-0" is not an item number; numbers start at 1.'],
    [
      'SOMA-3 dup ABCDEFGHIJK-2',
      'The list key "ABCDEFGHIJK" is too long; keys are 2 to 10 characters (uppercase letters and digits, starting with a letter).',
    ],
    ['2 boards arrived', '"boards" after SOMA-2 is not a verb I know.'],
    [
      'Loose @me connector',
      'The text "connector" comes after @me but is not at: or ev:. Put @person, at: and ev: at the end of the line.',
    ],
    ['Loose @a @b', 'Two people are named with @; an item has one assignee.'],
    ['Loose at: a at: b', 'at: is given twice; an item has one location.'],
    ['Loose ev:', 'ev: needs the evidence after it.'],
    ['Loose at:', 'at: needs a place after it.'],
    ['A @me', 'The new item has a category (A) but no title.'],
    ['@me', 'The new item has no title.'],
  ];
  it.each(cases)('%s', (text, message) => {
    const got = errorOf(text);
    // A few messages are long; the tests pin the opening sentence, the rest is guidance.
    expect(got.startsWith(message)).toBe(true);
    expect(got.endsWith('.') || got.endsWith(')')).toBe(true);
  });

  it('a bare number with no list says which list is missing', () => {
    expect(errorOf('12 close: done', {})).toBe(
      '"12" is a bare number and there is no current list. Write it with its list key, for example KEY-12.',
    );
    expect(errorOf('SOMA-3 dup 2', {})).toContain('no current list');
  });

  it('every error on one line leaves other lines intact', () => {
    const out = parsePost('12 close: x\nSOMA-1 close: y', {});
    expect(out.map((p) => p.kind)).toEqual(['error', 'update']);
  });
});

describe('formatOperation', () => {
  const canonical = [
    'A Loose connector @me at: bench 4 ev: photo',
    'Rev 2 board has no silkscreen',
    'Écran fêlé @marie',
    'SOMA-3 close: replaced the part',
    'SOMA-3 fixed: swapped',
    'SOMA-3 wontfix: out of scope',
    'SOMA-3 dup SOMA-2',
    'SOMA-3 withdraw: mistake',
    'SOMA-3 reopen: came back',
    'SOMA-3 cat A @me at: bench note: needs a part',
    'SOMA-3 ev: photo',
    'B Fan header @Pauline Besson at: U55 ev: photo',
    'SOMA-3 @Pauline Besson cat A note: check it',
  ];
  it.each(canonical)('round-trips %s', (text) => {
    const p = one(text);
    expect(formatOperation(p)).toBe(text);
    const again = one(formatOperation(p));
    const strip = ({ line: _l, raw: _r, ...rest }: ParsedLine) => rest;
    expect(strip(again)).toEqual(strip(p));
  });
  it('normalises aliases, bullets and bare numbers', () => {
    expect(formatOperation(one('- 3 DONE verified'))).toBe('SOMA-3 close: verified');
    expect(formatOperation(one("SOMA-3 won't fix: no"))).toBe('SOMA-3 wontfix: no');
    expect(formatOperation(one('SOMA-3 category b'))).toBe('SOMA-3 cat B');
    expect(formatOperation(one('SOMA-3 duplicate 2'))).toBe('SOMA-3 dup SOMA-2');
  });
  it('prints an error as its message', () => {
    expect(formatOperation(one('SOMA-3'))).toContain('has no verb');
  });
});

describe('HELP_TEXT', () => {
  it('is a 10 to 15 line cheat sheet that mentions every verb', () => {
    const lines = HELP_TEXT.split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(10);
    expect(lines.length).toBeLessThanOrEqual(15);
    for (const word of [
      'close:',
      'fixed:',
      'wontfix:',
      'dup',
      'withdraw:',
      'reopen:',
      'note:',
      'cat',
      'at:',
      'ev:',
      '@',
    ]) {
      expect(HELP_TEXT).toContain(word);
    }
  });
  it('says a name may be several words, with an example that parses', () => {
    const line = HELP_TEXT.split('\n').find((l) => l.includes('@Pauline Besson'));
    expect(line).toBeDefined();
    const example = /\(([^)]*@Pauline Besson[^)]*)\)/.exec(line!)![1]!;
    expect(one(`SOMA-3 ${example}`)).toMatchObject({
      kind: 'update',
      ops: [{ op: 'assign', person: 'Pauline Besson' }, { op: 'location' }],
    });
  });
  it('its own example parses', () => {
    const example = HELP_TEXT.split('\n')
      .find((l) => l.includes('Loose connector'))!
      .trim();
    expect(open(example)).toMatchObject({ category: 'A', assignee: 'me', location: 'bench 4' });
  });
});

describe('input size and pathological input', () => {
  it('refuses a post over the size limit without parsing it', () => {
    const lines = parsePost('B x\n'.repeat(MAX_POST_CHARS / 4 + 1));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: 'error' });
  });

  it('refuses one over-long line and still parses the rest', () => {
    const lines = parsePost(`B ${'x'.repeat(MAX_LINE_CHARS)}\nB short title`);
    expect(lines[0]).toMatchObject({ kind: 'error', line: 1 });
    expect(lines[1]).toMatchObject({ kind: 'open', title: 'short title', line: 2 });
  });

  it('stays linear on long runs of punctuation and repeated "won\'t fix" words', () => {
    const punct = `B t @a${'.'.repeat(MAX_LINE_CHARS - 10)}x`;
    const wont = `SOMA-1 ${"won't fix ".repeat(Math.floor((MAX_LINE_CHARS - 10) / 10))}`;
    const post = Array.from({ length: 30 }, (_, i) => (i % 2 ? punct : wont)).join('\n');
    const started = performance.now();
    parsePost(post, KEY);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
