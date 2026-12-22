import Link from 'next/link';
import type { WorkCategory, WorkItemRow } from '../../lib/api/work';
import { plainLabel } from '../../lib/vocabulary';
import { DateTime } from '../components/date-time';
import { itemHref } from './post-lines';

/**
 * A board's rows, dense because people scan them (SAS §24B):
 * `SOMA-3 · A · title · assignee · last change · time`.
 *
 * The category is a chip carrying its letter, with a border that differs by category, so it reads
 * without colour. A closed item is set quieter and says how it was closed in a word. At phone width
 * the row wraps; nothing in it is wide enough to push the page sideways.
 */

export function CategoryChip({ category }: { readonly category: WorkCategory }) {
  return (
    <span
      className={`kf-cat kf-cat-${category.toLowerCase()}`}
      title={`Category ${category}`}
      data-category={category}
    >
      <span className="kf-sr-only">Category </span>
      {category}
    </span>
  );
}

export function WorkRow({ row }: { readonly row: WorkItemRow }) {
  const closed = row.state === 'closed';
  return (
    <li
      className={closed ? 'kf-work-row kf-work-row-closed' : 'kf-work-row'}
      data-ref={row.ref}
      data-state={row.state}
    >
      <span className="kf-work-line">
        <span className="kf-work-ref">{row.ref}</span>
        <CategoryChip category={row.category} />
        <Link href={itemHref(row.ref)} prefetch={false} className="kf-work-title">
          {row.title}
        </Link>
        {closed ? (
          <span className="kf-work-resolution" data-resolution={row.resolution ?? 'closed'}>
            {row.resolution === null
              ? plainLabel('state', 'closed')
              : plainLabel('resolution', row.resolution)}
          </span>
        ) : null}
      </span>
      {row.assignee === null && row.lastChange === null && row.changedAt === null ? null : (
        <span className="kf-work-meta">
          {row.assignee === null ? null : (
            <span className="kf-work-assignee">{row.assignee.name}</span>
          )}
          {row.lastChange === null ? null : <span className="kf-work-last">{row.lastChange}</span>}
          {row.changedAt === null ? null : (
            <span className="kf-work-when">
              <DateTime iso={row.changedAt} />
            </span>
          )}
        </span>
      )}
    </li>
  );
}

export function WorkRows({ rows }: { readonly rows: readonly WorkItemRow[] }) {
  return (
    <ol className="kf-work-rows" data-work-rows="">
      {rows.map((row) => (
        <WorkRow key={row.ref} row={row} />
      ))}
    </ol>
  );
}
