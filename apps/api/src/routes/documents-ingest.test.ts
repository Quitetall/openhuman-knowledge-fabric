import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { ActionRejected } from '@kf/actions';
import { InMemoryObjectStore } from '@kf/artifacts';
import { digestBytes } from '@kf/canonicalization';
import type { Pool } from '@kf/database';
import { createDocumentParser, DocumentParseRefused } from '@kf/documents';
import { registerIngestRoute } from './documents/ingest-route.js';
import {
  DEFAULT_DOCUMENT_SOURCE_DOWNLOAD_MAX_BYTES,
  INGEST_BODY_LIMIT_BYTES,
  INGEST_MAX_SOURCE_BYTES,
  type DocumentRoutesOptions,
} from './documents/contracts.js';
import { minimalPdf } from '../../../../tests/fixtures/pdf/minimal-pdf.js';

/**
 * `POST /ingest` is the CLI's copy path as a request a session can make: the bytes land
 * content-addressed, the upload is verified, and `attach_evidence` is dispatched with the
 * classification the caller states. What is asserted is exactly what a CLI ingest would have
 * written — the same payload — and that a malformed request never reaches the store.
 */

const ORG = '44444444-4444-7444-8444-444444444444';
const ACTOR = '55555555-5555-7555-8555-555555555555';
const ROLE = '66666666-6666-7666-8666-666666666666';
const FILE = Buffer.from('# Truck 7 maintenance log\n\nBrakes serviced.\n');

function pool(): Pool {
  return {
    query: vi.fn(async () => ({ rows: [] })),
    connect: vi.fn(async () => ({
      query: vi.fn(async () => ({ rows: [] })),
      release: vi.fn(),
    })),
    end: vi.fn(async () => undefined),
  } as unknown as Pool;
}

function options(
  store: InMemoryObjectStore | undefined,
  execute: DocumentRoutesOptions['executeInTransaction'],
  preflight: DocumentRoutesOptions['preflightInTransaction'] = vi.fn(async () => undefined),
): DocumentRoutesOptions {
  return {
    pool: pool(),
    store,
    identify: async () => ({
      actorId: ACTOR,
      actingRoleId: ROLE,
      organizationId: ORG,
      maxClassification: 'internal',
      authentication: { authenticatedAt: undefined, assuranceLevel: undefined, methods: [] },
    }),
    preflightInTransaction: preflight,
    executeInTransaction: execute,
  };
}

describe('POST /ingest', () => {
  it('stores the bytes content-addressed and dispatches attach_evidence with the stated classification', async () => {
    const store = new InMemoryObjectStore();
    const execute = vi.fn(async () => ({
      actionId: 'a1',
      status: 'applied' as const,
      replayed: false,
      objectIds: ['artifact-1'],
      auditDigest: 'd1',
    }));
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(store, execute as DocumentRoutesOptions['executeInTransaction']),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: {
        title: 'truck-7-maintenance-log.md',
        artifactKind: 'document',
        classification: 'internal',
        mediaType: 'text/markdown',
        contentBase64: FILE.toString('base64'),
        reason: 'routine fleet record',
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toMatchObject({
      artifactId: 'artifact-1',
      actionId: 'a1',
      sha256: digestBytes(FILE),
      sizeBytes: FILE.length,
      classification: 'internal',
      replayed: false,
    });
    const request = (execute.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(request['actionType']).toBe('attach_evidence');
    expect(request['actorId']).toBe(ACTOR);
    expect(request['payload']).toEqual({
      classification: 'internal',
      title: 'truck-7-maintenance-log.md',
      artifact_kind: 'document',
      sha256: digestBytes(FILE),
      size_bytes: FILE.length,
      media_type: 'text/markdown',
      storage_uri: `ingest/${ORG}/${digestBytes(FILE)}`,
    });
    expect(request['reason']).toBe('routine fleet record');
    const stored = await store.read(`ingest/${ORG}/${digestBytes(FILE)}`, undefined, FILE.length);
    expect(stored).toEqual(FILE);
  });

  it('refuses a malformed request before touching the store', async () => {
    const store = new InMemoryObjectStore();
    const execute = vi.fn();
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(store, execute as DocumentRoutesOptions['executeInTransaction']),
    );
    for (const payload of [
      {
        artifactKind: 'document',
        classification: 'internal',
        mediaType: 'text/plain',
        contentBase64: 'aGk=',
      },
      {
        title: 't',
        artifactKind: 'report',
        classification: 'internal',
        mediaType: 'text/plain',
        contentBase64: 'aGk=',
      },
      {
        title: 't',
        artifactKind: 'document',
        classification: 'internal',
        mediaType: 'text/plain',
        contentBase64: '',
      },
      {
        title: 't',
        artifactKind: 'document',
        classification: 'internal',
        mediaType: 'text/plain',
        contentBase64: '***',
      },
    ]) {
      const response = await app.inject({ method: 'POST', url: '/ingest', payload });
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a title past the record’s 240 characters as 400, before touching the store', async () => {
    const store = new InMemoryObjectStore();
    const execute = vi.fn(async () => ({
      actionId: 'a1',
      status: 'applied' as const,
      replayed: false,
      objectIds: ['artifact-1'],
      auditDigest: 'd1',
    }));
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(store, execute as DocumentRoutesOptions['executeInTransaction']),
    );
    const ingest = (title: string) =>
      app.inject({
        method: 'POST',
        url: '/ingest',
        payload: {
          title,
          artifactKind: 'document',
          classification: 'internal',
          mediaType: 'text/plain',
          contentBase64: FILE.toString('base64'),
        },
      });
    // core.object counts characters: 240 of them is a title, astral or not, and 241 is not.
    for (const title of ['t'.repeat(240), '\u{1F600}'.repeat(240), `  ${'t'.repeat(240)}  `]) {
      expect((await ingest(title)).statusCode).toBe(201);
    }
    expect(execute).toHaveBeenCalledTimes(3);
    execute.mockClear();
    for (const title of ['t'.repeat(241), '\u{1F600}'.repeat(241), 't'.repeat(512), 'a\u0000b']) {
      const response = await ingest(title);
      expect(response.statusCode, title.slice(0, 8)).toBe(400);
      expect(response.json()).toMatchObject({ error: 'invalid_ingest' });
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it('answers 503 rather than pretending when no store is configured', async () => {
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(undefined, vi.fn() as DocumentRoutesOptions['executeInTransaction']),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: {
        title: 't',
        artifactKind: 'document',
        classification: 'internal',
        mediaType: 'text/plain',
        contentBase64: 'aGk=',
      },
    });
    expect(response.statusCode).toBe(503);
  });

  const VALID = {
    title: 'truck-7-maintenance-log.md',
    artifactKind: 'document',
    classification: 'internal',
    mediaType: 'text/markdown',
    contentBase64: FILE.toString('base64'),
  };

  it('stores nothing when the act would be refused: authority is rehearsed before the put', async () => {
    // The bytes used to be written first and the act checked after, so every refused ingest
    // left an object behind that nothing referenced and nothing would ever remove.
    const store = new InMemoryObjectStore();
    const execute = vi.fn();
    const preflight = vi.fn(async () => {
      throw new ActionRejected('act_not_granted', 'this role may not attach evidence');
    });
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(store, execute as DocumentRoutesOptions['executeInTransaction'], preflight),
    );
    const response = await app.inject({ method: 'POST', url: '/ingest', payload: VALID });
    expect(response.statusCode, response.body).toBe(422);
    expect(preflight).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
    expect(await store.head(`ingest/${ORG}/${digestBytes(FILE)}`)).toBeUndefined();
  });

  it('stores nothing for a classification above the session ceiling', async () => {
    const store = new InMemoryObjectStore();
    const execute = vi.fn();
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(store, execute as DocumentRoutesOptions['executeInTransaction']),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: { ...VALID, classification: 'restricted' },
    });
    expect(response.statusCode, response.body).toBe(403);
    expect(execute).not.toHaveBeenCalled();
    expect(await store.head(`ingest/${ORG}/${digestBytes(FILE)}`)).toBeUndefined();
  });

  it('answers a parser refusal as 422 document_refused, not a 500', async () => {
    const store = new InMemoryObjectStore();
    const execute = vi.fn(async () => {
      throw new DocumentParseRefused('timeout', 'pandoc exceeded the 30000 ms parse deadline');
    });
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(store, execute as DocumentRoutesOptions['executeInTransaction']),
    );
    const response = await app.inject({ method: 'POST', url: '/ingest', payload: VALID });
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({
      error: 'document_refused',
      detail: { reason: 'timeout' },
    });
  });

  it('refuses a secret-bearing file as content_refused without storing or echoing it', async () => {
    const store = new InMemoryObjectStore();
    const execute = vi.fn();
    const preflight = vi.fn(async () => undefined);
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(store, execute as DocumentRoutesOptions['executeInTransaction'], preflight),
    );
    const card = ['4111', '1111', '1111', '1111'].join('');
    const body = Buffer.from(`# Expenses\n\nCard ${card} was charged.\n`);
    const response = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: { ...VALID, contentBase64: body.toString('base64') },
    });
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({
      error: 'content_refused',
      detail: { rule: 'payment-card', line: 3 },
    });
    expect(response.body).not.toContain(card);
    expect(preflight).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(await store.head(`ingest/${ORG}/${digestBytes(body)}`)).toBeUndefined();

    const dotenv = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: { ...VALID, title: '.env' },
    });
    expect(dotenv.statusCode).toBe(422);
    expect(dotenv.json()).toMatchObject({ error: 'content_refused', detail: { rule: 'dotfile' } });
  });

  it('carries derivedFrom into the act as derived_from, and refuses one that is not a uuid', async () => {
    const store = new InMemoryObjectStore();
    const execute = vi.fn(async () => ({
      actionId: 'a2',
      status: 'applied' as const,
      replayed: false,
      objectIds: ['artifact-2'],
      auditDigest: 'd2',
    }));
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(store, execute as DocumentRoutesOptions['executeInTransaction']),
    );
    const source = '01a0d662-55a3-7e90-be92-da9ffd827a4f';
    const response = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: { ...VALID, derivedFrom: source.toUpperCase() },
    });
    expect(response.statusCode, response.body).toBe(201);
    const request = (execute.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect((request['payload'] as Record<string, unknown>)['derived_from']).toBe(source);

    const refused = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: { ...VALID, derivedFrom: 'the pdf' },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ error: 'invalid_ingest' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('keeps sourcePath as provenance beside a readable title, and applies the deny list to it', async () => {
    const store = new InMemoryObjectStore();
    const execute = vi.fn(async () => ({
      actionId: 'a3',
      status: 'applied' as const,
      replayed: false,
      objectIds: ['artifact-3'],
      auditDigest: 'd3',
    }));
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(store, execute as DocumentRoutesOptions['executeInTransaction']),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: {
        ...VALID,
        title: 'Truck 7 maintenance log',
        sourcePath: 'fleet/2026/truck-7-maintenance-log.md',
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    const payload = ((execute.mock.calls[0] as unknown[])[1] as Record<string, unknown>)[
      'payload'
    ] as Record<string, unknown>;
    expect(payload['title']).toBe('Truck 7 maintenance log');
    expect(payload['source_path']).toBe('fleet/2026/truck-7-maintenance-log.md');

    // A readable title must not carry a refused file past a rule written for its path.
    const hidden = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: { ...VALID, title: 'Environment', sourcePath: 'deploy/.env' },
    });
    expect(hidden.statusCode).toBe(422);
    expect(hidden.json()).toMatchObject({ error: 'content_refused', detail: { rule: 'dotfile' } });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('takes a file up to the size it can be downloaded back at, and refuses one past it', async () => {
    // A scanned 15 MB PDF is ordinary; the 16 MiB JSON body limit this route used to share with
    // the import refused every file over ~12 MB before it reached the route at all.
    expect(INGEST_MAX_SOURCE_BYTES).toBe(DEFAULT_DOCUMENT_SOURCE_DOWNLOAD_MAX_BYTES);
    expect(INGEST_BODY_LIMIT_BYTES).toBeGreaterThan(Math.ceil(INGEST_MAX_SOURCE_BYTES / 3) * 4);
    const store = new InMemoryObjectStore();
    const execute = vi.fn(async () => ({
      actionId: 'a3',
      status: 'applied' as const,
      replayed: false,
      objectIds: ['artifact-3'],
      auditDigest: 'd3',
    }));
    const app = Fastify({ logger: false });
    registerIngestRoute(
      app,
      options(store, execute as DocumentRoutesOptions['executeInTransaction']),
    );
    const large = Buffer.alloc(15 * 1024 * 1024, 0x20);
    const accepted = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: { ...VALID, mediaType: 'application/pdf', contentBase64: large.toString('base64') },
    });
    expect(accepted.statusCode, accepted.body.slice(0, 200)).toBe(201);
    const tooLarge = Buffer.alloc(INGEST_MAX_SOURCE_BYTES + 1, 0x20);
    const refused = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: {
        ...VALID,
        mediaType: 'application/pdf',
        contentBase64: tooLarge.toString('base64'),
      },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ error: 'invalid_ingest' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  /**
   * The answer says what became of the file's TEXT, so the page that sent it can say "its words
   * are searchable" or "kept, but its text could not be read" rather than nothing. Run through the
   * real parser — pandoc and pdftotext — because the state is only as true as the parse it reads.
   */
  describe('says whether the file’s text was read', () => {
    const ingest = async (mediaType: string, bytes: Buffer, title: string) => {
      const execute = vi.fn(async () => ({
        actionId: 'a4',
        status: 'applied' as const,
        replayed: false,
        objectIds: ['artifact-4'],
        auditDigest: 'd4',
      }));
      const app = Fastify({ logger: false });
      registerIngestRoute(app, {
        ...options(
          new InMemoryObjectStore(),
          execute as DocumentRoutesOptions['executeInTransaction'],
        ),
        documentParser: createDocumentParser(),
      });
      return app.inject({
        method: 'POST',
        url: '/ingest',
        payload: { ...VALID, title, mediaType, contentBase64: bytes.toString('base64') },
      });
    };

    it('read: a PDF with a text layer, and a Markdown note', async () => {
      const report = minimalPdf([['Porosity found by ultrasonic inspection.']]);
      const pdf = await ingest('application/pdf', report, 'inspection.pdf');
      expect(pdf.statusCode, pdf.body).toBe(201);
      expect(pdf.json()).toMatchObject({ text: 'read' });
      const note = await ingest('text/markdown', FILE, 'truck-7.md');
      expect(note.json()).toMatchObject({ text: 'read' });
    });

    it('unreadable: a scanned PDF and a damaged one are KEPT (201), never refused', async () => {
      const scanned = await ingest('application/pdf', minimalPdf([{ image: true }]), 'scan.pdf');
      expect(scanned.statusCode, scanned.body).toBe(201);
      expect(scanned.json()).toMatchObject({ artifactId: 'artifact-4', text: 'unreadable' });
      const damaged = await ingest(
        'application/pdf',
        Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog'),
        'damaged.pdf',
      );
      expect(damaged.statusCode, damaged.body).toBe(201);
      expect(damaged.json()).toMatchObject({ text: 'unreadable' });
    });

    it('not_applicable: a photo is a kind the Fabric does not read text from', async () => {
      const photo = await ingest('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'bench.jpg');
      expect(photo.statusCode, photo.body).toBe(201);
      expect(photo.json()).toMatchObject({ text: 'not_applicable' });
    });
  });
});

const EXISTING = '77777777-7777-7777-8777-777777777777';

/**
 * A pool that answers the "already here?" lookup as the database would: the bind, the records
 * holding these bytes in the organization, their classification, and what the person is granted.
 * `granted: false` is a person cleared to see the record who holds no grant reaching it.
 */
function lookupPool(found: { granted: boolean } | undefined): { pool: Pool; asked: string[] } {
  const asked: string[] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('core.bind_principal')) return { rows: [{ ceiling: params[3] }] };
    if (sql.includes('ingest.existing-by-digest')) {
      asked.push(String(params[0]));
      return { rows: found === undefined ? [] : [{ id: EXISTING, title: 'Brake service log' }] };
    }
    if (sql.includes('read-grant.classifications')) {
      return { rows: [{ id: EXISTING, classification: 'internal' }] };
    }
    // The read gate's subtractions (exclusions, holds): none here.
    if (sql.includes('read-grant.subtractions')) return { rows: [] };
    if (sql.includes('access-grants.coverage')) {
      return {
        rows:
          found?.granted === true
            ? [
                {
                  source: 'role_assignment',
                  source_id: ROLE,
                  scope_object_id: ORG,
                  covers: ORG,
                  classification_ceiling: 'internal',
                  reason: 'fixture',
                  role_path: null,
                },
              ]
            : [],
      };
    }
    return { rows: [] };
  });
  return {
    asked,
    pool: {
      query,
      connect: vi.fn(async () => ({ query, release: vi.fn() })),
      end: vi.fn(async () => undefined),
    } as unknown as Pool,
  };
}

describe('POST /ingest with skipIfPresent', () => {
  const body = (extra: Record<string, unknown> = {}) => ({
    title: 'brake-service-log.md',
    artifactKind: 'document',
    classification: 'internal',
    mediaType: 'text/markdown',
    contentBase64: FILE.toString('base64'),
    ...extra,
  });
  const applied = () =>
    vi.fn(async () => ({
      actionId: 'a1',
      status: 'applied' as const,
      replayed: false,
      objectIds: ['artifact-1'],
      auditDigest: 'd1',
    }));

  it('names the record these bytes already are, and stores and records nothing', async () => {
    const store = new InMemoryObjectStore();
    const execute = applied();
    const { pool: lookup, asked } = lookupPool({ granted: true });
    const app = Fastify({ logger: false });
    registerIngestRoute(app, {
      ...options(store, execute as DocumentRoutesOptions['executeInTransaction']),
      pool: lookup,
    });
    const response = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: body({ skipIfPresent: true }),
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      artifactId: EXISTING,
      existing: true,
      sha256: digestBytes(FILE),
      sizeBytes: FILE.length,
      replayed: false,
    });
    expect(asked).toEqual([digestBytes(FILE)]);
    expect(execute).not.toHaveBeenCalled();
    expect(await store.head(`ingest/${ORG}/${digestBytes(FILE)}`)).toBe(undefined);
  });

  it('adds the file as today when the record holding those bytes is one the person may not read', async () => {
    const store = new InMemoryObjectStore();
    const execute = applied();
    const app = Fastify({ logger: false });
    registerIngestRoute(app, {
      ...options(store, execute as DocumentRoutesOptions['executeInTransaction']),
      pool: lookupPool({ granted: false }).pool,
    });
    const response = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: body({ skipIfPresent: true }),
    });
    // Nothing in the answer says another record holds these bytes.
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toMatchObject({ artifactId: 'artifact-1', replayed: false });
    expect(response.body).not.toContain(EXISTING);
    expect(response.json()).not.toHaveProperty('existing');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('does not ask without the flag, and refuses a flag that is not true or false', async () => {
    const store = new InMemoryObjectStore();
    const execute = applied();
    const { pool: lookup, asked } = lookupPool({ granted: true });
    const app = Fastify({ logger: false });
    registerIngestRoute(app, {
      ...options(store, execute as DocumentRoutesOptions['executeInTransaction']),
      pool: lookup,
    });
    const plain = await app.inject({ method: 'POST', url: '/ingest', payload: body() });
    expect(plain.statusCode, plain.body).toBe(201);
    expect(asked).toEqual([]);
    const odd = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: body({ skipIfPresent: 'yes' }),
    });
    expect(odd.statusCode).toBe(400);
    expect(odd.json()).toMatchObject({ error: 'invalid_ingest' });
    expect(asked).toEqual([]);
  });

  it('still refuses what may never enter before asking, so the lookup cannot be used to probe', async () => {
    const header = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');
    const { pool: lookup, asked } = lookupPool({ granted: true });
    const app = Fastify({ logger: false });
    registerIngestRoute(app, {
      ...options(
        new InMemoryObjectStore(),
        vi.fn() as DocumentRoutesOptions['executeInTransaction'],
      ),
      pool: lookup,
    });
    const response = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: body({
        skipIfPresent: true,
        contentBase64: Buffer.from(`${header}\n`).toString('base64'),
      }),
    });
    expect(response.statusCode).toBe(422);
    expect(asked).toEqual([]);
  });
});
