/**
 * The off-site copier's S3 half (ADR 0039): ship one encrypted backup to a versioned bucket and
 * prove it there, or pull one exact version back.
 *
 *   node offsite-object.js put  <file> <s3://bucket/prefix> <object-name>
 *   node offsite-object.js pull <s3://bucket/prefix> <object-name> <version-id> <out-file>
 *
 * `scripts/backup-offsite.sh` and `scripts/restore-drill.sh` call it; they own the ledger, this
 * owns the bucket. It never reads the database and never sees plaintext: what it ships is the
 * `.tar.gpg` backup.sh wrote, which the shell has already checked begins as OpenPGP ciphertext.
 *
 * Routing, from the environment (non-secret):
 *   KF_OFFSITE_S3_ENDPOINT          e.g. https://s3.us-west-004.backblazeb2.com
 *   KF_OFFSITE_S3_REGION            e.g. us-west-004
 *   KF_OFFSITE_S3_FORCE_PATH_STYLE  `false` for virtual-hosted style; path style otherwise
 *   KF_OFFSITE_S3_RETENTION_DAYS    object-lock retention to set on each copy (put only);
 *                                   empty or unset sets none. A bucket without object lock
 *                                   while this is set is refused before anything is sent.
 *   KF_OFFSITE_S3_RETENTION_MODE    COMPLIANCE (default) or GOVERNANCE
 *
 * Credentials, from owner-only FILES named by environment variables, never from argv or an
 * inline value: KF_OFFSITE_S3_ACCESS_KEY_ID_FILE (the B2 keyID) and
 * KF_OFFSITE_S3_SECRET_ACCESS_KEY_FILE (the B2 applicationKey). A file readable by group or
 * other is refused, as everywhere else (packages/operations/src/secrets.ts).
 *
 * Output, one line on stdout, tab-separated, `-` for an absent value:
 *   put   endpoint  endpoint_is_this_host  bucket  key  version_id  sha256  size_bytes
 *         retention_mode  retain_until
 *   pull  endpoint  version_id  sha256  size_bytes
 *
 * `endpoint_is_this_host` is measured, not configured: the endpoint's host resolved, now, to a
 * loopback address or to an address on one of this host's interfaces. The shell records such a
 * copy as NOT off-site — a bucket on this host's own object store is this host.
 *
 * Exit 0 on success; 1 with `refused <name>: …` on stderr; 64 on misuse.
 */

import { lookup } from 'node:dns/promises';
import { realpathSync } from 'node:fs';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import {
  BackupCopyRefused,
  S3BackupObjectStore,
  normalizeStoreEndpoint,
  type Retention,
} from '@kf/artifacts';
import { readSecretFile, SecretRejected } from '@kf/operations';

const USAGE =
  'usage: offsite-object.js put <file> <s3://bucket/prefix> <object-name>\n' +
  '       offsite-object.js pull <s3://bucket/prefix> <object-name> <version-id> <out-file>\n';

export class OffsiteMisuse extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OffsiteMisuse';
  }
}

export interface Destination {
  readonly bucket: string;
  readonly prefix: string;
}

/** `s3://bucket/prefix` — the prefix may be empty. Nothing else is a destination. */
export function parseDestination(uri: string): Destination {
  const match = /^s3:\/\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])(\/.*)?$/.exec(uri);
  if (match === null) throw new OffsiteMisuse(`not an s3://bucket[/prefix] destination: ${uri}`);
  const prefix = (match[2] ?? '').replace(/^\/+|\/+$/g, '');
  if (prefix.split('/').some((part) => part === '.' || part === '..')) {
    throw new OffsiteMisuse(`destination prefix may not contain . or .. segments: ${uri}`);
  }
  return { bucket: match[1]!, prefix };
}

export function objectKey(destination: Destination, name: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new OffsiteMisuse(`object name has unexpected characters: ${name}`);
  }
  return destination.prefix === '' ? name : `${destination.prefix}/${name}`;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') throw new OffsiteMisuse(`${name} is not set`);
  return value;
}

/** A credential from the file a `*_FILE` variable names; never from the variable itself. */
function credential(env: NodeJS.ProcessEnv, name: string): string {
  if (env[name] !== undefined && env[name] !== '') {
    throw new OffsiteMisuse(`${name} was supplied inline; supply ${name}_FILE, an owner-only file`);
  }
  return readSecretFile(required(env, `${name}_FILE`), `${name}_FILE`);
}

export function retentionFromEnvironment(env: NodeJS.ProcessEnv): Retention | undefined {
  const days = env['KF_OFFSITE_S3_RETENTION_DAYS'] ?? '';
  if (days === '') return undefined;
  if (!/^[1-9][0-9]{0,4}$/.test(days)) {
    throw new OffsiteMisuse(`KF_OFFSITE_S3_RETENTION_DAYS must be a whole number of days: ${days}`);
  }
  const mode = env['KF_OFFSITE_S3_RETENTION_MODE'] || 'COMPLIANCE';
  if (mode !== 'COMPLIANCE' && mode !== 'GOVERNANCE') {
    throw new OffsiteMisuse(
      `KF_OFFSITE_S3_RETENTION_MODE must be COMPLIANCE or GOVERNANCE: ${mode}`,
    );
  }
  return { mode, days: Number(days) };
}

export function storeFromEnvironment(
  env: NodeJS.ProcessEnv,
  bucket: string,
): { store: S3BackupObjectStore; endpoint: string } {
  const endpoint = normalizeStoreEndpoint(required(env, 'KF_OFFSITE_S3_ENDPOINT'));
  return {
    endpoint,
    store: new S3BackupObjectStore({
      endpoint,
      region: required(env, 'KF_OFFSITE_S3_REGION'),
      accessKeyId: credential(env, 'KF_OFFSITE_S3_ACCESS_KEY_ID'),
      secretAccessKey: credential(env, 'KF_OFFSITE_S3_SECRET_ACCESS_KEY'),
      bucket,
      forcePathStyle: env['KF_OFFSITE_S3_FORCE_PATH_STYLE'] !== 'false',
    }),
  };
}

function isLoopback(address: string): boolean {
  return (
    /^127\./.test(address) ||
    address === '::1' ||
    address === '0.0.0.0' ||
    address === '::' ||
    /^::ffff:127\./i.test(address)
  );
}

/**
 * Whether the endpoint's host is this host, by what it resolves to now. An endpoint that cannot
 * be resolved is reported as this host: the copy is then recorded NOT off-site, which is the
 * direction a doubt should fall.
 */
export async function endpointIsThisHost(endpoint: string): Promise<boolean> {
  const host = new URL(endpoint).hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(host) !== 0) {
    addresses = [host];
  } else {
    try {
      addresses = (await lookup(host, { all: true })).map((entry) => entry.address);
    } catch {
      return true;
    }
  }
  const local = new Set(
    Object.values(networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .map((entry) => entry.address.toLowerCase()),
  );
  return addresses.some((address) => isLoopback(address) || local.has(address.toLowerCase()));
}

const field = (value: string | number | null | undefined): string =>
  value === null || value === undefined || value === '' ? '-' : String(value);

export async function run(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<string> {
  const [command, ...rest] = argv;
  if (command === 'put' && rest.length === 3) {
    const [file, uri, name] = rest as [string, string, string];
    const destination = parseDestination(uri);
    const retention = retentionFromEnvironment(env);
    const { store, endpoint } = storeFromEnvironment(env, destination.bucket);
    const thisHost = await endpointIsThisHost(endpoint);
    const copied = await store.put(file, objectKey(destination, name), retention);
    return [
      endpoint,
      String(thisHost),
      copied.bucket,
      copied.key,
      copied.versionId,
      copied.sha256,
      copied.sizeBytes,
      field(copied.retention?.mode),
      field(copied.retention?.retainUntil),
    ].join('\t');
  }
  if (command === 'pull' && rest.length === 4) {
    const [uri, name, versionId, out] = rest as [string, string, string, string];
    const destination = parseDestination(uri);
    const { store, endpoint } = storeFromEnvironment(env, destination.bucket);
    const pulled = await store.pull(objectKey(destination, name), versionId, out);
    return [endpoint, pulled.versionId, pulled.sha256, pulled.sizeBytes].join('\t');
  }
  throw new OffsiteMisuse(USAGE.trimEnd());
}

// Compared by real path: a release reached through a symbolic link (`/opt/kf`) would otherwise
// load this module, compare unequal, and exit 0 having done nothing at all.
if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  run(process.argv.slice(2), process.env).then(
    (line) => {
      process.stdout.write(`${line}\n`);
    },
    (error: unknown) => {
      if (error instanceof OffsiteMisuse) {
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 64;
        return;
      }
      if (error instanceof BackupCopyRefused) {
        process.stderr.write(`refused ${error.message}\n`);
      } else if (error instanceof SecretRejected) {
        // Names the variable and the path, never the value (secrets.ts).
        process.stderr.write(`refused credential_${error.reason}: ${error.message}\n`);
      } else {
        // Only the message: an SDK error object can carry request headers.
        process.stderr.write(
          `refused store_error: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
      process.exitCode = 1;
    },
  );
}
