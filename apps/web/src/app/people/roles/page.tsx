import type { Metadata } from 'next';
import Link from 'next/link';
import { getRolePresets, type RolePreset } from '../../../lib/api/people';
import { webCaller } from '../../../lib/session';
import { grantLines, grantReasons, includesSentence, roleWords } from '../words';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Roles' };

/**
 * `/people/roles` — every role in this organization as a preset of scope (ADR 0040 decision 3;
 * KF-SAS-RQ-269): its name, what it is for, what assigning it grants — read or act, on what, up to
 * which classification — and the roles it includes, whose grants come with it. A scope the reader
 * cannot read is said to be one, never named by its id. More than three records of a kind are
 * counted (people/words.ts grantLines), and the records, and the owner's reason for each grant,
 * wait under a disclosure: a need-to-know matrix grants hundreds, with references for reasons.
 *
 * Read only: a role is assigned, and a preset changed, by the owner credential (KF-SAS-RQ-236).
 */
export default async function RolesPage() {
  const caller = await webCaller('/people/roles');
  let roles: readonly RolePreset[] | undefined;
  try {
    roles = await getRolePresets(caller);
  } catch {
    roles = undefined;
  }
  return (
    <main className="kf-page kf-page-reading">
      <p className="kf-note" style={{ margin: 0 }}>
        <Link href="/people">People</Link>
      </p>
      <h1 className="kf-title">Roles</h1>
      <p className="kf-lede">
        A role is a set of access: giving someone a role gives them what it grants, and everything
        the roles it includes grant. Only the owner gives or changes a role.
      </p>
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
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
