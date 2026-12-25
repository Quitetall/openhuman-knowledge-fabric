/**
 * People: the organization's roles as presets of scope, and the invitations the reader may read
 * (ADR 0040 decisions 3, 4 and 12; KF-SAS-RQ-269, RQ-275).
 *
 *   GET /roles           kf-role-presets-v1: every role, what each grants (read or act, on what,
 *                        up to which classification) and the roles it includes
 *   GET /roles/changes   kf-role-preset-changes-v1: which of the four acts that change a preset
 *                        this reader may perform now, the dispatcher's own preflight of each
 *   GET /invitations     kf-invitation-list-v1: the reader's own invitation, those they sent and
 *                        those naming them as the contact
 *
 * Read only. A preset is changed by its four institutional acts through `POST /actions/:actionType`
 * (people/roles/actions.ts); assigning a role to a person and inviting one stay owner-credential
 * acts (KF-SAS-RQ-236), and nothing here or on the pages that show it performs either. Parsing
 * fails closed.
 */

import { get, type Caller } from './client';
import { record } from './validation';

export interface RoleGrant {
  /** The template's id: what removing it names. Never shown. */
  readonly presetGrantId: string;
  readonly capability: 'read' | 'act';
  readonly organizationWide: boolean;
  /** The scope's title where the reader may read the record; null otherwise. */
  readonly scopeTitle: string | null;
  readonly scopeObjectId: string;
  readonly classificationCeiling: string | null;
  readonly reason: string;
}

export interface RoleInclusion {
  /** The inclusion's id: what stopping it names. Never shown. */
  readonly inclusionId: string;
  readonly roleId: string;
}

export interface RolePreset {
  readonly roleId: string;
  readonly description: string;
  readonly grants: readonly RoleGrant[];
  /** The roles it includes, by id, in the API's order. */
  readonly includes: readonly string[];
  /** The same inclusions, each with its own id. */
  readonly inclusions: readonly RoleInclusion[];
}

/** Which preset changes this reader may make now: the API's preflight of each act. */
export interface RolePresetChanges {
  /** `grant_role_scope`: give a role read or act on the organization or one record. */
  readonly grant: boolean;
  /** `revoke_role_scope`: remove one of a role's grants. */
  readonly revoke: boolean;
  /** `include_role`: a role includes another, and so everything it grants. */
  readonly include: boolean;
  /** `exclude_role`: stop including one. */
  readonly exclude: boolean;
}

/** What a reader may change when the API cannot be asked: nothing. */
export const NO_ROLE_PRESET_CHANGES: RolePresetChanges = {
  grant: false,
  revoke: false,
  include: false,
  exclude: false,
};

export interface Invitation {
  readonly invitationId: string;
  readonly personName: string | null;
  readonly roleId: string | null;
  readonly contactName: string | null;
  readonly invitedAt: string;
  readonly expiresAt: string;
  readonly expired: boolean;
  /** The qualification record's state where the reader may read it: assigned, qualified, … */
  readonly recordState: string | null;
  readonly sentByReader: boolean;
  readonly forReader: boolean;
}

class ContractViolation extends Error {}

function fail(what: string): never {
  throw new ContractViolation(`people: ${what} did not match its contract`);
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

export function parseRolePresets(value: unknown): RolePreset[] {
  const body = record(value);
  if (body?.['format'] !== 'kf-role-presets-v1' || !Array.isArray(body['roles'])) fail('roles');
  return body['roles'].map((candidate) => {
    const role = record(candidate) ?? fail('role');
    if (!isString(role['roleId']) || !isString(role['description'])) fail('role');
    const templates = Array.isArray(role['templates']) ? role['templates'] : fail('templates');
    const includes = Array.isArray(role['includes']) ? role['includes'] : fail('includes');
    const inclusions = includes.map((i): RoleInclusion => {
      const included = record(i);
      return isString(included?.['roleId']) && isString(included['inclusionId'])
        ? { inclusionId: included['inclusionId'], roleId: included['roleId'] }
        : fail('inclusion');
    });
    return {
      roleId: role['roleId'],
      description: role['description'],
      grants: templates.map((t) => {
        const grant = record(t) ?? fail('template');
        const capability = grant['capability'];
        if (
          (capability !== 'read' && capability !== 'act') ||
          !isString(grant['id']) ||
          typeof grant['organizationWide'] !== 'boolean' ||
          !isString(grant['scopeObjectId']) ||
          !isNullableString(grant['classificationCeiling']) ||
          !isString(grant['reason']) ||
          !(grant['scopeTitle'] === undefined || isNullableString(grant['scopeTitle']))
        ) {
          fail('template');
        }
        return {
          presetGrantId: grant['id'] as string,
          capability,
          organizationWide: grant['organizationWide'],
          scopeTitle: (grant['scopeTitle'] as string | null | undefined) ?? null,
          scopeObjectId: grant['scopeObjectId'],
          classificationCeiling: grant['classificationCeiling'],
          reason: grant['reason'],
        };
      }),
      includes: inclusions.map((inclusion) => inclusion.roleId),
      inclusions,
    };
  });
}

export function parseRolePresetChanges(value: unknown): RolePresetChanges {
  const body = record(value);
  if (body?.['format'] !== 'kf-role-preset-changes-v1') fail('role preset changes');
  const offered = (key: string): boolean => {
    const answer = record(body[key]);
    if (typeof answer?.['available'] !== 'boolean') fail('role preset changes');
    return answer['available'];
  };
  return {
    grant: offered('grant'),
    revoke: offered('revoke'),
    include: offered('include'),
    exclude: offered('exclude'),
  };
}

export function parseInvitations(value: unknown): Invitation[] {
  const body = record(value);
  if (body?.['format'] !== 'kf-invitation-list-v1' || !Array.isArray(body['invitations'])) {
    fail('invitations');
  }
  return body['invitations'].map((candidate) => {
    const i = record(candidate) ?? fail('invitation');
    if (
      !isString(i['invitationId']) ||
      !isNullableString(i['personName']) ||
      !isNullableString(i['roleId']) ||
      !isNullableString(i['contactName']) ||
      !isString(i['invitedAt']) ||
      !isString(i['expiresAt']) ||
      typeof i['expired'] !== 'boolean' ||
      !isNullableString(i['recordState']) ||
      typeof i['sentByReader'] !== 'boolean' ||
      typeof i['forReader'] !== 'boolean'
    ) {
      fail('invitation');
    }
    return i as unknown as Invitation;
  });
}

export async function getRolePresets(caller: Caller): Promise<RolePreset[]> {
  return get('/roles', caller, parseRolePresets);
}

export async function getRolePresetChanges(caller: Caller): Promise<RolePresetChanges> {
  return get('/roles/changes', caller, parseRolePresetChanges);
}

export async function getInvitations(caller: Caller): Promise<Invitation[]> {
  return get('/invitations', caller, parseInvitations);
}
