import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { isOpaqueReferenceToken } from '@kf/ml-registry/contracts';
import { getMlRuns, type MlRunList } from '../../../lib/api/ml-runs';
import { webCaller } from '../../../lib/session';
import { DateTime } from '../../components/date-time';
import { PendingButton } from '../../components/pending-button';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Model training runs' };

/**
 * `/ml/runs` — the model training runs the reader may read, newest first, each a link to its
 * metrics and lineage (`GET /ml/runs`). It used to be a form asking for two references nobody
 * could know without already having them, which is a dead end (SAS §24B). The form stays, folded,
 * for someone who was given a run's references by the training system.
 */
export default async function MlRunsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ error?: string }>;
}) {
  const caller = await webCaller('/ml/runs');
  const { error } = await searchParams;
  let list: MlRunList | 'unavailable';
  try {
    list = await getMlRuns(caller);
  } catch {
    list = 'unavailable';
  }

  async function openRun(formData: FormData): Promise<void> {
    'use server';
    const authorityId = String(formData.get('authorityId') ?? '').trim();
    const revisionId = String(formData.get('revisionId') ?? '').trim();
    if (!isOpaqueReferenceToken(authorityId) || !isOpaqueReferenceToken(revisionId)) {
      redirect('/ml/runs?error=invalid');
    }
    // Validated opaque tokens contain only RFC 3986 path-segment characters; interpolating the
    // canonical value avoids handing an already escaped segment back through Next redirect.
    const route = `/ml/runs/${authorityId}/revisions/${revisionId}`;
    await webCaller(route);
    redirect(route);
  }

  return (
    <main className="kf-page kf-page-narrow">
      <h1 className="kf-title">Model training runs</h1>
      <p className="kf-lede">
        Each run the training system recorded, with its metrics and what it was trained from. You
        see the runs your access reaches.
      </p>
      {list === 'unavailable' ? (
        <p role="status" className="kf-status kf-status-warning">
          The list of training runs could not be loaded just now. Try again in a minute.
        </p>
      ) : list.runs.length === 0 ? (
        <p role="status" className="kf-status kf-status-neutral" data-ml-runs="none">
          No training run has been recorded that you can see. Runs appear here once the training
          system registers them. <Link href="/">Back to Home</Link>
        </p>
      ) : (
        <>
          <ul className="kf-records" data-ml-runs={list.runs.length}>
            {list.runs.map((run) => (
              <li key={`${run.authorityId}/${run.revisionId}`} className="kf-record">
                <Link
                  className="kf-record-title"
                  href={`/ml/runs/${encodeURIComponent(run.authorityId)}/revisions/${encodeURIComponent(run.revisionId)}`}
                >
                  {run.authorityId}
                </Link>
                <span className="kf-record-meta">
                  <span>revision {run.revisionId}</span>
                  <span>
                    recorded <DateTime iso={run.recordedAt} />
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {list.more ? (
            <p className="kf-footnote">
              The newest {list.runs.length} are listed. To open an older one, use its references
              below.
            </p>
          ) : null}
        </>
      )}

      {/* Open when there is nothing to pick from, so the references are the way in. */}
      <details
        className="kf-filters"
        open={error !== undefined || list === 'unavailable' || list.runs.length === 0}
        style={{ marginTop: '2rem' }}
      >
        <summary>Open a run by its references</summary>
        {error === undefined ? null : (
          <p role="alert" aria-live="assertive" className="kf-status kf-status-error">
            Those references are not ones a run can have. Check them with whoever sent them.
          </p>
        )}
        <form action={openRun} style={{ display: 'grid', gap: '0.75rem' }}>
          <label>
            Run
            <input
              name="authorityId"
              aria-label="Run authority"
              required
              maxLength={128}
              placeholder="training-run:encoder-2026-08"
              className="kf-control"
            />
          </label>
          <label>
            Revision
            <input
              name="revisionId"
              aria-label="Run revision"
              required
              maxLength={128}
              placeholder="r01"
              className="kf-control"
            />
          </label>
          <PendingButton pendingLabel="Opening run…" className="kf-button-primary">
            Open run
          </PendingButton>
        </form>
      </details>
    </main>
  );
}
