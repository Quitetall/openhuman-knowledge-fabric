import { randomUUID } from 'node:crypto';
import type { RolePreset, RolePresetChanges } from '../../../lib/api/people';
import { plainLabel } from '../../../lib/vocabulary';
import { PendingButton } from '../../components/pending-button';
import { CEILING_CHOICES, grantSentence, includableRoles, roleWords } from '../words';
import { excludeRole, grantRoleScope, includeRole, revokeRoleScope } from './actions';

/** The records a search for one role's grant found, or that it could not be run. */
export interface RecordPicker {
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

/**
 * What a reader may change about one role, and only that (ADR 0040 decision 4; SAS §24B). Each
 * part is rendered only where the API's preflight said this reader may perform its act
 * (`GET /roles/changes`): a gesture not offered is not rendered at all, not rendered disabled, and
 * nothing here reads which role it is. With nothing offered it renders nothing.
 *
 * Every form asks for what its act needs, in words, and a reason, which is recorded with the act.
 * A record is found by a search under the reader's own grants and picked by its title; an id is
 * never typed and never shown.
 */
export function RoleChanges({
  role,
  roles,
  changes,
  picker,
  open,
}: {
  readonly role: RolePreset;
  readonly roles: readonly RolePreset[];
  readonly changes: RolePresetChanges;
  readonly picker: RecordPicker | undefined;
  readonly open: boolean;
}) {
  const includable = changes.include ? includableRoles(role, roles) : [];
  const revoke = changes.revoke && role.grants.length > 0;
  const exclude = changes.exclude && role.inclusions.length > 0;
  if (!changes.grant && !revoke && includable.length === 0 && !exclude) return null;
  const name = roleWords(role.roleId);
  const anchor = `role-${role.roleId}`;
  return (
    <details className="kf-role-change" data-role-change open={open}>
      <summary>Change what {name} grants</summary>
      {changes.grant ? (
        <section className="kf-role-change-part" data-gesture="grant">
          <h3>Give this role access</h3>
          <form
            action={`/people/roles#${anchor}`}
            method="get"
            role="search"
            className="kf-role-find"
          >
            <input type="hidden" name="find" value={role.roleId} />
            <label>
              <span>To give it one record, find the record</span>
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
              Search isn’t working right now. Try again in a minute, or give the whole organization.
            </p>
          ) : picker.found.length === 0 ? (
            <p role="status" className="kf-muted" data-found="0">
              Nothing you can read matches “{picker.query}”. Try other words.
            </p>
          ) : null}
          <form action={grantRoleScope} className="kf-role-change-form">
            <input type="hidden" name="roleId" value={role.roleId} />
            <input type="hidden" name="gestureId" value={randomUUID()} />
            <fieldset className="kf-role-choices">
              <legend>What it may do</legend>
              <label>
                <input type="radio" name="capability" value="read" required defaultChecked /> Read
              </label>
              <label>
                <input type="radio" name="capability" value="act" required /> Act on it
              </label>
            </fieldset>
            <fieldset
              className="kf-role-choices"
              data-found={
                picker === undefined || picker.found === 'failed' ? 0 : picker.found.length
              }
            >
              <legend>On what</legend>
              <label>
                <input
                  type="radio"
                  name="scope"
                  value="organization"
                  required
                  defaultChecked={picker === undefined || picker.found === 'failed'}
                />{' '}
                Everything in the organization
              </label>
              {picker === undefined || picker.found === 'failed'
                ? null
                : picker.found.map((found, index) => (
                    <label key={found.id} data-record-choice>
                      <input
                        type="radio"
                        name="scope"
                        value={found.id}
                        required
                        defaultChecked={index === 0}
                      />{' '}
                      <span className="kf-record-title">{found.title}</span>{' '}
                      <span className="kf-muted">
                        {plainLabel('kind', found.kind)},{' '}
                        {plainLabel('state', found.state).toLowerCase()}
                      </span>
                    </label>
                  ))}
            </fieldset>
            <label>
              <span>Up to</span>
              <select name="ceiling" className="kf-control" defaultValue="">
                {CEILING_CHOICES.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.words}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Why (recorded with the change)</span>
              <input className="kf-control" name="reason" required maxLength={2000} />
            </label>
            <PendingButton pendingLabel="Giving…" className="kf-button-primary">
              Give this role access
            </PendingButton>
          </form>
        </section>
      ) : null}
      {revoke ? (
        <section className="kf-role-change-part" data-gesture="revoke">
          <h3>Remove a grant</h3>
          <form action={revokeRoleScope} className="kf-role-change-form">
            <input type="hidden" name="roleId" value={role.roleId} />
            <input type="hidden" name="gestureId" value={randomUUID()} />
            <fieldset className="kf-role-choices">
              <legend>Which grant</legend>
              {role.grants.map((grant) => (
                <label key={grant.presetGrantId}>
                  <input
                    type="radio"
                    name="presetGrantId"
                    value={grant.presetGrantId}
                    required
                    defaultChecked={role.grants.length === 1}
                  />{' '}
                  {grantSentence(grant)}
                </label>
              ))}
            </fieldset>
            <label>
              <span>Why it is removed</span>
              <input className="kf-control" name="reason" required maxLength={2000} />
            </label>
            <PendingButton pendingLabel="Removing…">Remove this grant</PendingButton>
          </form>
        </section>
      ) : null}
      {includable.length > 0 ? (
        <section className="kf-role-change-part" data-gesture="include">
          <h3>Include another role</h3>
          <p className="kf-footnote">
            Everyone who holds {name} then has everything the included role grants. It gives them
            what that role grants, not the role itself.
          </p>
          <form action={includeRole} className="kf-role-change-form">
            <input type="hidden" name="roleId" value={role.roleId} />
            <input type="hidden" name="gestureId" value={randomUUID()} />
            <label>
              <span>Role to include</span>
              <select name="includedRoleId" className="kf-control" required>
                {includable.map((other) => (
                  <option key={other.roleId} value={other.roleId}>
                    {roleWords(other.roleId)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Why (recorded with the change)</span>
              <input className="kf-control" name="reason" required maxLength={2000} />
            </label>
            <PendingButton pendingLabel="Including…">Include it</PendingButton>
          </form>
        </section>
      ) : null}
      {exclude ? (
        <section className="kf-role-change-part" data-gesture="exclude">
          <h3>Stop including a role</h3>
          <form action={excludeRole} className="kf-role-change-form">
            <input type="hidden" name="roleId" value={role.roleId} />
            <input type="hidden" name="gestureId" value={randomUUID()} />
            <fieldset className="kf-role-choices">
              <legend>Which role</legend>
              {role.inclusions.map((inclusion) => (
                <label key={inclusion.inclusionId}>
                  <input
                    type="radio"
                    name="inclusionId"
                    value={inclusion.inclusionId}
                    required
                    defaultChecked={role.inclusions.length === 1}
                  />{' '}
                  {roleWords(inclusion.roleId)}
                </label>
              ))}
            </fieldset>
            <label>
              <span>Why it is no longer included</span>
              <input className="kf-control" name="reason" required maxLength={2000} />
            </label>
            <PendingButton pendingLabel="Stopping…">Stop including it</PendingButton>
          </form>
        </section>
      ) : null}
    </details>
  );
}
