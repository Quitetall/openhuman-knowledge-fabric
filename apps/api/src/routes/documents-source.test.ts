import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { digestOf, InMemoryObjectStore } from '@kf/artifacts';
import type { Pool } from '@kf/database';
import type { IdentifyCaller } from './actions.js';
import { registerDocumentRoutes } from './documents.js';
import { parseByteRange } from './documents/source-route.js';
import { joinParsedText, PARSED_TEXT_LIMIT_BYTES } from './documents/parsed-text-route.js';

const SOURCE = Buffer.from('# Exact source\n');
const DOCUMENT_ID = '11111111-1111-7111-8111-111111111111';

function caller(): IdentifyCaller {
  return vi.fn(async () => ({
    actorId: '22222222-2222-7222-8222-222222222222',
    actingRoleId: '33333333-3333-7333-8333-333333333333',
    organizationId: '44444444-4444-7444-8444-444444444444',
    maxClassification: 'internal',
    authentication: { authenticatedAt: undefined, assuranceLevel: undefined, methods: [] },
  }));
}

function pool(row: Record<string, unknown> | undefined, asArtifact = false): Pool {
  const client = {
    query: vi.fn(async (sql: string, params?: readonly unknown[]) => {
      // The caller is bound as a principal (core.bind_principal, 20260923000100); the database
      // answers with the ceiling it bound, which the fake takes as the one requested.
      if (sql.includes('core.bind_principal')) return { rows: [{ ceiling: params?.[3] }] };
      // Access is a grant on every read surface (ADR 0016). The fakes answer the two queries the
      // gate asks: the object's classification, and an organization-wide read grant.
      if (sql.includes('/* read-grant.classifications */')) {
        const ids = (params?.[0] ?? []) as readonly string[];
        return { rows: ids.map((id) => ({ id, classification: 'internal' })) };
      }
      // The read gate's subtractions (exclusions, holds): none here.
      if (sql.includes('/* read-grant.subtractions */')) return { rows: [] };
      if (sql.includes('/* access-grants.coverage */')) {
        return {
          rows: [
            {
              source: 'role_assignment',
              source_id: 'fake-assignment',
              scope_object_id: '44444444-4444-7444-8444-444444444444',
              covers: '44444444-4444-7444-8444-444444444444',
              classification_ceiling: null,
              reason: 'role performer',
            },
          ],
        };
      }
      return {
        rows:
          (sql.includes('/* document.source-bytes */') && row !== undefined && !asArtifact) ||
          (sql.includes('/* artifact.source-bytes */') && row !== undefined && asArtifact)
            ? [row]
            : [],
      };
    }),
    release: vi.fn(),
  };
  return { connect: vi.fn(async () => client) } as unknown as Pool;
}

describe('GET /documents/:id/source', () => {
  it('reads the exact immutable storage version and verifies its digest', async () => {
    const store = new InMemoryObjectStore();
    const stored = await store.put('documents/source', SOURCE, 'text/markdown');
    const app = Fastify({ logger: false });
    await registerDocumentRoutes(app, {
      pool: pool({
        document_number: 'OH-DOC-001',
        revision: 'R01',
        media_type: 'text/markdown',
        size_bytes: String(SOURCE.byteLength),
        sha256: digestOf(SOURCE),
        storage_uri: 'documents/source',
        storage_version: stored.versionId,
      }),
      identify: caller(),
      store,
      preflightInTransaction: vi.fn(async () => undefined),
      executeInTransaction: vi.fn(),
    });

    const response = await app.inject({ method: 'GET', url: `/documents/${DOCUMENT_ID}/source` });

    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(SOURCE);
    expect(response.headers['content-type']).toContain('text/markdown');
    expect(response.headers.etag).toBe(`"sha256:${digestOf(SOURCE)}"`);
  });

  it('serves an ingested ARTIFACT — its latest version — not only a controlled document', async () => {
    // Every ingest produces an artifact and every master record links its bytes here; until
    // 2026-09-11 this route answered 404 for all of them.
    const store = new InMemoryObjectStore();
    const stored = await store.put('artifacts/brochure', SOURCE, 'text/markdown');
    const app = Fastify({ logger: false });
    await registerDocumentRoutes(app, {
      pool: pool(
        {
          document_number: 'marketing-brochure-2026.md',
          revision: 'v1',
          media_type: 'text/markdown',
          size_bytes: String(SOURCE.byteLength),
          sha256: digestOf(SOURCE),
          storage_uri: 'artifacts/brochure',
          storage_version: stored.versionId,
        },
        true,
      ),
      identify: caller(),
      store,
      preflightInTransaction: vi.fn(async () => undefined),
      executeInTransaction: vi.fn(),
    });
    const response = await app.inject({ method: 'GET', url: `/documents/${DOCUMENT_ID}/source` });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(SOURCE);
    expect(response.headers['content-disposition']).toContain('marketing-brochure-2026.md-v1');
  });

  it('shows a PDF or plain text in place when asked, and everything else only as an attachment', async () => {
    const store = new InMemoryObjectStore();
    const serve = async (mediaType: string, query: string) => {
      const stored = await store.put(`artifacts/${mediaType}`, SOURCE, mediaType);
      const app = Fastify({ logger: false });
      await registerDocumentRoutes(app, {
        pool: pool(
          {
            document_number: 'extracted.txt',
            revision: 'v1',
            media_type: mediaType,
            size_bytes: String(SOURCE.byteLength),
            sha256: digestOf(SOURCE),
            storage_uri: `artifacts/${mediaType}`,
            storage_version: stored.versionId,
          },
          true,
        ),
        identify: caller(),
        store,
        preflightInTransaction: vi.fn(async () => undefined),
        executeInTransaction: vi.fn(),
      });
      return app.inject({ method: 'GET', url: `/documents/${DOCUMENT_ID}/source${query}` });
    };
    const pdf = await serve('application/pdf', '?disposition=inline');
    expect(pdf.headers['content-disposition']).toMatch(/^inline; /);
    const text = await serve('text/plain', '?disposition=inline');
    expect(text.headers['content-disposition']).toMatch(/^inline; /);
    expect(text.headers['content-type']).toBe('text/plain; charset=utf-8');
    // Markdown, HTML or anything a browser might render with behaviour stays an attachment.
    const markdown = await serve('text/html', '?disposition=inline');
    expect(markdown.headers['content-disposition']).toMatch(/^attachment; /);
    const unasked = await serve('application/pdf', '');
    expect(unasked.headers['content-disposition']).toMatch(/^attachment; /);
    expect(unasked.headers['x-content-type-options']).toBe('nosniff');
  });

  it('fails closed when stored bytes no longer match the authoritative digest', async () => {
    const store = new InMemoryObjectStore();
    const stored = await store.put('documents/source', SOURCE, 'text/markdown');
    store.tamper('documents/source', Buffer.from('tampered source'));
    const app = Fastify({ logger: false });
    await registerDocumentRoutes(app, {
      pool: pool({
        document_number: 'OH-DOC-001',
        revision: 'R01',
        media_type: 'text/markdown',
        size_bytes: String(Buffer.byteLength('tampered source')),
        sha256: digestOf(SOURCE),
        storage_uri: 'documents/source',
        storage_version: stored.versionId,
      }),
      identify: caller(),
      store,
      preflightInTransaction: vi.fn(async () => undefined),
      executeInTransaction: vi.fn(),
    });

    const response = await app.inject({ method: 'GET', url: `/documents/${DOCUMENT_ID}/source` });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'source_digest_mismatch' });
  });

  it('refuses an oversized legacy row before object storage is read', async () => {
    const store = new InMemoryObjectStore();
    const read = vi.spyOn(store, 'read');
    const app = Fastify({ logger: false });
    await registerDocumentRoutes(app, {
      pool: pool({
        document_number: 'OH-DOC-001',
        revision: 'R01',
        media_type: 'text/markdown',
        size_bytes: '21',
        sha256: digestOf(SOURCE),
        storage_uri: 'documents/source',
        storage_version: 'immutable-v1',
      }),
      identify: caller(),
      store,
      maxSourceDownloadBytes: 20,
      preflightInTransaction: vi.fn(async () => undefined),
      executeInTransaction: vi.fn(),
    });

    const response = await app.inject({ method: 'GET', url: `/documents/${DOCUMENT_ID}/source` });

    expect(response.statusCode).toBe(413);
    expect(response.json()).toEqual({ error: 'source_download_limit_exceeded' });
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses an unversioned row without exposing its storage key', async () => {
    const app = Fastify({ logger: false });
    await registerDocumentRoutes(app, {
      pool: pool({
        document_number: 'OH-DOC-001',
        revision: 'R01',
        media_type: 'text/markdown',
        size_bytes: String(SOURCE.byteLength),
        sha256: digestOf(SOURCE),
        storage_uri: 'secret/storage/key',
        storage_version: null,
      }),
      identify: caller(),
      store: new InMemoryObjectStore(),
      preflightInTransaction: vi.fn(async () => undefined),
      executeInTransaction: vi.fn(),
    });

    const response = await app.inject({ method: 'GET', url: `/documents/${DOCUMENT_ID}/source` });

    expect(response.statusCode).toBe(409);
    expect(response.body).not.toContain('secret/storage/key');
  });

  it('returns the same not-found response for absent and RLS-hidden records', async () => {
    const app = Fastify({ logger: false });
    await registerDocumentRoutes(app, {
      pool: pool(undefined),
      identify: caller(),
      store: new InMemoryObjectStore(),
      preflightInTransaction: vi.fn(async () => undefined),
      executeInTransaction: vi.fn(),
    });

    const response = await app.inject({ method: 'GET', url: `/documents/${DOCUMENT_ID}/source` });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: 'not_found' });
  });

  /** One stored artifact of `mediaType`, served through the route, as `asArtifact` rows. */
  async function servedArtifact(mediaType: string, bytes: Buffer = SOURCE) {
    const store = new InMemoryObjectStore();
    const stored = await store.put(`artifacts/${mediaType}`, bytes, mediaType);
    const app = Fastify({ logger: false });
    await registerDocumentRoutes(app, {
      pool: pool(
        {
          document_number: 'Photo: IMG_0001.jpg',
          revision: 'v1',
          media_type: mediaType,
          size_bytes: String(bytes.byteLength),
          sha256: digestOf(bytes),
          storage_uri: `artifacts/${mediaType}`,
          storage_version: stored.versionId,
        },
        true,
      ),
      identify: caller(),
      store,
      preflightInTransaction: vi.fn(async () => undefined),
      executeInTransaction: vi.fn(),
    });
    return app;
  }

  it('shows a photo or a voice note in place when asked, named with its own extension', async () => {
    for (const [mediaType, extension] of [
      ['image/jpeg', '.jpg'],
      ['image/png', '.png'],
      ['image/heic', '.heic'],
      ['audio/webm', '.webm'],
      ['audio/mp4', '.m4a'],
      ['audio/wav', '.wav'],
    ] as const) {
      const app = await servedArtifact(mediaType);
      const response = await app.inject({
        method: 'GET',
        url: `/documents/${DOCUMENT_ID}/source?disposition=inline`,
      });
      expect(response.statusCode, mediaType).toBe(200);
      expect(response.headers['content-type'], mediaType).toBe(mediaType);
      expect(response.headers['content-disposition'], mediaType).toMatch(/^inline; /);
      expect(response.headers['content-disposition'], mediaType).toContain(`-v1${extension}"`);
      expect(response.headers['accept-ranges'], mediaType).toBe('bytes');
    }
    // A picture that is really a document, which can carry script, is never shown in place.
    const svg = await (
      await servedArtifact('image/svg+xml')
    ).inject({ method: 'GET', url: `/documents/${DOCUMENT_ID}/source?disposition=inline` });
    expect(svg.headers['content-disposition']).toMatch(/^attachment; /);
  });

  it('answers one byte range with 206 and exactly those bytes, as a media element asks', async () => {
    const recording = Buffer.from(Array.from({ length: 100 }, (_, index) => index));
    const app = await servedArtifact('audio/mp4', recording);
    const url = `/documents/${DOCUMENT_ID}/source?disposition=inline`;
    // Safari's first request for an <audio> source: the first two bytes.
    const probe = await app.inject({ method: 'GET', url, headers: { range: 'bytes=0-1' } });
    expect(probe.statusCode).toBe(206);
    expect(probe.headers['content-range']).toBe('bytes 0-1/100');
    expect(probe.rawPayload).toEqual(recording.subarray(0, 2));
    const tail = await app.inject({ method: 'GET', url, headers: { range: 'bytes=90-' } });
    expect(tail.statusCode).toBe(206);
    expect(tail.headers['content-range']).toBe('bytes 90-99/100');
    expect(tail.rawPayload).toEqual(recording.subarray(90));
    const suffix = await app.inject({ method: 'GET', url, headers: { range: 'bytes=-10' } });
    expect(suffix.rawPayload).toEqual(recording.subarray(90));
    // Past the end: 416, naming the size so the client can ask again.
    const beyond = await app.inject({ method: 'GET', url, headers: { range: 'bytes=100-' } });
    expect(beyond.statusCode).toBe(416);
    expect(beyond.headers['content-range']).toBe('bytes */100');
    // A range on other bytes than this etag names is the whole, current file.
    const stale = await app.inject({
      method: 'GET',
      url,
      headers: { range: 'bytes=0-1', 'if-range': '"sha256:other"' },
    });
    expect(stale.statusCode).toBe(200);
    expect(stale.rawPayload).toEqual(recording);
    // Several ranges are not needed by any media element and are served whole.
    const several = await app.inject({ method: 'GET', url, headers: { range: 'bytes=0-1,4-5' } });
    expect(several.statusCode).toBe(200);
    expect(several.rawPayload).toEqual(recording);
  });

  it('reads a Range header as one byte range or not at all', () => {
    expect(parseByteRange(undefined, 10)).toBeUndefined();
    expect(parseByteRange('bytes=0-0', 10)).toEqual({ start: 0, end: 0 });
    expect(parseByteRange('bytes=2-', 10)).toEqual({ start: 2, end: 9 });
    expect(parseByteRange('bytes=5-50', 10)).toEqual({ start: 5, end: 9 });
    expect(parseByteRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
    expect(parseByteRange('bytes=-30', 10)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange('bytes=10-', 10)).toBe('unsatisfiable');
    expect(parseByteRange('bytes=-0', 10)).toBe('unsatisfiable');
    expect(parseByteRange('bytes=5-2', 10)).toBeUndefined();
    expect(parseByteRange('items=0-1', 10)).toBeUndefined();
    expect(parseByteRange('bytes=-', 10)).toBeUndefined();
  });
});

describe('GET /objects/:id/text', () => {
  /** The parse lookups the route asks, answered from `atoms` (undefined: no parse). */
  function textPool(atoms: readonly string[] | undefined, isArtifact = true): Pool {
    const client = {
      query: vi.fn(async (sql: string, params?: readonly unknown[]) => {
        if (sql.includes('core.bind_principal')) return { rows: [{ ceiling: params?.[3] }] };
        if (sql.includes('/* read-grant.classifications */')) {
          const ids = (params?.[0] ?? []) as readonly string[];
          return { rows: ids.map((id) => ({ id, classification: 'internal' })) };
        }
        // The read gate's subtractions (exclusions, holds): none here.
        if (sql.includes('/* read-grant.subtractions */')) return { rows: [] };
        if (sql.includes('/* access-grants.coverage */')) {
          return {
            rows: [
              {
                source: 'role_assignment',
                source_id: 'fake-assignment',
                scope_object_id: '44444444-4444-7444-8444-444444444444',
                covers: '44444444-4444-7444-8444-444444444444',
                classification_ceiling: null,
                reason: 'role performer',
              },
            ],
          };
        }
        if (sql.includes('/* artifact.parsed-text.version */')) {
          return { rows: isArtifact ? [{ version_id: 'version-1' }] : [] };
        }
        if (sql.includes('/* artifact.parsed-text.parse */')) {
          return { rows: atoms === undefined ? [] : [{ id: 'parse-1' }] };
        }
        if (sql.includes('/* artifact.parsed-text.atoms */')) {
          return { rows: (atoms ?? []).map((text_content) => ({ text_content })) };
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    return { connect: vi.fn(async () => client) } as unknown as Pool;
  }

  async function read(pool: Pool, id = DOCUMENT_ID) {
    const app = Fastify({ logger: false });
    await registerDocumentRoutes(app, {
      pool,
      identify: caller(),
      store: new InMemoryObjectStore(),
      preflightInTransaction: vi.fn(async () => undefined),
      executeInTransaction: vi.fn(),
    });
    return app.inject({ method: 'GET', url: `/objects/${id}/text` });
  }

  it('answers the newest version’s parsed text, a blank line between blocks', async () => {
    const response = await read(textPool(['Rapport annuel', '', 'Émissions de carbone : 12 t']));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      recordId: DOCUMENT_ID,
      text: 'Rapport annuel\n\nÉmissions de carbone : 12 t',
      truncated: false,
    });
  });

  it('says null when the file has no parse, or a parse that read nothing', async () => {
    expect((await read(textPool(undefined))).json()).toEqual({
      recordId: DOCUMENT_ID,
      text: null,
      truncated: false,
    });
    expect((await read(textPool(['  ', '']))).json()['text']).toBeNull();
  });

  it('answers 404 alike for a record that is not an artifact and a malformed id', async () => {
    expect((await read(textPool(['x'], false))).statusCode).toBe(404);
    expect((await read(textPool(['x']), 'not-a-uuid')).statusCode).toBe(404);
  });

  it('cuts at the byte limit on a character boundary and says so', () => {
    const long = 'é'.repeat(PARSED_TEXT_LIMIT_BYTES);
    const cut = joinParsedText([long]);
    expect(cut.truncated).toBe(true);
    expect(Buffer.byteLength(cut.text, 'utf8')).toBeLessThanOrEqual(PARSED_TEXT_LIMIT_BYTES);
    expect(cut.text).not.toContain('\ufffd');
    expect(joinParsedText(['a', 'b'])).toEqual({ text: 'a\n\nb', truncated: false });
  });
});
