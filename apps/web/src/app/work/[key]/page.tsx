import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { HELP_TEXT, MAX_POST_CHARS } from '@kf/work-post';
import { CLASSIFICATION_SHORT } from '../../../lib/auth/identity-label';
import { getWorkItems, getWorkLists, type WorkCategory } from '../../../lib/api/work';
import { recordFailure, recordMetadata } from '../../../lib/record-read';
import { webCaller } from '../../../lib/session';
import {
  boardFilter,
  boardHref,
  countsLine,
  filterChips,
  independentCloseNote,
  isFiltered,
  itemsQuery,
  keyAddress,
  NO_FILTER,
  type BoardFilter,
} from '../work-model';
import { WorkRows } from '../work-rows';
import { QuickAdd } from './quick-add';

export const dynamic = 'force-dynamic';

type Params = Promise<{ key: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The list `raw` names, or the answer for an address that names something else. */
function listKey(raw: string): string {
  const address = keyAddress(raw);
  if (address.kind === 'none') notFound();
  if (address.kind === 'redirect') redirect(address.to);
  return address.key;
}

/**
 * The board's two reads, once per request for the title and the page alike: the rows (filtered),
 * and the list's summary for its counts and its independent-close rule. A list this reader may
 * not see is a 404, like one that does not exist. The summary is a convenience: without it the
 * board still shows, without counts.
 */
const readBoard = cache(
  async (key: string, state: BoardFilter['state'], mine: boolean, category: string) => {
    const caller = await webCaller(`/work/${key}`);
    const filter: BoardFilter = {
      state,
      mine,
      category: category === '' ? undefined : (category as WorkCategory),
    };
    try {
      const [page, lists] = await Promise.all([
        getWorkItems(caller, key, itemsQuery(filter)),
        getWorkLists(caller).catch(() => undefined),
      ]);
      return { page, summary: lists?.find((list) => list.key === key) };
    } catch (error: unknown) {
      if (recordFailure(error) === 'unavailable') notFound();
      throw error;
    }
  },
);

export async function generateMetadata({
  params,
  searchParams,
}: {
  readonly params: Params;
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const { key: raw } = await params;
  const filter = boardFilter(await searchParams);
  return recordMetadata('Work list', async () => {
    const key = listKey(raw);
    return (await readBoard(key, filter.state, filter.mine, filter.category ?? '')).page.list.title;
  });
}

/**
 * `/work/[key]`: a list's board, where a team spends its time (KF-ADR-0044). The quick-add box
 * first, because filing and closing is what people come for; then the filters, as plain links;
 * then the rows, open before closed, the serious first.
 */
export default async function BoardPage({
  params,
  searchParams,
}: {
  readonly params: Params;
  readonly searchParams: SearchParams;
}) {
  const key = listKey((await params).key);
  const query = await searchParams;
  const filter = boardFilter(query);
  const { page, summary } = await readBoard(key, filter.state, filter.mine, filter.category ?? '');
  const classification =
    summary === undefined || summary.classification === 'public'
      ? undefined
      : (CLASSIFICATION_SHORT[summary.classification] ?? summary.classification);
  return (
    <main className="kf-page kf-work-board">
      <header className="kf-work-head">
        <p className="kf-work-crumb">
          <Link href="/work">Work</Link>
        </p>
        <h1 className="kf-title">{page.list.title}</h1>
        <p className="kf-work-facts">
          <span className="kf-work-key">{key}</span>
          {summary === undefined ? null : <span>{countsLine(summary.open, summary.closed)}</span>}
          {classification === undefined ? null : <span>{classification}</span>}
          <Link href={`/work/${key}/report`} prefetch={false}>
            Report
          </Link>
        </p>
      </header>
      {query['created'] === '1' ? (
        <p role="status" className="kf-status kf-status-success">
          Work list created. File its first items below.
        </p>
      ) : null}
      <QuickAdd
        listKey={key}
        helpText={HELP_TEXT}
        maxChars={MAX_POST_CHARS}
        note={independentCloseNote(summary?.independentClose ?? [])}
      />
      <nav aria-label="Show" className="kf-work-chips">
        {filterChips(key, filter).map((chip) => (
          <Link
            key={chip.id}
            href={chip.href}
            prefetch={false}
            className="kf-work-chip"
            data-chip={chip.id}
            aria-current={chip.active ? 'true' : undefined}
          >
            {chip.active ? (
              <span aria-hidden="true" className="kf-work-chip-glyph">
                ✓
              </span>
            ) : null}
            {chip.label}
          </Link>
        ))}
        {isFiltered(filter) ? (
          <Link href={boardHref(key, NO_FILTER)} prefetch={false} className="kf-work-chip-clear">
            Show all
          </Link>
        ) : null}
      </nav>
      {page.items.length === 0 ? (
        <p className="kf-muted" data-work-empty="">
          {isFiltered(filter)
            ? 'No work items match.'
            : 'Nothing filed yet. Write a line above to file the first item.'}
        </p>
      ) : (
        <WorkRows rows={page.items} />
      )}
    </main>
  );
}
