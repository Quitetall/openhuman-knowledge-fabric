import type { ApiError } from '../../lib/api';

/**
 * What the record page's Verify says, decided without a server so it can be checked on its own:
 * the sentence for each reason a person may not verify, the reason recorded with a one-click
 * verification, and how the API's refusal and the page's `?verify=` are read.
 */

/** The reason recorded with a one-click verification: what Needs you offers as its default. */
export const ONE_CLICK_REASON = 'Read it and checked it against the source';

/** Why not, in words a person recognises. Every refusal key the page can be sent back with. */
export const VERIFY_WORDS = {
  own_record:
    'You added this record, or an agent added it for you, so someone else has to check it.',
  not_authority:
    'Only someone acting with technical authority can verify records. Anyone who holds that role here can check this one.',
  agent: 'An agent can’t verify records. The person it acts for verifies them.',
  verified: 'Someone has already checked this record.',
  changed: 'This record changed after you opened it. Read it again, then verify.',
  pace: 'You verified another record a moment ago. Take a moment to read this one, then verify it.',
  signin: 'Your sign-in has expired. Sign in again, then verify.',
  gone: 'This record can’t be found any more.',
  unknown: 'You can’t verify this record here.',
  other: 'It wasn’t verified. Try again, or ask whoever looks after this Fabric.',
} as const;

export type VerifyOutcomeKey = keyof typeof VERIFY_WORDS | 'done';

/** The `?verify=` value a page was sent back with, read as a closed set: anything else is none. */
export function verifyOutcome(value: string | string[] | undefined): VerifyOutcomeKey | undefined {
  if (typeof value !== 'string') return undefined;
  return value === 'done' || Object.hasOwn(VERIFY_WORDS, value)
    ? (value as VerifyOutcomeKey)
    : undefined;
}

/** A record id as the API names one. */
export const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Where to come back to: this record's own page, as the object or the document, and nothing
 * else, so a form cannot be made to send a person elsewhere.
 */
export function verifyReturnPath(returnTo: string, recordId: string): string {
  const encoded = encodeURIComponent(recordId);
  return returnTo === `/documents/${encoded}` ? returnTo : `/objects/${encoded}`;
}

/**
 * The refusal, as the key of its plain sentence: by the API's code and, for the two refusals that
 * share `precondition_failed`, by which facts its detail names — never by its message.
 */
export function verifyRefusalKey(error: Pick<ApiError, 'code' | 'detail'>): VerifyOutcomeKey {
  const detail =
    typeof error.detail === 'object' && error.detail !== null
      ? (error.detail as Record<string, unknown>)
      : {};
  switch (error.code) {
    case 'separation_of_duty':
      return 'own_record';
    case 'actor_not_authorized':
    case 'role_not_held':
    case 'act_not_granted':
      return 'not_authority';
    case 'agent_cannot_answer':
      return 'agent';
    case 'version_conflict':
      return 'changed';
    case 'object_not_visible':
    case 'not_found':
      return 'gone';
    case 'unidentified':
    case 'not_attested':
      return 'signin';
    case 'precondition_failed':
      if ('bulkGesture' in detail) return 'pace';
      if ('objectId' in detail && 'basis' in detail) return 'verified';
      return 'other';
    default:
      return 'other';
  }
}
