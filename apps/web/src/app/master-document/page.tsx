/**
 * The master document: the reader's scope, compiled, read as one document (ADR 0040 decision 3;
 * KF-SAS-RQ-267; KF-ADR-0045).
 *
 * A title block says whose view it is, as of when, how many records it covers and how many are
 * withheld — a count, never a name. The contents follow: the company, then each product, then each
 * project, and under each the parts the outline template sets (purpose, current state, …, people).
 * Every record is a citation: a link to it, its kind and state, whether it is verified and by whom,
 * its revision and its date, and what its authors wrote. Open items come first in their part and
 * are marked, as is anything waiting on the reader. The organization overview, when the reader's
 * grants reach it, stands first and says it is generated.
 *
 * The API re-reads every record live, so one whose grant was revoked after compiling is not shown
 * here, only counted. Compiling is an act, never done by rendering the page: on a first visit with
 * nothing compiled the person's browser sends it (`AutoCompile`), and afterwards "Refresh" does.
 */

import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import {
  getMasterDocument,
  type CatalogueSection,
  type Citation,
  type MasterDocument,
  type OutlinePart,
  type OutlineSubject,
  type RecordField,
} from '../../lib/api/master-document';
import type { OverviewReading } from '../../lib/api/experience';
import type { Verification } from '../../lib/api/verification';
import { parseReadCursor, readCursorCookie } from '../../lib/read-cursor';
import { webCaller } from '../../lib/session';
import { formatDate, OverviewBody } from '../components/dashboard/panels';
import { PendingButton } from '../components/pending-button';
import { compileNow, markRead } from './actions';
import { AutoCompile } from './auto-compile';
import { StartReading } from './start-reading';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Master document' };

const TYPE = /^[a-z][a-z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUBJECT =
  /^(organization|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;

const OUTCOME: Readonly<Record<string, string>> = {
  compiled: 'Up to date: this is everything you can see, as it stands now.',
  unchanged: 'Nothing had changed since it was last put together.',
  refused: 'It couldn’t be put together just now. Sign in again and press Refresh.',
};

const EXPORTED: Readonly<Record<string, string>> = {
  busy: 'A PDF of your master document is already being made. Try again shortly.',
  too_large:
    'This document is larger than can be exported whole. It is refused rather than cut short.',
  not_compiled: 'There is nothing to download until the document has been put together.',
  pdf_failed: 'The PDF could not be made. The Markdown download holds the same document.',
  failed: 'The download could not be made. Try again shortly.',
  format: 'That download format is not offered.',
};

const NEEDS: Readonly<Record<NonNullable<Citation['needs']>, string>> = {
  verify: 'Needs you: to verify',
  proposal: 'Needs you: a proposal',
  assigned: 'Needs you: assigned to you',
};

const CHANGE: Readonly<Record<NonNullable<Citation['change']>, string>> = {
  new: 'New since you last read',
  changed: 'Changed since you last read',
  added: 'Added to your view since you last read',
};

const INSTANT = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

const HOW: Readonly<Record<NonNullable<Verification['basis']>, string>> = {
  reviewed_individually: 'reviewed individually',
  promoted_in_bulk: 'promoted in bulk',
  verified_by_policy: 'verified by a policy',
};

/**
 * The overview's statements in words: a verified label names its verifier by id, which this page
 * never shows, so it is said as how it was verified. The verified-or-not is unchanged.
 */
function overviewInWords(overview: OverviewReading): OverviewReading {
  const words = (v: Verification): Verification =>
    v.verified ? { ...v, label: `Verified${v.basis === undefined ? '' : `, ${HOW[v.basis]}`}` } : v;
  return {
    ...overview,
    verification: words(overview.verification),
    sections: overview.sections.map((section) => ({
      ...section,
      statements: section.statements.map((s) => ({ ...s, verification: words(s.verification) })),
    })),
  };
}

function instant(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : INSTANT.format(date);
}

function records(n: number): string {
  return n === 1 ? 'one record' : `${n.toLocaleString('en-GB')} records`;
}

function anchor(subject: string, part?: string): string {
  return part === undefined ? `s-${subject}` : `s-${subject}-${part}`;
}

/** The marks a row carries for tests and print: open, what waits on the reader, what changed. */
function markAttributes(citation: Citation): Record<string, string> {
  return {
    'data-record': citation.objectId,
    ...(citation.open ? { 'data-open': '' } : {}),
    ...(citation.needs === null ? {} : { 'data-needs': citation.needs }),
    ...(citation.change === null ? {} : { 'data-change': citation.change }),
  };
}

function checkedWords(citation: Citation): string {
  const c = citation.checked;
  if (!c.verified) return 'Not verified by a person yet';
  return [
    'Verified',
    c.by === null ? null : `by ${c.by}`,
    c.on === null ? null : `on ${formatDate(c.on)}`,
    c.how === null ? null : `(${c.how})`,
  ]
    .filter((w) => w !== null)
    .join(' ');
}

/** Verified or not, by form as well as word; the title says who, when and how, never an id. */
function CheckChip({ citation }: { readonly citation: Citation }) {
  return citation.checked.verified ? (
    <span className="kf-chip kf-chip-verified" title={checkedWords(citation)} data-state="verified">
      <span aria-hidden="true" className="kf-chip-glyph">
        ✓
      </span>
      verified
    </span>
  ) : (
    <span
      className="kf-chip kf-chip-unverified"
      title={checkedWords(citation)}
      data-state="unverified"
    >
      <span aria-hidden="true" className="kf-chip-glyph">
        ○
      </span>
      unverified
    </span>
  );
}

function Marks({ citation }: { readonly citation: Citation }) {
  if (!citation.open && citation.needs === null && citation.change === null) return null;
  return (
    <span className="kf-md-marks">
      {citation.open ? (
        <span className="kf-badge kf-md-mark kf-md-mark-open" data-mark="open">
          Open
        </span>
      ) : null}
      {citation.needs === null ? null : (
        <span className="kf-badge kf-md-mark kf-md-mark-needs" data-mark="needs">
          {NEEDS[citation.needs]}
        </span>
      )}
      {citation.change === null ? null : (
        <span className="kf-badge kf-md-mark kf-md-mark-change" data-mark="change">
          {CHANGE[citation.change]}
        </span>
      )}
    </span>
  );
}

/** Where a statement comes from: kind, state, revision, date and who verified it. */
function Source({ citation }: { readonly citation: Citation }) {
  return (
    <p className="kf-md-source">
      <span>{citation.kind}</span>
      <span>{citation.state}</span>
      <span>Revision {citation.revision}</span>
      <span>
        Updated <time dateTime={citation.updatedAt}>{formatDate(citation.updatedAt)}</time>
      </span>
      <span>{checkedWords(citation)}</span>
      <CheckChip citation={citation} />
    </p>
  );
}

function Words({
  text,
  facts,
}: {
  readonly text: readonly RecordField[];
  readonly facts: readonly RecordField[];
}) {
  return (
    <>
      {text.map((field) => (
        <p key={field.label} className="kf-md-prose">
          <strong>{field.label}.</strong> {field.value}
        </p>
      ))}
      {facts.length > 0 ? (
        <dl className="kf-fields kf-md-facts">
          {facts.map((field) => (
            <div key={field.label} className="kf-md-fact">
              <dt>{field.label}</dt>
              <dd>{field.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </>
  );
}

function CitationBlock({ citation }: { readonly citation: Citation }) {
  return (
    <article className="kf-md-cite" {...markAttributes(citation)}>
      <h4 className="kf-md-cite-title">
        <Link href={`/objects/${citation.objectId}`}>{citation.title}</Link>
        <Marks citation={citation} />
      </h4>
      <Words text={citation.text} facts={citation.facts} />
      {citation.extractedText === null ? null : (
        <p className="kf-md-prose kf-muted">
          Its text:{' '}
          <Link href={`/objects/${citation.extractedText.objectId}`}>
            {citation.extractedText.title}
          </Link>
        </p>
      )}
      <Source citation={citation} />
    </article>
  );
}

/** Records that say nothing beyond their title read as a table, each row stacked at phone width. */
function CitationTable({ items }: { readonly items: readonly Citation[] }) {
  return (
    <table className="kf-md-table">
      <thead>
        <tr>
          <th scope="col">Record</th>
          <th scope="col">Kind</th>
          <th scope="col">State</th>
          <th scope="col">Revision</th>
          <th scope="col">Updated</th>
          <th scope="col">Checked</th>
        </tr>
      </thead>
      <tbody>
        {items.map((citation) => (
          <tr key={citation.objectId} {...markAttributes(citation)}>
            <td data-label="Record">
              <Link href={`/objects/${citation.objectId}`}>{citation.title}</Link>
              <Marks citation={citation} />
            </td>
            <td data-label="Kind">{citation.kind}</td>
            <td data-label="State">{citation.state}</td>
            <td data-label="Revision">{citation.revision}</td>
            <td data-label="Updated">
              <time dateTime={citation.updatedAt}>{formatDate(citation.updatedAt)}</time>
            </td>
            <td data-label="Checked" title={checkedWords(citation)}>
              <CheckChip citation={citation} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Prose for the records that say something, then a table for the ones that only have a title. */
function Items({ items }: { readonly items: readonly Citation[] }) {
  const said = items.filter((c) => c.text.length > 0 || c.facts.length > 0);
  const listed = items.filter((c) => c.text.length === 0 && c.facts.length === 0);
  return (
    <>
      {said.length > 0 ? (
        <div className="kf-md-cites">
          {said.map((citation) => (
            <CitationBlock key={citation.objectId} citation={citation} />
          ))}
        </div>
      ) : null}
      {listed.length > 0 ? <CitationTable items={listed} /> : null}
    </>
  );
}

function Part({ subject, part }: { readonly subject: OutlineSubject; readonly part: OutlinePart }) {
  const items = part.items.filter((c) => c.objectId !== subject.subject?.objectId);
  return (
    <section className="kf-md-part" id={anchor(subject.key, part.id)} data-part={part.id}>
      <h3 className="kf-md-part-title">
        {part.title}{' '}
        <span className="kf-muted">
          ({part.count.toLocaleString('en-GB')}
          {part.open > 0 ? `, ${String(part.open)} open` : ''})
        </span>
      </h3>
      <Items items={items} />
      {part.next === null ? null : (
        <p className="kf-more">
          <Link
            href={`/master-document?subject=${encodeURIComponent(subject.key)}&part=${encodeURIComponent(part.id)}&after=${encodeURIComponent(part.next)}`}
          >
            Show more of {part.title.toLowerCase()} ({part.count.toLocaleString('en-GB')} in all)
          </Link>
        </p>
      )}
    </section>
  );
}

function Subject({ subject }: { readonly subject: OutlineSubject }) {
  const own = subject.subject;
  // The subject's own record is its purpose; a part holding only that record has nothing more.
  const parts = subject.parts.filter(
    (part) => part.count > (part.items.some((c) => c.objectId === own?.objectId) ? 1 : 0),
  );
  return (
    <section className="kf-md-subject" id={anchor(subject.key)} data-subject={subject.key}>
      <header className="kf-md-subject-header">
        <h2 className="kf-doc-heading">
          {own === null ? (
            subject.title
          ) : (
            <Link href={`/objects/${own.objectId}`}>{subject.title}</Link>
          )}
          {own === null ? null : <Marks citation={own} />}
        </h2>
        <p className="kf-md-subject-meta">
          {subject.kind === 'company' ? 'The company' : (own?.kind ?? '')}
          {own === null ? '' : ` · ${own.state}`} · {records(subject.count)}
          {subject.open > 0 ? ` · ${String(subject.open)} open` : ''}
        </p>
      </header>
      {own === null ? null : (
        <div className="kf-md-purpose" data-record={own.objectId}>
          <Words text={own.text} facts={own.facts} />
          <Source citation={own} />
        </div>
      )}
      {parts.map((part) => (
        <Part key={part.id} subject={subject} part={part} />
      ))}
    </section>
  );
}

function Contents({ subjects }: { readonly subjects: readonly OutlineSubject[] }) {
  return (
    <nav className="kf-md-contents" aria-labelledby="md-contents">
      <h2 id="md-contents" className="kf-md-contents-title">
        Contents
      </h2>
      <ol>
        {subjects.map((subject) => (
          <li key={subject.key}>
            <a href={`#${anchor(subject.key)}`}>{subject.title}</a>
            {subject.open > 0 ? <span className="kf-muted"> · {subject.open} open</span> : null}
            <ol>
              {subject.parts.map((part) => (
                <li key={part.id}>
                  <a href={`#${anchor(subject.key, part.id)}`}>{part.title}</a>{' '}
                  <span className="kf-muted">({part.count})</span>
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Catalogue({ section }: { readonly section: CatalogueSection }) {
  return (
    <section className="kf-doc-section" data-section={section.objectType}>
      <h2 className="kf-doc-heading">
        {section.title} <span className="kf-muted">({section.count.toLocaleString('en-GB')})</span>
      </h2>
      <Items items={section.items} />
      {section.noLongerInScope > 0 ? (
        <p className="kf-panel-note">
          {section.noLongerInScope === 1
            ? 'One record compiled here is no longer yours to read; it is not shown.'
            : `${String(section.noLongerInScope)} records compiled here are no longer yours to read; they are not shown.`}
        </p>
      ) : null}
      {section.next === null ? null : (
        <p className="kf-more">
          <Link
            href={`/master-document?type=${encodeURIComponent(section.objectType)}&from=${encodeURIComponent(section.next)}`}
          >
            Show more
          </Link>
        </p>
      )}
    </section>
  );
}

function TitleBlock({ document }: { readonly document: MasterDocument }) {
  const { reader, scope, claim } = document;
  const who = [reader.name ?? 'You', reader.role].filter((w) => w !== null).join(', ');
  return (
    <dl className="kf-facts kf-md-titleblock">
      <div>
        <dt>Whose view</dt>
        <dd data-reader="">{who}</dd>
      </div>
      <div>
        <dt>As of</dt>
        <dd>
          <time dateTime={document.asOf}>{instant(document.asOf)}</time>
        </dd>
      </div>
      {claim.status === 'compiled' ? (
        <>
          <div>
            <dt>Covers</dt>
            <dd data-covers={scope.covers}>
              {records(scope.covers)}, put together {formatDate(claim.lastCompiledAt)}
            </dd>
          </div>
          <div>
            <dt>Up to date</dt>
            <dd>
              {claim.currency === 'current'
                ? 'Yes — nothing it depends on has changed'
                : 'Not known — records may have changed since'}
            </dd>
          </div>
        </>
      ) : null}
      {claim.status === 'compiled' ? (
        <div>
          <dt>Since you last read</dt>
          {document.since === null ? (
            <dd data-since="">First reading here: changes from now on will be marked</dd>
          ) : (
            <dd
              data-since={document.since.cursor}
              data-since-changed={document.since.changed}
              data-since-added={document.since.added}
              data-since-left={document.since.left}
            >
              <time dateTime={document.since.cursor}>{instant(document.since.cursor)}</time>:{' '}
              {document.since.changed} changed, {document.since.added} added to your view
              {document.since.left > 0
                ? `, ${String(document.since.left)} no longer in it — counted, never named`
                : ''}
            </dd>
          )}
        </div>
      ) : null}
      <div>
        <dt>Withheld</dt>
        <dd data-withheld={scope.withheld}>
          {scope.withheld === 0
            ? 'None: nothing you could be granted here is left out'
            : `${records(scope.withheld)} you could be granted, and are not — counted, never named`}
        </dd>
      </div>
      {scope.noLongerInScope > 0 ? (
        <div>
          <dt>No longer yours</dt>
          <dd data-no-longer={scope.noLongerInScope}>
            {records(scope.noLongerInScope)} put together here you may no longer read — not shown
          </dd>
        </div>
      ) : null}
      {claim.status === 'compiled' ? (
        <div>
          <dt>Open</dt>
          <dd data-open-count={document.open}>
            {document.open === 0 ? 'Nothing open' : `${String(document.open)} open`}
            {document.needsYou > 0 ? ` · ${String(document.needsYou)} need you` : ''}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

export default async function MasterDocumentPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const one = (name: string, pattern: RegExp): string | undefined => {
    const value = query[name];
    return typeof value === 'string' && pattern.test(value) ? value : undefined;
  };
  const subjectKey = one('subject', SUBJECT);
  const part = one('part', TYPE);
  const paging = subjectKey !== undefined && part !== undefined;
  const type = paging ? undefined : one('type', TYPE);
  const after = paging ? one('after', UUID) : undefined;
  const from = type === undefined ? undefined : one('from', /^\d{1,9}$/);
  const compiled = typeof query['compiled'] === 'string' ? OUTCOME[query['compiled']] : undefined;
  const caller = await webCaller('/master-document');
  const cursor = parseReadCursor((await cookies()).get(readCursorCookie(caller))?.value);
  const exported = typeof query['export'] === 'string' ? EXPORTED[query['export']] : undefined;
  const read = query['read'] === '1';
  const document = await getMasterDocument(caller, {
    ...(cursor === undefined ? {} : { since: cursor }),
    ...(paging ? { subject: subjectKey, part } : {}),
    ...(type === undefined ? {} : { type }),
    ...(after === undefined ? {} : { after }),
    ...(from === undefined ? {} : { from }),
  });
  const key = `web-compile-${randomUUID()}`;
  const whole = !paging && type === undefined;
  // Only a first visit compiles by itself: after any outcome (even a refusal) the person decides.
  const autoCompile = document.claim.status === 'missing' && whole && compiled === undefined;
  const outline = document.outline;
  return (
    <main className="kf-page kf-page-reading kf-md">
      <header className="kf-doc-header">
        <p className="kf-md-kicker">Master document</p>
        <h1 className="kf-title">{document.reader.organization ?? 'Your organization'}</h1>
        <p className="kf-lede">Everything you can see here, in one document, as it stands.</p>
        {compiled === undefined ? null : (
          <p role="status" className="kf-notice">
            {compiled}
          </p>
        )}
        {exported === undefined ? null : (
          <p role="status" className="kf-notice" data-export-refused="">
            {exported}
          </p>
        )}
        {read ? (
          <p role="status" className="kf-notice" data-marked-read="">
            Marked as read. What changes from now on will be marked.
          </p>
        ) : null}
        {autoCompile ? (
          <AutoCompile idempotencyKey={key} />
        ) : (
          <>
            <TitleBlock document={document} />
            <div className="kf-md-actions">
              <form action={compileNow} className="kf-inline-form">
                <input type="hidden" name="idempotencyKey" value={key} />
                <PendingButton pendingLabel="Refreshing…">Refresh</PendingButton>
              </form>
              {document.claim.status === 'compiled' ? (
                <>
                  <form action={markRead} className="kf-inline-form">
                    <input type="hidden" name="asOf" value={document.asOf} />
                    <PendingButton pendingLabel="Marking…">Mark as read</PendingButton>
                  </form>
                  {outline?.status === 'ready' ? (
                    <p className="kf-md-downloads">
                      Download:{' '}
                      <a href="/master-document/export?format=pdf" data-download="pdf" download>
                        PDF
                      </a>{' '}
                      ·{' '}
                      <a
                        href="/master-document/export?format=markdown"
                        data-download="markdown"
                        download
                      >
                        Markdown
                      </a>
                    </p>
                  ) : null}
                </>
              ) : null}
            </div>
            {cursor === undefined && document.claim.status === 'compiled' ? (
              <StartReading asOf={document.asOf} />
            ) : null}
          </>
        )}
      </header>

      {whole ? null : (
        <p className="kf-md-actions">
          <Link href="/master-document">Back to the whole document</Link>
        </p>
      )}

      {whole && outline?.status === 'ready' && outline.subjects.length > 0 ? (
        <Contents subjects={outline.subjects} />
      ) : null}

      {whole && document.overview !== null ? (
        <section className="kf-doc-overview" data-panel="overview" aria-labelledby="md-ov">
          <h2 id="md-ov" className="kf-doc-heading">
            {document.overview.title}
          </h2>
          <p className="kf-md-generated" data-generated="">
            Generated from the records you can read. Each sentence links to the record it is drawn
            from.
          </p>
          <OverviewBody overview={overviewInWords(document.overview)} full={true} />
        </section>
      ) : null}

      {outline?.status === 'over_budget' ? (
        <p className="kf-notice" role="status" data-over-budget="">
          This document covers {records(outline.members)}, more than the{' '}
          {outline.budget.toLocaleString('en-GB')} it can arrange by subject at once, so it is
          listed by kind instead. Nothing is left out.
        </p>
      ) : null}

      {outline?.status === 'ready'
        ? outline.subjects.map((subject) => <Subject key={subject.key} subject={subject} />)
        : null}
      {document.catalogue.map((section) => (
        <Catalogue key={section.objectType} section={section} />
      ))}
    </main>
  );
}
