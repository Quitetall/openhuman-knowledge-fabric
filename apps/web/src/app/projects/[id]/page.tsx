/**
 * The project cockpit.
 *
 * What someone actually needs to see about a project: where it is in its lifecycle, what work
 * is under it, how much of that work has been ACCEPTED, and the full chain of who did what.
 *
 * Two things it deliberately does not do. It never shows a percentage it was not given — a
 * project with no packages reads as "no work packages yet", not "0%". And it renders no
 * editable field: every change on this page is a named action, because a form that PATCHes a
 * status is a form that moves a controlled record without an actor, a reason or an audit
 * event.
 */

import { get, parseHistoryView, parseProjectView } from '../../../lib/api';
import type { Metadata } from 'next';
import { cache } from 'react';
import { formatInstant, formatProgress } from '@kf/ui';
import { ActionPanel } from './action-panel';
import { readRecord, recordMetadata } from '../../../lib/record-read';
import { webCaller } from '../../../lib/session';
import { Badge } from '../../components/badge';
import { DateTime } from '../../components/date-time';
import { plainLabel } from '../../../lib/vocabulary';

/**
 * The project and its history, read once per request for the tab title and the page alike. A
 * malformed, unknown or withheld id is a 404 — the API answers every "no" as one, whichever it
 * was — and any other failure is thrown to error.tsx, which repeats nothing a database said
 * (lib/record-read.ts).
 */
const readProject = cache(async (id: string) =>
  readRecord(id, async () => {
    const caller = await webCaller(`/projects/${id}`);
    const encoded = encodeURIComponent(id);
    const [project, history] = await Promise.all([
      get(`/projects/${encoded}`, caller, parseProjectView),
      get(`/objects/${encoded}/history`, caller, parseHistoryView),
    ]);
    return { project, history };
  }),
);

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return recordMetadata('Project', async () => (await readProject(id)).project.title);
}

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ refused?: string }>;
}) {
  const { id } = await params;
  const { refused } = await searchParams;
  const { project, history } = await readProject(id);

  return (
    <main style={{ maxWidth: '52rem', margin: '0 auto', padding: '3rem 1.5rem' }}>
      {/* The enterprise identifier where one is allocated (§7.1). The record's id is a key, not a
          name, so it waits under Technical details at the foot of the page. */}
      {(project.project_code ?? project.enterprise_id) === null ? null : (
        <p className="kf-note" style={{ margin: 0 }}>
          {project.project_code ?? project.enterprise_id}
        </p>
      )}
      <h1 style={{ fontSize: '1.5rem', margin: '0.25rem 0 0.5rem' }}>{project.title}</h1>
      <Badge state={project.lifecycle_state} />

      <p style={{ marginTop: '1rem' }}>{project.objective}</p>

      <h2 style={{ fontSize: '1rem', marginTop: '2rem' }}>Progress</h2>
      <p style={{ margin: 0 }}>{formatProgress(project.progress)}</p>
      <p className="kf-note" style={{ marginTop: 'calc(var(--kf-space) * 0.25)' }}>
        Counted from the work packages that were accepted or waived. Not from spending, not from
        elapsed time, and not from a number anyone typed.
      </p>

      <h2 style={{ fontSize: '1rem', marginTop: '2rem' }}>Work packages</h2>
      {project.packages.length === 0 ? (
        <p className="kf-muted">None yet.</p>
      ) : (
        <div className="kf-table-scroll" tabIndex={0} aria-label="Work packages table">
          <table aria-label="Work packages" style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--kf-rule)' }}>
                <th style={{ padding: '0.4rem 0.5rem 0.4rem 0', width: '3rem' }}>#</th>
                <th style={{ padding: '0.4rem 0.5rem' }}>Package</th>
                <th style={{ padding: '0.4rem 0.5rem' }}>State</th>
              </tr>
            </thead>
            <tbody>
              {project.packages.map((p) => (
                <tr key={p.id} style={{ borderBottom: '1px solid var(--kf-rule)' }}>
                  <td style={{ padding: '0.4rem 0.5rem 0.4rem 0' }}>{p.sequence_no}</td>
                  <td style={{ padding: '0.4rem 0.5rem' }}>
                    {p.title}
                    <div className="kf-footnote">{p.acceptance_criterion}</div>
                  </td>
                  <td style={{ padding: '0.4rem 0.5rem' }}>
                    <Badge state={p.lifecycle_state} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={{ fontSize: '1rem', marginTop: '2rem' }}>Actions</h2>
      {refused === undefined ? null : (
        <p role="alert" aria-live="assertive" className="kf-status kf-status-error">
          {/* The last attempt was refused. Shown here rather than swallowed, because a form
              that appears to do nothing is indistinguishable from one that worked. */}
          <strong>Refused.</strong> {refused}
        </p>
      )}
      <ActionPanel
        objectId={project.id}
        path={`/projects/${project.id}`}
        state={project.lifecycle_state}
        rowVersion={project.row_version}
      />

      <h2 style={{ fontSize: '1rem', marginTop: '2rem' }}>History</h2>
      <p className="kf-note" style={{ marginTop: 0 }}>
        Every controlled change, in order: when, what, and who.
      </p>
      <div className="kf-table-scroll" tabIndex={0} aria-label="Project history table">
        <table
          aria-label="Project history"
          style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.9rem' }}
        >
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--kf-rule)' }}>
              <th style={{ padding: '0.4rem 0.5rem 0.4rem 0' }}>When</th>
              <th style={{ padding: '0.4rem 0.5rem' }}>What happened</th>
              <th style={{ padding: '0.4rem 0.5rem' }}>Who</th>
            </tr>
          </thead>
          <tbody>
            {history.events.map((e) => (
              <tr key={e.seq} style={{ borderBottom: '1px solid var(--kf-rule)' }}>
                <td style={{ padding: '0.4rem 0.5rem 0.4rem 0' }}>
                  <DateTime iso={e.recorded_at} />
                </td>
                <td style={{ padding: '0.4rem 0.5rem' }}>
                  {plainLabel('act', e.action_type)}
                  {e.reason === null ? null : <div className="kf-footnote">{e.reason}</div>}
                </td>
                <td style={{ padding: '0.4rem 0.5rem' }}>
                  {e.actor_name ?? 'Someone whose name you cannot see'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Identifiers are shown only on request (SAS §24B): the record's id and each change's
          digest, which chains it to the one before. */}
      <details className="kf-technical" style={{ marginTop: '2rem' }}>
        <summary>Technical details</summary>
        <p className="kf-note">
          Record id <code>{project.id}</code>
        </p>
        <ol className="kf-note" style={{ paddingLeft: '1.25rem', overflowWrap: 'anywhere' }}>
          {history.events.map((e) => (
            <li key={e.seq}>
              {formatInstant(e.recorded_at)} <code>{e.digest}</code>
            </li>
          ))}
        </ol>
      </details>
    </main>
  );
}
