import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import {
  modeLabel,
  statusLabel,
  type Blocker,
  type RequirementStatus,
  type StartHere,
  type StartHereItem,
} from '../../lib/api/qualification';
import { roleWords } from '../../lib/auth/identity-label';
import { plainLabel } from '../../lib/vocabulary';
import { acknowledgeRequirement, submitRequirementEvidence } from '../start-here/actions';
import { DateTime } from './date-time';

/**
 * Start Here: a person's qualification as the protocol's five stages (ADR 0038 decisions 1 and
 * 11; ADR 0040 decision 12; KF-SAS-RQ-275).
 *
 * It renders the API's generated page and nothing else: every status shown resolves to a
 * requirement and its evidence, and the digest at the foot is the page's own, so what a person
 * saw can be regenerated from the record and compared. Nothing here branches on a role or a
 * title — the five stages are the same for everyone, and only the requirements inside them differ.
 *
 * State is shown by form: a glyph, a word and a border style per status (decision 11), so it
 * reads the same in greyscale. Anything blocked says it is the organization's to fix, names the
 * contact, and never reads as the person's failure (RQ-261).
 *
 * `as="self"` offers the person's own gestures: acknowledging what is theirs to acknowledge, and
 * naming a record as evidence, which they find by searching their own records and pick from the
 * list (`picker`; the search runs under their grants, so nothing they cannot read is offered).
 * `as="other"` is the same page for their contact, or for someone who may credit it, who credits
 * from Needs you.
 *
 * In words throughout (SAS §24B): a requirement another waits on is named by what it asks, a
 * resource by its label, a reviewer by their role's name, and the page's digest is under
 * Technical details.
 */

/** A search for evidence on one requirement, and what it found under the person's grants. */
export interface EvidencePicker {
  /** `<recordId>:<requirementKey>`: the one item the search was for. */
  readonly target: string;
  readonly query: string;
  readonly found:
    | 'failed'
    | readonly {
        readonly id: string;
        readonly title: string;
        readonly kind: string;
        readonly state: string;
      }[];
}

const AUTHORITY_CLASS: Readonly<Record<string, string>> = {
  normative: 'the rule to follow',
  reference: 'for reference',
  learning: 'to learn from',
};

const GLYPH: Readonly<Record<RequirementStatus, string>> = {
  satisfied: '✓',
  open: '○',
  submitted: '◐',
  gap_revised: '△',
  blocked_on_organization: '⊘',
};

function StatusChip({ status }: { readonly status: RequirementStatus }) {
  return (
    <span className={`kf-chip kf-sh-status kf-sh-${status}`} data-status={status}>
      <span aria-hidden="true" className="kf-chip-glyph">
        {GLYPH[status]}
      </span>
      {statusLabel(status)}
    </span>
  );
}

function BlockerLine({
  blocker,
  contact,
  item,
}: {
  readonly blocker: Blocker;
  readonly contact: string;
  readonly item: StartHereItem;
}) {
  const resource =
    blocker.kind === 'reviewer_unavailable'
      ? undefined
      : (item.resources.find((r) => r.id === blocker.resourceId)?.label ?? null);
  const named = resource === null || resource === undefined ? 'a resource it needs' : resource;
  const what =
    blocker.kind === 'reviewer_unavailable'
      ? blocker.authority.startsWith('role:')
        ? `nobody here yet holds the role that accepts this evidence (${roleWords(blocker.authority.slice('role:'.length))})`
        : 'nobody here can accept this evidence yet'
      : blocker.kind === 'resource_missing'
        ? `${named} no longer exists`
        : `you are not yet granted ${named}`;
  return (
    <li data-blocker={blocker.kind}>
      Blocked on the organization: {what}. This is the organization’s to fix, not yours; {contact}{' '}
      has been named to help.
    </li>
  );
}

function Item({
  item,
  recordId,
  contact,
  person,
  outcomes,
  picker,
}: {
  readonly item: StartHereItem;
  readonly recordId: string;
  readonly contact: string;
  readonly person: boolean;
  /** Every requirement's outcome on this page, by key, to name what an item waits on. */
  readonly outcomes: ReadonlyMap<string, string>;
  readonly picker: EvidencePicker | undefined;
}) {
  const readable = item.resources.find((r) => r.reach === 'readable');
  const canAcknowledge =
    person &&
    item.mode === 'acknowledge' &&
    item.acceptedBy === 'self' &&
    (item.status === 'open' || item.status === 'gap_revised') &&
    readable !== undefined;
  const canSubmit =
    person &&
    item.mode !== 'acknowledge' &&
    (item.status === 'open' || item.status === 'gap_revised' || item.status === 'submitted');
  return (
    <li className="kf-sh-item" data-requirement={item.key} data-status={item.status}>
      <div className="kf-sh-item-head">
        <StatusChip status={item.status} />
        <span className="kf-sh-mode">{modeLabel(item.mode)}</span>
        {item.mandatory ? null : <span className="kf-sh-optional">optional</span>}
      </div>
      <p className="kf-sh-outcome">{item.outcome}</p>
      {item.consequence === null ? null : (
        <p className="kf-sh-consequence">
          <span className="kf-sh-label">Without it ({item.consequence.kind}):</span>{' '}
          {item.consequence.statement}
        </p>
      )}
      {item.resources.length === 0 ? null : (
        <ul className="kf-sh-resources">
          {item.resources.map((resource) => (
            <li key={resource.id} data-reach={resource.reach}>
              {resource.reach === 'readable' ? (
                <Link href={`/objects/${resource.id}`}>
                  {resource.label ?? 'Open the resource'}
                </Link>
              ) : (
                <span>{resource.label ?? 'A resource you cannot open yet'}</span>
              )}{' '}
              <span className="kf-muted">
                — {AUTHORITY_CLASS[resource.authorityClass] ?? 'a resource'}, revision{' '}
                {resource.revision}
              </span>
            </li>
          ))}
        </ul>
      )}
      {item.blockers.length === 0 ? null : (
        <ul className="kf-sh-blockers">
          {item.blockers.map((blocker) => (
            <BlockerLine
              key={JSON.stringify(blocker)}
              blocker={blocker}
              contact={contact}
              item={item}
            />
          ))}
        </ul>
      )}
      {item.awaiting.length === 0 ? null : (
        <p className="kf-muted">
          After: {item.awaiting.map((key) => outcomes.get(key) ?? 'another requirement').join('; ')}
        </p>
      )}
      {item.evidence === null ? null : (
        <p className="kf-sh-evidence">
          {item.status === 'gap_revised' ? (
            `Credited at revision ${String(item.evidence.revision)}; the requirement has since changed what it asks (revision ${String(item.revision)}).`
          ) : (
            <>
              Credited at revision {String(item.evidence.revision)} on{' '}
              <DateTime iso={item.evidence.creditedAt} />
            </>
          )}
          {item.evidence.evidenceObjectId === null ? null : (
            <>
              {' '}
              — <Link href={`/objects/${item.evidence.evidenceObjectId}`}>the evidence</Link>
            </>
          )}
        </p>
      )}
      {item.submitted.length === 0 ? null : (
        <p className="kf-sh-evidence">
          Submitted:{' '}
          {item.submitted.map((submission, index) => (
            <span key={submission.id}>
              {index === 0 ? null : ', '}
              <Link href={`/objects/${submission.evidenceObjectId}`}>
                {item.submitted.length === 1 ? 'the record' : `record ${String(index + 1)}`}
              </Link>
            </span>
          ))}{' '}
          — a reviewer credits it from Needs you.
        </p>
      )}
      {canAcknowledge ? (
        <form action={acknowledgeRequirement} className="kf-inline-form">
          <input type="hidden" name="recordId" value={recordId} />
          <input type="hidden" name="requirementKey" value={item.key} />
          <input type="hidden" name="evidenceObjectId" value={readable.id} />
          <input type="hidden" name="idempotencyKey" value={`web-ack-${randomUUID()}`} />
          <button type="submit" className="kf-button">
            I have received and reviewed it
          </button>
        </form>
      ) : null}
      {canSubmit ? (
        <EvidenceSearch
          recordId={recordId}
          item={item}
          picker={picker?.target === `${recordId}:${item.key}` ? picker : undefined}
        />
      ) : null}
    </li>
  );
}

/**
 * Find the record that shows a requirement and pick it: a search of the person's own records (a
 * GET to this page, so it works without JavaScript), then the records found, one chosen, sent as
 * evidence. Submitting credits nothing; a reviewer does, from Needs you.
 */
function EvidenceSearch({
  recordId,
  item,
  picker,
}: {
  readonly recordId: string;
  readonly item: StartHereItem;
  readonly picker: EvidencePicker | undefined;
}) {
  const target = `${recordId}:${item.key}`;
  const anchor = `evidence-${recordId}-${item.key}`.replaceAll(/[^A-Za-z0-9_-]/g, '-');
  return (
    <div className="kf-sh-submit" id={anchor} data-evidence-picker>
      <form action={`/start-here#${anchor}`} method="get" role="search" className="kf-inline-form">
        <input type="hidden" name="find" value={target} />
        <label>
          Find the record that shows it
          <input
            name="q"
            type="search"
            required
            maxLength={200}
            defaultValue={picker?.query ?? ''}
            placeholder="Words from its title or text"
            className="kf-control"
            autoComplete="off"
          />
        </label>
        <button type="submit" className="kf-button">
          Find
        </button>
      </form>
      {picker === undefined ? null : picker.found === 'failed' ? (
        <p role="status" className="kf-status kf-status-warning">
          Search isn’t working right now. Try again in a minute.
        </p>
      ) : picker.found.length === 0 ? (
        <p role="status" className="kf-muted" data-found="0">
          Nothing you can read matches “{picker.query}”. Try other words.
        </p>
      ) : (
        <form action={submitRequirementEvidence} data-found={picker.found.length}>
          <input type="hidden" name="recordId" value={recordId} />
          <input type="hidden" name="requirementKey" value={item.key} />
          <input type="hidden" name="idempotencyKey" value={`web-submit-${randomUUID()}`} />
          <fieldset className="kf-sh-choices">
            <legend>Choose the record that shows it</legend>
            {picker.found.map((found, index) => (
              <label key={found.id} className="kf-sh-choice">
                <input
                  type="radio"
                  name="evidenceObjectId"
                  value={found.id}
                  required
                  defaultChecked={index === 0 && picker.found.length === 1}
                />{' '}
                <span className="kf-record-title">{found.title}</span>{' '}
                <span className="kf-muted">
                  {plainLabel('kind', found.kind)}, {plainLabel('state', found.state).toLowerCase()}
                </span>
              </label>
            ))}
          </fieldset>
          <button type="submit" className="kf-button kf-button-primary">
            Submit as evidence
          </button>
        </form>
      )}
    </div>
  );
}

export function StartHereView({
  page,
  as,
  picker,
}: {
  readonly page: StartHere;
  readonly as: 'self' | 'other';
  readonly picker?: EvidencePicker | undefined;
}) {
  const contact = page.contact.name ?? 'your named contact';
  const outcomes = new Map(
    page.stages.flatMap((stage) => stage.items.map((item) => [item.key, item.outcome] as const)),
  );
  const done = page.stages.reduce((n, s) => n + s.done, 0);
  const total = page.stages.reduce((n, s) => n + s.total, 0);
  return (
    <article className="kf-sh" data-record={page.recordId} data-currency={page.currency}>
      <header className="kf-sh-header">
        <h2 className="kf-panel-title">{page.pack.title}</h2>
        <p className="kf-panel-note">
          {page.scope.title === null ? null : <>For {page.scope.title}. </>}
          {as === 'self' ? 'Your contact' : 'Contact'}: {contact}. {done} of {total} done
          {page.blocked.length > 0
            ? `; ${String(page.blocked.length)} blocked on the organization`
            : ''}
          .
        </p>
        <p className="kf-sh-state" data-state={page.currency}>
          {page.currency === 'qualified'
            ? 'Qualified.'
            : page.currency === 'qualified_with_gap'
              ? `Qualified; ${page.gaps.length === 1 ? 'a requirement has' : 'requirements have'} changed since (${page.gaps.map((key) => outcomes.get(key) ?? 'another requirement').join('; ')}), so only the acts ${page.gaps.length === 1 ? 'it gates wait for it' : 'they gate wait for them'}.`
              : page.currency === 'open'
                ? 'In progress. The stages are sections, not waiting rooms: start anywhere a prerequisite allows.'
                : `This record is ${page.currency}.`}
        </p>
      </header>
      {page.stages.map((stage) => (
        <section
          key={stage.id}
          className="kf-sh-stage"
          data-stage={stage.id}
          aria-labelledby={`sh-${page.recordId}-${stage.id}`}
        >
          <h3 id={`sh-${page.recordId}-${stage.id}`} className="kf-sh-stage-title">
            {stage.title}{' '}
            <span className="kf-muted">
              — {stage.question} ({stage.done} of {stage.total})
            </span>
          </h3>
          {stage.items.length === 0 ? (
            <p className="kf-muted">Nothing in this stage for this pack.</p>
          ) : (
            <ul className="kf-sh-items">
              {stage.items.map((item) => (
                <Item
                  key={item.key}
                  item={item}
                  recordId={page.recordId}
                  contact={contact}
                  person={as === 'self'}
                  outcomes={outcomes}
                  picker={as === 'self' ? picker : undefined}
                />
              ))}
            </ul>
          )}
        </section>
      ))}
      <p className="kf-footnote" data-digest={page.digest}>
        Generated from {as === 'self' ? 'your' : 'the'} record and pack revision{' '}
        {page.pack.revision}; never edited.
      </p>
      <details className="kf-technical">
        <summary>Technical details</summary>
        <p className="kf-note" style={{ overflowWrap: 'anywhere' }}>
          This page’s digest, to compare with a regenerated copy: <code>{page.digest}</code>
        </p>
      </details>
    </article>
  );
}
