import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { digestOf, InMemoryObjectStore } from '@kf/artifacts';
import type { Pool } from '@kf/database';
import type { IdentifyCaller } from './actions.js';
import { registerDocumentRoutes } from './documents.js';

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
});
