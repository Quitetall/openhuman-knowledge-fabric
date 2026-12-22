import { describe, expect, it } from 'vitest';
import {
  formatItemDetail,
  formatItemFull,
  formatItemLine,
  formatListLine,
  formatListStatus,
  formatPostResults,
  stateWord,
  truncate,
  utcFull,
  utcStamp,
  type WorkItemDetail,
  type WorkItemFullRow,
  type WorkItemRow,
} from './index.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

const row = (over: Partial<WorkItemRow> = {}): WorkItemRow => ({
  ref: 'SOMA-3',
  number: 3,
  title: 'U55 OPA376 supply reversed',
  category: 'A',
  state: 'open',
  resolution: null,
  location: 'U55.2, U55.5',
  assignee: { id: '0193f1a2-0000-7000-8000-000000000001', name: 'Pauline Besson' },
  filedBy: { id: '0193f1a2-0000-7000-8000-000000000002', name: 'Sophie Pélissier' },
  changedAt: '2026-12-22T13:58:00.000Z',
  lastChange: 'Sophie Pélissier noted: Rev B unchanged',
  ...over,
});

describe('one line per item', () => {
  it('is ref, category, state, title, assignee and the last change, with no uuid', () => {
    const line = formatItemLine(row());
    expect(line).toBe(
      'SOMA-3  A  open  U55 OPA376 supply reversed  @Pauline Besson  · Sophie Pélissier noted: Rev B unchanged',
    );
    expect(line).not.toMatch(UUID);
  });

  it('says how a closed item was closed, and leaves out a missing assignee', () => {
    expect(formatItemLine(row({ state: 'closed', resolution: 'duplicate', assignee: null }))).toBe(
      'SOMA-3  A  dup  U55 OPA376 supply reversed  · Sophie Pélissier noted: Rev B unchanged',
    );
    expect(stateWord('closed', 'wont_fix')).toBe('wontfix');
    expect(stateWord('closed', 'fixed')).toBe('fixed');
    expect(stateWord('closed', 'withdrawn')).toBe('withdrawn');
  });

  it('cuts a long title, so a row stays one short line', () => {
    const line = formatItemLine(row({ title: 'x'.repeat(200), lastChange: '' }));
    expect(line).toBe(`SOMA-3  A  open  ${'x'.repeat(71)}…  @Pauline Besson`);
  });
});

describe('every item, everything a reader needs, compactly', () => {
  const full = (over: Partial<WorkItemFullRow> = {}): WorkItemFullRow => ({
    ...row(),
    evidence: 'DATASHEET: OPA376 p3 pin 5 = V+',
    closingEvidence: null,
    closingReason: null,
    duplicateOf: null,
    closedBy: null,
    latest: {
      at: '2026-12-22T13:58:00.000Z',
      actor: { id: '0193f1a2-0000-7000-8000-000000000002', name: 'Sophie Pélissier' },
      text: 'noted: Rev B unchanged; changelog item 5 is false',
    },
    ...over,
  });
  const closedBy = { id: '0193f1a2-0000-7000-8000-000000000003', name: 'Sébastien Bonnefoy' };

  it('is the row line, then at:, ev: and latest:, indented, with no uuid', () => {
    const text = formatItemFull(full());
    expect(text.split('\n')).toEqual([
      'SOMA-3  A  open  U55 OPA376 supply reversed  @Pauline Besson',
      '  at: U55.2, U55.5',
      '  ev: DATASHEET: OPA376 p3 pin 5 = V+',
      '  latest: Sophie Pélissier: noted: Rev B unchanged; changelog item 5 is false',
    ]);
    expect(text).not.toMatch(UUID);
  });

  it('leaves out what is not there, and never cuts the title', () => {
    expect(
      formatItemFull(
        full({
          title: 'x'.repeat(200),
          assignee: null,
          location: null,
          evidence: null,
          latest: null,
        }),
      ),
    ).toBe(`SOMA-3  A  open  ${'x'.repeat(200)}`);
  });

  it('says how a closed item was closed, by whom and on what', () => {
    const closed = { state: 'closed' as const, latest: null, location: null, evidence: null };
    expect(
      formatItemFull(
        full({
          ...closed,
          resolution: 'fixed',
          closedBy,
          closingEvidence: 'Rev B U55.5 on +5V_ISO',
        }),
      ),
    ).toBe(
      'SOMA-3  A  fixed  U55 OPA376 supply reversed  @Pauline Besson\n' +
        '  closed: fixed by Sébastien Bonnefoy: Rev B U55.5 on +5V_ISO',
    );
    expect(
      formatItemFull(
        full({ ...closed, resolution: 'wont_fix', closedBy, closingEvidence: 'cosmetic' }),
      ),
    ).toContain("\n  closed: won't fix by Sébastien Bonnefoy: cosmetic");
    expect(
      formatItemFull(full({ ...closed, resolution: 'duplicate', closedBy, duplicateOf: 'SOMA-2' })),
    ).toContain('\n  closed: duplicate of SOMA-2 by Sébastien Bonnefoy');
    expect(
      formatItemFull(
        full({ ...closed, resolution: 'withdrawn', closedBy: null, closingReason: 'not a defect' }),
      ),
    ).toContain('\n  closed: withdrawn by Someone: not a defect');
    // A note after the close is the latest, under the closed line.
    expect(
      formatItemFull(
        full({
          ...closed,
          resolution: 'fixed',
          closedBy,
          closingEvidence: 'ok',
          latest: full().latest,
        }),
      ).split('\n'),
    ).toEqual([
      'SOMA-3  A  fixed  U55 OPA376 supply reversed  @Pauline Besson',
      '  closed: fixed by Sébastien Bonnefoy: ok',
      '  latest: Sophie Pélissier: noted: Rev B unchanged; changelog item 5 is false',
    ]);
  });

  it('keeps each field on its one line', () => {
    expect(
      formatItemFull(full({ evidence: 'line one\n  line two', latest: null })).split('\n'),
    ).toEqual([
      'SOMA-3  A  open  U55 OPA376 supply reversed  @Pauline Besson',
      '  at: U55.2, U55.5',
      '  ev: line one line two',
    ]);
  });
});

describe('truncate', () => {
  it('keeps text that fits, and cuts to exactly the limit with an ellipsis', () => {
    expect(truncate('short', 10)).toBe('short');
    const cut = truncate('abcdefghijklmnop', 10);
    expect(cut).toBe('abcdefghi…');
    expect([...cut]).toHaveLength(10);
    // Code points, not UTF-16 units: an accented or astral character counts once.
    expect([...truncate('é'.repeat(20), 5)]).toHaveLength(5);
  });
});

describe('times', () => {
  it('prints UTC, whatever the reader’s zone', () => {
    expect(utcStamp('2026-12-22T13:58:41.123456Z')).toBe('22 Dec 13:58');
    expect(utcFull('2026-12-22T14:05:00Z')).toBe('22 Dec 2026, 14:05 UTC');
    expect(utcStamp('2026-01-02T00:05:00+01:00')).toBe('1 Jan 23:05');
  });
});

describe('a list line', () => {
  it('names the key, title and counts, and a non-public classification', () => {
    const list = {
      key: 'SOMA',
      title: 'Soma Rev B punch list',
      classification: 'public',
      open: 12,
      closed: 9,
      independentClose: ['A' as const],
      changedAt: '2026-12-22T14:05:00.000Z',
    };
    expect(formatListLine(list)).toBe('SOMA  Soma Rev B punch list  · 12 open, 9 closed');
    expect(formatListLine({ ...list, classification: 'internal' }, true)).toBe(
      'SOMA  Soma Rev B punch list  · 12 open, 9 closed · internal · current',
    );
  });
});

describe('posted lines', () => {
  it('answers each line in order, and gives a failure its source line back', () => {
    const text = 'A New finding @me\nSOMA-4 close:\n\nSOMA-5 note: checked';
    const out = formatPostResults(text, {
      results: [
        {
          line: 1,
          ok: true,
          ref: 'SOMA-13',
          summary: 'Opened SOMA-13 · A · New finding',
          warnings: [],
        },
        { line: 2, ok: false, error: 'SOMA-4 close: needs evidence after it.' },
        { line: 4, ok: true, ref: 'SOMA-5', summary: 'Noted SOMA-5', warnings: [] },
      ],
      opened: 1,
      updated: 1,
      closed: 0,
      reopened: 0,
      failed: 1,
      listStatus: 'SOMA: 12 open (A 4 · B 6 · C 2) · 3 closed',
    });
    expect(out.split('\n')).toEqual([
      'ok    Opened SOMA-13 · A · New finding',
      'FAIL  line 2 "SOMA-4 close:" — SOMA-4 close: needs evidence after it.',
      'ok    Noted SOMA-5',
      // The list after the post, so nobody reads the list again to see where it stands.
      'SOMA: 12 open (A 4 · B 6 · C 2) · 3 closed',
    ]);
  });

  it('says what a line did not do on its own ok line', () => {
    const out = formatPostResults('A Bad owner @E1\nSOMA-4 @E1 @x note: y', {
      results: [
        {
          line: 1,
          ok: true,
          ref: 'SOMA-7',
          summary: 'Opened SOMA-7 · A · Bad owner',
          warnings: ['not assigned: nobody called @E1'],
        },
        {
          line: 2,
          ok: true,
          ref: 'SOMA-4',
          summary: 'Noted SOMA-4',
          warnings: ['not assigned: nobody called @E1', 'second warning'],
        },
      ],
      opened: 1,
      updated: 1,
      closed: 0,
      reopened: 0,
      failed: 0,
      listStatus: 'SOMA: 2 open (A 1 · B 1) · 0 closed',
    });
    expect(out.split('\n')).toEqual([
      'ok    Opened SOMA-7 · A · Bad owner  (not assigned: nobody called @E1)',
      'ok    Noted SOMA-4  (not assigned: nobody called @E1; second warning)',
      'SOMA: 2 open (A 1 · B 1) · 0 closed',
    ]);
  });
});

describe('the list in one line', () => {
  it('counts open items by category, leaving out a category with none, and closed items', () => {
    expect(formatListStatus({ key: 'SOMA', open: { A: 4, B: 6, C: 2 }, closed: 3 })).toBe(
      'SOMA: 12 open (A 4 · B 6 · C 2) · 3 closed',
    );
    expect(formatListStatus({ key: 'SOMA', open: { A: 0, B: 1, C: 0 }, closed: 0 })).toBe(
      'SOMA: 1 open (B 1) · 0 closed',
    );
    expect(formatListStatus({ key: 'SOMA', open: { A: 0, B: 0, C: 0 }, closed: 9 })).toBe(
      'SOMA: 0 open · 9 closed',
    );
  });
});

describe('an item page', () => {
  const detail: WorkItemDetail = {
    ref: 'SOMA-2',
    list: { key: 'SOMA', title: 'Soma Rev B punch list' },
    number: 2,
    title: 'GDTs in series with electrodes',
    body: null,
    category: 'B',
    state: 'closed',
    resolution: 'duplicate',
    location: null,
    evidence: null,
    closingEvidence: null,
    closingReason: null,
    duplicateOf: 'SOMA-1',
    assignee: null,
    filedBy: { id: '0193f1a2-0000-7000-8000-000000000002', name: 'Sophie Pélissier' },
    closedBy: null,
    closedAt: '2026-12-22T14:00:00.000Z',
    createdAt: '2026-12-22T13:40:00.000Z',
    changedAt: '2026-12-22T14:00:00.000Z',
    history: [
      {
        at: '2026-12-22T13:40:00.000Z',
        actor: null,
        act: 'open_work_item',
        sentence: 'Sophie Pélissier opened it',
      },
      {
        at: '2026-12-22T14:00:00.000Z',
        actor: null,
        act: 'close_work_item',
        sentence: 'Someone closed it as a duplicate of SOMA-1',
      },
    ],
    canClose: false,
    closeBlockedReason: 'SOMA-2 is closed (duplicate); reopen it first.',
  };

  it('prints the fields that are set, then the history oldest first', () => {
    expect(formatItemDetail(detail).split('\n')).toEqual([
      'SOMA-2  B  dup  GDTs in series with electrodes',
      'list      SOMA — Soma Rev B punch list',
      'filed     Sophie Pélissier, 22 Dec 13:40',
      'closed    duplicate of SOMA-1, by Someone, 22 Dec 14:00',
      'history',
      '  22 Dec 13:40  Sophie Pélissier opened it',
      '  22 Dec 14:00  Someone closed it as a duplicate of SOMA-1',
    ]);
  });

  it('says why an open item cannot be closed by this reader', () => {
    const text = formatItemDetail({
      ...detail,
      state: 'open',
      resolution: null,
      canClose: false,
      closeBlockedReason:
        'Category A needs someone other than Sophie Pélissier to close it as fixed.',
    });
    expect(text).toContain(
      'close     blocked: Category A needs someone other than Sophie Pélissier to close it as fixed.',
    );
  });
});
