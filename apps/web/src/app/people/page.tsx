import type { Metadata } from 'next';
import Link from 'next/link';
import { getSessionContexts, type SessionContexts } from '../../lib/api/session-contexts';
import {
  getInvitations,
  getRolePresets,
  type Invitation,
  type RolePreset,
} from '../../lib/api/people';
import { webCaller } from '../../lib/session';
import { DateTime } from '../components/date-time';
import { grantLines, includesSentence, invitationState, invitee, roleWords } from './words';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'People' };

const VERDICT_GLYPH = { good: '✓', waiting: '○', attention: '△', ended: '–' } as const;

/**
 * `/people` — who you are here and who is joining (ADR 0040 decisions 3 and 12; SAS §24B).
 *
 * Your role in this organization, by name, with what it grants in words (read or act, on what,
 * up to which classification) and the roles it includes; the invitations you may follow — your
 * own, those you sent and those naming you as the contact — and where each stands; and how a
 * person is invited. Inviting and granting stay owner-credential acts (KF-SAS-RQ-236): this page
 * reads, and the owner's command is shown on request, never run from here.
 */
export default async function PeoplePage() {
  const caller = await webCaller('/people');
  const [roles, invitations, contexts] = await Promise.all([
    getRolePresets(caller).catch(() => undefined),
    getInvitations(caller).catch(() => undefined),
    caller.authentication === 'oidc'
      ? getSessionContexts(caller.bearerToken).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);
  const byId = new Map((roles ?? []).map((role) => [role.roleId, role]));
  const here = contexts?.organizations.find(
    (held) => held.organizationId.toLowerCase() === caller.organizationId.toLowerCase(),
  );
  const mine = here?.assignments ?? [];
  // The assignment this session works in, by its id: which one, never which kind of role.
  const working = caller.actingRoleId.toLowerCase();

  return (
    <main className="kf-page kf-page-reading">
      <h1 className="kf-title">People</h1>
      <p className="kf-lede">
        Your role here and what it lets you see and do, and the people joining that you can follow.
      </p>

      <section className="kf-panel" aria-labelledby="people-yours">
        <h2 id="people-yours" className="kf-panel-title">
          Your role
        </h2>
        {mine.length === 0 ? (
          <p className="kf-muted">
            Your role could not be read just now. The header names the role you are working in.
          </p>
        ) : (
          <ul className="kf-records" data-my-roles={mine.length}>
            {mine.map((held) => (
              <li key={held.assignmentId} className="kf-record" data-my-role>
                <RoleSummary
                  name={roleWords(held.roleId)}
                  preset={byId.get(held.roleId)}
                  current={held.assignmentId.toLowerCase() === working}
                  validTo={held.validTo}
                />
              </li>
            ))}
          </ul>
        )}
        <p className="kf-footnote">
          <Link href="/people/roles">Every role in this organization</Link>, and what each grants.
        </p>
      </section>

      <section className="kf-panel" aria-labelledby="people-invitations">
        <h2 id="people-invitations" className="kf-panel-title">
          Invitations
        </h2>
        <Invitations invitations={invitations} />
      </section>

      <section className="kf-panel" aria-labelledby="people-invite">
        <h2 id="people-invite" className="kf-panel-title">
          Inviting someone
        </h2>
        <p>
          Only the owner of this Knowledge Fabric can invite a person. They do it on the server, in
          one step that adds the person, their sign-in and their role, and gives them a link to
          send. The person opens the link, signs in, and lands on Start Here.
        </p>
        <details className="kf-note" data-invite-command>
          <summary>The owner’s command</summary>
          <InviteCommand organizationId={caller.organizationId} contexts={contexts} />
        </details>
      </section>
    </main>
  );
}

function RoleSummary({
  name,
  preset,
  current,
  validTo,
}: {
  readonly name: string;
  readonly preset: RolePreset | undefined;
  readonly current: boolean;
  readonly validTo: string | null;
}) {
  const includes = preset === undefined ? null : includesSentence(preset);
  return (
    <>
      <span className="kf-record-title">
        {name}
        {current ? <span className="kf-chip kf-chip-quiet"> working in it now</span> : null}
      </span>
      {preset === undefined ? null : <p style={{ margin: '0.25rem 0' }}>{preset.description}</p>}
      {preset === undefined || preset.grants.length === 0 ? null : (
        <ul className="kf-role-grants">
          {grantLines(preset.grants).map((line, index) => (
            <li key={String(index)} data-grant-line={line.kind}>
              {line.sentence}
              {line.kind === 'many' && line.titles.length > 0 ? (
                <details className="kf-role-records">
                  <summary>Which records</summary>
                  <ul>
                    {line.titles.map((title, n) => (
                      <li key={String(n)}>{title}</li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {includes === null ? null : <p className="kf-footnote">{includes}</p>}
      {validTo === null ? null : (
        <p className="kf-footnote">
          Until <DateTime iso={validTo} />, unless it is renewed.
        </p>
      )}
    </>
  );
}

function Invitations({ invitations }: { readonly invitations: readonly Invitation[] | undefined }) {
  if (invitations === undefined) {
    return (
      <p role="status" className="kf-status kf-status-warning">
        Invitations could not be loaded just now. Try again in a minute.
      </p>
    );
  }
  if (invitations.length === 0) {
    return (
      <p className="kf-muted" data-invitations="none">
        None to show. You see an invitation you received, sent, or are named in to help with.
      </p>
    );
  }
  return (
    <ul className="kf-records" data-invitations={invitations.length}>
      {invitations.map((invitation) => {
        const state = invitationState(invitation);
        return (
          <li
            key={invitation.invitationId}
            className="kf-record"
            data-invitation
            data-verdict={state.verdict}
          >
            <span className="kf-record-title">
              {invitee(invitation)}
              {invitation.roleId ? <>, as {roleWords(invitation.roleId)}</> : null}
            </span>
            <span className="kf-record-meta">
              <span className={`kf-chip kf-invitation-${state.verdict}`}>
                <span aria-hidden="true" className="kf-chip-glyph">
                  {VERDICT_GLYPH[state.verdict]}
                </span>
                {state.words}
              </span>
            </span>
            <span className="kf-record-meta">
              <span>
                invited <DateTime iso={invitation.invitedAt} />
                {invitation.sentByReader ? ' by you' : ''}
              </span>
              <span>
                {invitation.expired ? 'link expired' : 'link works until'}{' '}
                <DateTime iso={invitation.expiresAt} />
              </span>
              {invitation.contactName === null ? null : (
                <span>contact: {invitation.contactName}</span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * `kf invite` with this organization and, when known, the reader as the one inviting and the
 * contact filled in: the documented path (docs/deployment/identity-and-login.md), shown only on
 * request because it carries identifiers. It needs the owner credential on the server.
 */
function InviteCommand({
  organizationId,
  contexts,
}: {
  readonly organizationId: string;
  readonly contexts: SessionContexts | undefined;
}) {
  const me = contexts?.personId ?? '<your person id>';
  const command = [
    'pnpm kf invite',
    `--organization ${organizationId}`,
    '--name "Their Name" --email them@example.org',
    '--role <role> --clearance internal',
    `--invited-by ${me} --contact ${me}`,
    '--reason "Why they join" --keycloak',
    '--pack <qualification pack> --web <this site’s address>',
  ].join(' \\\n  ');
  return (
    <>
      <p>
        Run on the server with the owner credential. It prints the link once; send it to them. The
        role is one listed under <Link href="/people/roles">every role</Link>; the pack is the
        qualification they work through.
      </p>
      <pre className="kf-command" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {command}
      </pre>
    </>
  );
}
