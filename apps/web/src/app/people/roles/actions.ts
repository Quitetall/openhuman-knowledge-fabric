'use server';

import { redirect } from 'next/navigation';
import { act, ApiError } from '../../../lib/api';
import { webCaller } from '../../../lib/session';
import { roleChangeRefusal } from '../words';

/**
 * The four gestures that change a role's preset (ADR 0040 decision 4; KF-SAS-RQ-269), each one
 * institutional act through `POST /actions/:actionType`, as the signed-in person, targeting the
 * organization they are working in (role-presets.ts refuses a preset act that does not):
 *
 *   grantRoleScope   `grant_role_scope`   read or act, on the organization or on one record picked
 *                                         from a search, up to a classification, with a reason
 *   revokeRoleScope  `revoke_role_scope`  retire one of the role's grants, with a reason
 *   includeRole      `include_role`       the role includes another, with a reason
 *   excludeRole      `exclude_role`       retire one inclusion, with a reason
 *
 * The page offers each only where the API's preflight said this reader may perform it
 * (`GET /roles/changes`); nothing here re-decides that, and nothing here can make an act the API
 * would refuse. The dispatcher and the database decide every act. The page is sent back with a
 * key for what happened, never the API's message, and says it in words (people/words.ts).
 */

const PATH = '/people/roles';
/** A role's id as the vocabulary spells it (`kf define-role`, the seeded names). */
const ROLE_ID = /^[a-z][a-z0-9_]{0,62}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GESTURE = /^[A-Za-z0-9-]{8,48}$/;
const CEILINGS = new Set(['', 'public', 'internal', 'confidential', 'restricted']);
const MAX_REASON = 2000;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** Back to the role on the page, with what happened as a key the page words. */
function back(roleId: string, outcome: { done: string } | { refused: string }): never {
  const query = new URLSearchParams({ ...outcome, at: roleId });
  redirect(`${PATH}?${query.toString()}#role-${roleId}`);
}

interface Common {
  readonly roleId: string;
  readonly gesture: string;
  readonly reason: string;
}

/** What every gesture carries: the role, the form's one-time key and a reason. */
function common(form: FormData): Common {
  const roleId = text(form, 'roleId');
  if (!ROLE_ID.test(roleId)) redirect(PATH);
  const gesture = text(form, 'gestureId');
  if (!GESTURE.test(gesture)) back(roleId, { refused: 'expired' });
  const reason = text(form, 'reason');
  if (reason === '' || reason.length > MAX_REASON) back(roleId, { refused: 'reason' });
  return { roleId, gesture, reason };
}

async function perform(
  { roleId, gesture, reason }: Common,
  actionType: 'grant_role_scope' | 'revoke_role_scope' | 'include_role' | 'exclude_role',
  scope: readonly string[],
  payload: Record<string, string>,
  done: string,
): Promise<never> {
  const caller = await webCaller(PATH);
  try {
    await act(
      actionType,
      {
        // The organization first: a preset applies to every holder of the role in it.
        targetIds: [caller.organizationId, ...scope],
        payload,
        reason,
        // One key per rendered form: pressing twice replays the one act, never makes two.
        idempotencyKey: `web-${actionType}-${gesture}`,
      },
      caller,
    );
  } catch (error: unknown) {
    if (error instanceof ApiError && error.isRefusal) {
      back(roleId, { refused: roleChangeRefusal(error.code, error.message) });
    }
    throw error;
  }
  back(roleId, { done });
}

/** Give the role read or act, on the whole organization or one record, up to a classification. */
export async function grantRoleScope(form: FormData): Promise<void> {
  const given = common(form);
  const capability = text(form, 'capability');
  const scope = text(form, 'scope').toLowerCase();
  const ceiling = text(form, 'ceiling');
  const onOrganization = scope === 'organization';
  if (
    (capability !== 'read' && capability !== 'act') ||
    (!onOrganization && !UUID.test(scope)) ||
    !CEILINGS.has(ceiling)
  ) {
    back(given.roleId, { refused: 'choose' });
  }
  await perform(
    given,
    'grant_role_scope',
    onOrganization ? [] : [scope],
    {
      role_id: given.roleId,
      capability,
      ...(ceiling === '' ? {} : { classification_ceiling: ceiling }),
    },
    'granted',
  );
}

/** Take one of the role's grants away. */
export async function revokeRoleScope(form: FormData): Promise<void> {
  const given = common(form);
  const grant = text(form, 'presetGrantId').toLowerCase();
  if (!UUID.test(grant)) back(given.roleId, { refused: 'choose' });
  await perform(given, 'revoke_role_scope', [], { preset_grant_id: grant }, 'removed');
}

/** The role includes another, and so everything it grants. */
export async function includeRole(form: FormData): Promise<void> {
  const given = common(form);
  const included = text(form, 'includedRoleId');
  if (!ROLE_ID.test(included)) back(given.roleId, { refused: 'choose' });
  await perform(
    given,
    'include_role',
    [],
    { role_id: given.roleId, included_role_id: included },
    'included',
  );
}

/** Stop including a role. */
export async function excludeRole(form: FormData): Promise<void> {
  const given = common(form);
  const inclusion = text(form, 'inclusionId').toLowerCase();
  if (!UUID.test(inclusion)) back(given.roleId, { refused: 'choose' });
  await perform(given, 'exclude_role', [], { inclusion_id: inclusion }, 'excluded');
}
