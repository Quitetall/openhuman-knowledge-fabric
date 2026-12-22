import type { Metadata } from 'next';
import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { CLASSIFICATION_SHORT } from '../../lib/auth/identity-label';
import { getWorkLists } from '../../lib/api/work';
import { webCaller } from '../../lib/session';
import { DateTime } from '../components/date-time';
import { NewListForm } from './new-list-form';
import { canMakeInternalList, countsLine } from './work-model';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Work' };

/**
 * `/work`: the work lists this reader can see, each with its open and closed counts, and a form to
 * start a new one (KF-ADR-0044). What is listed is the API's answer for this person; the page
 * branches on nothing.
 */
export default async function WorkPage() {
  const caller = await webCaller('/work');
  const lists = await getWorkLists(caller);
  return (
    <main className="kf-page kf-page-narrow kf-work-lists-page">
      <h1 className="kf-title">Work</h1>
      {lists.length === 0 ? (
        <p className="kf-lede">
          No work lists yet. Start one below: give it a short key, such as SOMA, and its items are
          numbered SOMA-1, SOMA-2 and on.
        </p>
      ) : (
        <ul className="kf-records kf-work-lists" data-work-lists="">
          {lists.map((list) => (
            <li key={list.key} className="kf-record" data-list={list.key}>
              <span>
                <Link href={`/work/${list.key}`} prefetch={false} className="kf-record-title">
                  {list.title}
                </Link>
              </span>
              <span className="kf-record-meta">
                <span className="kf-work-key">{list.key}</span>
                <span>{countsLine(list.open, list.closed)}</span>
                {list.classification === 'public' ? null : (
                  <span>{CLASSIFICATION_SHORT[list.classification] ?? list.classification}</span>
                )}
                {list.changedAt === null ? null : (
                  <span>
                    Changed <DateTime iso={list.changedAt} />
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <section className="kf-doc-section" aria-labelledby="new-list">
        <h2 id="new-list" className="kf-doc-heading">
          New list
        </h2>
        <NewListForm
          gestureId={randomUUID()}
          canMakeInternal={canMakeInternalList(caller.maxClassification)}
        />
      </section>
    </main>
  );
}
