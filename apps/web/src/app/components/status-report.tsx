/**
 * The status report: what is commissioned and what is not. Served at `/status`, and to a
 * signed-out visitor at `/`.
 *
 * States what is commissioned and what is not. The distinction is load-bearing: a page that
 * looks operational invites people to record work in a system that cannot yet keep it, and
 * one that under-claims sends them back to spreadsheets. Both are worse than saying plainly
 * which parts hold.
 */

import { loadWebIdentityConfig } from '../../lib/auth';
import { getOperationalReadiness, type OperationalReadinessReport } from '../../lib/api';
import { currentWebSession } from '../../lib/session';
import { ReadinessPanel, ReadinessSummary } from './readiness-panel';

type Status = 'implemented' | 'open';
interface Gate {
  readonly id: number;
  readonly title: string;
  readonly status: Status;
  readonly note?: string;
}

// Plain titles for a reader who has never seen the specification. The specification's own
// names, which this list carried until 2026-12 ("Ontology compiler", "PostgreSQL authority
// kernel", "capability gates"), are in OH-DOC-000002-1-R01.
const SERVICE_GATES: readonly Gate[] = [
  { id: 1, title: 'Code and development setup', status: 'implemented' },
  { id: 2, title: 'Record types and their rules', status: 'implemented' },
  { id: 3, title: 'A database that enforces who may change what', status: 'implemented' },
  { id: 4, title: 'Safe storage for files and evidence', status: 'implemented' },
  { id: 5, title: 'Tracking work from request to sign-off', status: 'implemented' },
  { id: 6, title: 'Product versions and quality records', status: 'implemented' },
  { id: 7, title: 'Search, linked sources and the assistant', status: 'implemented' },
  {
    id: 8,
    title: 'Sign-in and security controls',
    status: 'implemented',
  },
  {
    id: 9,
    title: 'Proposing changes to controlled documents',
    status: 'implemented',
    note: 'You can propose a change to an exact version of a controlled document. The system records the proposal; it never applies or approves it on its own.',
  },
];

const COLOUR: Record<Status, string> = {
  implemented: '#047857',
  open: '#b45309',
};

const INSTITUTIONAL_GATES: readonly Omit<Gate, 'id'>[] = [
  {
    title: 'Qualifying the document tool',
    status: 'open',
    note: 'The tool that turns documents into controlled records has not been formally qualified yet.',
  },
  {
    title: 'Setting up sign-in and the production server',
    status: 'open',
    note: 'Connecting the real sign-in provider, giving people their roles, and installing, restarting and recovering the production server are still to be done and recorded.',
  },
  {
    title: 'Moving over from the old system',
    status: 'open',
    note: 'Importing live records, showing nothing changed on the way, a 30-day trial run side by side, and a final go-ahead from a person are still to come.',
  },
  {
    title: 'Steps only named people can take',
    status: 'open',
    note: 'Accepting and publishing controlled documents, looking after signing keys, admitting patient data, releasing regulated models and the final switch-over stay with named people.',
  },
];

function statusLabel(status: Status): string {
  return status === 'open' ? 'not done yet' : 'built';
}

export async function StatusReport() {
  const identity = loadWebIdentityConfig();
  let readiness: OperationalReadinessReport | undefined;
  const observedAt = new Date();
  try {
    readiness = await getOperationalReadiness();
  } catch {
    readiness = undefined;
  }
  // Signed-out visitors see each check's verdict, not what it measured (see ReadinessPanel).
  // The development profile is loopback-only and has no sign-in to ask for.
  const redacted = identity.profile === 'dogfood' && (await currentWebSession()) === undefined;
  const operationalNote =
    identity.profile === 'development'
      ? 'This test workspace uses one shared built-in account, so actions here are not tied to a person.'
      : 'You sign in with your organization account, and every request is checked against the team and access level you picked.';
  return (
    <div className="kf-status-report">
      <h1 style={{ fontSize: '1.5rem', marginBottom: '0.25rem' }}>OpenHuman Knowledge Fabric</h1>
      <p style={{ color: '#666', marginTop: 0 }}>
        One place for your organization&apos;s records — specification{' '}
        <code>OH-DOC-000002-1-R01</code>
      </p>

      <p
        style={{
          border: '1px solid #d4a72c',
          background: '#fff8e1',
          color: '#5c4300',
          padding: '0.75rem 1rem',
          borderRadius: '0.375rem',
        }}
      >
        {identity.profile === 'development' ? (
          <>
            <strong>Test workspace.</strong> Everyone here shares one built-in account. Records made
            here show that things work, not who did them.
          </>
        ) : (
          <>
            <strong>Early-access workspace.</strong> You sign in with your organization account.
            What you can see and do depends on the team and access level you choose.
          </>
        )}
      </p>

      <h2 style={{ fontSize: '1rem', marginTop: '2rem' }}>Is it running?</h2>
      <p style={{ color: '#475569' }}>
        Checked just now, at{' '}
        <time dateTime={observedAt.toISOString()}>{observedAt.toISOString()}</time>.
      </p>
      <ReadinessSummary readiness={readiness} />
      {readiness === undefined ? null : (
        <>
          <ReadinessPanel
            title="Service checks"
            partition={readiness.service}
            readyLabel="All passed: the service is running."
            blockedLabel="Some failed: the service is not working properly."
            redacted={redacted}
          />
          <ReadinessPanel
            title="Record-keeping checks"
            partition={readiness.institutional}
            readyLabel="All passed."
            blockedLabel="Not all passed: approvals and releases are on hold."
            redacted={redacted}
          />
        </>
      )}

      <h2 style={{ fontSize: '1rem', marginTop: '2rem' }}>What is built</h2>
      <p style={{ color: '#475569' }}>
        These parts of the system are built. This list does not say whether they are running right
        now (that is the section above), and it does not stand in for any formal approval.
      </p>
      <ol style={{ paddingLeft: '1.25rem' }}>
        {SERVICE_GATES.map((gate) => (
          <li key={gate.id} style={{ marginBottom: '0.5rem' }}>
            {gate.title}{' '}
            <span style={{ color: COLOUR[gate.status] }}>— {statusLabel(gate.status)}</span>
            {gate.note === undefined && gate.id !== 8 ? null : (
              <div style={{ color: '#666', fontSize: '0.85rem' }}>
                {gate.id === 8 ? operationalNote : gate.note}
              </div>
            )}
          </li>
        ))}
      </ol>

      <h2 style={{ fontSize: '1rem', marginTop: '2rem' }}>Still to do before formal use</h2>
      <p style={{ color: '#475569' }}>
        These stay open even while the service is running. Each one holds back only the formal step
        it protects; everyday work is not affected.
      </p>
      <ul style={{ paddingLeft: '1.25rem' }}>
        {INSTITUTIONAL_GATES.map((gate) => (
          <li key={gate.title} style={{ marginBottom: '0.5rem' }}>
            {gate.title}{' '}
            <span style={{ color: COLOUR[gate.status] }}>— {statusLabel(gate.status)}</span>
            <div style={{ color: '#666', fontSize: '0.85rem' }}>{gate.note}</div>
          </li>
        ))}
      </ul>

      <h2 style={{ fontSize: '1rem', marginTop: '2rem' }}>What you can rely on today</h2>
      <ul style={{ paddingLeft: '1.25rem', color: '#333' }}>
        <li>
          Every change to a controlled record is made in one step and written to an activity log,
          and each log entry is linked to the one before it, so a missing or altered entry shows.
        </li>
        <li>
          A separate service can sign that log with a key this system cannot read. The
          record-keeping checks above show whether recent history has been signed.
        </li>
        <li>
          A full export loads into an empty database and comes back identical, byte for byte, so
          your records never depend on one database.
        </li>
        <li>
          All ten of the design&apos;s core safety rules are enforced, by the database, by the
          actions themselves, or both.
        </li>
        <li>
          Uploaded documents keep their original file exactly, and you can preview the text read out
          of them.
        </li>
      </ul>
    </div>
  );
}
