import { getDocumentDownload } from './document-operations';
import { get, type Caller } from './client';
import type { ObjectView, ObjectViewMember } from './object-views';
import { nonNegativeInteger, record } from './validation';

/**
 * An artifact's retained file, as its Object View states it: the newest `artifact_version` row.
 * Read from the projection the API already authorized, never from the object store.
 */
export interface ArtifactFile {
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly versionNo: number;
  /** How this version was made, e.g. `extracted:pdftotext`; null for a file as received. */
  readonly revisionLabel: string | null;
}

export function artifactFile(member: ObjectViewMember): ArtifactFile | undefined {
  if (member.objectType !== 'artifact') return undefined;
  const rows = member.content?.['content.artifact_version'];
  const versions = (Array.isArray(rows) ? rows : [rows])
    .map(record)
    .filter((row): row is Record<string, unknown> => row !== undefined)
    .filter(
      (row) =>
        typeof row['media_type'] === 'string' &&
        typeof row['sha256'] === 'string' &&
        nonNegativeInteger(row['size_bytes']) &&
        nonNegativeInteger(row['version_no']),
    )
    .map((row) => ({
      mediaType: String(row['media_type']),
      sizeBytes: Number(row['size_bytes']),
      sha256: String(row['sha256']),
      versionNo: Number(row['version_no']),
      revisionLabel: typeof row['revision_label'] === 'string' ? row['revision_label'] : null,
    }));
  if (versions.length === 0) return undefined;
  return versions.reduce((newest, version) =>
    version.versionNo > newest.versionNo ? version : newest,
  );
}

/**
 * The extraction pair around an artifact. Extracted text is its own artifact with a `derived_from`
 * edge to the file it came from (text → original), so the subject's text is the source of an
 * inbound edge and its original is the target of an outbound one.
 */
export interface ArtifactDerivation {
  readonly extractedTextId?: string;
  readonly extractedFromId?: string;
}

export function artifactDerivation(view: ObjectView): ArtifactDerivation {
  const id = view.subject.objectId;
  const derived = view.edges.filter((edge) => edge.relationType === 'derived_from');
  const extractedTextId = derived.find((edge) => edge.targetId === id)?.sourceId;
  const extractedFromId = derived.find((edge) => edge.sourceId === id)?.targetId;
  return {
    ...(extractedTextId === undefined ? {} : { extractedTextId }),
    ...(extractedFromId === undefined ? {} : { extractedFromId }),
  };
}

/** Enough to read any extraction in the corpus through; a longer one is cut and says so. */
export const ARTIFACT_TEXT_LIMIT_BYTES = 200 * 1024;

export interface ArtifactText {
  readonly text: string;
  readonly truncated: boolean;
}

export function isPlainText(mediaType: string | null): boolean {
  return mediaType?.split(';', 1)[0]?.trim().toLowerCase() === 'text/plain';
}

/**
 * Read an artifact's text through the API's source route — the same authorized read a download
 * is — keeping at most `limit` bytes. Refuses anything the API does not label `text/plain`, so a
 * page never renders a binary as characters.
 */
export async function getArtifactText(
  id: string,
  caller: Caller,
  limit = ARTIFACT_TEXT_LIMIT_BYTES,
): Promise<ArtifactText> {
  const response = await getDocumentDownload(`/documents/${encodeURIComponent(id)}/source`, caller);
  if (!isPlainText(response.headers.get('content-type'))) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('artifact is not plain text');
  }
  const decoder = new TextDecoder('utf-8');
  if (response.body === null) return { text: '', truncated: false };
  const reader = response.body.getReader();
  let text = '';
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { text: text + decoder.decode(), truncated: false };
    const room = limit - received;
    if (value.byteLength > room) {
      // Streamed decoding holds back a character split at the cut rather than inventing one.
      text += decoder.decode(value.subarray(0, room), { stream: true });
      await reader.cancel().catch(() => undefined);
      return { text, truncated: true };
    }
    received += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * The text the Fabric read out of a file when it was added (`GET /objects/:id/text`): its newest
 * version's parse, the text search finds it by. `text` is null when that version has no parse —
 * the parser does not read this kind of file, or could not read this one.
 */
export interface ParsedText {
  readonly text: string | null;
  readonly truncated: boolean;
}

export function parseParsedText(value: unknown): ParsedText {
  const body = record(value);
  const text = body?.['text'];
  if (body === undefined || (text !== null && typeof text !== 'string')) {
    throw new Error('parsed text response did not match its contract');
  }
  return { text, truncated: body['truncated'] === true };
}

export async function getParsedText(id: string, caller: Caller): Promise<ParsedText> {
  return get(`/objects/${encodeURIComponent(id)}/text`, caller, parseParsedText);
}

/**
 * What a file is, in the words a person uses, decided by its media type alone. `photo` and
 * `voice` are the kinds a record page shows in place (an `<img>`, an `<audio>`); `document` is a
 * kind whose text the Fabric reads when it is added, so a page can say plainly when it could not.
 */
export type FileKind = 'photo' | 'voice' | 'pdf' | 'document' | 'text' | 'other';

const PHOTO_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

const VOICE_TYPES: ReadonlySet<string> = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/aac',
  'audio/wav',
  'audio/x-m4a',
]);

const DOCUMENT_TYPES: ReadonlySet<string> = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.oasis.opendocument.text',
  'text/markdown',
]);

/** The bare media type: lower case, without parameters (`audio/webm;codecs=opus` → `audio/webm`). */
export function bareMediaType(mediaType: string): string {
  return (mediaType.split(';', 1)[0] ?? '').trim().toLowerCase();
}

export function fileKind(mediaType: string): FileKind {
  const type = bareMediaType(mediaType);
  if (PHOTO_TYPES.has(type)) return 'photo';
  if (VOICE_TYPES.has(type)) return 'voice';
  if (type === 'application/pdf') return 'pdf';
  if (DOCUMENT_TYPES.has(type)) return 'document';
  if (type === 'text/plain') return 'text';
  return 'other';
}

const FORMAT_WORDS: Readonly<Record<string, string>> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
  'image/gif': 'GIF',
  'image/heic': 'HEIC',
  'image/heif': 'HEIF',
  'audio/webm': 'WebM',
  'audio/ogg': 'Ogg',
  'audio/mp4': 'MP4',
  'audio/x-m4a': 'M4A',
  'audio/mpeg': 'MP3',
  'audio/aac': 'AAC',
  'audio/wav': 'WAV',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'application/vnd.oasis.opendocument.text': 'OpenDocument',
  'text/markdown': 'Markdown',
  'text/csv': 'CSV',
  'application/json': 'JSON',
};

/** "Photo (JPEG)", "Voice note (WebM)", "PDF document", "Word document", "File". */
export function fileKindLabel(mediaType: string): string {
  const type = bareMediaType(mediaType);
  const format = FORMAT_WORDS[type];
  switch (fileKind(type)) {
    case 'photo':
      return format === undefined ? 'Photo' : `Photo (${format})`;
    case 'voice':
      return format === undefined ? 'Voice note' : `Voice note (${format})`;
    case 'pdf':
      return 'PDF document';
    case 'document':
      return format === undefined ? 'Document' : `${format} document`;
    case 'text':
      return 'Plain text';
    default:
      return format === undefined ? 'File' : `${format} file`;
  }
}
