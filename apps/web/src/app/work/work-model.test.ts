import { describe, expect, it } from 'vitest';
import {
  boardFilter,
  boardHref,
  canShareList,
  filterChips,
  independentCloseNote,
  itemAddress,
  itemHref,
  itemsQuery,
  keyAddress,
  listClassification,
  NO_FILTER,
  standing,
  stateWords,
} from './work-model';

/**
 * The board's filters are plain links (they work without script, survive a reload and the back
 * button), so what matters is the address each chip leads to: the same filter with one thing
 * toggled, the others kept, defaults left out.
 */

const hrefs = (key: string, filter = NO_FILTER) =>
  Object.fromEntries(filterChips(key, filter).map((chip) => [chip.id, chip.href]));

describe('filter chips', () => {
  it('from an unfiltered board, each chip turns on just itself', () => {
    expect(hrefs('SOMA')).toEqual({
      open: '/work/SOMA?state=open',
      closed: '/work/SOMA?state=closed',
      mine: '/work/SOMA?mine=1',
      A: '/work/SOMA?category=A',
    });
    expect(filterChips('SOMA', NO_FILTER).every((chip) => !chip.active)).toBe(true);
  });

  it('keeps the other filters, and a chosen chip leads to the board without it', () => {
    const filter = boardFilter({ state: 'open', mine: '1' });
    expect(hrefs('SOMA', filter)).toEqual({
      open: '/work/SOMA?mine=1',
      closed: '/work/SOMA?state=closed&mine=1',
      mine: '/work/SOMA?state=open',
      A: '/work/SOMA?state=open&mine=1&category=A',
    });
    expect(
      filterChips('SOMA', filter)
        .filter((chip) => chip.active)
        .map((chip) => chip.id),
    ).toEqual(['open', 'mine']);
  });

  it('Open and Closed are one choice: choosing one leaves the other', () => {
    expect(hrefs('SOMA', boardFilter({ state: 'closed', category: 'A' }))).toMatchObject({
      open: '/work/SOMA?state=open&category=A',
      closed: '/work/SOMA?category=A',
      A: '/work/SOMA?state=closed',
    });
  });

  it('reads its address leniently and ignores what it does not know', () => {
    expect(boardFilter({ state: 'everything', mine: 'yes', category: 'z' })).toEqual(NO_FILTER);
    expect(boardFilter({ category: 'a', state: ['closed', 'open'] })).toEqual({
      state: 'closed',
      mine: false,
      category: 'A',
    });
    expect(boardHref('SOMA', NO_FILTER)).toBe('/work/SOMA');
  });

  it('asks the API in the contract’s own parameters', () => {
    expect(itemsQuery(NO_FILTER)).toEqual({});
    expect(itemsQuery(boardFilter({ state: 'open', mine: '1', category: 'A' }))).toEqual({
      state: 'open',
      category: 'A',
      assignee: 'me',
    });
  });
});

describe('addresses', () => {
  it('opens a list by its key, in any case, and an item pasted where a list goes', () => {
    expect(keyAddress('SOMA')).toEqual({ kind: 'list', key: 'SOMA' });
    expect(keyAddress('soma')).toEqual({ kind: 'redirect', to: '/work/SOMA' });
    expect(keyAddress('SOMA-3')).toEqual({ kind: 'redirect', to: '/work/SOMA/3' });
    expect(keyAddress('soma-12')).toEqual({ kind: 'redirect', to: '/work/SOMA/12' });
    expect(keyAddress('S')).toEqual({ kind: 'none' });
    expect(keyAddress('1SOMA')).toEqual({ kind: 'none' });
    expect(keyAddress('SOMA-0')).toEqual({ kind: 'none' });
  });

  it('names an item by key and number, refusing anything else', () => {
    expect(itemAddress('SOMA', '3')).toEqual({ kind: 'item', key: 'SOMA', number: 3 });
    expect(itemAddress('soma', '3')).toEqual({ kind: 'redirect', to: '/work/SOMA/3' });
    expect(itemAddress('SOMA', '03')).toEqual({ kind: 'none' });
    expect(itemAddress('SOMA', '0')).toEqual({ kind: 'none' });
    expect(itemAddress('SOMA', '-1')).toEqual({ kind: 'none' });
    expect(itemAddress('SOMA', 'report2')).toEqual({ kind: 'none' });
  });

  it('links a reference to its item page', () => {
    expect(itemHref('SOMA-13')).toBe('/work/SOMA/13');
    expect(itemHref('not a ref')).toBe('/work');
  });
});

describe('words', () => {
  it('writes an item’s standing as the item page shows it', () => {
    expect(standing({ category: 'A', state: 'open', resolution: null, location: 'U55.2' })).toBe(
      'Category A · Open · at U55.2',
    );
    expect(
      standing({ category: 'B', state: 'closed', resolution: 'wont_fix', location: null }),
    ).toBe('Category B · Closed · Won’t fix');
    expect(stateWords({ state: 'closed', resolution: 'duplicate' })).toBe('Closed · Duplicate');
  });

  it('says the independent close once, where people file', () => {
    expect(independentCloseNote([])).toBeNull();
    expect(independentCloseNote(['A'])).toBe(
      'Category A items need someone other than the person who filed them to close them as fixed.',
    );
    expect(independentCloseNote(['A', 'B'])).toBe(
      'Category A and B items need someone other than the person who filed them to close them as fixed.',
    );
  });
});

describe('a list kept to the people it is shared with', () => {
  it('sends internal, as `kf lists new --restricted` does, and nothing for an open list', () => {
    expect(listClassification(true)).toEqual({ classification: 'internal' });
    expect(listClassification(false)).toEqual({});
  });

  it('is offered to every session that can create an internal record, not only restricted ones', () => {
    expect(canShareList('public')).toBe(false);
    expect(canShareList('internal')).toBe(true);
    expect(canShareList('confidential')).toBe(true);
    expect(canShareList('restricted')).toBe(true);
  });
});
