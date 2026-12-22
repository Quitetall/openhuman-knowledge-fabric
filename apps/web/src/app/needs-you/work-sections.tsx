import Link from 'next/link';
import type { WaitingItem, WorkWaiting } from '../../lib/api/work-waiting';
import { itemHref } from '../work/post-lines';
import { CategoryChip } from '../work/work-rows';

/**
 * Needs you's work items (KF-ADR-0044): what is assigned to the reader, and what waits for an
 * independent close they could give. One compact line each, linking to the item, where its Close
 * form is. Empty sections are absent, as every Needs-you section is.
 */

function WaitingLine({
  entry,
  filer = false,
}: {
  readonly entry: WaitingItem;
  readonly filer?: boolean;
}) {
  const { item, list } = entry;
  return (
    <li className="kf-work-row" data-ref={item.ref}>
      <span className="kf-work-line">
        <span className="kf-work-ref">{item.ref}</span>
        <CategoryChip category={item.category} />
        <Link href={itemHref(item.ref)} prefetch={false} className="kf-work-title">
          {item.title}
        </Link>
      </span>
      <span className="kf-work-meta">
        <span>{list.title}</span>
        {filer ? <span>Filed by {item.filedBy?.name ?? 'someone else'}</span> : null}
        {item.lastChange === null ? null : <span className="kf-work-last">{item.lastChange}</span>}
      </span>
    </li>
  );
}

export function workWaitingTotal(work: WorkWaiting | 'failed' | undefined): number {
  return work === undefined || work === 'failed'
    ? 0
    : work.assigned.length + work.independent.length;
}

export function WorkSections({
  work,
  H,
}: {
  readonly work: WorkWaiting | 'failed' | undefined;
  readonly H: 'h2' | 'h3';
}) {
  if (work === undefined) return null;
  if (work === 'failed') {
    return (
      <p className="kf-muted" data-work-waiting="failed">
        Work items couldn’t be loaded just now.
      </p>
    );
  }
  return (
    <>
      {work.assigned.length === 0 ? null : (
        <section data-work-waiting="assigned">
          <H>Assigned to you ({work.assigned.length})</H>
          <ol className="kf-work-rows">
            {work.assigned.map((entry) => (
              <WaitingLine key={entry.item.ref} entry={entry} />
            ))}
          </ol>
        </section>
      )}
      {work.independent.length === 0 ? null : (
        <section data-work-waiting="independent">
          <H>Waiting for an independent close ({work.independent.length})</H>
          <p className="kf-muted">
            Filed by someone else, in a category that needs someone other than the filer to close it
            as fixed. Check the evidence and close it if it holds.
          </p>
          <ol className="kf-work-rows">
            {work.independent.map((entry) => (
              <WaitingLine key={entry.item.ref} entry={entry} filer />
            ))}
          </ol>
        </section>
      )}
      {work.unchecked === 0 ? null : (
        <p className="kf-footnote" data-work-waiting="unchecked">
          {work.unchecked === 1
            ? 'One more work list has open items not checked here; '
            : `${String(work.unchecked)} more work lists have open items not checked here; `}
          <Link href="/work">see all work lists</Link>.
        </p>
      )}
    </>
  );
}
