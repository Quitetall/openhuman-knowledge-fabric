/**
 * The people pages in words: what a role grants and where an invitation stands, said the way a
 * person would say it, never as ids or codes (SAS §24B). Pure, so each sentence is tested.
 *
 * Nothing here decides anything from which role it is (KF-SAS-RQ-262): a role is described by
 * the grants and inclusions the API returned for it, and every role is described the same way.
 */

import { CLASSIFICATION_SHORT, roleWords } from '../../lib/auth/identity-label';
import type { Invitation, RoleGrant, RolePreset } from '../../lib/api/people';
import { isKnownRefusal, refusalWords } from '../../lib/refusal-words';

export { roleWords };

function ceilingWords(ceiling: string | null): string {
  if (ceiling === null) return 'up to the person’s own clearance';
  const word = CLASSIFICATION_SHORT[ceiling];
  return word === undefined ? 'up to a classification set for it' : `up to ${word}`;
}

/** "Reads everything in the organization, up to Confidential." */
export function grantSentence(grant: RoleGrant): string {
  const verb = grant.capability === 'act' ? 'Can act on' : 'Reads';
  const what = grant.organizationWide
    ? 'everything in the organization'
    : grant.scopeTitle === null
      ? 'a record you cannot see'
      : grant.scopeTitle;
  return `${verb} ${what}, ${ceilingWords(grant.classificationCeiling)}.`;
}

/** Up to this many grants of one kind are each said in a line; more are counted, and listed on request. */
export const GRANTS_SAID_EACH = 3;

/** A line on the roles page: one grant, or several of one kind counted together. */
export type GrantLine =
  | { readonly kind: 'one'; readonly sentence: string }
  | {
      readonly kind: 'many';
      readonly sentence: string;
      /** Each record the reader may see, by title: shown only when asked for. */
      readonly titles: readonly string[];
    };

/**
 * A role's grants as lines a person reads. Organization-wide grants and up to GRANTS_SAID_EACH
 * scoped grants of one kind (read or act, up to one classification) are said one by one; a role
 * that reads hundreds of records one by one says how many, so the page is not a list of them.
 * Why each was granted is the owner's own note, often a matrix's reference: the page offers it on
 * request, beside the lines (grantReasons).
 */
export function grantLines(grants: readonly RoleGrant[]): readonly GrantLine[] {
  const lines: GrantLine[] = [];
  const kinds = new Map<string, RoleGrant[]>();
  for (const grant of grants) {
    if (grant.organizationWide) {
      lines.push({ kind: 'one', sentence: grantSentence(grant) });
      continue;
    }
    const key = `${grant.capability}\u0000${grant.classificationCeiling ?? ''}`;
    kinds.set(key, [...(kinds.get(key) ?? []), grant]);
  }
  for (const group of kinds.values()) {
    if (group.length <= GRANTS_SAID_EACH) {
      for (const grant of group) lines.push({ kind: 'one', sentence: grantSentence(grant) });
      continue;
    }
    const first = group[0]!;
    const verb = first.capability === 'act' ? 'Can act on' : 'Reads';
    const unseen = group.filter((grant) => grant.scopeTitle === null).length;
    const hidden =
      unseen === 0
        ? ''
        : ` (${String(unseen)} of them ${unseen === 1 ? 'is' : 'are'} not yours to see)`;
    lines.push({
      kind: 'many',
      sentence: `${verb} ${String(group.length)} records${hidden}, ${ceilingWords(first.classificationCeiling)}.`,
      titles: group.flatMap((grant) => (grant.scopeTitle === null ? [] : [grant.scopeTitle])),
    });
  }
  return lines;
}

/** Why each grant was made, as the owner recorded it, beside what it grants. */
export function grantReasons(
  grants: readonly RoleGrant[],
): readonly { readonly sentence: string; readonly reason: string }[] {
  return grants.map((grant) => ({ sentence: grantSentence(grant), reason: grant.reason }));
}

/** The roles a role includes, by name, and so everything they grant: "Includes Staff and Engineer." */
export function includesSentence(role: RolePreset): string | null {
  if (role.includes.length === 0) return null;
  const names = role.includes.map(roleWords);
  const list =
    names.length === 1
      ? names[0]!
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`;
  return `Includes ${list}, and so everything ${names.length === 1 ? 'it grants' : 'they grant'}.`;
}

export type InvitationVerdict = 'good' | 'waiting' | 'attention' | 'ended';

export interface InvitationState {
  readonly verdict: InvitationVerdict;
  readonly words: string;
}

/**
 * Where an invitation stands, from what the API can show: whether the link has expired, and the
 * qualification record's state where the reader may read it. Signing in is not recorded on the
 * invitation, so "waiting" says what the link allows, not whether it was used.
 */
export function invitationState(invitation: Invitation): InvitationState {
  switch (invitation.recordState) {
    case 'qualified':
      return { verdict: 'good', words: 'Joined and qualified.' };
    case 'withdrawn':
      return { verdict: 'ended', words: 'Their qualification was withdrawn.' };
    case 'superseded':
      return { verdict: 'ended', words: 'Their qualification was replaced by a newer one.' };
    default:
      break;
  }
  if (invitation.expired) {
    return {
      verdict: 'attention',
      words:
        invitation.recordState === 'assigned'
          ? 'The link has expired; their qualification is still open. If they have not signed in yet, the owner can send a new link.'
          : 'The link has expired. If they have not signed in yet, the owner can send a new link.',
    };
  }
  return {
    verdict: 'waiting',
    words:
      invitation.recordState === 'assigned'
        ? 'Invited; working through Start Here.'
        : 'Invited; the link is waiting to be used.',
  };
}

/** Who an invitation is for, as the reader may name them. */
export function invitee(invitation: Invitation): string {
  if (invitation.forReader) return 'You';
  return invitation.personName ?? 'Someone you cannot see';
}

// ── Changing a role's preset (people/roles; ADR 0040 decision 4) ─────────────────────────────

/** The limits a grant may carry, in words, for the form's choice. The value sent is the id. */
export const CEILING_CHOICES: readonly { readonly value: string; readonly words: string }[] = [
  { value: '', words: 'Each person’s own clearance' },
  { value: 'public', words: 'Public: anyone, including outside the company' },
  { value: 'internal', words: 'Company: everyone in the company' },
  { value: 'confidential', words: 'Confidential: a smaller group' },
  { value: 'restricted', words: 'Restricted: the fewest people' },
];

/**
 * The roles `role` could include: every other role it does not include already. Whether an
 * inclusion would close a cycle is the database's to say, and it says so when asked.
 */
export function includableRoles(
  role: RolePreset,
  roles: readonly RolePreset[],
): readonly RolePreset[] {
  const open = new Map(roles.map((candidate) => [candidate.roleId, candidate]));
  for (const taken of [role.roleId, ...role.includes]) open.delete(taken);
  return [...open.values()];
}

/** What the page says after a change was made: a closed set, so a link cannot put words here. */
const ROLE_CHANGE_DONE: Readonly<Record<string, string>> = {
  granted:
    'Given. Everyone who holds this role has it now. The change is recorded as yours, with your reason.',
  removed:
    'Removed. Nobody has it through this role any more. The change is recorded as yours, with your reason.',
  included:
    'Included. Everyone who holds this role now has everything that role grants as well. The change is recorded as yours, with your reason.',
  excluded:
    'No longer included. Everyone who holds this role keeps only what it grants itself and through the roles it still includes. The change is recorded as yours, with your reason.',
};

/** Why a change was not made, in words; each key is one the actions below send. */
const ROLE_CHANGE_REFUSED: Readonly<Record<string, string>> = {
  already: 'This role already has that. Nothing was changed.',
  cycle:
    'That would make the role include itself, through the roles it already includes. Nothing was changed.',
  gone: 'That had already been taken away. The page now shows what the role has.',
  reason: 'Say why, in a few words, and try again. The reason is recorded with the change.',
  choose: 'Choose what to change, then try again.',
  expired: 'This form has expired. It has been reloaded; try again.',
  'not-allowed':
    'Changing a role needs authority to act on the whole organization, and the role you are working in does not give it here.',
  refused: 'That change could not be made as asked. Nothing was changed.',
};

/** Where an API refusal of a preset act belongs among the words above, from its code and message. */
export function roleChangeRefusal(code: string, message: string): string {
  if (code === 'precondition_failed') {
    if (/already part of the preset/i.test(message)) return 'already';
    if (/cycle/i.test(message)) return 'cycle';
    if (/already be retired|already retired|no live/i.test(message)) return 'gone';
    return 'refused';
  }
  if (code === 'reason_required') return 'reason';
  if (code === 'act_not_granted' || code === 'actor_not_authorized' || code === 'role_not_held') {
    return 'not-allowed';
  }
  return isKnownRefusal(code) ? code : 'refused';
}

export interface RoleChangeOutcome {
  readonly kind: 'done' | 'refused';
  readonly words: string;
}

/**
 * The outcome a change sent the page back with, as words, or none. Only keys this module knows
 * are said: anything else in the address is ignored, never shown.
 */
export function roleChangeOutcome(
  done: string | undefined,
  refused: string | undefined,
): RoleChangeOutcome | undefined {
  if (done !== undefined && Object.hasOwn(ROLE_CHANGE_DONE, done)) {
    return { kind: 'done', words: ROLE_CHANGE_DONE[done]! };
  }
  if (refused === undefined) return undefined;
  if (Object.hasOwn(ROLE_CHANGE_REFUSED, refused)) {
    return { kind: 'refused', words: ROLE_CHANGE_REFUSED[refused]! };
  }
  return { kind: 'refused', words: refusalWords(refused) };
}
