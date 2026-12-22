import { ApiError, type Caller } from './client';
import { getSessionContexts } from './session-contexts';
import {
  getWorkItems,
  getWorkLists,
  type WorkItemRow,
  type WorkItemsPage,
  type WorkListSummary,
} from './work';

/**
 * Work items in Needs you (KF-ADR-0044): what is assigned to the reader, and what waits for an
 * independent close the reader could give.
 *
 *   Assigned to you                       open items, in any list the reader can see, whose
 *                                         assignee is the reader;
 *   Waiting for an independent close      open items in those lists whose category the list says
 *                                         needs someone other than the filer to close as fixed,
 *                                         filed by someone other than the reader.
 *
 * The API has no route that answers either across lists, so they are computed here from the
 * contract's own reads: `GET /work-lists`, then `GET /work-lists/:key/items?state=open` for each
 * list with open items, at most `MAX_LISTS` of them, most recently changed first, in parallel.
 * Who "the reader" is comes from the session (`GET /session/contexts` names the person; in the
 * development profile the caller is the person), asked only when some list has open items. So a
 * Needs-you page costs one read when nothing is open, and 2 + up to MAX_LISTS otherwise, none of
 * which records anything. Lists past the cap are counted and said, never silently left out.
 */

/** The most lists one Needs-you reading asks about. */
export const MAX_LISTS = 8;

export interface WaitingItem {
  readonly list: { readonly key: string; readonly title: string };
  readonly item: WorkItemRow;
}

export interface WorkWaiting {
  readonly assigned: readonly WaitingItem[];
  readonly independent: readonly WaitingItem[];
  /** Lists with open items this reading did not ask about, past MAX_LISTS. */
  readonly unchecked: number;
}

/** The lists to ask about: those with open items, most recently changed first, up to the cap. */
export function listsToCheck(lists: readonly WorkListSummary[]): {
  readonly check: readonly WorkListSummary[];
  readonly unchecked: number;
} {
  const withOpen = lists
    .filter((list) => list.open > 0)
    .sort((a, b) => (b.changedAt ?? '').localeCompare(a.changedAt ?? ''));
  return {
    check: withOpen.slice(0, MAX_LISTS),
    unchecked: Math.max(0, withOpen.length - MAX_LISTS),
  };
}

/**
 * The two sections, from the lists and their open items. An item assigned to the reader appears
 * under "Assigned to you" only, even if it also waits for an independent close. A filer the API
 * would not name (null) is not the reader: a person can always see themselves.
 */
export function waitingFrom(
  checked: readonly { readonly summary: WorkListSummary; readonly page: WorkItemsPage }[],
  readerId: string,
  unchecked = 0,
): WorkWaiting {
  const assigned: WaitingItem[] = [];
  const independent: WaitingItem[] = [];
  const me = readerId.toLowerCase();
  for (const { summary, page } of checked) {
    const list = { key: summary.key, title: summary.title };
    for (const item of page.items) {
      if (item.state !== 'open') continue;
      if (item.assignee?.id.toLowerCase() === me) {
        assigned.push({ list, item });
      } else if (
        summary.independentClose.includes(item.category) &&
        item.filedBy?.id.toLowerCase() !== me
      ) {
        independent.push({ list, item });
      }
    }
  }
  return { assigned, independent, unchecked };
}

/** The person the session acts as: the development caller's own id, or the API's answer. */
async function readerPersonId(caller: Caller): Promise<string> {
  if (caller.authentication === 'development') return caller.actorId;
  return (await getSessionContexts(caller.bearerToken)).personId;
}

/**
 * Work items for the Needs-you panel, or undefined when the API has no work lists to offer this
 * person (the route is absent, or they can see no list). Any other failure is thrown, for the
 * panel to say it could not load this part.
 */
export async function getWorkWaiting(caller: Caller): Promise<WorkWaiting | undefined> {
  let lists: readonly WorkListSummary[];
  try {
    lists = await getWorkLists(caller);
  } catch (error: unknown) {
    if (error instanceof ApiError && error.status === 404) return undefined;
    throw error;
  }
  if (lists.length === 0) return undefined;
  const { check, unchecked } = listsToCheck(lists);
  if (check.length === 0) return { assigned: [], independent: [], unchecked };
  const [readerId, checked] = await Promise.all([
    readerPersonId(caller),
    Promise.all(
      check.map(async (summary) => {
        // A list gone or withdrawn between the two reads is skipped, not a failure of the panel.
        try {
          return { summary, page: await getWorkItems(caller, summary.key, { state: 'open' }) };
        } catch (error: unknown) {
          if (error instanceof ApiError && error.status === 404) return undefined;
          throw error;
        }
      }),
    ),
  ]);
  return waitingFrom(
    checked.filter((entry) => entry !== undefined),
    readerId,
    unchecked,
  );
}

/**
 * For the Needs-you panel, which must not fail because this part did: the work items, nothing
 * (no lists), or `failed`, which the panel states in one line.
 */
export async function workForNeedsYou(caller: Caller): Promise<WorkWaiting | 'failed' | undefined> {
  try {
    return await getWorkWaiting(caller);
  } catch {
    return 'failed';
  }
}
