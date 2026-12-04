import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { ActionRejected } from '@kf/actions';
import { InMemoryObjectStore } from '@kf/artifacts';
import { digestBytes } from '@kf/canonicalization';
import type { Pool } from '@kf/database';
import { activePreparsedDocuments, type DocumentParser } from '@kf/documents';
import {
  parseIngestArgs,
  parseReferenceManifest,
  runIngest,
  runIngestCommand,
  runIngestViaApi,
} from './cli.js';

describe('kf ingest argument boundary', () => {
  it('parses explicit mode, identity, metadata, and paths', () => {
    expect(
      parseIngestArgs([
        '--mode=copy',
        '--classification=internal',
        '--identity=dev',
        '--kind=document',
        '--reason=constitution dogfood',
        '/tmp/one.md',
        '/tmp/two.md',
      ]),
    ).toEqual({
      mode: 'copy',
      classification: 'internal',
      identity: 'dev',
      artifactKind: 'document',
      reason: 'constitution dogfood',
      revisionLabel: undefined,
      referenceManifest: undefined,
      organizationId: undefined,
      actingRoleId: undefined,
      tokenFile: undefined,
      json: false,
      paths: ['/tmp/one.md', '/tmp/two.md'],
    });
  });

  it('accepts repeated --drive references and one export MIME type', () => {
    const args = parseIngestArgs([
      '--mode=copy',
      '--classification=internal',
      '--identity=dev',
      '--drive=F1234567890@r7',
      '--drive',
      'G1234567890',
      '--export-mime=application/pdf',
    ]);
    expect(args.driveRefs).toEqual(['F1234567890@r7', 'G1234567890']);
    expect(args.exportMimeType).toBe('application/pdf');
    expect(args.paths).toEqual([]);
    expect(() => parseIngestArgs(['--export-mime=a/b', '--export-mime=c/d', 'x'])).toThrow(
      'duplicate option --export-mime',
    );
  });

  it('does not accept inline bearer tokens', () => {
    expect(() => parseIngestArgs(['--identity=oidc', '--token=secret', '/tmp/a.md'])).toThrow(
      'unknown option --token; use --token-file',
    );
  });

  it('parses exact reference manifests and matches paths lexically', () => {
    const manifest = parseReferenceManifest(
      JSON.stringify({
        entries: [
          {
            path: './vendor/part.pdf',
            source_system: 'document_system',
            authority: 'evidence',
            locator_system: 'vendor-portal',
            external_id: 'ADS-1',
            title: 'Part datasheet',
            uri: 'https://vendor.example/ADS-1',
          },
        ],
      }),
      ['/workspace/vendor/part.pdf'],
      '/workspace',
    );
    expect(manifest.get('/workspace/vendor/part.pdf')).toEqual({
      path: './vendor/part.pdf',
      source_system: 'document_system',
      authority: 'evidence',
      locator_system: 'vendor-portal',
      external_id: 'ADS-1',
      title: 'Part datasheet',
      uri: 'https://vendor.example/ADS-1',
    });
  });

  it('refuses a manifest that omits or adds a CLI path', () => {
    expect(() =>
      parseReferenceManifest(JSON.stringify({ entries: [] }), ['/workspace/a.pdf'], '/workspace'),
    ).toThrow('reference manifest entries must match CLI paths exactly');
  });

  it('refuses duplicate CLI paths instead of making idempotency ambiguous', () => {
    expect(() =>
      parseReferenceManifest(
        JSON.stringify({
          entries: [
            {
              path: 'a.md',
              source_system: 'git',
              authority: 'evidence',
              locator_system: 'git',
              external_id: 'a',
            },
          ],
        }),
        ['/workspace/a.md', '/workspace/./a.md'],
        '/workspace',
      ),
    ).toThrow('reference manifest entries must match CLI paths exactly');
  });

  it('refuses planner-invalid input before opening credentials or a database', async () => {
    const error = await runIngest(
      { identity: 'dev', paths: ['/workspace/a.md'], json: false },
      {},
    ).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: 'IngestCliError' });
    expect((error as { refusals?: readonly string[] }).refusals?.[0]).toContain(
      'no --mode given. State copy or reference explicitly:',
    );
  });

  it('prints every planner refusal verbatim and exits non-zero', async () => {
    let stderr = '';
    const sink = {
      write(chunk: string | Uint8Array): boolean {
        stderr += chunk.toString();
        return true;
      },
    } as unknown as NodeJS.WritableStream;
    const status = await runIngestCommand(
      [
        '--mode=copy',
        '--classification=internal',
        '--identity=dev',
        '/workspace/docs/ours.md',
        '/workspace/vendor/theirs.pdf',
      ],
      {},
      sink,
      sink,
    );
    expect(status).toBe(1);
    expect(stderr).toBe(
      'refusing to copy /workspace/vendor/theirs.pdf: rule vendor-tree — vendor material is ' +
        'third-party copyright. Re-run this batch with --mode=reference --revision=<document revision>.\n',
    );
  });
});

describe('kf ingest --via=api', () => {
  it('posts each file to /ingest as the person, and needs no database credential', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kf-ingest-api-'));
    await writeFile(join(dir, 'note.md'), '# note\n');
    await writeFile(join(dir, 'token'), 'tok.en\n', { mode: 0o600 });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(
        JSON.stringify({
          artifactId: 'art-1',
          actionId: 'act-1',
          sha256: 'x',
          sizeBytes: 7,
          replayed: false,
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    const result = await runIngestViaApi(
      {
        mode: 'copy',
        classification: 'internal',
        identity: 'oidc',
        organizationId: '44444444-4444-7444-8444-444444444444',
        actingRoleId: '66666666-6666-7666-8666-666666666666',
        tokenFile: join(dir, 'token'),
        json: true,
        paths: [join(dir, 'note.md')],
        via: 'api',
      },
      { KF_API_ORIGIN: 'https://api.kf.internal/' },
      dir,
      fake,
    );
    expect(calls.map((c) => c.url)).toEqual(['https://api.kf.internal/ingest']);
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer tok.en');
    expect(headers['x-kf-classification']).toBe('internal');
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    // The document's own heading is its title; the path it was read from is kept as provenance.
    expect(body['title']).toBe('note');
    expect(body['sourcePath']).toBe(join(dir, 'note.md'));
    expect(body['artifactKind']).toBe('document');
    expect(body['classification']).toBe('internal');
    expect(Buffer.from(String(body['contentBase64']), 'base64').toString()).toBe('# note\n');
    expect(result.items[0]).toMatchObject({
      artifactId: 'art-1',
      actionId: 'act-1',
      replayed: false,
    });
  });

  it('refuses reference mode and Drive sources, which stay on the database path', async () => {
    await expect(
      runIngestViaApi(
        { mode: 'reference', identity: 'oidc', json: false, paths: ['x.md'], via: 'api' },
        { KF_API_ORIGIN: 'https://api' },
        '/tmp',
      ),
    ).rejects.toThrow(/reference mode|--reference-manifest|copies only/);
  });
});

const DEV_ORG = '44444444-4444-7444-8444-444444444444';
const DEV_ENV = {
  NODE_ENV: 'development',
  KF_ALLOW_FIXED_IDENTITY: '1',
  KF_DEV_ACTOR: '55555555-5555-7555-8555-555555555555',
  KF_DEV_ACTING_ROLE: '66666666-6666-7666-8666-666666666666',
  KF_DEV_ORGANIZATION: DEV_ORG,
};

/** Every query answers as the clearance resolver would for `internal`; nothing else is read. */
function fakePool(): Pool {
  const client = {
    // Answers the principal bind (`ceiling`) and the older resolver shape alike: the CLI binds
    // its dev identity through core.bind_principal before it reads anything.
    query: vi.fn(async () => ({
      rows: [{ ceiling: 'internal', requested_classification: 'internal' }],
      rowCount: 1,
    })),
    release: vi.fn(),
  };
  return {
    connect: vi.fn(async () => client),
    query: client.query,
    end: vi.fn(async () => undefined),
  } as unknown as Pool;
}

async function batchDirectory(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kf-ingest-db-'));
  for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), body);
  return dir;
}

describe('kf ingest over the database path', () => {
  it('stores no byte when any act in the batch would be refused', async () => {
    // Bytes were written per item inside the act loop, so a refusal at item two left item
    // one's bytes stored under a key no record references.
    const dir = await batchDirectory({ 'one.md': '# one\n', 'two.md': '# two\n' });
    const store = new InMemoryObjectStore();
    const execute = vi.fn();
    let rehearsed = 0;
    const preflight = vi.fn(async () => {
      rehearsed += 1;
      if (rehearsed === 2) throw new ActionRejected('act_not_granted', 'not this one');
    });
    await expect(
      runIngest(
        {
          mode: 'copy',
          classification: 'internal',
          identity: 'dev',
          json: false,
          paths: [join(dir, 'one.md'), join(dir, 'two.md')],
        },
        DEV_ENV,
        dir,
        {
          ownerPool: fakePool(),
          appPool: fakePool(),
          store,
          executeInTransaction: execute,
          preflightInTransaction: preflight,
        },
      ),
    ).rejects.toMatchObject({ failure: 'act_not_granted' });
    expect(execute).not.toHaveBeenCalled();
    for (const body of ['# one\n', '# two\n']) {
      expect(await store.head(`ingest/${DEV_ORG}/${digestBytes(Buffer.from(body))}`)).toBe(
        undefined,
      );
    }
  });

  it('parses every copy with no transaction open, and hands each act its own parse', async () => {
    const dir = await batchDirectory({ 'one.md': '# one\n', 'two.md': '# two\n' });
    let open = 0;
    const client = {
      query: vi.fn(async (sql: string) => {
        const statement = sql.trim().toLowerCase();
        if (statement === 'begin') open += 1;
        if (statement === 'commit' || statement === 'rollback') open -= 1;
        return { rows: [{ ceiling: 'internal', requested_classification: 'internal' }] };
      }),
      release: vi.fn(),
    };
    const appPool = {
      connect: vi.fn(async () => client),
      query: client.query,
      end: vi.fn(async () => undefined),
    } as unknown as Pool;
    const openAtParse: number[] = [];
    const parser: DocumentParser = {
      async parse() {
        openAtParse.push(open);
        return undefined;
      },
    };
    const seen: string[][] = [];
    const execute = vi.fn(async () => {
      seen.push((activePreparsedDocuments() ?? []).map((document) => document.sourceDigest));
      throw new ActionRejected('act_not_granted', 'fixture stops at the act');
    });
    await expect(
      runIngest(
        {
          mode: 'copy',
          classification: 'internal',
          identity: 'dev',
          json: false,
          paths: [join(dir, 'one.md'), join(dir, 'two.md')],
        },
        DEV_ENV,
        dir,
        {
          ownerPool: fakePool(),
          appPool,
          store: new InMemoryObjectStore(),
          parser,
          executeInTransaction: execute,
          preflightInTransaction: vi.fn(async () => undefined),
        },
      ),
    ).rejects.toMatchObject({ failure: 'act_not_granted' });
    expect(openAtParse).toEqual([0, 0]);
    expect(seen).toEqual([
      [digestBytes(Buffer.from('# one\n')), digestBytes(Buffer.from('# two\n'))],
    ]);
  });

  it('refuses the whole batch on a secret in any file, before any preflight or put', async () => {
    const header = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');
    const dir = await batchDirectory({ 'fine.md': '# fine\n', 'notes.md': `# notes\n${header}\n` });
    const store = new InMemoryObjectStore();
    const preflight = vi.fn();
    const error = await runIngest(
      {
        mode: 'copy',
        classification: 'internal',
        identity: 'dev',
        json: false,
        paths: [join(dir, 'fine.md'), join(dir, 'notes.md')],
      },
      DEV_ENV,
      dir,
      {
        ownerPool: fakePool(),
        appPool: fakePool(),
        store,
        executeInTransaction: vi.fn(),
        preflightInTransaction: preflight,
      },
    ).catch((caught: unknown) => caught);
    expect((error as { refusals?: readonly string[] }).refusals).toEqual([
      `refusing ${join(dir, 'notes.md')} (line 2): rule private-key — contains a private key`,
    ]);
    expect(String((error as Error).message)).not.toContain('RSA');
    expect(preflight).not.toHaveBeenCalled();
    expect(await store.head(`ingest/${DEV_ORG}/${digestBytes(Buffer.from('# fine\n'))}`)).toBe(
      undefined,
    );
  });
});

describe('kf ingest --via=api refuses content before uploading anything', () => {
  it('sends no request when any file carries what validates as an IBAN', async () => {
    const iban = ['GB82', 'WEST', '1234', '5698', '7654', '32'].join(' ');
    const dir = await batchDirectory({ 'a.md': '# a\n', 'b.csv': `payee,iban\nACME,${iban}\n` });
    await writeFile(join(dir, 'token'), 'tok.en\n', { mode: 0o600 });
    const fetchImpl = vi.fn();
    const error = await runIngestViaApi(
      {
        mode: 'copy',
        classification: 'internal',
        identity: 'oidc',
        organizationId: DEV_ORG,
        actingRoleId: '66666666-6666-7666-8666-666666666666',
        tokenFile: join(dir, 'token'),
        json: false,
        paths: [join(dir, 'a.md'), join(dir, 'b.csv')],
        via: 'api',
      },
      { KF_API_ORIGIN: 'https://api.kf.internal' },
      dir,
      fetchImpl as unknown as typeof fetch,
    ).catch((caught: unknown) => caught);
    expect((error as { refusals?: readonly string[] }).refusals?.[0]).toMatch(/rule iban/);
    expect(String((error as Error).message)).not.toContain('WEST');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
