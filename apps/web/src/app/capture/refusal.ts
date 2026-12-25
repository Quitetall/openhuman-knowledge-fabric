/**
 * Why a capture was not recorded, in words a person recognises (SAS §24B: plain words; codes and
 * raw messages never reach the page). The API's code decides the sentence; its message, written
 * for whoever reads the logs, is never shown.
 */

const PLAIN: Readonly<Record<string, string>> = {
  content_refused:
    'The photo or voice note looks like it contains something that is never stored here, such as a password, a private key, or bank or tax details.',
  classification_not_granted:
    'You can’t mark it as visible to fewer people than you can see yourself. Choose a wider group.',
  document_refused: 'The photo or voice note couldn’t be read.',
  invalid_ingest: 'The photo or voice note couldn’t be read.',
  artifact_store_unconfigured: 'Storing photos and voice notes isn’t set up on this server yet.',
  artifact_store_rejected: 'The file store didn’t accept it. Try again in a minute.',
  artifact_conflict: 'A different file with the same fingerprint is already stored.',
  idempotency_conflict: 'This was already sent with different details. Reload the page and retry.',
  no_live_assignment: 'You have no current role here that lets you record a note.',
  acting_assignment_ambiguous: 'Choose which of your roles you are acting in, then try again.',
  unidentified: 'Your sign-in has expired. Sign in again and retry.',
  unavailable: 'The server couldn’t be reached. Try again in a minute.',
};

/**
 * Why the note itself was not recorded. A note carries no classification of its own: it is
 * recorded for everyone in the company (`internal`), and a person whose clearance does not reach
 * that is refused rather than having it recorded for fewer people or more (REQ-280). Nothing on the
 * form can change that, so the sentence names who can.
 */
export function noteRefusal(code: string): string {
  return code === 'classification_not_granted'
    ? 'A note is recorded for everyone in the company, and your clearance doesn’t reach that. Ask whoever looks after this Fabric for a clearance to “Everyone in the company”.'
    : captureRefusal(code);
}

export function captureRefusal(code: string): string {
  return (
    PLAIN[code] ??
    (code.startsWith('invalid_')
      ? 'The note couldn’t be read. Check what you wrote and try again.'
      : 'It wasn’t recorded. Try again, or ask whoever looks after this Fabric.')
  );
}
