import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ApiError } from '../../../../lib/api';
import {
  getPackReview,
  type PackRequirement,
  type PackReview,
  type PackRevision,
} from '../../../../lib/api/qualification';
import { roleWords } from '../../../../lib/auth/identity-label';
import { humanize } from '../../../../lib/vocabulary';
import { webCaller } from '../../../../lib/session';
import { DateTime } from '../../../components/date-time';
import {
  AUTHORITY_LABELS,
  CONSEQUENCE_LABELS,
  FORMAT_LABELS,
  MODE_LABELS,
  PART_LABELS,
  STAGE_LABELS,
} from '../new/pack-model';
import { acceptedByWords, closingWords, packStanding, WITHHELD_WORDS } from '../words';
import { approvePack, assignPack, findPeople } from './actions';
import { AssignForm } from './assign-form';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Qualification pack' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `/qualification/packs/:id` — one qualification pack, for the people who maintain, review and
 * approve it (ADR 0038 decisions 3, 4 and 13; SAS §24A).
 *
 * Who maintains it and how a person's qualification closes; every revision, with who drafted and
 * who approved it; and what the newest requires, requirement by requirement, in words — its
 * outcome, the evidence that counts, who accepts it, what goes wrong without it, the resources by
 * title, what it applies to, what comes first and the acts it holds back. Approving is offered
 * when the API says this reader may approve now; otherwise the page says why in words, and to the
 * person who drafted it, that someone else approves it. A reader who may not read the pack, or a
 * pack that does not exist, is the same 404.
 */
export default async function PackReviewPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ id: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const query = await searchParams;
  const done = typeof query['done'] === 'string' ? query['done'] : undefined;
  const refused = typeof query['refused'] === 'string' ? query['refused'] : undefined;
  const caller = await webCaller(`/qualification/packs/${id}`);
  let review: PackReview;
  try {
    review = await getPackReview(caller, id);
  } catch (error: unknown) {
    if (error instanceof ApiError && error.isRefusal) notFound();
    throw error;
  }
  const latest = review.revisions.at(-1)!;
  const standing = packStanding({ state: review.state, approvedAt: latest.approvedAt });
  const keys = new Map(review.requirements.map((r) => [r.key, r.outcome]));

  return (
    <main className="kf-page kf-page-reading">
      <p className="kf-footnote">
        <Link href="/qualification/packs">Qualification packs</Link>
      </p>
      <h1 className="kf-title">{review.title}</h1>
      <p className="kf-lede">
        <span className={`kf-badge ${standing.badge}`} data-pack-standing>
          {standing.words}
        </span>{' '}
        Revision {latest.revision}. Maintained by {roleWords(latest.ownerRole)}.{' '}
        {closingWords(latest)}
      </p>
      {done === undefined ? null : (
        <p role="status" className="kf-status kf-status-success" data-outcome="done">
          {done}
        </p>
      )}
      {refused === undefined ? null : (
        <p role="alert" className="kf-status kf-status-error" data-outcome="refused">
          {refused}
        </p>
      )}

      <section className="kf-panel" aria-labelledby="pack-approval" data-approval>
        <h2 id="pack-approval" className="kf-panel-title">
          Approval
        </h2>
        <Approval review={review} latest={latest} />
      </section>

      {review.assign ? (
        <section className="kf-panel" aria-labelledby="pack-assign" data-assign>
          <h2 id="pack-assign" className="kf-panel-title">
            Assign it to someone
          </h2>
          <p className="kf-footnote">
            The person sees it on their Start Here: what it requires, in order, and where each thing
            lives.
          </p>
          <AssignForm
            packId={review.packId}
            gestureId={randomUUID()}
            action={assignPack}
            findPeople={findPeople}
          />
        </section>
      ) : null}

      <section className="kf-panel" aria-labelledby="pack-requires">
        <h2 id="pack-requires" className="kf-panel-title">
          What it requires
        </h2>
        {review.parts.length > 0 ? (
          <p data-pack-includes>
            It includes what{' '}
            {review.parts.map((part, i) => (
              <span key={`${part.key}@${String(part.revision)}`}>
                {i === 0 ? '' : i === review.parts.length - 1 ? ' and ' : ', '}
                {part.title ?? 'an approved pack'}
              </span>
            ))}{' '}
            already {review.parts.length === 1 ? 'requires' : 'require'}.
          </p>
        ) : null}
        <ol className="kf-pack-requirements" data-requirements={review.requirements.length}>
          {review.requirements.map((r) => (
            <Requirement key={r.key} requirement={r} outcomes={keys} />
          ))}
        </ol>
      </section>

      <section className="kf-panel" aria-labelledby="pack-history">
        <h2 id="pack-history" className="kf-panel-title">
          Revisions
        </h2>
        <ol className="kf-records" data-revisions={review.revisions.length}>
          {[...review.revisions].reverse().map((revision) => (
            <RevisionLine key={revision.revision} revision={revision} />
          ))}
        </ol>
      </section>
    </main>
  );
}

function name(person: { readonly name: string | null }, reader: boolean): string {
  if (reader) return 'you';
  return person.name ?? 'someone you cannot see';
}

function Approval({
  review,
  latest,
}: {
  readonly review: PackReview;
  readonly latest: PackRevision;
}) {
  if (latest.approvedAt !== null && latest.approvedBy !== null) {
    return (
      <p data-approved>
        Approved by {name(latest.approvedBy, false)} on <DateTime iso={latest.approvedAt} />.
        Drafted by {name(latest.draftedBy, latest.draftedByReader)}.
      </p>
    );
  }
  if (review.approve.available) {
    return (
      <form action={approvePack} className="kf-record-gestures" data-gesture="approve">
        <p>
          Drafted by {name(latest.draftedBy, false)} on <DateTime iso={latest.draftedAt} />.
          Approving it is your decision as a person with the authority to approve packs: once
          approved, people can be assigned it, and its requirements hold until a newer revision
          replaces them.
        </p>
        <input type="hidden" name="packId" value={review.packId} />
        <input type="hidden" name="gestureId" value={randomUUID()} />
        <p>
          <button type="submit" className="kf-button kf-button-primary">
            Approve this pack
          </button>
        </p>
      </form>
    );
  }
  return (
    <p data-gesture="none" data-withheld={review.approve.reason ?? 'unknown'}>
      Drafted by {name(latest.draftedBy, latest.draftedByReader)} on{' '}
      <DateTime iso={latest.draftedAt} />.{' '}
      {review.approve.reason === null
        ? 'Approving is not offered to you.'
        : WITHHELD_WORDS[review.approve.reason]}
    </p>
  );
}

function Requirement({
  requirement: r,
  outcomes,
}: {
  readonly requirement: PackRequirement;
  readonly outcomes: ReadonlyMap<string, string>;
}) {
  const after = r.prerequisites.map((key) => outcomes.get(key) ?? 'an included requirement');
  return (
    <li className="kf-pack-requirement" data-requirement-item>
      <p className="kf-record-title">{r.outcome}</p>
      <dl className="kf-pack-facts">
        <dt>Stage</dt>
        <dd>{STAGE_LABELS[r.stage]}</dd>
        <dt>Evidence that counts</dt>
        <dd>{MODE_LABELS[r.mode]}</dd>
        <dt>Accepted by</dt>
        <dd>{acceptedByWords(r.acceptedBy)}</dd>
        <dt>Mandatory</dt>
        <dd>{r.mandatory ? 'Yes' : 'No, it is optional'}</dd>
        {r.consequence === null ? null : (
          <>
            <dt>Without it</dt>
            <dd>
              {CONSEQUENCE_LABELS[r.consequence.kind as keyof typeof CONSEQUENCE_LABELS] ??
                r.consequence.kind}
              : {r.consequence.statement}
            </dd>
          </>
        )}
        <dt>Applies to</dt>
        <dd>
          {r.scope === null
            ? 'The whole organization'
            : (r.scope.title ?? 'A record you cannot read')}
        </dd>
        {r.resources.length === 0 ? null : (
          <>
            <dt>Resources</dt>
            <dd>
              <ul className="kf-pack-picked">
                {r.resources.map((resource) => (
                  <li key={resource.id}>
                    {resource.title === null ? (
                      (resource.label ?? 'A record you cannot read')
                    ) : (
                      <Link href={`/objects/${encodeURIComponent(resource.id)}`}>
                        {resource.label ?? resource.title}
                      </Link>
                    )}{' '}
                    <span className="kf-footnote">
                      revision {resource.revision},{' '}
                      {(
                        AUTHORITY_LABELS[
                          resource.authorityClass as keyof typeof AUTHORITY_LABELS
                        ] ?? resource.authorityClass
                      ).toLowerCase()}
                    </span>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {after.length === 0 ? null : (
          <>
            <dt>Comes after</dt>
            <dd>{after.join('; ')}</dd>
          </>
        )}
        {r.gates.length === 0 ? null : (
          <>
            <dt>Until it is met, the person may not</dt>
            <dd>{r.gates.map((a) => humanize(a)).join(', ')}</dd>
          </>
        )}
        {r.formats.length === 0 ? null : (
          <>
            <dt>Help can be given by</dt>
            <dd>
              {r.formats.map((f) => FORMAT_LABELS[f as keyof typeof FORMAT_LABELS] ?? f).join(', ')}
            </dd>
          </>
        )}
        <dt>Part</dt>
        <dd>
          {PART_LABELS[r.part]}
          {r.via === null ? '' : `, from ${r.via.title ?? 'an included pack'}`}
        </dd>
      </dl>
    </li>
  );
}

function RevisionLine({ revision }: { readonly revision: PackRevision }) {
  return (
    <li className="kf-record" data-revision={revision.revision}>
      <span className="kf-record-title">
        Revision {revision.revision}: {revision.title}
      </span>
      <span className="kf-record-meta">
        Drafted by {name(revision.draftedBy, revision.draftedByReader)} on{' '}
        <DateTime iso={revision.draftedAt} />.{' '}
        {revision.approvedBy === null || revision.approvedAt === null ? (
          'Not approved.'
        ) : (
          <>
            Approved by {name(revision.approvedBy, false)} on <DateTime iso={revision.approvedAt} />
            {revision.approvedByItsDrafter
              ? ', who also drafted it: a later revision replacing an approved one is approved by the person who writes it.'
              : '.'}
          </>
        )}
      </span>
    </li>
  );
}
