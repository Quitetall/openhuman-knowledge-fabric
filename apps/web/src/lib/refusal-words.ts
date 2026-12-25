/**
 * Why an act was refused, in words a person recognises (SAS §24B: plain words; codes and the
 * API's own messages never reach the page). A page is sent back with the refusal's code, never
 * its text, and reads it here as a closed set — so a crafted link cannot put words on the page.
 */

const PLAIN: Readonly<Record<string, string>> = {
  blocked_here: 'This step needs its own sign-off and can’t be done from this page.',
  version_conflict: 'It changed after you opened it. Reload the page and try again.',
  illegal_transition: 'It can’t move to that state from where it is now.',
  reason_required: 'Say why, in a few words, and try again.',
  separation_of_duty: 'Someone other than whoever added it has to do this.',
  actor_not_authorized: 'Your role here doesn’t allow this.',
  role_not_held: 'Your role here doesn’t allow this.',
  act_not_granted: 'Your role here doesn’t allow this.',
  classification_not_granted: 'This is beyond what you’re cleared to see.',
  precondition_failed: 'It isn’t ready for that yet.',
  idempotency_conflict: 'This was already sent with different details. Reload the page and retry.',
  not_attested: 'Your sign-in has expired. Sign in again and retry.',
  unidentified: 'Your sign-in has expired. Sign in again and retry.',
  object_not_visible: 'It can’t be found any more.',
};

/** True for a code this module has words for, so a link cannot pass anything else through. */
export function isKnownRefusal(code: string): boolean {
  return Object.hasOwn(PLAIN, code);
}

export function refusalWords(code: string | undefined): string {
  return (
    (code === undefined ? undefined : PLAIN[code]) ??
    'It wasn’t done. Try again, or ask whoever looks after this Fabric.'
  );
}
