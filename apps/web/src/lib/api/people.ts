/**
 * People: the organization's roles as presets of scope, and the invitations the reader may read
 * (ADR 0040 decisions 3 and 12; KF-SAS-RQ-269, RQ-275).
 *
 *   GET /roles         kf-role-presets-v1: every role, what each grants (read or act, on what, up
 *                      to which classification) and the roles it includes
 *   GET /invitations   kf-invitation-list-v1: the reader's own invitation, those they sent and
 *                      those naming them as the contact
 *
 * Read only. Granting a role and inviting a person stay owner-credential acts (KF-SAS-RQ-236):
 * nothing here, or on the pages that show it, writes either. Parsing fails closed.
 */

import { get, type Caller } from './client';
import { record } from './validation';

export interface RoleGrant {
  readonly capability: 'read' | 'act';
  readonly organizationWide: boolean;
  /** The scope's title where the reader may read the record; null otherwise. */
  readonly scopeTitle: string | null;
  readonly scopeObjectId: string;
  readonly classificationCeiling: string | null;
  readonly reason: string;
}

export interface RolePreset {
  readonly roleId: string;
  readonly description: string;
  readonly grants: readonly RoleGrant[];
  readonly includes: readonly string[];
}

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
    return {
      roleId: role['roleId'],
      description: role['description'],
      grants: templates.map((t) => {
        const grant = record(t) ?? fail('template');
        const capability = grant['capability'];
        if (
          (capability !== 'read' && capability !== 'act') ||
          typeof grant['organizationWide'] !== 'boolean' ||
          !isString(grant['scopeObjectId']) ||
          !isNullableString(grant['classificationCeiling']) ||
          !isString(grant['reason']) ||
          !(grant['scopeTitle'] === undefined || isNullableString(grant['scopeTitle']))
        ) {
          fail('template');
        }
        return {
          capability,
          organizationWide: grant['organizationWide'],
          scopeTitle: (grant['scopeTitle'] as string | null | undefined) ?? null,
          scopeObjectId: grant['scopeObjectId'],
          classificationCeiling: grant['classificationCeiling'],
          reason: grant['reason'],
        };
      }),
      includes: includes.map((i) => {
        const included = record(i);
        return isString(included?.['roleId']) ? included['roleId'] : fail('inclusion');
      }),
    };
  });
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

export async function getInvitations(caller: Caller): Promise<Invitation[]> {
  return get('/invitations', caller, parseInvitations);
}
