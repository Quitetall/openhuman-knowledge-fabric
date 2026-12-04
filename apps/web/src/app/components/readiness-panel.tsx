import type {
  OperationalCheckStatus,
  OperationalReadinessPartition,
  OperationalReadinessReport,
} from '../../lib/api';

const READINESS_COLOUR: Record<OperationalCheckStatus, string> = {
  ok: '#047857',
  degraded: '#b45309',
  failed: '#b91c1c',
  unknown: '#6b7280',
};

/** Plain words for each status, for a reader who does not know the API's vocabulary. */
const STATUS_WORD: Record<OperationalCheckStatus, string> = {
  ok: 'passed',
  degraded: 'needs attention',
  failed: 'failed',
  unknown: 'could not be checked',
};

/**
 * Plain names for the checks `packages/operations/src/internal/checks.ts` runs. A check this
 * table does not name is shown by its id, so a new check is visible before it is named here.
 */
const CHECK_LABELS: Readonly<Record<string, string>> = {
  schema_release: 'Database version matches this release',
  write_guards: 'Protections against unapproved changes are in place',
  schema_owner_bypasses_rls: 'Access rules apply to every account',
  row_security_reconciled: 'Access rules are switched on for every table',
  planner_settings: 'Database settings are as expected',
  audit_chain: 'Activity log is unbroken',
  outbox_delivery: 'Updates are being passed on to other parts of the system',
  search_index: 'Search is up to date',
  checkpoint_coverage: 'Activity log has been independently signed',
  federation_freshness: 'Linked sources are up to date',
  secure_object_storage_evidence: 'File storage has been checked for safety',
  backup_freshness: 'A recent backup exists',
  pitr_readiness: 'The database can be restored to an earlier point in time',
  assignment_review_dates: "People's role assignments have been reviewed on time",
};

export function checkLabel(id: string): string {
  return CHECK_LABELS[id] ?? id;
}

function countChecks(count: number): string {
  return count === 1 ? '1 check' : `${count} checks`;
}

/**
 * The one-paragraph answer to "is it working?", above the per-check detail.
 *
 * The service verdict decides whether the service is running; institutional checks never
 * turn that into "down" or "unknown" (they hold back only governed steps). It names failed
 * checks by their plain label and never shows their detail or measurements, so it is safe to
 * render before sign-in.
 */
export function ReadinessSummary({
  readiness,
}: {
  readonly readiness: OperationalReadinessReport | undefined;
}) {
  if (readiness === undefined) {
    return (
      <p role="status" aria-live="polite" className="kf-status kf-status-neutral">
        <strong>We could not check right now.</strong> The status service did not give a usable
        answer, so we cannot say whether the service is running. Try reloading in a minute.
      </p>
    );
  }
  if (!readiness.service.ready) {
    return (
      <p role="status" aria-live="polite" className="kf-status kf-status-error">
        <strong>The service is not working properly.</strong> Some of its own checks failed (see
        below). Work you save now may not be kept until this is fixed.
      </p>
    );
  }
  const open = readiness.institutional.checks.filter((check) => check.status !== 'ok');
  if (open.length === 0) {
    return (
      <p role="status" aria-live="polite" className="kf-status kf-status-success">
        <strong>The service is running.</strong> Every check passed.
      </p>
    );
  }
  return (
    <div role="status" aria-live="polite" className="kf-status kf-status-success">
      <p style={{ margin: 0 }}>
        <strong>The service is running.</strong> You can sign in and work as usual.
      </p>
      <p style={{ margin: '0.5rem 0 0.25rem' }}>
        {open.length === 1
          ? 'One record-keeping check has not passed yet.'
          : `${open.length} record-keeping checks have not passed yet.`}{' '}
        Until {open.length === 1 ? 'it does' : 'they do'}, formal steps such as approvals and
        releases stay on hold:
      </p>
      <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
        {open.map((check) => (
          <li key={check.id}>
            {checkLabel(check.id)} — {STATUS_WORD[check.status]}
          </li>
        ))}
      </ul>
    </div>
  );
}

function measuredFacts(
  measured: Readonly<Record<string, number | string | null>> | undefined,
): string | undefined {
  if (measured === undefined) return undefined;
  const entries = Object.entries(measured);
  return entries.length === 0
    ? undefined
    : entries
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, value]) => `${key}=${value === null ? 'null' : String(value)}`)
        .join(' · ');
}

/**
 * One readiness partition.
 *
 * `redacted` keeps each check's name and verdict and drops what it measured. The detail and
 * measured facts name organizations by id, count their records, state backup posture and
 * quote the error of a check that could not run; this page renders before sign-in, and the
 * API gives that report only to its own host, so the page must not hand it on to anyone.
 */
export function ReadinessPanel({
  title,
  partition,
  readyLabel,
  blockedLabel,
  redacted = false,
}: {
  readonly title: string;
  readonly partition: OperationalReadinessPartition;
  readonly readyLabel: string;
  readonly blockedLabel: string;
  readonly redacted?: boolean;
}) {
  return (
    <section aria-labelledby={`${title.toLowerCase().replaceAll(' ', '-')}-heading`}>
      <h2
        id={`${title.toLowerCase().replaceAll(' ', '-')}-heading`}
        style={{ fontSize: '1rem', marginTop: '2rem' }}
      >
        {title}
      </h2>
      <p className={`kf-status ${partition.ready ? 'kf-status-success' : 'kf-status-error'}`}>
        <strong>{partition.ready ? readyLabel : blockedLabel}</strong>{' '}
        {countChecks(partition.checks.length)} run.
      </p>
      <ul style={{ paddingLeft: '1.25rem' }}>
        {partition.checks.map((check) => {
          const measured = redacted ? undefined : measuredFacts(check.measured);
          const label = checkLabel(check.id);
          return (
            <li key={check.id} style={{ marginBottom: '0.65rem' }}>
              {label}{' '}
              <strong style={{ color: READINESS_COLOUR[check.status] }}>
                — {STATUS_WORD[check.status]}
              </strong>
              {label === check.id ? null : (
                <>
                  {' '}
                  <code style={{ color: '#64748b', fontSize: '0.75rem' }}>{check.id}</code>
                </>
              )}
              <div style={{ color: '#475569', fontSize: '0.85rem' }}>
                {redacted ? 'Sign in to see what was measured.' : check.detail}
              </div>
              {measured === undefined ? null : (
                <div style={{ color: '#64748b', fontSize: '0.78rem' }}>{measured}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
