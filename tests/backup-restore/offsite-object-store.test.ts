/**
 * An off-site copy in a versioned S3 bucket, and the drill that pulls it back (ADR 0039).
 *
 * The real `backup-offsite.sh` and `restore-drill.sh`, and the real copier they call
 * (`apps/kf-storage/dist/offsite-object.js`), against a real S3 endpoint with versioning and
 * object lock (tests/backup-restore/s3-endpoint.ts). Only the ledger is faked — the fake psql
 * logs what each script would record — because what is under test is what reaches the bucket and
 * what comes back from it.
 *
 * Each refusal is planted and must be named:
 *   destination_digest_mismatch  the destination serves bytes other than the ones sent
 *   object_lock_unavailable      retention is configured and the bucket cannot hold it
 *   bucket_not_versioned         the bucket keeps no versions, so no copy can be pinned
 *   version_not_found            the recorded version was deleted, or the ledger names another
 *   ciphertext_digest_mismatch   the drill pulled bytes other than the ones recorded as sent
 *   object_location_mismatch     the ledger and the drill's configuration disagree on the bucket
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  recipientKeys,
  ROOT,
  runScript,
  toolchain,
  type RecipientKeys,
  type Toolchain,
} from './fake-toolchain.js';
import { BUCKETS, REGION, startS3Endpoint, type S3Endpoint } from './s3-endpoint.js';

const OFFSITE = join(ROOT, 'scripts', 'backup-offsite.sh');
const COPIER = join(ROOT, 'apps', 'kf-storage', 'dist', 'offsite-object.js');
const NAME = '20261003T020000Z';
const RUN_ID = '11111111-1111-4111-8111-111111111111';

let s3: S3Endpoint;
const open: Toolchain[] = [];

beforeAll(async () => {
  s3 = await startS3Endpoint();
}, 120_000);
afterAll(async () => {
  await s3?.stop();
});
afterEach(() => {
  for (const tools of open.splice(0)) tools.cleanup();
});

/**
 * `runScript`, without blocking the event loop: the corrupting proxy runs in this process, and a
 * synchronous spawn would leave it unable to answer the script it is serving.
 */
function runScriptAsync(
  script: string,
  args: readonly string[],
  env: Record<string, string>,
): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [script, ...args], { cwd: ROOT, env: { ...process.env, ...env } });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });
}

function sha256(path: string): string {
  return execFileSync('sha256sum', [path], { encoding: 'utf8' }).split(' ')[0]!;
}

interface Backup {
  readonly tools: Toolchain;
  readonly keys: RecipientKeys;
  readonly location: string;
  readonly ciphertext: string;
  readonly credentials: { keyId: string; secret: string };
}

/** A recorded backup directory with a real encrypted archive beside it. */
function backup(): Backup {
  const tools = toolchain('kf-offsite-s3-');
  open.push(tools);
  const keys = recipientKeys(tools.work);
  const location = join(tools.work, 'backups', NAME);
  mkdirSync(location, { recursive: true });
  writeFileSync(join(location, 'dump.pgcustom'), 'dump\n');
  writeFileSync(join(location, 'backup.manifest.json'), '{"which":"the recorded backup"}\n');
  writeFileSync(join(location, 'backup.manifest.signature.json'), 'valid-signature\n');
  writeFileSync(
    join(location, 'SHA256SUMS'),
    `${sha256(join(location, 'dump.pgcustom'))}  ./dump.pgcustom\n`,
  );
  const home = join(tools.work, 'gnupg-encrypt');
  mkdirSync(home, { mode: 0o700 });
  execFileSync('bash', [
    '-c',
    'tar -cf - -C "$1" . | gpg --batch --no-tty --homedir "$2" --trust-model always --recipient-file "$3" --encrypt --output "$1.tar.gpg"',
    'encrypt',
    location,
    home,
    keys.publicKey,
  ]);
  writeFileSync(
    join(tools.responses, 'run-row'),
    `${RUN_ID}\t${sha256(join(location, 'backup.manifest.json'))}\n`,
  );
  const credentials = s3.credentialFiles(tools.work);
  return { tools, keys, location, ciphertext: `${location}.tar.gpg`, credentials };
}

function copierEnv(b: Backup, endpoint: string, extra: Record<string, string> = {}) {
  return {
    ...b.tools.env,
    KF_OFFSITE_S3_ENDPOINT: endpoint,
    KF_OFFSITE_S3_REGION: REGION,
    KF_OFFSITE_S3_FORCE_PATH_STYLE: 'true',
    KF_OFFSITE_S3_ACCESS_KEY_ID_FILE: b.credentials.keyId,
    KF_OFFSITE_S3_SECRET_ACCESS_KEY_FILE: b.credentials.secret,
    KF_OFFSITE_S3_RETENTION_DAYS: '',
    ...extra,
  };
}

/** The `-v name=value` arguments of the backup_copy insert, as the fake psql logged them. */
function recorded(tools: Toolchain): Record<string, string> | undefined {
  const line = tools
    .sqlLog()
    .split('\n')
    .find((l) => l.startsWith('psql-args:') && l.includes('-v basis='));
  if (line === undefined) return undefined;
  const values: Record<string, string> = {};
  for (const match of line.matchAll(/-v (\w+)=(\S*)/g)) values[match[1]!] = match[2]!;
  return values;
}

/** Ship a file with the copier directly, as backup-offsite.sh would; returns its version id. */
function upload(b: Backup, bucket: string, prefix = 'kf-backups'): string {
  const r = spawnSync(
    process.execPath,
    [COPIER, 'put', b.ciphertext, `s3://${bucket}/${prefix}`, `${NAME}.tar.gpg`],
    { env: copierEnv(b, s3.remoteEndpoint), encoding: 'utf8' },
  );
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout.split('\t')[4]!;
}

describe('backup-offsite.sh to an S3 bucket', () => {
  it('ships the ciphertext, reads that version back, locks it, and records it remote-object', () => {
    const b = backup();
    const result = runScript(
      OFFSITE,
      [b.location, `s3://${BUCKETS.locked}/kf-backups`, 'b2-backups'],
      copierEnv(b, s3.remoteEndpoint, {
        KF_OFFSITE_S3_RETENTION_DAYS: '1',
        KF_OFFSITE_S3_RETENTION_MODE: 'COMPLIANCE',
      }),
    );
    expect(result.code, result.output).toBe(0);
    const copy = recorded(b.tools)!;
    expect(copy).toMatchObject({
      offsite: 'true',
      basis: 'remote-object',
      ciphertext: sha256(b.ciphertext),
      object_endpoint: s3.remoteEndpoint,
      object_bucket: BUCKETS.locked,
      object_key: `kf-backups/${NAME}.tar.gpg`,
      object_size: String(readFileSync(b.ciphertext).length),
      retention_mode: 'COMPLIANCE',
    });
    expect(copy['object_version']).toMatch(/^\S+$/);
    const until = Date.parse(copy['retain_until']!);
    expect(until - Date.now()).toBeGreaterThan(23 * 3600_000);
    expect(result.output).toContain('Recorded as off-site');

    // What is at that version is the ciphertext — not the plaintext directory, not a tarball.
    const pulled = join(b.tools.work, 'pulled.tar.gpg');
    const r = spawnSync(
      process.execPath,
      [
        COPIER,
        'pull',
        `s3://${BUCKETS.locked}/kf-backups`,
        `${NAME}.tar.gpg`,
        copy['object_version']!,
        pulled,
      ],
      { env: copierEnv(b, s3.remoteEndpoint), encoding: 'utf8' },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(sha256(pulled)).toBe(sha256(b.ciphertext));
    expect([0x84, 0x85, 0x86, 0x87, 0xc1]).toContain(readFileSync(pulled)[0]);
  });

  it('records a bucket on this host NOT off-site, however it was reached', () => {
    const b = backup();
    const result = runScript(
      OFFSITE,
      [b.location, `s3://${BUCKETS.plain}/kf-backups`, 'local-objects'],
      copierEnv(b, s3.loopbackEndpoint),
    );
    expect(result.code, result.output).toBe(0);
    expect(recorded(b.tools)).toMatchObject({
      offsite: 'false',
      basis: 'local-unattested',
      object_bucket: BUCKETS.plain,
      retention_mode: '',
    });
    expect(result.output).toContain('Recorded as NOT off-site');
  });

  it('refuses a configured retention the bucket cannot hold, before sending anything', () => {
    const b = backup();
    const result = runScript(
      OFFSITE,
      [b.location, `s3://${BUCKETS.plain}/refused`, 'b2-backups'],
      copierEnv(b, s3.remoteEndpoint, { KF_OFFSITE_S3_RETENTION_DAYS: '30' }),
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain('refused object_lock_unavailable');
    expect(result.output).toContain('nothing was sent');
    expect(recorded(b.tools)).toBeUndefined();
    // Nothing is there to pull.
    const r = spawnSync(
      process.execPath,
      [
        COPIER,
        'pull',
        `s3://${BUCKETS.plain}/refused`,
        `${NAME}.tar.gpg`,
        'null',
        join(b.tools.work, 'x'),
      ],
      { env: copierEnv(b, s3.remoteEndpoint), encoding: 'utf8' },
    );
    expect(r.stderr).toContain('refused version_not_found');
  });

  it('refuses a bucket that keeps no versions', () => {
    const b = backup();
    const result = runScript(
      OFFSITE,
      [b.location, `s3://${BUCKETS.unversioned}`, 'b2-backups'],
      copierEnv(b, s3.remoteEndpoint),
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain('refused bucket_not_versioned');
    expect(recorded(b.tools)).toBeUndefined();
  });

  it('refuses a destination that serves back bytes other than the ones it was sent', async () => {
    const b = backup();
    const proxy = await s3.corruptingProxy();
    try {
      const result = await runScriptAsync(
        OFFSITE,
        [b.location, `s3://${BUCKETS.plain}/tampered`, 'b2-backups'],
        copierEnv(b, proxy.endpoint),
      );
      expect(result.code).not.toBe(0);
      expect(result.output).toContain('refused destination_digest_mismatch');
      expect(recorded(b.tools)).toBeUndefined();
    } finally {
      await proxy.close();
    }
  });

  it('takes its key only from owner-only files, and never prints it', () => {
    const b = backup();
    chmodSync(b.credentials.secret, 0o644);
    const loose = runScript(
      OFFSITE,
      [b.location, `s3://${BUCKETS.plain}/kf-backups`, 'b2-backups'],
      copierEnv(b, s3.remoteEndpoint),
    );
    expect(loose.code).not.toBe(0);
    expect(loose.output).toContain('refused credential_too_permissive');
    chmodSync(b.credentials.secret, 0o600);

    const inline = runScript(
      OFFSITE,
      [b.location, `s3://${BUCKETS.plain}/kf-backups`, 'b2-backups'],
      copierEnv(b, s3.remoteEndpoint, { KF_OFFSITE_S3_SECRET_ACCESS_KEY: s3.secretAccessKey }),
    );
    expect(inline.code).not.toBe(0);
    expect(inline.output).toContain('KF_OFFSITE_S3_SECRET_ACCESS_KEY was supplied inline');
    for (const output of [loose.output, inline.output]) {
      expect(output).not.toContain(s3.secretAccessKey);
    }
    expect(recorded(b.tools)).toBeUndefined();
  });

  it('does not copy again a backup this label already holds', () => {
    const b = backup();
    writeFileSync(join(b.tools.responses, 'object-copy-recorded'), 'an-earlier-version\n');
    const psql = readFileSync(join(b.tools.bin, 'psql'), 'utf8').replace(
      "*'drill-selection'*) respond drill-row ;;",
      "*'drill-selection'*) respond drill-row ;;\n  *'object-copy-recorded'*) respond object-copy-recorded ;;",
    );
    writeFileSync(join(b.tools.bin, 'psql'), psql);
    const result = runScript(
      OFFSITE,
      [b.location, `s3://${BUCKETS.plain}/kf-backups`, 'b2-backups'],
      copierEnv(b, s3.remoteEndpoint),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('already holds this backup as version an-earlier-version');
    expect(recorded(b.tools)).toBeUndefined();
  });
});

describe('the drill pulls back exactly the recorded version', () => {
  interface Drill {
    readonly b: Backup;
    readonly script: string;
    readonly verifyLog: string;
    readonly env: Record<string, string>;
    row(fields: {
      endpoint?: string;
      bucket: string;
      key?: string;
      version: string;
      digest?: string;
    }): void;
  }

  function drill(): Drill {
    const b = backup();
    const tools = b.tools;
    const release = join(tools.work, 'release');
    mkdirSync(join(release, 'scripts', 'lib'), { recursive: true });
    const script = join(release, 'scripts', 'restore-drill.sh');
    copyFileSync(join(ROOT, 'scripts', 'restore-drill.sh'), script);
    copyFileSync(
      join(ROOT, 'scripts', 'lib', 'secret.sh'),
      join(release, 'scripts', 'lib', 'secret.sh'),
    );
    // The real copier, from the real build: the drill's own bytes, with only restore-verify faked.
    symlinkSync(join(ROOT, 'apps'), join(release, 'apps'));
    const verifyLog = join(tools.work, 'restore-verify.log');
    writeFileSync(
      join(release, 'scripts', 'restore-verify.sh'),
      `#!/usr/bin/env bash
set -euo pipefail
{
  echo "manifest=$(cat "$1/backup.manifest.json")"
  echo "notes=\${KF_RESTORE_DRILL_NOTES:-}"
} > "${verifyLog}"
`,
      { mode: 0o755 },
    );
    const server = join(tools.work, 'server');
    mkdirSync(server);
    for (const [tool, body] of [
      [
        'initdb',
        'for a in "$@"; do case "$a" in --pgdata=*) mkdir -p "${a#--pgdata=}";; esac; done',
      ],
      [
        'pg_ctl',
        'data=""; for a in "$@"; do case "$a" in --pgdata=*) data="${a#--pgdata=}";; esac; done\n' +
          'case " $* " in *" start"*) echo 1 > "$data/postmaster.pid";; *" stop"*) rm -f "$data/postmaster.pid";; esac',
      ],
    ] as const) {
      writeFileSync(
        join(server, tool),
        `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = --version ]; then echo '${tool} (PostgreSQL) 18.1'; exit 0; fi
${body}
`,
        { mode: 0o755 },
      );
    }
    const drillCredentials = s3.credentialFiles(tools.work);
    const manifest = sha256(join(b.location, 'backup.manifest.json'));
    return {
      b,
      script,
      verifyLog,
      env: {
        ...tools.env,
        KF_POSTGRES_SERVER_DIR: server,
        KF_DRILL_WORK_ROOT: join(tools.work, 'drill-work'),
        KF_DRILL_OFFSITE_SOURCE: `s3://${BUCKETS.plain}/kf-backups`,
        KF_DRILL_OFFSITE_LABEL: 'b2-backups',
        KF_DRILL_DECRYPTION_KEY_FILE: b.keys.secretKey,
        KF_DRILL_OFFSITE_S3_ENDPOINT: s3.remoteEndpoint,
        KF_DRILL_OFFSITE_S3_REGION: REGION,
        KF_DRILL_OFFSITE_S3_FORCE_PATH_STYLE: 'true',
        KF_DRILL_OFFSITE_S3_ACCESS_KEY_ID_FILE: drillCredentials.keyId,
        KF_DRILL_OFFSITE_S3_SECRET_ACCESS_KEY_FILE: drillCredentials.secret,
      },
      row({ endpoint, bucket, key, version, digest }) {
        writeFileSync(
          join(tools.responses, 'drill-row'),
          [
            RUN_ID,
            b.location,
            manifest,
            digest ?? sha256(b.ciphertext),
            endpoint ?? s3.remoteEndpoint,
            bucket,
            key ?? `kf-backups/${NAME}.tar.gpg`,
            version,
          ].join('\t') + '\n',
        );
      },
    };
  }

  function notes(d: Drill): string {
    return /^notes=(.*)$/m.exec(readFileSync(d.verifyLog, 'utf8'))![1]!;
  }

  it('restores the recorded version, even after the key was overwritten and hidden', async () => {
    const d = drill();
    const version = upload(d.b, BUCKETS.plain);
    d.row({ bucket: BUCKETS.plain, version });
    // Somebody holding the bucket's key replaces the object, then deletes it. Both leave the
    // recorded version where it was, and the drill asks for that version and nothing else.
    await s3.overwrite(BUCKETS.plain, `kf-backups/${NAME}.tar.gpg`, 'replaced by somebody');
    await s3.deleteMarker(BUCKETS.plain, `kf-backups/${NAME}.tar.gpg`);
    const result = runScript(d.script, [], d.env);
    expect(result.code, result.output).toBe(0);
    expect(readFileSync(d.verifyLog, 'utf8')).toContain('manifest={"which":"the recorded backup"}');
    expect(notes(d)).toBe(
      `source=offsite label=b2-backups ciphertext_sha256=${sha256(d.b.ciphertext)} object_version=${version}`,
    );
  });

  it('fails by name when the recorded version was deleted', async () => {
    const d = drill();
    const version = upload(d.b, BUCKETS.plain);
    d.row({ bucket: BUCKETS.plain, version });
    await s3.deleteVersion(BUCKETS.plain, `kf-backups/${NAME}.tar.gpg`, version);
    const result = runScript(d.script, [], d.env);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain('refused version_not_found');
    expect(existsSync(d.verifyLog), 'restore-verify ran without a copy').toBe(false);
  });

  it('fails by name when the ledger names a version the bucket does not hold', () => {
    const d = drill();
    upload(d.b, BUCKETS.plain);
    d.row({ bucket: BUCKETS.plain, version: '00000000-0000-4000-8000-000000000000' });
    const result = runScript(d.script, [], d.env);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain('refused version_not_found');
    expect(existsSync(d.verifyLog)).toBe(false);
  });

  it('fails by name when the bytes that come back are not the ones recorded as sent', async () => {
    const d = drill();
    const version = upload(d.b, BUCKETS.plain);
    const proxy = await s3.corruptingProxy();
    try {
      d.row({ endpoint: proxy.endpoint, bucket: BUCKETS.plain, version });
      const result = await runScriptAsync(d.script, [], {
        ...d.env,
        KF_DRILL_OFFSITE_S3_ENDPOINT: proxy.endpoint,
      });
      expect(result.code).not.toBe(0);
      expect(result.output).toContain('ciphertext_digest_mismatch');
      expect(existsSync(d.verifyLog), 'restore-verify ran on an altered copy').toBe(false);
    } finally {
      await proxy.close();
    }
  });

  it('refuses a ledger row and a drill configuration that name different buckets', () => {
    const d = drill();
    const version = upload(d.b, BUCKETS.locked);
    d.row({ bucket: BUCKETS.locked, version });
    const result = runScript(d.script, [], d.env);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain('object_location_mismatch');
    expect(existsSync(d.verifyLog)).toBe(false);
  });

  it('refuses an s3:// source whose newest copy records no version', () => {
    const d = drill();
    d.row({ endpoint: '-', bucket: '-', key: '-', version: '-' });
    const result = runScript(d.script, [], d.env);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain('records no object version');
  });
});

describe('the shipped units and templates', () => {
  const offsiteUnit = readFileSync(
    join(ROOT, 'deploy', 'systemd', 'kf-backup-offsite.service'),
    'utf8',
  );
  const drillUnit = readFileSync(
    join(ROOT, 'deploy', 'systemd', 'kf-restore-drill.service'),
    'utf8',
  );

  it('name the bucket keys as owner-only files, never as values', () => {
    expect(offsiteUnit).toContain(
      'Environment=KF_OFFSITE_S3_ACCESS_KEY_ID_FILE=/etc/kf/offsite/b2-key-id',
    );
    expect(offsiteUnit).toContain(
      'Environment=KF_OFFSITE_S3_SECRET_ACCESS_KEY_FILE=/etc/kf/offsite/b2-application-key',
    );
    expect(drillUnit).toContain(
      'Environment=KF_DRILL_OFFSITE_S3_ACCESS_KEY_ID_FILE=/etc/kf/drill/b2-key-id',
    );
    expect(drillUnit).toContain(
      'Environment=KF_DRILL_OFFSITE_S3_SECRET_ACCESS_KEY_FILE=/etc/kf/drill/b2-application-key',
    );
    for (const name of ['offsite.env.example', 'backup.env.example']) {
      const template = readFileSync(join(ROOT, 'deploy', 'systemd', name), 'utf8');
      expect(template).not.toMatch(/^KF_(DRILL_)?OFFSITE_S3_(SECRET_ACCESS_KEY|ACCESS_KEY_ID)=/m);
    }
  });

  it('refuse to start an s3:// copy whose routing or key files are missing, in words', () => {
    const checks = [...offsiteUnit.matchAll(/^ExecStartPre=\/bin\/sh -c '(.*)'$/gm)].map((m) =>
      m[1]!.replaceAll('$$', '$'),
    );
    const run = (env: Record<string, string>): { code: number; output: string } => {
      for (const check of checks) {
        const r = spawnSync('/bin/sh', ['-c', check], { env, encoding: 'utf8' });
        if (r.status !== 0) return { code: r.status ?? 1, output: `${r.stdout}${r.stderr}` };
      }
      return { code: 0, output: '' };
    };
    const tools = toolchain('kf-offsite-s3-unit-');
    open.push(tools);
    const keyId = join(tools.work, 'key-id');
    const secret = join(tools.work, 'secret');
    const base = {
      PATH: '/usr/bin:/bin',
      KF_OFFSITE_DESTINATION: 's3://kf-backups/kf',
      KF_OFFSITE_LABEL: 'b2-backups',
      KF_OFFSITE_S3_ACCESS_KEY_ID_FILE: keyId,
      KF_OFFSITE_S3_SECRET_ACCESS_KEY_FILE: secret,
    };
    expect(run(base).output).toContain('needs KF_OFFSITE_S3_ENDPOINT and KF_OFFSITE_S3_REGION');
    const routed = {
      ...base,
      KF_OFFSITE_S3_ENDPOINT: 'https://s3.us-west-004.backblazeb2.com',
      KF_OFFSITE_S3_REGION: 'us-west-004',
    };
    expect(run(routed).output).toContain(`${keyId} is empty or missing`);
    writeFileSync(keyId, 'id\n', { mode: 0o600 });
    writeFileSync(secret, 'secret\n', { mode: 0o600 });
    expect(run(routed).code).toBe(0);
  });
});

describe('the in-release programs run when reached through /opt/kf', () => {
  // /opt/kf is a symbolic link to the installed release, and the scripts call these programs
  // through it. Node loads a module by its real path, so a main-module check comparing against
  // argv as given never fired there: the program exited 0 having done nothing. Misuse must
  // instead be answered with the usage and 64.
  it.each(['offsite-object.js', 'verify-object-store.js'])('%s', (program) => {
    const tools = toolchain('kf-symlinked-release-');
    open.push(tools);
    const link = join(tools.work, 'kf');
    symlinkSync(ROOT, link);
    const r = spawnSync(process.execPath, [join(link, 'apps', 'kf-storage', 'dist', program)], {
      encoding: 'utf8',
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(64);
    expect(r.stderr).toContain('usage:');
  });
});
