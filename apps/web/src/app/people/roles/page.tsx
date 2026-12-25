import type { Metadata } from 'next';
import Link from 'next/link';
import { getSearchResults } from '../../../lib/api';
import {
  getRolePresetChanges,
  getRolePresets,
  NO_ROLE_PRESET_CHANGES,
  type RolePreset,
} from '../../../lib/api/people';
import { webCaller } from '../../../lib/session';
import {
  grantLines,
  grantReasons,
  includesSentence,
  roleChangeOutcome,
  roleWords,
  type RoleChangeOutcome,
} from '../words';
import { RoleChanges, type RecordPicker } from './role-changes';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Roles' };

/** How many records a search for a grant's scope offers to choose from. */
const RECORD_CHOICES = 8;

/**
 * `/people/roles` — every role as a preset of scope (ADR 0040 decisions 3 and 4; KF-SAS-RQ-269):
 * its name, what it is for, what assigning it grants — read or act, on what, up to which
 * classification — and the roles it includes, whose grants come with it. A scope the reader
 * cannot read is said to be one, never named by its id. More than three records of a kind are
 * counted (people/words.ts grantLines), and the records, and the reason for each grant, wait under
 * a disclosure: a need-to-know matrix grants hundreds, with references for reasons.
 *
 * Changing a preset happens here, for a reader the API says may (`GET /roles/changes`, the
 * dispatcher's preflight of each act): give a role read or act on the organization or on one
 * record, up to a classification; remove a grant; include another role or stop including one.
 * Each is an institutional act, recorded as the reader's with their reason (role-changes.tsx,
 * actions.ts). Assigning a role to a person stays the owner's, on the server (KF-SAS-RQ-236).
 *
 * `?find=<role>&q=<words>` is a search for the record to give one role, run under the reader's own
 * grants; the records found are offered in that role's form to pick from by title.
 * `?done=<key>` or `?refused=<key>`, with `&at=<role>`, is what a change came back with, said in
 * words at that role; a key the page does not know is not shown.
 *
 * This page previously said it was read only and that a preset is changed "by the owner
 * credential". It never was: a preset changes only by its four institutional acts, which anyone
 * whose act grant reaches the organization may perform, and which no page then offered.
 */
export default async function RolesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const caller = await webCaller('/people/roles');
  const params = await searchParams;
  const one = (name: string) => {
    const value = params[name];
    return typeof value === 'string' ? value : undefined;
  };
  const [roles, changes] = await Promise.all([
    getRolePresets(caller).catch((): readonly RolePreset[] | undefined => undefined),
    getRolePresetChanges(caller).catch(() => NO_ROLE_PRESET_CHANGES),
  ]);
  const byId = new Map((roles ?? []).map((role) => [role.roleId, role]));

  // A search for one role's grant, only for a role on the page and a reader who may grant.
  const pickers = new Map<string, RecordPicker>();
  const find = one('find');
  const query = (one('q') ?? '').trim().slice(0, 200);
  if (changes.grant && find !== undefined && byId.has(find) && query !== '') {
    try {
      const response = await getSearchResults(caller, { text: query, limit: RECORD_CHOICES });
      pickers.set(find, {
        query,
        found: response.ranked.hits.slice(0, RECORD_CHOICES).map((hit) => ({
          id: hit.objectId,
          title: hit.title,
          kind: hit.objectType,
          state: hit.lifecycleState,
        })),
      });
    } catch {
      pickers.set(find, { query, found: 'failed' });
    }
  }
  // What a change came back with, at the role it was for.
  const outcomes = new Map<string, RoleChangeOutcome>();
  const at = one('at');
  const outcome = roleChangeOutcome(one('done'), one('refused'));
  if (at !== undefined && byId.has(at) && outcome !== undefined) outcomes.set(at, outcome);
  const mayChange = changes.grant || changes.revoke || changes.include || changes.exclude;

  return (
    <main className="kf-page kf-page-reading">
      <p className="kf-note" style={{ margin: 0 }}>
        <Link href="/people">People</Link>
      </p>
      <h1 className="kf-title">Roles</h1>
      <p className="kf-lede">
        A role is a set of access: giving someone a role gives them what it grants, and everything
        the roles it includes grant. The owner gives a person a role, on the server. What a role
        grants is changed on this page, by a person whose access lets them act on the whole
        organization: each change applies at once to everyone who holds the role, and is recorded as
        theirs, with their reason.
      </p>
      {roles === undefined ? null : (
        <p className="kf-footnote" data-role-changes={mayChange ? 'offered' : 'none'}>
          {mayChange
            ? 'You may change what a role grants: each role offers its changes below.'
            : 'The role you are working in does not let you act on the whole organization, so you cannot change what a role grants.'}
        </p>
      )}
      {roles === undefined ? (
        <p role="status" className="kf-status kf-status-warning">
          The roles could not be loaded just now. Try again in a minute.
        </p>
      ) : roles.length === 0 ? (
        <p className="kf-muted" data-roles="none">
          This organization has no roles set up yet. The owner sets them up on the server.
        </p>
      ) : (
        <ul className="kf-records" data-roles={roles.length}>
          {roles.map((role) => {
            const includes = includesSentence(role);
            const said = outcomes.get(role.roleId);
            const picker = pickers.get(role.roleId);
            return (
              <li
                key={role.roleId}
                id={`role-${role.roleId}`}
                className="kf-record"
                data-role-preset
              >
                <h2 className="kf-record-title" style={{ fontSize: '1rem', margin: 0 }}>
                  {roleWords(role.roleId)}
                </h2>
                <p style={{ margin: '0.25rem 0' }}>{role.description}</p>
                {said === undefined ? null : (
                  <p
                    role={said.kind === 'done' ? 'status' : 'alert'}
                    className={`kf-status ${said.kind === 'done' ? 'kf-status-success' : 'kf-status-warning'}`}
                    data-role-outcome={said.kind}
                  >
                    {said.kind === 'done' ? null : <strong>Not done. </strong>}
                    {said.words}
                  </p>
                )}
                {role.grants.length === 0 ? (
                  <p className="kf-footnote">Grants nothing of its own.</p>
                ) : (
                  <>
                    <ul className="kf-role-grants">
                      {grantLines(role.grants).map((line, index) => (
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
                    <details className="kf-role-records" data-grant-reasons>
                      <summary>Why each was granted</summary>
                      <ul>
                        {grantReasons(role.grants).map((why, index) => (
                          <li key={String(index)}>
                            {why.sentence} <span className="kf-footnote">{why.reason}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  </>
                )}
                {includes === null ? null : <p className="kf-footnote">{includes}</p>}
                <RoleChanges
                  role={role}
                  roles={roles}
                  changes={changes}
                  picker={picker}
                  open={picker !== undefined || said !== undefined}
                />
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
