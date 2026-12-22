/**
 * What the work pages decide without a server: where a filter chip leads, how an address names a
 * list or an item, and how a record's standing reads (KF-ADR-0044; SAS §24B).
 *
 * The board's filters are plain links with query parameters, so they work without script, can be
 * bookmarked, and the back button undoes them. Each chip toggles one thing and keeps the others:
 * Open and Closed are the two states (choosing one again shows both), Mine is the reader's own,
 * A is the most serious category.
 */

import type { WorkCategory, WorkItemDetail, WorkItemRow, WorkItemsQuery } from '../../lib/api/work';
import { WORK_LIST_KEY } from '../../lib/api/work';
import type { Classification } from '../../lib/auth/types';
import { plainLabel } from '../../lib/vocabulary';
import { itemHref } from './post-lines';

export { itemHref };

export interface BoardFilter {
  readonly state: 'all' | 'open' | 'closed';
  readonly mine: boolean;
  readonly category: WorkCategory | undefined;
}

export const NO_FILTER: BoardFilter = { state: 'all', mine: false, category: undefined };

type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

function one(params: SearchParams, name: string): string | undefined {
  const value = params[name];
  return typeof value === 'string' ? value : Array.isArray(value) ? value[0] : undefined;
}

/** The board's filter, from its address. Anything unrecognised is ignored, never an error. */
export function boardFilter(params: SearchParams): BoardFilter {
  const state = one(params, 'state');
  const category = one(params, 'category')?.toUpperCase();
  return {
    state: state === 'open' || state === 'closed' ? state : 'all',
    mine: one(params, 'mine') === '1',
    category: category === 'A' || category === 'B' || category === 'C' ? category : undefined,
  };
}

/** `/work/SOMA?state=open&mine=1&category=A`, leaving out what is not filtered. */
export function boardHref(key: string, filter: BoardFilter): string {
  const params = new URLSearchParams();
  if (filter.state !== 'all') params.set('state', filter.state);
  if (filter.mine) params.set('mine', '1');
  if (filter.category !== undefined) params.set('category', filter.category);
  const search = params.toString();
  return `/work/${encodeURIComponent(key)}${search === '' ? '' : `?${search}`}`;
}

/** What the board asks the API for, given its filter. */
export function itemsQuery(filter: BoardFilter): WorkItemsQuery {
  return {
    ...(filter.state === 'all' ? {} : { state: filter.state }),
    ...(filter.category === undefined ? {} : { category: filter.category }),
    ...(filter.mine ? { assignee: 'me' as const } : {}),
  };
}

export function isFiltered(filter: BoardFilter): boolean {
  return filter.state !== 'all' || filter.mine || filter.category !== undefined;
}

export interface FilterChip {
  readonly id: 'open' | 'closed' | 'mine' | 'A';
  readonly label: string;
  readonly active: boolean;
  /** Where the chip leads: the same filter with this one thing toggled. */
  readonly href: string;
}

export function filterChips(key: string, filter: BoardFilter): readonly FilterChip[] {
  const toggleState = (state: 'open' | 'closed'): BoardFilter => ({
    ...filter,
    state: filter.state === state ? 'all' : state,
  });
  return [
    {
      id: 'open',
      label: 'Open',
      active: filter.state === 'open',
      href: boardHref(key, toggleState('open')),
    },
    {
      id: 'closed',
      label: 'Closed',
      active: filter.state === 'closed',
      href: boardHref(key, toggleState('closed')),
    },
    {
      id: 'mine',
      label: 'Mine',
      active: filter.mine,
      href: boardHref(key, { ...filter, mine: !filter.mine }),
    },
    {
      id: 'A',
      label: 'A',
      active: filter.category === 'A',
      href: boardHref(key, { ...filter, category: filter.category === 'A' ? undefined : 'A' }),
    },
  ];
}

/**
 * What a `/work/[key]` address names. A key typed in lower case is the same list; `SOMA-3` typed
 * where a list goes is the item, so a reference pasted into the address bar opens it.
 */
export type KeyAddress =
  | { readonly kind: 'list'; readonly key: string }
  | { readonly kind: 'redirect'; readonly to: string }
  | { readonly kind: 'none' };

const REF_IN_ADDRESS = /^([A-Za-z][A-Za-z0-9]{1,9})-([1-9][0-9]{0,8})$/;

export function keyAddress(raw: string): KeyAddress {
  const text = raw.trim();
  if (WORK_LIST_KEY.test(text)) return { kind: 'list', key: text };
  const upper = text.toUpperCase();
  if (WORK_LIST_KEY.test(upper)) return { kind: 'redirect', to: `/work/${upper}` };
  const ref = REF_IN_ADDRESS.exec(text);
  if (ref !== null)
    return { kind: 'redirect', to: itemHref(`${ref[1]!.toUpperCase()}-${ref[2]!}`) };
  return { kind: 'none' };
}

/** An item number in an address: a whole number from 1, written without a sign or zeros. */
export function itemNumber(raw: string): number | undefined {
  return /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : undefined;
}

/** What a `/work/[key]/[n]` address names: the item, the same item spelled otherwise, or nothing. */
export type ItemAddress =
  | { readonly kind: 'item'; readonly key: string; readonly number: number }
  | { readonly kind: 'redirect'; readonly to: string }
  | { readonly kind: 'none' };

export function itemAddress(rawKey: string, rawNumber: string): ItemAddress {
  const number = itemNumber(rawNumber.trim());
  const key = rawKey.trim();
  if (number === undefined) return { kind: 'none' };
  if (WORK_LIST_KEY.test(key)) return { kind: 'item', key, number };
  const upper = key.toUpperCase();
  return WORK_LIST_KEY.test(upper)
    ? { kind: 'redirect', to: `/work/${upper}/${String(number)}` }
    : { kind: 'none' };
}

export function categoryLabel(category: WorkCategory): string {
  return `Category ${category}`;
}

/** "Open", or "Closed · Fixed". */
export function stateWords(item: Pick<WorkItemRow, 'state' | 'resolution'>): string {
  const state = plainLabel('state', item.state);
  return item.state === 'closed' && item.resolution !== null
    ? `${state} · ${plainLabel('resolution', item.resolution)}`
    : state;
}

/** The item page's line under the title: "Category A · Open · at U55.2". */
export function standing(
  item: Pick<WorkItemDetail, 'category' | 'state' | 'resolution' | 'location'>,
): string {
  return [
    categoryLabel(item.category),
    stateWords(item),
    ...(item.location === null || item.location.trim() === '' ? [] : [`at ${item.location}`]),
  ].join(' · ');
}

/** Who someone is, for a reader: their name, or "Someone" when the API may not say. */
export function personName(person: { readonly name: string } | null): string {
  return person === null ? 'Someone' : person.name;
}

/** "12 open · 9 closed". */
export function countsLine(open: number, closed: number): string {
  return `${String(open)} open · ${String(closed)} closed`;
}

/**
 * The note under the quick-add box: which categories need someone else to close them as fixed,
 * said once where people file, so the rule is not first met as a refusal.
 */
export function independentCloseNote(categories: readonly WorkCategory[]): string | null {
  if (categories.length === 0) return null;
  const names =
    categories.length === 1
      ? `Category ${categories[0]!} items need`
      : `Category ${categories.slice(0, -1).join(', ')} and ${categories.at(-1)!} items need`;
  return `${names} someone other than the person who filed them to close them as fixed.`;
}

/**
 * An internal list is classified `internal`. It is NOT invite-only: every member whose role
 * assignment covers `internal` (or has no ceiling) reads it with no grant, and so does anyone it
 * is shared with, plus its creator. Otherwise no classification is sent and the act's default
 * (`public`) applies.
 */
export const INTERNAL_LIST_CLASSIFICATION = 'internal' satisfies Classification;

/** The `create_work_list` classification a New list form asks for; none for an open list. */
export function listClassification(internal: boolean): { classification?: Classification } {
  return internal ? { classification: INTERNAL_LIST_CLASSIFICATION } : {};
}

/** Offered to anyone whose session can create an internal record. */
export function canMakeInternalList(maxClassification: string): boolean {
  return ['internal', 'confidential', 'restricted'].includes(maxClassification);
}
