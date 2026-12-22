import { describe, expect, it } from 'vitest';
import {
  parseWorkItem,
  parseWorkItems,
  parseWorkLists,
  parseWorkPostOutcome,
  workItemsPath,
} from './work';
import { listsToCheck, MAX_LISTS, waitingFrom } from './work-waiting';

/**
 * The work-items contract as the web reads it: each parser takes the contract's own example body
 * and refuses a body that breaks it (a refused body becomes the error page's "couldn't be loaded",
 * never a page built on a guess). Needs you's two sections are computed from these reads; the
 * rules for which item lands where are pinned here.
 */

const pauline = { id: '01900000-0000-7000-8000-0000000000a1', name: 'Pauline Besson' };
const sophie = { id: '01900000-0000-7000-8000-0000000000a2', name: 'Sophie Pélissier' };

const LISTS = {
  lists: [
    {
      key: 'SOMA',
      title: 'Soma Rev B punch list',
      classification: 'public',
      open: 12,
      closed: 9,
      independentClose: ['A'],
      changedAt: '2026-12-22T14:05:00.000Z',
    },
  ],
};

const ROW = {
  ref: 'SOMA-3',
  number: 3,
  title: 'U55 OPA376 supply reversed',
  category: 'A',
  state: 'open',
  resolution: null,
  location: 'U55.2, U55.5',
  assignee: pauline,
  filedBy: sophie,
  changedAt: '2026-12-22T13:58:00.000Z',
  lastChange: 'Sophie Pélissier noted: Rev B unchanged …',
};

const ITEMS = {
  list: { key: 'SOMA', title: 'Soma Rev B punch list' },
  cursor: '2026-12-22T13:58:00.000Z',
  items: [ROW],
};

const ITEM = {
  ref: 'SOMA-1',
  list: { key: 'SOMA', title: 'Soma Rev B punch list' },
  number: 1,
  title: 'DRDY outputs tied together',
  body: null,
  category: 'A',
  state: 'closed',
  resolution: 'fixed',
  location: 'U35, U36',
  evidence: 'MEASURED: DRDY shorted on Rev A',
  closingEvidence: 'Rev B U35/U36/U45 pad 47 open',
  closingReason: null,
  duplicateOf: null,
  assignee: null,
  filedBy: sophie,
  closedBy: { id: '01900000-0000-7000-8000-0000000000a3', name: 'Sébastien Bonnefoy' },
  closedAt: '2026-12-22T12:00:00.000Z',
  createdAt: '2026-12-21T09:00:00.000Z',
  changedAt: '2026-12-22T12:00:00.000Z',
  history: [
    {
      at: '2026-12-21T09:00:00.000Z',
      actor: sophie,
      act: 'open_work_item',
      sentence: 'Sophie Pélissier opened it',
    },
    {
      at: '2026-12-22T12:00:00.000Z',
      actor: null,
      act: 'close_work_item',
      sentence: 'Someone closed it as fixed: Rev B U35/U36/U45 pad 47 open',
    },
  ],
  canClose: false,
  closeBlockedReason: null,
};

const POSTED = {
  results: [
    {
      line: 1,
      ok: true,
      ref: 'SOMA-13',
      summary: 'Opened SOMA-13 · A · U55 OPA376 supply reversed',
    },
    {
      line: 2,
      ok: false,
      error: 'Closing SOMA-4 as fixed needs evidence someone else can re-check.',
    },
  ],
  opened: 1,
  updated: 0,
  closed: 0,
  reopened: 0,
  failed: 1,
};

describe('the work-items contract', () => {
  it('reads the contract’s example bodies', () => {
    expect(parseWorkLists(LISTS)).toEqual(LISTS.lists);
    expect(parseWorkItems(ITEMS)).toEqual(ITEMS);
    expect(parseWorkItem(ITEM)).toEqual(ITEM);
    expect(parseWorkPostOutcome(POSTED).results).toEqual([
      { ...POSTED.results[0], error: null },
      { ...POSTED.results[1], ref: null, summary: null },
    ]);
  });

  it('refuses a body that breaks the contract', () => {
    expect(() => parseWorkLists({ lists: [{ ...LISTS.lists[0], open: -1 }] })).toThrow();
    expect(() => parseWorkItems({ ...ITEMS, items: [{ ...ROW, category: 'D' }] })).toThrow();
    expect(() => parseWorkItems({ ...ITEMS, items: [{ ...ROW, state: 'done' }] })).toThrow();
    expect(() => parseWorkItems({ ...ITEMS, items: [{ ...ROW, assignee: 'Pauline' }] })).toThrow();
    expect(() => parseWorkItem({ ...ITEM, resolution: 'wontfix' })).toThrow();
    expect(() => parseWorkItem({ ...ITEM, canClose: 'no' })).toThrow();
    expect(() => parseWorkPostOutcome({ results: [{ line: 0, ok: true }] })).toThrow();
  });

  it('asks for items in the contract’s query parameters, leaving out the default', () => {
    expect(workItemsPath('SOMA')).toBe('/work-lists/SOMA/items');
    expect(workItemsPath('SOMA', { state: 'all' })).toBe('/work-lists/SOMA/items');
    expect(workItemsPath('SOMA', { state: 'open', category: 'A', assignee: 'me' })).toBe(
      '/work-lists/SOMA/items?state=open&category=A&assignee=me',
    );
  });
});

describe('Needs you: assigned, and waiting for an independent close', () => {
  const READER = pauline.id;
  const summary = parseWorkLists(LISTS)[0]!;
  const row = (over: Readonly<Record<string, unknown>>) => ({ ...ROW, ...over });

  it('puts what is assigned to the reader under Assigned, across lists', () => {
    const page = parseWorkItems({
      ...ITEMS,
      items: [row({ ref: 'SOMA-3' }), row({ ref: 'SOMA-4', assignee: sophie, category: 'B' })],
    });
    const waiting = waitingFrom([{ summary, page }], READER);
    expect(waiting.assigned.map((w) => w.item.ref)).toEqual(['SOMA-3']);
    expect(waiting.assigned[0]!.list).toEqual({ key: 'SOMA', title: 'Soma Rev B punch list' });
  });

  it('waits for an independent close only in the list’s categories, filed by someone else', () => {
    const page = parseWorkItems({
      ...ITEMS,
      items: [
        row({ ref: 'SOMA-5', assignee: null, category: 'A', filedBy: sophie }),
        row({ ref: 'SOMA-6', assignee: null, category: 'A', filedBy: pauline }),
        row({ ref: 'SOMA-7', assignee: null, category: 'B', filedBy: sophie }),
        row({ ref: 'SOMA-8', assignee: null, category: 'A', filedBy: null }),
        row({ ref: 'SOMA-9', assignee: null, category: 'A', state: 'closed', resolution: 'fixed' }),
      ],
    });
    const waiting = waitingFrom([{ summary, page }], READER);
    expect(waiting.independent.map((w) => w.item.ref)).toEqual(['SOMA-5', 'SOMA-8']);
    expect(waiting.assigned).toEqual([]);
  });

  it('shows an item once: assigned to the reader wins over waiting', () => {
    const page = parseWorkItems({ ...ITEMS, items: [row({ ref: 'SOMA-3', filedBy: sophie })] });
    const waiting = waitingFrom([{ summary, page }], READER.toUpperCase());
    expect(waiting.assigned.map((w) => w.item.ref)).toEqual(['SOMA-3']);
    expect(waiting.independent).toEqual([]);
  });

  it('asks about lists with open items only, newest first, and counts those past the cap', () => {
    const many = Array.from({ length: MAX_LISTS + 3 }, (_, index) => ({
      ...summary,
      key: `L${String(index).padStart(2, '0')}`,
      open: index === 0 ? 0 : 1,
      changedAt: `2026-12-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
    }));
    const { check, unchecked } = listsToCheck(many);
    expect(check).toHaveLength(MAX_LISTS);
    expect(check[0]!.key).toBe(`L${String(MAX_LISTS + 2).padStart(2, '0')}`);
    expect(check.some((list) => list.key === 'L00')).toBe(false);
    expect(unchecked).toBe(2);
  });
});
