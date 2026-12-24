/**
 * What `/add` says about each file, decided without a server so it can be checked on its own.
 *
 * Every word a person reads here is plain: no code, no identifier, no message the API wrote for a
 * program. The API's code is kept on the row as a data attribute, where a test or a person helping
 * over the phone can still find it.
 */

export type TextState = 'read' | 'unreadable' | 'not_applicable';

export type AddOutcome =
  | {
      readonly status: 'added';
      readonly name: string;
      readonly artifactId: string;
      readonly replayed: boolean;
      readonly text?: TextState;
    }
  | {
      /** These exact bytes were already a record the person may read; nothing was added. */
      readonly status: 'existing';
      readonly name: string;
      readonly artifactId: string;
    }
  | {
      readonly status: 'refused';
      readonly name: string;
      readonly code: string;
      readonly reason: string;
    };

/** A file on the list before its answer is known. */
export type AddPending = {
  readonly status: 'waiting' | 'adding';
  readonly name: string;
};

export type AddRowState = AddOutcome | AddPending;

export interface AddRow {
  readonly key: string;
  /** Where it sat in the folder it came from, when it did; otherwise its name. */
  readonly path: string;
  readonly sizeBytes: number;
  readonly state: AddRowState;
}

const PLAIN: Readonly<Record<string, string>> = {
  content_refused:
    'It looks like it contains something that is never stored here, such as a password, a private key, or bank or tax details.',
  classification_not_granted:
    'You can’t mark a file as visible to fewer people than you can see yourself. Choose a wider group.',
  document_refused: 'The file couldn’t be read as a document.',
  invalid_ingest: 'The file couldn’t be read.',
  artifact_store_unconfigured: 'Storing files isn’t set up on this server yet.',
  artifact_store_rejected: 'The file store didn’t accept it.',
  artifact_conflict: 'A different file with the same fingerprint is already stored.',
  idempotency_conflict: 'This file was already sent with different details. Reload and try again.',
  empty_file: 'The file is empty.',
  file_too_large: 'The file is larger than 10 MB.',
  unavailable: 'The server couldn’t be reached.',
  unidentified: 'Your sign-in has expired. Sign in again, then try again.',
  note_too_long: 'The note is over 2,000 characters. Shorten it and try again.',
};

/** Refusals that say nothing about the file itself: sending it again may well work. */
const RETRYABLE = new Set(['unavailable', 'artifact_store_rejected', 'unidentified']);

/**
 * A refusal in words a person recognises. The API's own message is never shown: it is written for
 * a program, and can quote a rule name or a limit in bytes. An unknown code reads as a plain "it
 * couldn't be added".
 */
export function plainReason(code: string): string {
  return PLAIN[code] ?? 'It couldn’t be added.';
}

export function isRetryable(state: AddRowState): boolean {
  return state.status === 'refused' && RETRYABLE.has(state.code);
}

/** The add button names what it adds: "Add files" before any is chosen, then the count. */
export function addButtonLabel(count: number): string {
  if (count <= 0) return 'Add files';
  return count === 1 ? 'Add 1 file' : `Add ${count.toLocaleString('en-GB')} files`;
}

const number = (count: number) => count.toLocaleString('en-GB');

/** One line over the whole list: how far the run is, or what it came to. */
export function summary(rows: readonly AddRow[]): string {
  if (rows.length === 0) return '';
  const count = (status: AddRowState['status']) =>
    rows.filter((row) => row.state.status === status).length;
  const added = count('added');
  const existing = count('existing');
  const refused = count('refused');
  const pending = count('waiting') + count('adding');
  const parts = [
    ...(added === 0 ? [] : [`${number(added)} added`]),
    ...(existing === 0 ? [] : [`${number(existing)} already here`]),
    ...(refused === 0 ? [] : [`${number(refused)} not added`]),
  ];
  if (count('adding') > 0) {
    const at = rows.length - pending + 1;
    const files = rows.length === 1 ? 'file' : 'files';
    const sofar = parts.length === 0 ? '' : ` — ${parts.join(', ')} so far`;
    return `Adding ${number(at)} of ${number(rows.length)} ${files}${sofar}`;
  }
  if (pending > 0) {
    const ready = `${number(pending)} ${pending === 1 ? 'file' : 'files'} waiting`;
    return parts.length === 0 ? ready : `${parts.join(', ')}, ${ready}`;
  }
  if (added === rows.length) return added === 1 ? 'File added' : `All ${number(added)} files added`;
  if (refused === rows.length) {
    return refused === 1
      ? 'The file was not added'
      : `None of the ${number(refused)} files were added`;
  }
  return parts.join(', ');
}

/** What a row says after its name. */
export function rowSentence(state: AddRowState): string {
  switch (state.status) {
    case 'waiting':
      return 'Waiting.';
    case 'adding':
      return 'Adding…';
    case 'added':
      return state.replayed ? 'Already added by you.' : 'Added.';
    case 'existing':
      return 'Already here: the same file is already a record, so it was not added again.';
    case 'refused':
      return `Not added. ${state.reason}`;
  }
}

/** Said beside an added file when the Fabric kept it but could not read any text out of it. */
export const TEXT_UNREADABLE =
  'Its text couldn’t be read, so it is kept as the file and found by its name only.';
