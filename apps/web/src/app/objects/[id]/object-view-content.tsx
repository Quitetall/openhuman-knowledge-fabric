/**
 * The Object View's body: a projection Result rendered generically, the same for every object
 * type. Separate from the page so what it shows can be rendered and checked without a server.
 *
 * It reads as a document (SAS §24B): the title, then what kind of record it is and where it
 * stands, then whether anybody has checked it; the record's own fields, each once, in words; what
 * it links to; its history as sentences. Codes, ids, digests, access grants and the projection it
 * was read from are all still on the page, under one closed "Technical details" at the bottom,
 * because a person need not be technical and identifiers are shown only on request.
 *
 * Whether each record has been verified is stated where the record appears — under the title for
 * the subject, beside each related record — by the same chip search and the dashboard use: told
 * apart by glyph, word and border, not by colour alone (KF-SAS-RQ-229). Under its history, a person
 * who may verify it gets one Verify button; one who may not is told why in words. Nothing on the
 * page is an act written as text: a kind of record whose working controls live on its own page
 * (a controlled document, a project, a qualification record) links there.
 */

import type { ObjectView } from '../../../lib/api';
import type { RecordStanding } from '../../../lib/api/record-standing';
import { CLASSIFICATION_SHORT } from '../../../lib/auth/identity-label';
import { humanize, plainLabel } from '../../../lib/vocabulary';
import { DateTime } from '../../components/date-time';
import { RecordHistory } from '../../components/record-history';
import { RecordVerify } from '../../components/record-verify';
import type { VerifyOutcomeKey } from '../../components/record-verify-outcome';
import { VerificationChip } from '../../components/state-chip';
import { ArtifactPanel, type ArtifactPanelData } from './artifact-panel';
import { overviewFields } from './object-fields';

/**
 * The kinds of record whose own page holds their working controls: there, every change is a
 * form that performs the act. This page links to it rather than list the acts as text.
 */
const OWN_PAGE: Readonly<Record<string, { readonly path: string; readonly words: string }>> = {
  controlled_document: {
    path: '/documents/',
    words: 'to review it, change its lifecycle or download its source.',
  },
  initiative_project: { path: '/projects/', words: 'to see its progress and work on it.' },
  qualification_record: {
    path: '/qualification/',
    words: 'to credit evidence, withdraw it or supersede it.',
  },
};

/** The one-click Verify, as the page hands it over: the API's answer and the server action. */
export interface RecordVerifyData {
  readonly standing: RecordStanding | undefined;
  readonly outcome?: VerifyOutcomeKey;
  readonly action: (form: FormData) => Promise<void>;
}

/**
 * `artifact` is the one type-specific addition: an artifact IS a file, and a page that showed its
 * metadata rows without a way to open the file would describe the record without reaching it.
 */
export function ObjectViewContent({
  view,
  artifact,
  verify,
}: {
  readonly view: ObjectView;
  readonly artifact?: ArtifactPanelData;
  /** Read live, so it can be newer than the projection: the header follows it when present. */
  readonly verify?: RecordVerifyData;
}) {
  const { subject } = view;
  const byId = new Map(view.relationships.map((m) => [m.objectId, m]));
  const titles = new Map<string, string>();
  for (const m of [subject, ...view.relationships]) {
    if (m.title !== undefined) titles.set(m.objectId, m.title);
  }
  const fields = overviewFields(subject, titles);
  const kind = plainLabel('kind', subject.objectType);
  const standing = [
    kind,
    ...(subject.lifecycleState === undefined ? [] : [plainLabel('state', subject.lifecycleState)]),
    CLASSIFICATION_SHORT[subject.classification] ?? humanize(subject.classification),
  ].join(' · ');

  return (
    <main className="kf-page kf-page-reading">
      <header className="kf-doc-header" data-record-header="">
        <h1 className="kf-title">{subject.title ?? kind}</h1>
        <p className="kf-lede" data-record-standing="">
          {standing}
        </p>
        <p style={{ margin: 0 }}>
          <VerificationChip verification={verify?.standing?.verification ?? subject.verification} />
        </p>
      </header>

      {artifact === undefined ? null : <ArtifactPanel view={view} data={artifact} />}

      <section className="kf-doc-section" aria-labelledby="record-overview">
        <h2 id="record-overview" className="kf-doc-heading">
          Overview
        </h2>
        {fields.plain.length === 0 ? (
          <p className="kf-muted">Nothing more to show about this record.</p>
        ) : (
          <dl className="kf-fields" data-overview="plain">
            {fields.plain.map((row, index) => (
              <div key={`${row.key}:${index}`} style={{ display: 'contents' }}>
                <dt>{row.label}</dt>
                <dd>
                  {row.dateTime !== undefined ? (
                    <DateTime iso={row.dateTime} />
                  ) : row.href === undefined ? (
                    row.value
                  ) : (
                    <a href={row.href}>{row.value}</a>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section className="kf-doc-section" aria-labelledby="record-relationships">
        <h2 id="record-relationships" className="kf-doc-heading">
          Relationships
        </h2>
        {view.edges.length === 0 ? (
          <p className="kf-muted">Nothing links to or from this record.</p>
        ) : (
          <ul className="kf-statements">
            {view.edges.map((edge) => {
              const outgoing = edge.sourceId === subject.objectId;
              const otherId = outgoing ? edge.targetId : edge.sourceId;
              const other = byId.get(otherId);
              const relation = humanize(edge.relationType);
              const link = (
                <a href={`/objects/${encodeURIComponent(otherId)}`}>
                  {other === undefined
                    ? 'Another record'
                    : (other.title ?? plainLabel('kind', other.objectType))}
                </a>
              );
              return (
                <li
                  key={`${edge.relationType}:${edge.sourceId}:${edge.targetId}`}
                  className="kf-statement"
                >
                  {outgoing ? (
                    <>
                      {relation} {link}
                    </>
                  ) : (
                    <>
                      {link} {relation.toLowerCase()} this record
                    </>
                  )}
                  {other === undefined ? null : (
                    <>
                      <span className="kf-muted"> · {plainLabel('kind', other.objectType)}</span>{' '}
                      <VerificationChip verification={other.verification} />
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="kf-doc-section" aria-labelledby="record-history">
        <h2 id="record-history" className="kf-doc-heading">
          History
        </h2>
        <RecordHistory events={view.history} />
      </section>

      {verify === undefined ? null : (
        <RecordVerify
          recordId={subject.objectId}
          returnTo={`/objects/${encodeURIComponent(subject.objectId)}`}
          standing={verify.standing}
          {...(verify.outcome === undefined ? {} : { outcome: verify.outcome })}
          action={verify.action}
        />
      )}

      {OWN_PAGE[subject.objectType] === undefined ? null : (
        <p className="kf-doc-section" data-record-own-page="">
          <a href={`${OWN_PAGE[subject.objectType]!.path}${encodeURIComponent(subject.objectId)}`}>
            Open its own page
          </a>{' '}
          {OWN_PAGE[subject.objectType]!.words}
        </p>
      )}

      <details className="kf-explainer kf-doc-section" data-overview="technical">
        <summary>Technical details</summary>
        <dl className="kf-fields">
          <dt>Record ID</dt>
          <dd>
            <code>{subject.objectId}</code>
          </dd>
          <dt>Kind</dt>
          <dd>
            <code>{subject.objectType}</code>
          </dd>
          {subject.lifecycleState === undefined ? null : (
            <>
              <dt>State</dt>
              <dd>
                <code>{subject.lifecycleState}</code>
              </dd>
            </>
          )}
          <dt>Classification</dt>
          <dd>
            <code>{subject.classification}</code>
          </dd>
          <dt>Content digest</dt>
          <dd>
            <code>{subject.contentDigest}</code>
          </dd>
          {fields.technical.map((row, index) => (
            <div key={`${row.key}:${index}`} style={{ display: 'contents' }}>
              <dt>
                {row.label} <code className="kf-code">{row.key}</code>
              </dt>
              <dd>
                <code>{row.value}</code>
              </dd>
            </div>
          ))}
        </dl>
        {view.history.length === 0 ? null : (
          <>
            <h3 className="kf-overview-heading">History as recorded</h3>
            <ol className="kf-statements" data-technical="history">
              {view.history.map((event) => (
                <li key={event.seq} className="kf-statement">
                  Event <code>{event.seq}</code>: <code>{event.action_type}</code> by{' '}
                  <code>{event.actor_id}</code> at <code>{event.recorded_at}</code>
                </li>
              ))}
            </ol>
          </>
        )}
        {view.edges.length === 0 ? null : (
          <>
            <h3 className="kf-overview-heading">Relationships as recorded</h3>
            <ul className="kf-statements" data-technical="edges">
              {view.edges.map((edge) => (
                <li
                  key={`${edge.relationType}:${edge.sourceId}:${edge.targetId}`}
                  className="kf-statement"
                >
                  <code>{edge.sourceId}</code> <code>{edge.relationType}</code>{' '}
                  <code>{edge.targetId}</code>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="kf-footnote" data-technical="projection">
          Projection <code>{view.projectionDigest}</code> over corpus{' '}
          <code>{view.corpusDigest}</code>
        </p>
      </details>
    </main>
  );
}
