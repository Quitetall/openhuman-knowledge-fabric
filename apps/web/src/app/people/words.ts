/**
 * The people pages in words: what a role grants and where an invitation stands, said the way a
 * person would say it, never as ids or codes (SAS §24B). Pure, so each sentence is tested.
 *
 * Nothing here decides anything from which role it is (KF-SAS-RQ-262): a role is described by
 * the grants and inclusions the API returned for it, and every role is described the same way.
 */

import { CLASSIFICATION_SHORT, roleWords } from '../../lib/auth/identity-label';
import type { Invitation, RoleGrant, RolePreset } from '../../lib/api/people';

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
