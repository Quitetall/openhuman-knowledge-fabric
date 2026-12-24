import {
  apiBaseUrl,
  callerHeaders,
  decodeSuccessfulResponse,
  parseResponse,
  type Caller,
} from './client';
import { CaptureInputRefused, classificationsUpTo } from './capture';
import { record } from './validation';
import { MAX_ADD_FILE_BYTES } from '../../app/add/limits';

export { isSystemFile, MAX_ADD_FILE_BYTES, MAX_FOLDER_FILES } from '../../app/add/limits';

/**
 * Adding files (`/add`): each file is one `POST /ingest` — the path the capture page's photos and
 * voice notes take — scanned for what never enters the Fabric, stored content-addressed, verified
 * and recorded by `attach_evidence` as the signed-in person. One act per file. Nothing here
 * decides whether a file may be kept; the API does, and its refusal comes back with its code.
 *
 * Every file is sent with `skipIfPresent`: a file whose exact bytes are already a record the
 * person may read is answered with that record and added again by nobody. That is what lets a
 * folder be imported again after a failure without anything landing twice, and what keeps a scan
 * saved under two names one record.
 *
 * A controlled document — with a number, a revision, a class and an owning role — is still added
 * on the Documents page. This is for everything else a person has.
 */

/** The longest folder-relative path kept as the file's source path (the API takes 1024). */
const SOURCE_PATH_MAX = 1024;

/** The record's own title limit (`core.object`: 1 to 240 characters). */
const TITLE_MAX = 240;

const DOCUMENT_TYPES = [
  /^text\//,
  /^application\/pdf$/,
  /^application\/msword$/,
  /^application\/vnd\.openxmlformats-officedocument\./,
  /^application\/vnd\.oasis\.opendocument\./,
  /^application\/rtf$/,
];

const BY_EXTENSION: Readonly<Record<string, string>> = {
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  json: 'application/json',
};

/** The media type the browser stated, else one from the extension, else a plain octet stream. */
export function mediaTypeOf(name: string, stated: string): string {
  const type = (stated.split(';')[0] ?? '').trim().toLowerCase();
  if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type)) return type;
  const extension = name.toLowerCase().split('.').pop() ?? '';
  return BY_EXTENSION[extension] ?? 'application/octet-stream';
}

/** `document` for what the parser reads as text, `other` for everything else. */
export function artifactKindOf(mediaType: string): 'document' | 'other' {
  return DOCUMENT_TYPES.some((pattern) => pattern.test(mediaType)) ? 'document' : 'other';
}

/** The record's title: the file's name, whitespace collapsed, within the record's limit. */
export function titleOf(name: string): string {
  const title = [...name]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 0x20 || code === 0x7f ? ' ' : character;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  if (title === '') return 'Untitled file';
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title;
}

export interface AddFileInput {
  readonly name: string;
  readonly statedType: string;
  readonly bytes: Uint8Array;
  readonly classification: string;
  readonly note: string;
  /** Where the file sat in the folder it came from (`Contracts/2024/offer.pdf`), when it did. */
  readonly sourcePath?: string;
}

/**
 * A folder-relative path as the record keeps it: forward slashes, no empty or dot segments, no
 * control characters, within the API's limit. Undefined when nothing usable is left, or when it is
 * just the file's own name (that is already the title).
 */
export function sourcePathOf(path: string | undefined, name: string): string | undefined {
  if (path === undefined) return undefined;
  const segments = path
    .replaceAll('\\', '/')
    .split('/')
    .map((segment) =>
      [...segment]
        .filter((character) => {
          const code = character.codePointAt(0) ?? 0;
          return code >= 0x20 && code !== 0x7f;
        })
        .join('')
        .trim(),
    )
    .filter((segment) => segment !== '' && segment !== '.' && segment !== '..');
  const joined = segments.join('/');
  if (joined === '' || joined === name.trim() || joined.length > SOURCE_PATH_MAX) return undefined;
  return joined;
}

export interface AddedFile {
  readonly artifactId: string;
  /** The same person sent the same file under the same name before: the first act, replayed. */
  readonly replayed: boolean;
  /** These exact bytes were already a record the person may read; nothing was added. */
  readonly existing: boolean;
  /** Whether the Fabric read text out of the file, when the API says. */
  readonly text?: 'read' | 'unreadable' | 'not_applicable';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEXT_STATES = new Set(['read', 'unreadable', 'not_applicable']);

export function parseAddOutcome(value: unknown): AddedFile {
  const v = record(value);
  if (v === undefined || typeof v['artifactId'] !== 'string' || !UUID.test(v['artifactId'])) {
    throw new Error('ingest response did not match its contract');
  }
  const text = v['text'];
  return {
    artifactId: v['artifactId'],
    replayed: v['replayed'] === true,
    existing: v['existing'] === true,
    ...(typeof text === 'string' && TEXT_STATES.has(text)
      ? { text: text as NonNullable<AddedFile['text']> }
      : {}),
  };
}

/**
 * Checks the web can make before sending anything, each with the code the API would use for the
 * same refusal where it has one. Passing them is not permission: the API repeats every check.
 */
export function addFileProblem(
  input: Pick<AddFileInput, 'bytes' | 'classification'>,
  ceiling: string,
): { readonly code: string; readonly message: string } | undefined {
  if (input.bytes.byteLength === 0) {
    return { code: 'empty_file', message: 'the file is empty' };
  }
  if (input.bytes.byteLength > MAX_ADD_FILE_BYTES) {
    return { code: 'file_too_large', message: 'the file is larger than 10 MB' };
  }
  if (!classificationsUpTo(ceiling).includes(input.classification)) {
    return {
      code: 'classification_not_granted',
      message: 'the classification is above what this session may create',
    };
  }
  return undefined;
}

/** The `POST /ingest` body for one added file, spelled as the route spells it. */
export function addRequestBody(input: AddFileInput): Record<string, unknown> {
  if (input.note.length > 2000) throw new CaptureInputRefused('The note is over 2000 characters.');
  const mediaType = mediaTypeOf(input.name, input.statedType);
  const sourcePath = sourcePathOf(input.sourcePath, input.name);
  return {
    title: titleOf(input.name),
    artifactKind: artifactKindOf(mediaType),
    classification: input.classification,
    mediaType,
    contentBase64: Buffer.from(input.bytes).toString('base64'),
    // Already a record this person may read? Then that record is the answer, and nothing is added.
    skipIfPresent: true,
    // No key is sent: the API forms one from the person, the bytes' digest and the title, so the
    // same file added again by the same person replays the first act rather than repeating it.
    ...(input.note.trim() === '' ? {} : { reason: input.note.trim() }),
    // Recorded on the act as the file's provenance (`source_path`), beside its readable title.
    ...(sourcePath === undefined ? {} : { sourcePath }),
  };
}

export async function addFile(input: AddFileInput, caller: Caller): Promise<AddedFile> {
  const response = await fetch(`${apiBaseUrl()}/ingest`, {
    method: 'POST',
    headers: callerHeaders(caller),
    body: JSON.stringify(addRequestBody(input)),
    cache: 'no-store',
  });
  return decodeSuccessfulResponse(await parseResponse(response), parseAddOutcome);
}
