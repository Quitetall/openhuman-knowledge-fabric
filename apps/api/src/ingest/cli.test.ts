import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { ActionRejected } from '@kf/actions';
import { InMemoryObjectStore } from '@kf/artifacts';
import { digestBytes } from '@kf/canonicalization';
import type { Pool } from '@kf/database';
import { activePreparsedDocuments, type DocumentParser } from '@kf/documents';
import {
  namesFolders,
  parseIngestArgs,
  parseReferenceManifest,
  runIngest,
  runIngestCommand,
  runIngestFolders,
  runIngestViaApi,
} from './cli.js';
import { isLeftOut, listFolders, readListedFile } from './folder.js';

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

/** A folder tree under a fresh temporary directory; returns the directory holding the folder. */
async function folderTree(files: Readonly<Record<string, string>>): Promise<string> {
  const parent = await mkdtemp(join(tmpdir(), 'kf-ingest-folder-'));
  for (const [path, body] of Object.entries(files)) {
    await mkdir(join(parent, path, '..'), { recursive: true });
    await writeFile(join(parent, path), body);
  }
  return parent;
}

function sink(): { stream: NodeJS.WritableStream; text: () => string } {
  let text = '';
  return {
    stream: {
      write(chunk: string | Uint8Array): boolean {
        text += chunk.toString();
        return true;
      },
    } as unknown as NodeJS.WritableStream,
    text: () => text,
  };
}

describe('kf ingest <folder>: which files a folder holds', () => {
  it('walks every subfolder, keeps paths from the folder’s parent, and leaves out system files and links', async () => {
    const parent = await folderTree({
      'Contracts/offer.md': '# Offer\n',
      'Contracts/2024/renewal.md': '# Renewal\n',
      'Contracts/.DS_Store': 'x',
      'Contracts/Thumbs.db': 'x',
      'Contracts/desktop.ini': 'x',
      'Contracts/~$offer.docx': 'x',
      'Contracts/.git/config': 'x',
      'Contracts/__MACOSX/offer.md': 'x',
    });
    await symlink('/etc/hostname', join(parent, 'Contracts', 'elsewhere'));
    await symlink(join(parent, 'Contracts', '2024'), join(parent, 'Contracts', 'loop'));
    const listing = await listFolders(['Contracts'], parent);
    expect(listing.files.map((file) => file.sourcePath)).toEqual([
      'Contracts/2024/renewal.md',
      'Contracts/offer.md',
    ]);
    // .DS_Store, Thumbs.db, desktop.ini, ~$offer.docx, .git, __MACOSX and both links.
    expect(listing.leftOut).toBe(8);
    expect(['.env', '~$lock.xlsx', 'THUMBS.DB', 'Desktop.ini'].every(isLeftOut)).toBe(true);
    expect(isLeftOut('offer.pdf')).toBe(false);
  });

  it('refuses a folder over the file cap or the depth cap, and a link named as the folder', async () => {
    const parent = await folderTree({
      'F/a.md': 'a',
      'F/b.md': 'b',
      'F/c.md': 'c',
      'D/1/2/x.md': 'x',
    });
    await expect(listFolders(['F'], parent, { maxFiles: 2 })).rejects.toThrow(
      /holds more than 2 files/,
    );
    await expect(listFolders(['D'], parent, { maxDepth: 1 })).rejects.toThrow(
      /more than 1 folders deep/,
    );
    await symlink(join(parent, 'F'), join(parent, 'L'));
    await expect(listFolders(['L'], parent)).rejects.toThrow(/symbolic link/);
  });

  it('refuses a folder inside a reference-only or denied folder, as a file named there would be', async () => {
    // The per-file rules see `acme/offer.md`; `vendor/` above it is checked here or nowhere.
    const parent = await folderTree({
      'vendor/acme/offer.md': '# Offer\n',
      '.ssh/backup/notes.md': '# Notes\n',
      'ours/docs/a.md': '# A\n',
    });
    await expect(listFolders(['vendor/acme'], parent)).rejects.toThrow(
      /refusing to copy vendor\/acme: it is inside vendor, and rule vendor-tree/,
    );
    await expect(listFolders(['.ssh/backup'], parent)).rejects.toThrow(
      /refusing \.ssh\/backup: it is inside \.ssh, and rule dotfile/,
    );
    // Reached through a link above it: the real path is put to the same rules.
    await symlink(join(parent, 'vendor'), join(parent, 'ours', 'suppliers-link'));
    await expect(listFolders(['ours/suppliers-link/acme'], parent)).rejects.toThrow(
      /rule vendor-tree/,
    );
    expect((await listFolders(['ours/docs'], parent)).files.map((f) => f.sourcePath)).toEqual([
      'docs/a.md',
    ]);

    // Through the command: the whole run is refused and nothing is sent.
    await writeFile(join(parent, 'token'), 'tok.en\n', { mode: 0o600 });
    const fetchImpl = vi.fn();
    await expect(
      runIngestFolders(
        {
          mode: 'copy',
          classification: 'internal',
          identity: 'oidc',
          organizationId: DEV_ORG,
          actingRoleId: '66666666-6666-7666-8666-666666666666',
          tokenFile: join(parent, 'token'),
          json: false,
          paths: ['vendor/acme'],
          via: 'api',
        },
        { KF_API_ORIGIN: 'https://api.kf.internal' },
        parent,
        { fetch: fetchImpl as unknown as typeof fetch },
      ),
    ).rejects.toThrow(/rule vendor-tree/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reads a listed file only as listed: never through a link swapped in after the listing', async () => {
    const parent = await folderTree({
      'Plant/a.md': '# A\n',
      'Plant/sub/c.md': '# C\n',
      'outside/a.md': '# not in the folder\n',
      'outside/sub/c.md': '# not in the folder either\n',
    });
    const listing = await listFolders(['Plant'], parent);
    const [a, c] = listing.files;
    expect(await readListedFile(a!)).toEqual(Buffer.from('# A\n'));
    // The file itself swapped for a link, and a folder above another one swapped for a link.
    unlinkSync(join(parent, 'Plant', 'a.md'));
    symlinkSync(join(parent, 'outside', 'a.md'), join(parent, 'Plant', 'a.md'));
    renameSync(join(parent, 'Plant', 'sub'), join(parent, 'moved'));
    symlinkSync(join(parent, 'outside', 'sub'), join(parent, 'Plant', 'sub'));
    await expect(readListedFile(a!)).rejects.toThrow(
      /Plant\/a\.md changed after the folder was listed \(it became a symbolic link\)/,
    );
    await expect(readListedFile(c!)).rejects.toThrow(
      /Plant\/sub\/c\.md changed after .*no longer the file that was listed/,
    );
  });

  it('refuses folders mixed with files, reference mode and Drive, before reading anything', async () => {
    const parent = await folderTree({ 'F/a.md': 'a', 'one.md': 'one' });
    await expect(namesFolders(['F', 'one.md'], parent)).rejects.toThrow(
      'name folders or files, not both',
    );
    expect(await namesFolders(['one.md'], parent)).toBe(false);
    expect(await namesFolders(['F'], parent)).toBe(true);
    const base = {
      classification: 'internal',
      identity: 'dev' as const,
      json: false,
      paths: ['F'],
    };
    await expect(runIngestFolders({ ...base, mode: 'reference' }, {}, parent)).rejects.toThrow(
      /copy only/,
    );
    await expect(
      runIngestFolders({ ...base, mode: 'copy', driveRefs: ['F1234567890'] }, {}, parent),
    ).rejects.toThrow(/reads the folder only/);
    await expect(runIngestFolders({ ...base }, {}, parent)).rejects.toThrow(/no --mode given/);
    const err = sink();
    expect(
      await runIngestCommand(
        ['--mode=copy', '--classification=internal', '--identity=dev', 'F', 'one.md'],
        {},
        sink().stream,
        err.stream,
        parent,
      ),
    ).toBe(1);
    expect(err.text()).toContain('name folders or files, not both');
  });
});

describe('kf ingest <folder> --via=api', () => {
  /** An API that remembers what it holds by digest, refuses one name, and answers skipIfPresent. */
  function fakeApi() {
    const held = new Map<string, string>();
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      const bytes = Buffer.from(String(body['contentBase64']), 'base64');
      const sha256 = digestBytes(bytes);
      const json = (status: number, value: unknown) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (String(body['sourcePath']).endsWith('refused.md')) {
        return json(422, {
          error: 'document_refused',
          message: 'the document could not be parsed',
        });
      }
      const existing = held.get(sha256);
      if (existing !== undefined && body['skipIfPresent'] === true) {
        return json(200, {
          artifactId: existing,
          existing: true,
          sha256,
          sizeBytes: bytes.length,
          replayed: false,
        });
      }
      const artifactId = `art-${String(held.size + 1)}`;
      held.set(sha256, artifactId);
      return json(201, {
        artifactId,
        actionId: `act-${String(held.size)}`,
        sha256,
        sizeBytes: bytes.length,
        replayed: false,
        ...(String(body['sourcePath']).endsWith('.pdf') ? { text: 'unreadable' } : {}),
      });
    }) as typeof fetch;
    return { held, bodies, fetchImpl };
  }

  it('adds each file on its own, answers a duplicate "already present", and goes on past a refusal', async () => {
    const parent = await folderTree({
      'Plant/a.md': '# A\n',
      'Plant/b/copy-of-a.md': '# A\n',
      'Plant/b/refused.md': '# R\n',
      'Plant/scan.pdf': '%PDF-1.4',
      'Plant/.DS_Store': 'x',
    });
    await writeFile(join(parent, 'token'), 'tok.en\n', { mode: 0o600 });
    const api = fakeApi();
    const out = sink();
    const argv = [
      '--mode=copy',
      '--classification=internal',
      '--identity=oidc',
      `--organization=${DEV_ORG}`,
      '--acting-role=66666666-6666-7666-8666-666666666666',
      `--token-file=${join(parent, 'token')}`,
      'Plant',
    ];
    const env = { KF_API_ORIGIN: 'https://api.kf.internal' };
    const status = await runIngestCommand(argv, env, out.stream, sink().stream, parent, {
      fetch: api.fetchImpl,
    });
    expect(status).toBe(1);
    expect(out.text().split('\n')).toEqual([
      'importing 4 file(s), leaving out 1 hidden or system',
      'added\tPlant/a.md\tart-1',
      'already present\tPlant/b/copy-of-a.md\tart-1',
      'refused\tPlant/b/refused.md\tthe document could not be parsed',
      'added\tPlant/scan.pdf\tart-2 (kept, but its text could not be read, so it is found by its name only)',
      '2 added, 1 already present, 1 refused; 1 hidden or system item(s) or link(s) left out',
      '',
    ]);
    // Every file asks first, and keeps its path from the folder's parent as provenance.
    expect(api.bodies.every((body) => body['skipIfPresent'] === true)).toBe(true);
    expect(api.bodies.map((body) => body['sourcePath'])).toEqual([
      'Plant/a.md',
      'Plant/b/copy-of-a.md',
      'Plant/b/refused.md',
      'Plant/scan.pdf',
    ]);

    // Run again after the failure: nothing lands twice, and --json says so file by file.
    const again = sink();
    const second = await runIngestCommand(
      [...argv.slice(0, -1), '--json', 'Plant'],
      env,
      again.stream,
      sink().stream,
      parent,
      { fetch: api.fetchImpl },
    );
    expect(second).toBe(1);
    const result = JSON.parse(again.text()) as {
      added: number;
      alreadyPresent: number;
      refused: number;
      items: { path: string; outcome: string; code?: string }[];
    };
    expect(result).toMatchObject({ added: 0, alreadyPresent: 3, refused: 1 });
    expect(result.items.find((item) => item.outcome === 'refused')).toMatchObject({
      path: 'Plant/b/refused.md',
      code: 'document_refused',
    });
    expect(api.held.size).toBe(2);
  });

  it('refuses a file swapped for a link between the listing and the read, and sends none of it', async () => {
    const parent = await folderTree({
      'Plant/a.md': '# A\n',
      'Plant/b.md': '# B\n',
      'outside/b.md': '# secret b\n',
    });
    await writeFile(join(parent, 'token'), 'tok.en\n', { mode: 0o600 });
    const api = fakeApi();
    const result = await runIngestFolders(
      {
        mode: 'copy',
        classification: 'internal',
        identity: 'oidc',
        organizationId: DEV_ORG,
        actingRoleId: '66666666-6666-7666-8666-666666666666',
        tokenFile: join(parent, 'token'),
        json: false,
        paths: ['Plant'],
        via: 'api',
      },
      { KF_API_ORIGIN: 'https://api.kf.internal' },
      parent,
      {
        fetch: api.fetchImpl,
        // Between the listing and the first read: b.md becomes a link out of the folder.
        onListed: () => {
          unlinkSync(join(parent, 'Plant', 'b.md'));
          symlinkSync(join(parent, 'outside', 'b.md'), join(parent, 'Plant', 'b.md'));
        },
      },
    );
    expect(result.items.map((item) => [item.path, item.outcome])).toEqual([
      ['Plant/a.md', 'added'],
      ['Plant/b.md', 'refused'],
    ]);
    expect(result.items[1]!.reason).toMatch(
      /changed after the folder was listed \(it became a symbolic link\)/,
    );
    expect(api.bodies.map((body) => body['sourcePath'])).toEqual(['Plant/a.md']);
    expect(
      api.bodies.some((body) =>
        Buffer.from(String(body['contentBase64']), 'base64').toString().includes('secret'),
      ),
    ).toBe(false);
  });

  it('exits 0 when nothing was refused', async () => {
    const parent = await folderTree({ 'Notes/one.md': '# one\n', 'Notes/two.md': '# two\n' });
    await writeFile(join(parent, 'token'), 'tok.en\n', { mode: 0o600 });
    const status = await runIngestCommand(
      [
        '--mode=copy',
        '--classification=internal',
        '--identity=oidc',
        `--organization=${DEV_ORG}`,
        '--acting-role=66666666-6666-7666-8666-666666666666',
        `--token-file=${join(parent, 'token')}`,
        'Notes',
      ],
      { KF_API_ORIGIN: 'https://api.kf.internal' },
      sink().stream,
      sink().stream,
      parent,
      { fetch: fakeApi().fetchImpl },
    );
    expect(status).toBe(0);
  });
});

describe('kf ingest <folder> over the database path', () => {
  it('hands runIngest the bytes read as listed, so a link swapped in later is never followed', async () => {
    const parent = await folderTree({ 'Plant/a.md': '# A\n', 'outside/a.md': '# secret\n' });
    const execute = vi.fn();
    const result = await runIngestFolders(
      { mode: 'copy', classification: 'internal', identity: 'dev', json: false, paths: ['Plant'] },
      DEV_ENV,
      parent,
      {
        ownerPool: fakePool(),
        appPool: fakePool(),
        store: new InMemoryObjectStore(),
        parser: { parse: async () => undefined },
        executeInTransaction: execute as never,
        preflightInTransaction: vi.fn(async () => undefined) as never,
        findExisting: async () => undefined,
        onListed: () => {
          unlinkSync(join(parent, 'Plant', 'a.md'));
          symlinkSync(join(parent, 'outside', 'a.md'), join(parent, 'Plant', 'a.md'));
        },
      },
    );
    expect(result.items).toMatchObject([{ path: 'Plant/a.md', outcome: 'refused' }]);
    expect(result.items[0]!.reason).toMatch(/became a symbolic link/);
    expect(execute).not.toHaveBeenCalled();
  });

  it('runs each file through the single-file path, skipping bytes already readable, refusing one alone', async () => {
    const header = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');
    const parent = await folderTree({
      'Plant/a.md': '# A\n',
      'Plant/b.md': '# B\n',
      'Plant/copy-of-a.md': '# A\n',
      'Plant/key.md': `# key\n${header}\n`,
    });
    const store = new InMemoryObjectStore();
    const held = new Map<string, string>();
    const execute = vi.fn(async (_tx: unknown, request: { payload: Record<string, unknown> }) => {
      const artifactId = `art-${String(held.size + 1)}`;
      held.set(String(request.payload['sha256']), artifactId);
      return {
        actionId: `act-${String(held.size)}`,
        status: 'applied' as const,
        replayed: false,
        objectIds: [artifactId],
        auditDigest: 'd',
      };
    });
    const sourcePaths: unknown[] = [];
    const preflight = vi.fn(async (_tx: unknown, request: { payload: Record<string, unknown> }) => {
      sourcePaths.push(request.payload['source_path']);
    });
    const result = await runIngestFolders(
      { mode: 'copy', classification: 'internal', identity: 'dev', json: false, paths: ['Plant'] },
      DEV_ENV,
      parent,
      {
        ownerPool: fakePool(),
        appPool: fakePool(),
        store,
        parser: { parse: async () => undefined },
        executeInTransaction: execute as never,
        preflightInTransaction: preflight as never,
        findExisting: async (sha256) => {
          const artifactId = held.get(sha256);
          return artifactId === undefined ? undefined : { artifactId, title: null };
        },
      },
    );
    expect(result.items.map((item) => [item.path, item.outcome, item.artifactId])).toEqual([
      ['Plant/a.md', 'added', 'art-1'],
      ['Plant/b.md', 'added', 'art-2'],
      ['Plant/copy-of-a.md', 'already_present', 'art-1'],
      ['Plant/key.md', 'refused', undefined],
    ]);
    expect(result.items[3]!.reason).toMatch(/rule private-key/);
    expect(result.items[3]!.reason).not.toContain('RSA');
    expect(result).toMatchObject({ added: 2, alreadyPresent: 1, refused: 1 });
    expect(sourcePaths).toEqual(['Plant/a.md', 'Plant/b.md']);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(
      await store.head(`ingest/${DEV_ORG}/${digestBytes(Buffer.from('# A\n'))}`),
    ).toBeDefined();
  });
});
