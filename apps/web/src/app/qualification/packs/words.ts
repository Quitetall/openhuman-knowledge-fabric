import { roleWords } from '../../../lib/auth/identity-label';
import type { ApproveWithheld } from '../../../lib/api/qualification';

/**
 * A qualification pack in words (ADR 0038; SAS §24A, §24B): its standing, how a person's
 * qualification against it closes, and why approving it is not offered to this reader. The API's
 * codes stay in the API; a person reads sentences. Nothing here reads which role the reader holds:
 * the roles named are the pack's own, shown by name.
 */

/** A pack's standing, from its state and whether its newest revision is approved. */
export function packStanding(pack: {
  readonly state: string;
  readonly approvedAt: string | null;
}): {
  readonly words: string;
  readonly badge: string;
} {
  if (pack.state === 'retired') return { words: 'Retired', badge: 'kf-badge-terminal' };
  if (pack.approvedAt === null) {
    return { words: 'Draft, awaiting approval', badge: 'kf-badge-awaiting' };
  }
  return { words: 'Approved, in use', badge: 'kf-badge-active' };
}

/** How a person's qualification against the pack closes. */
export function closingWords(pack: {
  readonly closing: 'on_evidence' | 'on_acceptance';
  readonly acceptorRole: string | null;
}): string {
  const acceptor = pack.closing === 'on_acceptance' ? pack.acceptorRole : null;
  return acceptor
    ? `A person is qualified when someone holding ${roleWords(acceptor)} accepts them, once nothing is missing.`
    : 'A person is qualified when every mandatory requirement is credited.';
}

/** Who accepts a requirement, from its `accepted_by`. */
export function acceptedByWords(acceptedBy: string): string {
  if (acceptedBy === 'self') return 'the person themself, by acknowledging it';
  if (acceptedBy === 'contact') return 'their contact';
  const at = acceptedBy.indexOf(':');
  return at < 0 ? acceptedBy : `someone holding ${roleWords(acceptedBy.slice(at + 1))}`;
}

/** Why approving is not offered, as a sentence the reader can act on. */
export const WITHHELD_WORDS: Readonly<Record<ApproveWithheld, string>> = {
  not_a_draft: 'This revision is not awaiting approval.',
  agent: 'An agent does not approve packs; a person does.',
  drafted_by_reader:
    'You drafted this revision, so you do not approve it: another person with the authority to approve packs does. They see it here.',
  not_permitted: 'Approving packs is not part of the role you are working in.',
};
