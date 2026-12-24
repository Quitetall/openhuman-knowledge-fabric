/**
 * The status report at `/status`: the host's real state, in plain words, from the readiness the
 * API measures (`GET /readiness`) at the moment the page is asked for.
 *
 * It answers what a person asks, in the order they ask it — is it working, when was it last backed
 * up, when was the activity log last signed, can search find everything — and then lists every
 * check by its plain name and verdict for whoever wants the rest. It used to end with lists typed
 * by hand of what was built and what was still to do; those described the specification, not this
 * server, and could read "built" while the server was down, so they are gone (SAS §24B).
 *
 * A signed-out visitor sees each verdict and nothing a check measured (ReadinessPanel, redacted).
 */

import { loadWebIdentityConfig } from '../../lib/auth';
import { getOperationalReadiness, type OperationalReadinessReport } from '../../lib/api';
import { currentWebSession } from '../../lib/session';
import { hostFacts, type HostVerdict } from '../status/host-state';
import { DateTime } from './date-time';
import { ReadinessPanel, ReadinessSummary } from './readiness-panel';

const VERDICT: Readonly<Record<HostVerdict, { glyph: string; word: string }>> = {
  good: { glyph: '✓', word: 'Good' },
  attention: { glyph: '△', word: 'Needs attention' },
  bad: { glyph: '✕', word: 'Not good' },
  unknown: { glyph: '?', word: 'Unknown' },
};

export async function StatusReport() {
  const identity = loadWebIdentityConfig();
  let readiness: OperationalReadinessReport | undefined;
  const observedAt = new Date().toISOString();
  try {
    readiness = await getOperationalReadiness();
  } catch {
    readiness = undefined;
  }
  // Signed-out visitors see each check's verdict, not what it measured (see ReadinessPanel).
  // The development profile is loopback-only and has no sign-in to ask for.
  const redacted = identity.profile === 'dogfood' && (await currentWebSession()) === undefined;
  const facts = hostFacts(readiness, { redacted });
  return (
    <div className="kf-status-report">
      <h1 className="kf-title">Service status</h1>
      <p className="kf-lede">
        How this Knowledge Fabric server is doing right now, checked at{' '}
        <DateTime iso={observedAt} />.
      </p>
      <ReadinessSummary readiness={readiness} />

      <dl className="kf-host-facts" data-host-facts>
        {facts.map((fact) => (
          <div
            key={fact.id}
            className="kf-host-fact"
            data-fact={fact.id}
            data-verdict={fact.verdict}
          >
            <dt>{fact.label}</dt>
            <dd>
              <span className={`kf-chip kf-host-${fact.verdict}`}>
                <span aria-hidden="true" className="kf-chip-glyph">
                  {VERDICT[fact.verdict].glyph}
                </span>
                {VERDICT[fact.verdict].word}
              </span>{' '}
              {fact.sentence}
            </dd>
          </div>
        ))}
      </dl>

      {identity.profile === 'development' ? (
        <p className="kf-notice">
          This is a test workspace: everyone shares one built-in account, so what is saved here
          shows that things work, not who did them.
        </p>
      ) : null}

      {readiness === undefined ? null : (
        <details className="kf-status-checks" data-every-check>
          <summary>Every check this server runs</summary>
          <ReadinessPanel
            title="Keeping the service running"
            partition={readiness.service}
            readyLabel="All passed."
            blockedLabel="Some did not pass: the service is not working properly."
            redacted={redacted}
          />
          <ReadinessPanel
            title="Keeping the record trustworthy"
            partition={readiness.institutional}
            readyLabel="All passed."
            blockedLabel="Not all passed: approvals and releases wait until they do; everyday work does not."
            redacted={redacted}
          />
        </details>
      )}
    </div>
  );
}
