import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { getWorkItem, type WorkItemDetail } from '../../../../lib/api/work';
import { recordFailure, recordMetadata } from '../../../../lib/record-read';
import { webCaller } from '../../../../lib/session';
import { plainLabel } from '../../../../lib/vocabulary';
import { DateTime } from '../../../components/date-time';
import { itemAddress, itemHref, personName, standing } from '../../work-model';
import { AssignForms, CloseForm, NoteForm, ReopenForm } from './item-forms';

export const dynamic = 'force-dynamic';

type Params = Promise<{ key: string; n: string }>;

function itemFrom(params: { key: string; n: string }): { key: string; number: number } {
  const address = itemAddress(params.key, params.n);
  if (address.kind === 'none') notFound();
  if (address.kind === 'redirect') redirect(address.to);
  return { key: address.key, number: address.number };
}

/** The item, read once per request for the title and the page; unseen or unknown is a 404. */
const readItem = cache(async (key: string, number: number) => {
  const ref = `${key}-${String(number)}`;
  const caller = await webCaller(`/work/${key}/${String(number)}`);
  try {
    return await getWorkItem(caller, ref);
  } catch (error: unknown) {
    if (recordFailure(error) === 'unavailable') notFound();
    throw error;
  }
});

export async function generateMetadata({ params }: { readonly params: Params }): Promise<Metadata> {
  const raw = await params;
  return recordMetadata('Work item', async () => {
    const { key, number } = itemFrom(raw);
    const item = await readItem(key, number);
    return `${item.ref} ${item.title}`;
  });
}

/** What the page says after a gesture it sent (actions.ts `ItemDone`); a code, never free text. */
const DONE: Readonly<Record<string, string>> = {
  closed: 'Closed.',
  reopened: 'Reopened.',
  noted: 'Note added.',
  assigned: 'Assigned.',
};

/** Text as a person wrote it: paragraphs at blank lines, nothing interpreted. */
function Paragraphs({ text }: { readonly text: string }) {
  return (
    <>
      {text
        .split(/\n\s*\n/)
        .map((paragraph) => paragraph.trim())
        .filter((paragraph) => paragraph !== '')
        .map((paragraph, index) => (
          <p key={index} className="kf-work-prose">
            {paragraph}
          </p>
        ))}
    </>
  );
}

/** How it was closed, by whom and when, in one line: "Fixed, by Sophie Pélissier, 22 Dec…". */
function ClosedLine({ item }: { readonly item: WorkItemDetail }) {
  const how =
    item.resolution === null
      ? plainLabel('state', 'closed')
      : plainLabel('resolution', item.resolution);
  return (
    <>
      {how}
      {item.closedBy === null ? null : `, by ${item.closedBy.name}`}
      {item.closedAt === null ? null : (
        <>
          , <DateTime iso={item.closedAt} />
        </>
      )}
    </>
  );
}

/**
 * `/work/[key]/[n]`: one work item, read as a document like a record page (SAS §24B): the title;
 * its category, state and place; who has it; what was found and how it was closed; what happened,
 * as sentences; then the gestures, each a small form that posts one line of the grammar.
 *
 * When the API says this reader may not close it as fixed (`canClose: false`), its sentence stands
 * in the Close form where Fixed would be. That is the independent close — Category A needs someone
 * other than the person who filed it — explained where it applies, rather than met as a refusal
 * after typing; won't fix, duplicate and withdrawn stay the filer's to record (KF-ADR-0044 §5).
 */
export default async function WorkItemPage({
  params,
  searchParams,
}: {
  readonly params: Params;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { key, number } = itemFrom(await params);
  const item = await readItem(key, number);
  const doneCode = (await searchParams)['done'];
  const done = typeof doneCode === 'string' ? DONE[doneCode] : undefined;
  const target = { listKey: key, number };
  const open = item.state === 'open';

  return (
    <main className="kf-page kf-page-reading kf-work-item" data-work-item={item.ref}>
      <header className="kf-doc-header">
        <p className="kf-work-crumb">
          <Link href={`/work/${key}`}>{item.list.title}</Link>
          <span aria-hidden="true"> · </span>
          <span className="kf-work-key">{item.ref}</span>
        </p>
        <h1 className="kf-title">{item.title}</h1>
        <p className="kf-lede" data-work-standing="">
          {standing(item)}
        </p>
        <p className="kf-work-people">
          {item.assignee === null ? 'Not assigned' : `Assigned to ${item.assignee.name}`}
          {item.filedBy === null && item.createdAt === null ? null : (
            <>
              <span aria-hidden="true"> · </span>
              Filed by {personName(item.filedBy)}
              {item.createdAt === null ? null : (
                <>
                  , <DateTime iso={item.createdAt} />
                </>
              )}
            </>
          )}
        </p>
      </header>

      {done === undefined ? null : (
        <p role="status" className="kf-status kf-status-success" data-work-done="">
          {done}
        </p>
      )}

      {item.body === null || item.body.trim() === '' ? null : (
        <section className="kf-doc-section" aria-labelledby="item-details">
          <h2 id="item-details" className="kf-doc-heading">
            Details
          </h2>
          <Paragraphs text={item.body} />
        </section>
      )}

      <section className="kf-doc-section" aria-labelledby="item-evidence">
        <h2 id="item-evidence" className="kf-doc-heading">
          Evidence
        </h2>
        <dl className="kf-fields" data-work-evidence="">
          <dt>Found</dt>
          <dd>{item.evidence ?? <span className="kf-muted">No evidence recorded yet.</span>}</dd>
          {open ? null : (
            <>
              <dt>Closed</dt>
              <dd>
                <ClosedLine item={item} />
              </dd>
              {item.closingEvidence === null ? null : (
                <>
                  <dt>Closing evidence</dt>
                  <dd>{item.closingEvidence}</dd>
                </>
              )}
              {item.duplicateOf === null ? null : (
                <>
                  <dt>Duplicate of</dt>
                  <dd>
                    <Link href={itemHref(item.duplicateOf)} prefetch={false}>
                      {item.duplicateOf}
                    </Link>
                  </dd>
                </>
              )}
              {item.closingReason === null ? null : (
                <>
                  <dt>Why</dt>
                  <dd>{item.closingReason}</dd>
                </>
              )}
            </>
          )}
        </dl>
      </section>

      <section className="kf-doc-section" aria-labelledby="item-history">
        <h2 id="item-history" className="kf-doc-heading">
          History
        </h2>
        {item.history.length === 0 ? (
          <p className="kf-muted">Nothing recorded yet.</p>
        ) : (
          <ol className="kf-statements" data-history="">
            {item.history.map((entry, index) => (
              <li key={`${entry.at}:${String(index)}`} className="kf-statement">
                {entry.sentence} · <DateTime iso={entry.at} />
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="kf-doc-section" aria-labelledby="item-actions">
        <h2 id="item-actions" className="kf-doc-heading">
          Actions
        </h2>
        <div className="kf-work-actions">
          {open ? (
            <CloseForm
              target={target}
              fixedBlocked={
                item.canClose
                  ? null
                  : (item.closeBlockedReason ?? 'You can’t close this item as fixed.')
              }
            />
          ) : (
            <ReopenForm target={target} />
          )}
          <NoteForm target={target} />
          {open ? <AssignForms target={target} /> : null}
        </div>
      </section>
    </main>
  );
}
