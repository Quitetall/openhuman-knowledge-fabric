import type { FastifyInstance } from 'fastify';
import { withTransaction, bindPrincipal } from '@kf/database';
import { readGranted } from '@kf/authorization';
import { refuseUnidentified } from '../actions.js';
import {
  DEFAULT_DOCUMENT_SOURCE_DOWNLOAD_MAX_BYTES,
  type DocumentRoutesOptions,
} from './contracts.js';
import {
  DocumentBytesUnavailable,
  documentSourceBytes,
  degradedReadFrom,
  readVerifiedDocumentBytes,
} from './source-bytes.js';

const MEDIA_TYPE = /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/;

function downloadMediaType(mediaType: string): string {
  return MEDIA_TYPE.test(mediaType) ? mediaType : 'application/octet-stream';
}

/**
 * The media types a browser may be asked to show in place (`?disposition=inline`) rather than
 * save: a PDF opens in the browser's own viewer, plain text as text, and a photo or a voice note —
 * what `/capture` takes from a phone — is shown in the record page's `<img>` or played in its
 * `<audio>`. Everything else is always an attachment, and `nosniff` stops a browser
 * second-guessing either. SVG is deliberately absent: it is a document that can carry script, not
 * a picture.
 */
const INLINE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'text/plain',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/aac',
  'audio/wav',
  'audio/x-m4a',
]);

function extensionFor(mediaType: string): string {
  return (
    {
      'text/plain': '.txt',
      'text/markdown': '.md',
      'text/html': '.html',
      'text/csv': '.csv',
      'application/pdf': '.pdf',
      'application/json': '.json',
      'application/vnd.oasis.opendocument.text': '.odt',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
      'image/jpeg': '.jpg',
      'image/png': '.png',
      'image/webp': '.webp',
      'image/gif': '.gif',
      'image/heic': '.heic',
      'image/heif': '.heif',
      'audio/webm': '.webm',
      'audio/ogg': '.ogg',
      'audio/mp4': '.m4a',
      'audio/x-m4a': '.m4a',
      'audio/mpeg': '.mp3',
      'audio/aac': '.aac',
      'audio/wav': '.wav',
    }[mediaType] ?? '.bin'
  );
}

/** One satisfiable byte range of a body `size` bytes long, inclusive at both ends. */
export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/**
 * A `Range` request header, read as RFC 9110 §14.1.2 reads a single byte range.
 *
 *   undefined     serve the whole body (no header, another unit, several ranges, or a header
 *                 that does not parse — §14.2 lets a server ignore a Range it does not support)
 *   'unsatisfiable'  answer 416 with `Content-Range: bytes * /size`
 *   a range       answer 206 with exactly those bytes
 *
 * Why the source route answers ranges at all: Safari on an iPhone will not play an `<audio>`
 * element whose server does not, so a voice note captured on a phone could not be played back on
 * the same phone. Several ranges in one request (a multipart answer) are not needed by any media
 * element and are served as the whole body.
 */
export function parseByteRange(
  header: string | undefined,
  size: number,
): ByteRange | 'unsatisfiable' | undefined {
  if (header === undefined) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return undefined;
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') return undefined;
  if (first === '') {
    // A suffix: the last N bytes.
    const length = Number(last);
    if (!Number.isSafeInteger(length) || length === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(first);
  if (!Number.isSafeInteger(start) || start >= size) return 'unsatisfiable';
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (!Number.isSafeInteger(end) || end < start) return undefined;
  return { start, end };
}

export function registerDocumentSourceRoute(
  app: FastifyInstance,
  options: DocumentRoutesOptions,
): void {
  app.get<{ Params: { id: string }; Querystring: { disposition?: string } }>(
    '/documents/:id/source',
    async (request, reply) => {
      let identity;
      try {
        identity = await options.identify({ headers: request.headers as Record<string, unknown> });
      } catch (error: unknown) {
        return refuseUnidentified(reply, error);
      }
      if (options.store === undefined) {
        return reply.code(503).send({ error: 'artifact_store_unconfigured' });
      }
      const maxBytes = options.maxSourceDownloadBytes ?? DEFAULT_DOCUMENT_SOURCE_DOWNLOAD_MAX_BYTES;
      if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
        request.log.error('invalid document source download ceiling');
        return reply.code(503).send({ error: 'immutable_source_unavailable' });
      }
      let source;
      try {
        source = await withTransaction(options.pool, async (tx) => {
          await bindPrincipal(tx, identity);
          if (!(await readGranted(tx, identity, request.params.id))) return undefined;
          return documentSourceBytes(tx, request.params.id, maxBytes);
        });
      } catch (error: unknown) {
        if (error instanceof DocumentBytesUnavailable && error.failure === 'too_large') {
          return reply.code(413).send({ error: 'source_download_limit_exceeded' });
        }
        request.log.error({ err: error }, 'document source metadata failed verification');
        return reply.code(409).send({ error: 'immutable_source_unavailable' });
      }
      if (source === undefined) return reply.code(404).send({ error: 'not_found' });
      let bytes: Buffer;
      try {
        const stores = options.stores;
        const served = await readVerifiedDocumentBytes(
          options.store,
          source,
          stores === undefined
            ? undefined
            : degradedReadFrom(options.pool, identity, stores, source.versionId),
        );
        if (served.servedFrom !== 'working') {
          request.log.warn(
            { documentId: request.params.id, servedFrom: served.servedFrom },
            'document source served from a copy: the working object is missing or corrupt',
          );
        }
        bytes = served.bytes;
      } catch (error: unknown) {
        if (error instanceof DocumentBytesUnavailable) {
          return reply.code(409).send({
            error:
              error.failure === 'digest_mismatch'
                ? 'source_digest_mismatch'
                : 'immutable_source_unavailable',
          });
        }
        request.log.error({ err: error }, 'immutable document source read failed');
        return reply.code(503).send({ error: 'immutable_source_unavailable' });
      }
      const mediaType = downloadMediaType(source.mediaType);
      const fileName = `${source.documentNumber}-${source.revision}`.replace(
        /[^A-Za-z0-9._-]/g,
        '_',
      );
      const fileNameWithExtension = `${fileName}${extensionFor(mediaType)}`;
      const inline =
        request.query.disposition === 'inline' && INLINE_MEDIA_TYPES.has(mediaType.toLowerCase());
      const etag = `"sha256:${source.sha256}"`;
      // A range applies only to the bytes this etag names; `If-Range` naming anything else asks
      // for the whole, current body (RFC 9110 §13.1.5). The bytes are verified before any slice.
      const ifRange = request.headers['if-range'];
      const range =
        ifRange === undefined || ifRange === etag
          ? parseByteRange(request.headers.range, bytes.length)
          : undefined;
      reply
        .header('cache-control', 'private, no-store')
        .header(
          'content-disposition',
          `${inline ? 'inline' : 'attachment'}; filename="${fileNameWithExtension}"; filename*=UTF-8''${encodeURIComponent(fileNameWithExtension)}`,
        )
        .header('etag', etag)
        .header('accept-ranges', 'bytes')
        .header('x-content-type-options', 'nosniff')
        .type(mediaType === 'text/plain' ? 'text/plain; charset=utf-8' : mediaType);
      if (range === 'unsatisfiable') {
        reply.removeHeader('content-disposition');
        return reply
          .code(416)
          .header('content-range', `bytes */${String(bytes.length)}`)
          .type('application/json')
          .send({ error: 'range_not_satisfiable' });
      }
      if (range !== undefined) {
        return reply
          .code(206)
          .header(
            'content-range',
            `bytes ${String(range.start)}-${String(range.end)}/${String(bytes.length)}`,
          )
          .send(bytes.subarray(range.start, range.end + 1));
      }
      return reply.send(bytes);
    },
  );
}
