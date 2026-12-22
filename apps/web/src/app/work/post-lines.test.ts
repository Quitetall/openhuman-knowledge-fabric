import { describe, expect, it } from 'vitest';
import { parsePost } from '@kf/work-post';
import type { WorkPostOutcome } from '../../lib/api/work';
import {
  assignLine,
  closeLine,
  duplicateRef,
  noteLine,
  postedLines,
  postSummary,
  reopenLine,
  type Built,
  type CloseFields,
} from './post-lines';

/**
 * The item page's forms are lines of the post grammar, so the server applies its rules to them
 * unchanged. These pin the exact line each form writes, and read each one back through the
 * grammar's own parser (`@kf/work-post`) to show the API will read it as meant: one line, the
 * right item, the right verb, the text intact.
 */

const empty: CloseFields = { resolution: 'fixed', evidence: '', duplicateOf: '', reason: '' };

function line(built: Built): string {
  if (!built.ok) throw new Error(`expected a line, was refused: ${built.message}`);
  return built.line;
}

/** The one operation the parser reads from `text`, inside list SOMA. */
function parsed(text: string) {
  const lines = parsePost(text, { defaultListKey: 'SOMA' });
  expect(lines).toHaveLength(1);
  return lines[0]!;
}

describe('Close writes one line per resolution', () => {
  it('fixed → `SOMA-3 fixed: <evidence>`', () => {
    const text = line(
      closeLine('SOMA-3', 'SOMA', { ...empty, evidence: 'Rev B U55.5 on +5V_ISO, measured' }),
    );
    expect(text).toBe('SOMA-3 fixed: Rev B U55.5 on +5V_ISO, measured');
    expect(parsed(text)).toMatchObject({
      kind: 'update',
      ref: { listKey: 'SOMA', number: 3 },
      ops: [{ op: 'fixed', evidence: 'Rev B U55.5 on +5V_ISO, measured' }],
    });
  });

  it('won’t fix → `SOMA-3 wontfix: <evidence>`', () => {
    const text = line(
      closeLine('SOMA-3', 'SOMA', {
        ...empty,
        resolution: 'wont_fix',
        evidence: 'DATASHEET: within spec on p4',
      }),
    );
    expect(text).toBe('SOMA-3 wontfix: DATASHEET: within spec on p4');
    expect(parsed(text)).toMatchObject({
      kind: 'update',
      ops: [{ op: 'wontfix', evidence: 'DATASHEET: within spec on p4' }],
    });
  });

  it('duplicate → `SOMA-5 dup SOMA-2`, from a reference or a bare number', () => {
    for (const written of ['SOMA-2', 'soma-2', '2', '#2', ' 2 ']) {
      const text = line(
        closeLine('SOMA-5', 'SOMA', { ...empty, resolution: 'duplicate', duplicateOf: written }),
      );
      expect(text, written).toBe('SOMA-5 dup SOMA-2');
    }
    expect(parsed('SOMA-5 dup SOMA-2')).toMatchObject({
      kind: 'update',
      ref: { listKey: 'SOMA', number: 5 },
      ops: [{ op: 'dup', ref: { listKey: 'SOMA', number: 2 } }],
    });
  });

  it('withdrawn → `SOMA-9 withdraw: <reason>`', () => {
    const text = line(
      closeLine('SOMA-9', 'SOMA', {
        ...empty,
        resolution: 'withdrawn',
        reason: 'Filed against the wrong board revision',
      }),
    );
    expect(text).toBe('SOMA-9 withdraw: Filed against the wrong board revision');
    expect(parsed(text)).toMatchObject({
      kind: 'update',
      ops: [{ op: 'withdraw', reason: 'Filed against the wrong board revision' }],
    });
  });

  it('reads only the field its resolution needs', () => {
    const fields = {
      evidence: 'measured on the bench',
      duplicateOf: 'SOMA-2',
      reason: 'not a defect after all',
    };
    expect(line(closeLine('SOMA-3', 'SOMA', { ...fields, resolution: 'fixed' }))).toBe(
      'SOMA-3 fixed: measured on the bench',
    );
    expect(line(closeLine('SOMA-3', 'SOMA', { ...fields, resolution: 'duplicate' }))).toBe(
      'SOMA-3 dup SOMA-2',
    );
    expect(line(closeLine('SOMA-3', 'SOMA', { ...fields, resolution: 'withdrawn' }))).toBe(
      'SOMA-3 withdraw: not a defect after all',
    );
  });

  it('refuses the field its resolution needs when it is empty, saying which', () => {
    expect(closeLine('SOMA-3', 'SOMA', empty)).toEqual({
      ok: false,
      message: 'Write the evidence: what someone else can check to see it is done.',
    });
    expect(closeLine('SOMA-3', 'SOMA', { ...empty, resolution: 'wont_fix' }).ok).toBe(false);
    expect(closeLine('SOMA-3', 'SOMA', { ...empty, resolution: 'duplicate' })).toEqual({
      ok: false,
      message: 'Name the item SOMA-3 duplicates, such as SOMA-2.',
    });
    expect(closeLine('SOMA-3', 'SOMA', { ...empty, resolution: 'withdrawn' })).toEqual({
      ok: false,
      message: 'Write why it is withdrawn.',
    });
    expect(
      closeLine('SOMA-3', 'SOMA', { ...empty, resolution: 'duplicate', duplicateOf: 'the other' }),
    ).toEqual({
      ok: false,
      message: '“the other” is not an item. Name one such as SOMA-2, or just 2.',
    });
  });

  it('keeps a field to one line, so it can never post a second operation', () => {
    const text = line(
      closeLine('SOMA-3', 'SOMA', { ...empty, evidence: 'checked\nSOMA-4 close: sneaky' }),
    );
    expect(text).toBe('SOMA-3 fixed: checked SOMA-4 close: sneaky');
    expect(parsePost(text, { defaultListKey: 'SOMA' })).toHaveLength(1);
  });
});

describe('Reopen, Note and Assign', () => {
  it('reopen → `SOMA-3 reopen: <reason>`', () => {
    const text = line(reopenLine('SOMA-3', '  Rev C regressed it  '));
    expect(text).toBe('SOMA-3 reopen: Rev C regressed it');
    expect(parsed(text)).toMatchObject({ ops: [{ op: 'reopen', reason: 'Rev C regressed it' }] });
    expect(reopenLine('SOMA-3', ' ').ok).toBe(false);
  });

  it('note → `SOMA-3 note: <text>`', () => {
    const text = line(noteLine('SOMA-3', 'Rev B unchanged;\nchangelog item 5 is false'));
    expect(text).toBe('SOMA-3 note: Rev B unchanged; changelog item 5 is false');
    expect(parsed(text)).toMatchObject({
      ops: [{ op: 'note', text: 'Rev B unchanged; changelog item 5 is false' }],
    });
    expect(noteLine('SOMA-3', '').ok).toBe(false);
  });

  it('assign → `SOMA-3 @me`, `SOMA-3 @<username>`, or a full name joined with dots', () => {
    expect(line(assignLine('SOMA-3', 'me'))).toBe('SOMA-3 @me');
    expect(line(assignLine('SOMA-3', '@pbesson'))).toBe('SOMA-3 @pbesson');
    expect(line(assignLine('SOMA-3', ' Pauline  Besson '))).toBe('SOMA-3 @Pauline.Besson');
    expect(parsed('SOMA-3 @Pauline.Besson')).toMatchObject({
      ops: [{ op: 'assign', person: 'Pauline.Besson' }],
    });
    expect(parsed(line(assignLine('SOMA-3', 'Marie-Hélène de la Tour')))).toMatchObject({
      ops: [{ op: 'assign', person: 'Marie-Hélène.de.la.Tour' }],
    });
  });

  it('refuses what the grammar would read otherwise, rather than posting it to be refused', () => {
    expect(assignLine('SOMA-3', 'pauline@example.com')).toEqual({
      ok: false,
      message: 'Write their name or username, such as Pauline Besson or pbesson.',
    });
    expect(assignLine('SOMA-3', 'Pauline B.').ok).toBe(false);
    expect(assignLine('SOMA-3', '').ok).toBe(false);
  });

  it('reads a duplicate’s target in the list’s own terms', () => {
    expect(duplicateRef('12', 'SOMA')).toBe('SOMA-12');
    expect(duplicateRef('ops-7', 'SOMA')).toBe('OPS-7');
    expect(duplicateRef('SOMA-0', 'SOMA')).toBeUndefined();
    expect(duplicateRef('twelve', 'SOMA')).toBeUndefined();
  });
});

function outcome(results: WorkPostOutcome['results'], counts: Partial<WorkPostOutcome> = {}) {
  return {
    results,
    opened: 0,
    updated: 0,
    closed: 0,
    reopened: 0,
    failed: results.filter((r) => !r.ok).length,
    ...counts,
  };
}

describe('the quick-add box after a post', () => {
  const text = [
    'A U55 OPA376 supply reversed @me at: U55.2',
    '',
    '# a comment the parser skips',
    'SOMA-4 close',
    'SOMA-2 note: checked again',
  ].join('\n');
  const answered = outcome(
    [
      {
        line: 1,
        ok: true,
        ref: 'SOMA-13',
        summary: 'Opened SOMA-13 · A · U55 OPA376 supply reversed',
        error: null,
      },
      {
        line: 4,
        ok: false,
        ref: null,
        summary: null,
        error: 'Closing SOMA-4 as fixed needs evidence someone else can re-check.',
      },
      { line: 5, ok: true, ref: 'SOMA-2', summary: 'Noted SOMA-2', error: null },
    ],
    { opened: 1, updated: 1 },
  );

  it('gives one result per line the API answered, beside what the person wrote', () => {
    const { lines } = postedLines(text, answered);
    expect(lines).toEqual([
      {
        line: 1,
        ok: true,
        input: 'A U55 OPA376 supply reversed @me at: U55.2',
        text: 'Opened SOMA-13 · A · U55 OPA376 supply reversed',
        ref: 'SOMA-13',
      },
      {
        line: 4,
        ok: false,
        input: 'SOMA-4 close',
        text: 'Closing SOMA-4 as fixed needs evidence someone else can re-check.',
        ref: null,
      },
      {
        line: 5,
        ok: true,
        input: 'SOMA-2 note: checked again',
        text: 'Noted SOMA-2',
        ref: 'SOMA-2',
      },
    ]);
  });

  it('keeps the refused lines in the box and clears the ones done, blanks and comments', () => {
    expect(postedLines(text, answered).remaining).toBe('SOMA-4 close');
  });

  it('keeps a line the API did not mention, so nothing typed is lost', () => {
    const silent = outcome([
      { line: 1, ok: true, ref: 'SOMA-13', summary: 'Opened SOMA-13', error: null },
    ]);
    expect(postedLines('first\nsecond', silent).remaining).toBe('second');
  });

  it('reads Windows and old Mac line ends as lines', () => {
    const crlf = outcome([
      { line: 1, ok: false, ref: null, summary: null, error: 'No.' },
      { line: 2, ok: true, ref: 'SOMA-1', summary: 'Opened SOMA-1', error: null },
      { line: 3, ok: false, ref: null, summary: null, error: 'No.' },
    ]);
    expect(postedLines('a\r\nb\rc', crlf).remaining).toBe('a\nc');
  });

  it('sums the post up in words, leaving out what did not happen', () => {
    expect(postSummary(answered)).toBe('Opened 1 · Updated 1 · 1 line not applied');
    expect(postSummary(outcome([], { closed: 2 }))).toBe('Closed 2');
    expect(postSummary(outcome([], { failed: 3 }))).toBe('3 lines not applied');
    expect(postSummary(outcome([]))).toBeNull();
  });
});
