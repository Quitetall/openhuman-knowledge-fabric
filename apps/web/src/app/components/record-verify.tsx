import { randomUUID } from 'node:crypto';
import type { RecordStanding } from '../../lib/api/record-standing';
import { DateTime } from './date-time';
import { PendingButton } from './pending-button';
import { VERIFY_WORDS, type VerifyOutcomeKey } from './record-verify-outcome';

/**
 * Verify, on the record itself: one click for a person who may, and plain words for one who may
 * not (SAS §24B; KF-SAS-RQ-228 to RQ-231, RQ-263).
 *
 * It is Needs you's act, offered where the record is read: the button posts the version the page
 * was read at and dispatches `verify_record` at `reviewed_individually` through
 * `POST /needs-you/verify`, which decides. Whether to offer it comes from the API's own reading of
 * the act's checks (`GET /objects/:id/verification`), so a person is never shown a button for a
 * record they created, nor one an agent wrote for them, nor one they lack the authority to verify —
 * they are told why instead. A refusal on the click is reported in words keyed by the API's code,
 * never its message.
 */

export function RecordVerify({
  recordId,
  returnTo,
  standing,
  outcome,
  action,
}: {
  readonly recordId: string;
  /** The page to come back to: this record's own. */
  readonly returnTo: string;
  /** Undefined when the API could not be asked: the section says so and offers nothing. */
  readonly standing: RecordStanding | undefined;
  readonly outcome?: VerifyOutcomeKey;
  readonly action: (form: FormData) => Promise<void>;
}) {
  return (
    <section className="kf-doc-section" aria-labelledby="record-verification" data-record-verify="">
      <h2 id="record-verification" className="kf-doc-heading">
        Verification
      </h2>
      {outcome === undefined ? null : outcome === 'done' ? (
        <p role="status" className="kf-status kf-status-success" data-verify-outcome="done">
          Verified. It is recorded as your own act, and that you read this record yourself.
        </p>
      ) : (
        <p role="alert" className="kf-status kf-status-error" data-verify-outcome={outcome}>
          Not verified. {VERIFY_WORDS[outcome]}
        </p>
      )}
      {standing === undefined ? (
        <p className="kf-muted">
          Whether this record has been checked couldn’t be loaded just now.
        </p>
      ) : standing.verification.verified ? (
        <p style={{ margin: 0 }} data-verify="verified">
          {standing.verifiedByName === undefined
            ? 'Checked'
            : `Checked by ${standing.verifiedByName}`}
          {standing.verifiedAt === undefined ? null : (
            <>
              {' '}
              on <DateTime iso={standing.verifiedAt} />
            </>
          )}
          {standing.verification.basis === 'promoted_in_bulk'
            ? ', with others at once.'
            : standing.verification.basis === 'verified_by_policy'
              ? ', on arrival, under a policy the organization set.'
              : ', read on its own.'}
        </p>
      ) : (
        <>
          <p style={{ margin: 0 }}>Nobody has checked this record yet.</p>
          {standing.verify.allowed ? (
            <form action={action} style={{ marginTop: '0.75rem' }} data-verify="offered">
              <input type="hidden" name="recordId" value={recordId} />
              <input type="hidden" name="expectedVersion" value={String(standing.rowVersion)} />
              <input type="hidden" name="returnTo" value={returnTo} />
              <input type="hidden" name="gestureId" value={randomUUID()} />
              <p className="kf-note" style={{ margin: '0 0 0.5rem' }}>
                Verify when you have read it and checked it against its source. It is recorded as
                your own act.
              </p>
              <PendingButton className="kf-button-primary" pendingLabel="Verifying…">
                Verify
              </PendingButton>
            </form>
          ) : (
            <p
              className="kf-note"
              style={{ marginTop: '0.5rem' }}
              data-verify={standing.verify.why}
            >
              {VERIFY_WORDS[standing.verify.why]}
            </p>
          )}
        </>
      )}
    </section>
  );
}
