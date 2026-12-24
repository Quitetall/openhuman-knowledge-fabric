/**
 * The operator-facing ingest seam.
 *
 * Planning is pure and happens before credentials, database pools, source files, or object
 * storage are touched. Once a plan is accepted, authority is checked through the owner
 * connection, bytes are staged (copy) or hashed (reference), and every record is dispatched
 * through the constrained application connection in one transaction.
 */

import { randomUUID } from 'node:crypto';
import { readFile, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { digest, digestBytes, type JsonValue } from '@kf/canonicalization';
import { ingestTitle } from './document-title.js';
import {
  createPool,
  issueAttestation,
  registerAttestationIssuer,
  setResolvedAccessContext,
  withTransaction,
  type Pool,
  type Tx,
} from '@kf/database';
import { StoreRegistry, verifyUpload, type ObjectStore } from '@kf/artifacts';
import { resolveCaller, TokenVerifier, type Caller, type IdentityConfig } from '@kf/authorization';
import {
  createDocumentActionAtoms,
  evidenceStorageKey,
  PandocDocumentParser,
  preparseDocument,
  withPreparsedDocuments,
  type DocumentParser,
  type PreparsedDocument,
} from '@kf/documents';
import {
  createFabricTransactionalDispatcher,
  createFabricTransactionalPreflight,
} from '@kf/orchestrator';
import { loadSecret, readSecretFile } from '@kf/operations';
import type {
  ActionRequest,
  ActionResult,
  TransactionalActionDispatcher,
  TransactionalActionPreflight,
} from '@kf/actions';
import { ActionRejected } from '@kf/actions';
import {
  deniedPathRule,
  formatContentRefusal,
  scanContent,
  type ContentRefusal,
} from './content-policy.js';
import { planIngest, type IngestMode, type IngestPlan } from './plan.js';
import { driveClientFromEnv, type DriveClient, type DriveFetched } from './drive.js';
import { readableArtifactWithBytes, type ExistingArtifact } from './existing.js';
import { FolderRefused, listFolders, MAX_FOLDER_FILES, readListedFile } from './folder.js';

export type IngestIdentity = 'dev' | 'oidc';

export interface IngestCliArgs {
  readonly mode?: string;
  readonly classification?: string;
  readonly identity?: IngestIdentity;
  readonly revisionLabel?: string;
  readonly artifactKind?: string;
  readonly referenceManifest?: string;
  readonly organizationId?: string;
  readonly actingRoleId?: string;
  readonly tokenFile?: string;
  readonly reason?: string;
  /** Google Drive sources (ADR 0022), repeatable. */
  readonly driveRefs?: readonly string[];
  /** Export MIME type for Google-native documents; defaults per type. */
  readonly exportMimeType?: string;
  readonly json: boolean;
  readonly paths: readonly string[];
  /**
   * `api` (the default when KF_API_ORIGIN is set): every file is a POST /ingest as the person
   * whose token this is — no database credential anywhere. `database`: the original path, on
   * the owner connection, which a host operator has and an engineer's laptop must not.
   */
  readonly via?: 'api' | 'database';
  /**
   * Set by folder mode, never by a flag: answer a file whose exact bytes are already a record the
   * person may read with that record (`skipIfPresent` on `POST /ingest`), adding nothing.
   */
  readonly skipIfPresent?: boolean;
}

export interface ReferenceManifestEntry {
  readonly path: string;
  readonly source_system: string;
  readonly authority: string;
  readonly locator_system: string;
  readonly external_id: string;
  readonly title?: string;
  readonly uri?: string;
}

export interface IngestItemResult {
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly actionId: string;
  readonly artifactId: string;
  readonly versionId: string;
  readonly replayed: boolean;
  /** These exact bytes were already a record the person may read; nothing was added. */
  readonly existing?: boolean;
  /** Whether the Fabric read text out of the file, when the API says. */
  readonly text?: string;
  /** For a Drive source: the id, the revision the bytes were read at, and the exporter. */
  readonly drive?: {
    readonly fileId: string;
    readonly revisionId: string;
    readonly exporter: string;
  };
}

export interface IngestResult {
  readonly mode: IngestMode;
  readonly classification: string;
  readonly organizationId: string;
  readonly items: readonly IngestItemResult[];
}

export class IngestCliError extends Error {
  readonly refusals?: readonly string[];
  /** The API's refusal code, when `POST /ingest` refused the file. */
  readonly code?: string;

  constructor(message: string, refusals?: readonly string[], code?: string) {
    super(message);
    this.name = 'IngestCliError';
    if (refusals !== undefined) this.refusals = refusals;
    if (code !== undefined) this.code = code;
  }
}

const OPTION_NAMES = new Set([
  'mode',
  'classification',
  'identity',
  'revision',
  'kind',
  'reference-manifest',
  'organization',
  'acting-role',
  'token-file',
  'reason',
  'drive',
  'export-mime',
  'via',
]);

function viaOf(value: string): 'api' | 'database' {
  if (value === 'api' || value === 'database') return value;
  throw new IngestCliError(`unknown --via ${value}; expected api or database`);
}

/** Parse only CLI shape. Policy validation remains in planIngest. */
export function parseIngestArgs(argv: readonly string[]): IngestCliArgs {
  const values: Record<string, string> = {};
  const paths: string[] = [];
  const driveRefs: string[] = [];
  let json = false;
  let positionalOnly = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (positionalOnly || !arg.startsWith('-')) {
      paths.push(arg);
      continue;
    }
    if (arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (arg === '--json') {
      if (json) throw new IngestCliError('duplicate option --json');
      json = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      throw new IngestCliError(usage());
    }
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (match === null) throw new IngestCliError(`unknown option ${arg}`);
    const name = match[1];
    if (name === undefined) throw new IngestCliError(`unknown option ${arg}`);
    if (!OPTION_NAMES.has(name)) {
      throw new IngestCliError(
        name === 'token' ? 'unknown option --token; use --token-file' : `unknown option --${name}`,
      );
    }
    const inline = match[2];
    const value = inline ?? argv[++index];
    if (value === undefined || value === '' || value.startsWith('--')) {
      throw new IngestCliError(`option --${name} needs a non-empty value`);
    }
    if (name === 'drive') {
      driveRefs.push(value);
      continue;
    }
    if (values[name] !== undefined) throw new IngestCliError(`duplicate option --${name}`);
    values[name] = value;
  }

  const identity = values['identity'];
  if (identity !== undefined && identity !== 'dev' && identity !== 'oidc') {
    throw new IngestCliError(`unknown --identity ${identity}; expected dev or oidc`);
  }
  return {
    ...(values['mode'] === undefined ? {} : { mode: values['mode'] }),
    ...(values['classification'] === undefined ? {} : { classification: values['classification'] }),
    ...(identity === undefined ? {} : { identity }),
    ...(values['revision'] === undefined ? {} : { revisionLabel: values['revision'] }),
    ...(values['kind'] === undefined ? {} : { artifactKind: values['kind'] }),
    ...(values['via'] === undefined ? {} : { via: viaOf(values['via']) }),
    ...(values['reference-manifest'] === undefined
      ? {}
      : { referenceManifest: values['reference-manifest'] }),
    ...(values['organization'] === undefined ? {} : { organizationId: values['organization'] }),
    ...(values['acting-role'] === undefined ? {} : { actingRoleId: values['acting-role'] }),
    ...(values['token-file'] === undefined ? {} : { tokenFile: values['token-file'] }),
    ...(values['reason'] === undefined ? {} : { reason: values['reason'] }),
    ...(driveRefs.length === 0 ? {} : { driveRefs }),
    ...(values['export-mime'] === undefined ? {} : { exportMimeType: values['export-mime'] }),
    json,
    paths,
  };
}

function exactKeys(
  value: object,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  const allowed = new Set([...required, ...optional]);
  const actual = Object.keys(value);
  if (actual.some((key) => !allowed.has(key)))
    throw new IngestCliError('reference manifest has unknown fields');
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw new IngestCliError(`reference manifest entry needs ${key}`);
    }
  }
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new IngestCliError(`reference manifest ${field} must be a non-empty string`);
  }
  return value;
}

/** Parse and bind exact external metadata to exact lexical CLI paths. */
export function parseReferenceManifest(
  text: string,
  paths: readonly string[],
  cwd = process.cwd(),
): ReadonlyMap<string, ReferenceManifestEntry> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text) as unknown;
  } catch (error: unknown) {
    throw new IngestCliError(
      `reference manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) {
    throw new IngestCliError('reference manifest must be an object with an entries array');
  }
  exactKeys(decoded, ['entries']);
  const entries = (decoded as { entries?: unknown }).entries;
  if (!Array.isArray(entries))
    throw new IngestCliError('reference manifest entries must be an array');
  const expected = new Set(paths.map((path) => resolve(cwd, path)));
  if (expected.size !== paths.length) {
    throw new IngestCliError('reference manifest entries must match CLI paths exactly');
  }
  const result = new Map<string, ReferenceManifestEntry>();
  for (const raw of entries) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new IngestCliError('reference manifest entries must be objects');
    }
    exactKeys(
      raw,
      ['path', 'source_system', 'authority', 'locator_system', 'external_id'],
      ['title', 'uri'],
    );
    const entry = raw as Record<string, unknown>;
    const parsed: ReferenceManifestEntry = {
      path: nonEmpty(entry['path'], 'path'),
      source_system: nonEmpty(entry['source_system'], 'source_system'),
      authority: nonEmpty(entry['authority'], 'authority'),
      locator_system: nonEmpty(entry['locator_system'], 'locator_system'),
      external_id: nonEmpty(entry['external_id'], 'external_id'),
      ...(entry['title'] === undefined ? {} : { title: nonEmpty(entry['title'], 'title') }),
      ...(entry['uri'] === undefined ? {} : { uri: nonEmpty(entry['uri'], 'uri') }),
    };
    const key = resolve(cwd, parsed.path);
    if (!expected.has(key) || result.has(key)) {
      throw new IngestCliError('reference manifest entries must match CLI paths exactly');
    }
    result.set(key, parsed);
  }
  if (result.size !== expected.size) {
    throw new IngestCliError('reference manifest entries must match CLI paths exactly');
  }
  return result;
}

interface ResolvedIdentity {
  readonly actorId: string;
  readonly actingRoleId: string;
  readonly organizationId: string;
}

interface IngestRuntimeDeps {
  readonly ownerPool?: Pool;
  readonly appPool?: Pool;
  readonly store?: ObjectStore;
  readonly parser?: DocumentParser;
  readonly executeInTransaction?: TransactionalActionDispatcher;
  readonly preflightInTransaction?: TransactionalActionPreflight;
  readonly readFile?: (path: string) => Promise<Buffer>;
  /** Drive client (ADR 0022); defaults to a service-account client from KF_DRIVE_SERVICE_ACCOUNT_FILE. */
  readonly drive?: DriveClient;
  readonly stat?: (path: string) => Promise<{ isFile(): boolean }>;
  /** Already resolved and cleared: folder mode verifies the person once for the whole run. */
  readonly identity?: ResolvedIdentity;
}

function requiredEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') throw new IngestCliError(`${name} is required`);
  return value;
}

function validateIdentityArgs(args: IngestCliArgs): void {
  if (args.identity === undefined) {
    throw new IngestCliError('no --identity given. State dev or oidc explicitly');
  }
  if (args.identity === 'oidc') {
    if (args.tokenFile === undefined)
      throw new IngestCliError('oidc identity requires --token-file');
    if (args.organizationId === undefined) {
      throw new IngestCliError('oidc identity requires --organization');
    }
    if (args.actingRoleId === undefined) {
      throw new IngestCliError('oidc identity requires --acting-role');
    }
  }
}

/**
 * The working store, resolved against its registered row before a client exists
 * (KF-SAS-RQ-095): a copy-mode ingest configured with a bucket the ledger does not call
 * `working` is refused with StoreAddressMismatch before a byte is written.
 */
async function configuredStore(env: NodeJS.ProcessEnv, pool: Pool): Promise<ObjectStore> {
  const secret = loadSecret('S3_SECRET_ACCESS_KEY', env, {
    allowInline: env['NODE_ENV'] === 'development' || env['NODE_ENV'] === 'test',
  });
  const working = {
    endpoint: requiredEnv(env, 'S3_ENDPOINT'),
    region: requiredEnv(env, 'S3_REGION'),
    accessKeyId: requiredEnv(env, 'S3_ACCESS_KEY_ID'),
    secretAccessKey: secret,
    bucket: requiredEnv(env, 'S3_BUCKET_ARTIFACTS'),
    forcePathStyle: env['S3_FORCE_PATH_STYLE'] !== 'false',
  };
  const registry = await withTransaction(pool, (tx) => StoreRegistry.fromDatabase(tx, { working }));
  const store = registry.get('working');
  if (store === undefined) throw new IngestCliError('the working store did not resolve');
  return store;
}

/** Adapter required by document atoms; reference actions must never call it. */
function referenceOnlyStore(): ObjectStore {
  const refused = async (): Promise<never> => {
    throw new Error('object store access is forbidden for reference-mode ingest');
  };
  return {
    presignPut: refused,
    head: refused,
    read: refused,
    putIfAbsent: refused,
    put: refused,
  };
}

async function resolveIdentity(
  args: IngestCliArgs,
  classification: string,
  env: NodeJS.ProcessEnv,
  ownerPool: Pool,
): Promise<ResolvedIdentity> {
  validateIdentityArgs(args);
  if (args.identity === 'dev') {
    if (env['NODE_ENV'] !== 'development' || env['KF_ALLOW_FIXED_IDENTITY'] !== '1') {
      throw new IngestCliError(
        'dev identity requires NODE_ENV=development and KF_ALLOW_FIXED_IDENTITY=1',
      );
    }
    return {
      actorId: requiredEnv(env, 'KF_DEV_ACTOR'),
      actingRoleId: requiredEnv(env, 'KF_DEV_ACTING_ROLE'),
      organizationId: requiredEnv(env, 'KF_DEV_ORGANIZATION'),
    };
  }

  const tokenFile = args.tokenFile;
  if (tokenFile === undefined) throw new IngestCliError('oidc identity requires --token-file');
  const organizationId = args.organizationId;
  if (organizationId === undefined)
    throw new IngestCliError('oidc identity requires --organization');
  const actingRoleId = args.actingRoleId;
  if (actingRoleId === undefined) throw new IngestCliError('oidc identity requires --acting-role');
  const config: IdentityConfig = {
    issuer: requiredEnv(env, 'OIDC_ISSUER'),
    audience: requiredEnv(env, 'OIDC_AUDIENCE'),
    jwksUri: requiredEnv(env, 'OIDC_JWKS_URI'),
  };
  const token = readSecretFile(tokenFile, 'OIDC token file');
  // The same verification kf-attestor runs, in-process on the owner connection.
  const caller: Caller = await resolveCaller(ownerPool, new TokenVerifier(config), {
    token,
    actingRoleId,
    organizationId,
    maxClassification: classification,
  });
  return {
    actorId: caller.actorId,
    actingRoleId: caller.actingRoleId,
    organizationId: caller.organizationId,
  };
}

async function assertClearance(
  owner: Pool,
  identity: ResolvedIdentity,
  classification: string,
): Promise<void> {
  await withTransaction(owner, async (tx) => {
    const decision = await setResolvedAccessContext(tx, {
      subjectId: identity.actorId,
      assignmentId: identity.actingRoleId,
      organizationId: identity.organizationId,
      requestedClassification: classification,
      // The OWNER connection: an administrator binds without an attestation.
      attestation: undefined,
    });
    if (decision !== classification) {
      throw new IngestCliError(
        `classification resolver returned ${decision}, not requested ${classification}`,
      );
    }
  });
}

function actionPayload(
  mode: IngestMode,
  item: { readonly path: string; readonly artifactKind: string; readonly mediaType: string },
  bytes: Buffer,
  revisionLabel: string | undefined,
  reference: ReferenceManifestEntry | undefined,
  storeKey: string | undefined,
  organizationId: string,
  classification: string,
  drive?: DriveFetched,
): Readonly<Record<string, JsonValue>> {
  if (mode === 'reference') {
    if (reference === undefined) throw new IngestCliError(`no manifest entry for ${item.path}`);
    return {
      classification,
      title: reference.title ?? ingestTitle(item.path, bytes, item.mediaType),
      // The path the file was read from: provenance, kept beside the readable title.
      source_path: item.path,
      artifact_kind: item.artifactKind,
      source_system: reference.source_system,
      revision_label: revisionLabel!,
      authority: reference.authority,
      sha256: digestBytes(bytes),
      size_bytes: bytes.length,
      media_type: item.mediaType,
      locator_system: reference.locator_system,
      external_id: reference.external_id,
      ...(reference.uri === undefined ? {} : { uri: reference.uri }),
    };
  }
  if (storeKey === undefined) throw new IngestCliError(`no storage key for ${item.path}`);
  return {
    // The record's classification: what the artifact IS, not only what the caller may see.
    classification,
    // The document's own title, else its file name as words; the path stays as provenance.
    title: drive === undefined ? ingestTitle(item.path, bytes, item.mediaType) : drive.name,
    ...(drive === undefined ? { source_path: item.path } : {}),
    artifact_kind: item.artifactKind,
    sha256: digestBytes(bytes),
    size_bytes: bytes.length,
    media_type: item.mediaType,
    storage_uri: storeKey,
    ...(revisionLabel === undefined ? {} : { revision_label: revisionLabel }),
    ...(drive === undefined
      ? {}
      : {
          // ADR 0022: Drive holds the source; we hold a copy read at exactly this revision,
          // produced by exactly this exporter. Both are recorded on the act.
          source_locator: {
            system: 'google-drive',
            external_id: `${drive.fileId}@${drive.revisionId}`,
            authority: 'authoritative',
            ...(drive.webViewLink === undefined ? {} : { uri: drive.webViewLink }),
          },
          exporter: drive.exporter,
          source_media_type: drive.sourceMimeType,
          source_modified_at: drive.modifiedTime,
        }),
    // Kept in payload so idempotency digest remains bound to organization even if a caller
    // accidentally reuses a path and digest across tenants.
    organization_id: organizationId,
  };
}

async function versionForAction(tx: Tx, artifactId: string, actionId: string): Promise<string> {
  return (
    await tx.one<{ id: string }>(
      `select id from content.artifact_version
        where artifact_id = $1 and created_by_action = $2
        order by version_no desc limit 1`,
      [artifactId, actionId],
    )
  ).id;
}

/** Refuse the whole batch on every content finding at once, naming files and rules only. */
function refuseContent(findings: ReadonlyArray<ContentRefusal | undefined>): void {
  const refusals = findings
    .filter((finding): finding is ContentRefusal => finding !== undefined)
    .map(formatContentRefusal);
  if (refusals.length > 0) throw new IngestCliError(refusals.join('\n'), refusals);
}

/** Thrown to roll back a rehearsal transaction; never escapes `runIngest`. */
const ROLLBACK = Symbol('rollback');

/** Execute one complete ingest batch. Dependencies are injectable for seam tests. */
/**
 * Over the API, as the person whose token this is. The same plan, the same refusals, the same
 * record: `POST /ingest` stores the bytes and dispatches `attach_evidence` exactly as the
 * database path does, without this process holding any credential but the person's own.
 */
export async function runIngestViaApi(
  args: IngestCliArgs,
  env: NodeJS.ProcessEnv,
  cwd: string,
  fetchImpl: typeof fetch = fetch,
  /** Folder mode hands in the bytes it read as listed, so no path is opened a second time. */
  readSource: (path: string) => Promise<Buffer> = (path) => readFile(path),
): Promise<IngestResult> {
  const planned: IngestPlan = planIngest({
    paths: args.paths,
    ...(args.mode === undefined ? {} : { mode: args.mode }),
    ...(args.classification === undefined ? {} : { classification: args.classification }),
    ...(args.artifactKind === undefined ? {} : { artifactKind: args.artifactKind }),
    ...(args.revisionLabel === undefined ? {} : { revisionLabel: args.revisionLabel }),
  });
  if (!planned.ok) throw new IngestCliError(planned.refusals.join('\n'), planned.refusals);
  if (planned.mode !== 'copy') {
    throw new IngestCliError(
      '--via=api ingests copies only; reference mode stays on the database path',
    );
  }
  const { origin, tokenFile, organizationId, actingRoleId } = apiCaller(args, env);
  const token = readSecretFile(tokenFile, 'OIDC token file');
  const base = origin.replace(/\/+$/, '');
  // Every file is read and scanned before the first request, so a refusal refuses the batch
  // rather than arriving after half of it was uploaded. The server scans again; this is only
  // so the answer comes before anything leaves the machine.
  const read = await Promise.all(
    planned.items.map(async (item) => ({
      item,
      bytes: await readSource(resolve(cwd, item.path)),
    })),
  );
  refuseContent(read.map(({ item, bytes }) => scanContent(item.path, bytes)));
  const items: IngestItemResult[] = [];
  for (const { item, bytes } of read) {
    const response = await fetchImpl(`${base}/ingest`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'x-kf-organization': organizationId,
        'x-kf-acting-role': actingRoleId,
        'x-kf-classification': planned.classification,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        title: ingestTitle(item.path, bytes, item.mediaType),
        sourcePath: item.path,
        artifactKind: item.artifactKind,
        classification: planned.classification,
        mediaType: item.mediaType,
        contentBase64: bytes.toString('base64'),
        ...(args.revisionLabel === undefined ? {} : { revisionLabel: args.revisionLabel }),
        ...(args.reason === undefined ? {} : { reason: args.reason }),
        ...(args.skipIfPresent === true ? { skipIfPresent: true } : {}),
      }),
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.status !== 200 && response.status !== 201) {
      const code = typeof body['error'] === 'string' ? body['error'] : undefined;
      throw new IngestCliError(
        `${item.path}: ingest refused: ${String(response.status)} ${JSON.stringify(body)}`,
        typeof body['message'] === 'string'
          ? [body['message']]
          : [`the API answered ${String(response.status)}`],
        code,
      );
    }
    items.push({
      path: item.path,
      sha256: String(body['sha256']),
      sizeBytes: Number(body['sizeBytes']),
      actionId: body['existing'] === true ? '' : String(body['actionId']),
      artifactId: String(body['artifactId']),
      versionId: '',
      replayed: body['replayed'] === true,
      ...(body['existing'] === true ? { existing: true } : {}),
      ...(typeof body['text'] === 'string' ? { text: body['text'] } : {}),
    });
  }
  return {
    mode: 'copy',
    classification: planned.classification,
    organizationId,
    items,
  };
}

/** Who `--via=api` calls as, and where; refused before any file is read when incomplete. */
function apiCaller(
  args: IngestCliArgs,
  env: NodeJS.ProcessEnv,
): { origin: string; tokenFile: string; organizationId: string; actingRoleId: string } {
  if (args.driveRefs !== undefined && args.driveRefs.length > 0) {
    throw new IngestCliError('--via=api does not read Drive; export first, or use --via=database');
  }
  if (args.identity !== 'oidc' || args.tokenFile === undefined) {
    throw new IngestCliError(
      '--via=api needs --identity=oidc and --token-file: the API is called as that person',
    );
  }
  if (args.organizationId === undefined || args.actingRoleId === undefined) {
    throw new IngestCliError('--via=api needs --organization and --acting-role');
  }
  const origin = env['KF_API_ORIGIN'];
  if (origin === undefined || origin.trim() === '')
    throw new IngestCliError('KF_API_ORIGIN is required for --via=api');
  return {
    origin,
    tokenFile: args.tokenFile,
    organizationId: args.organizationId,
    actingRoleId: args.actingRoleId,
  };
}

export async function runIngest(
  args: IngestCliArgs,
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  deps: IngestRuntimeDeps = {},
): Promise<IngestResult> {
  const via =
    args.via ??
    (env['KF_API_ORIGIN'] !== undefined && env['KF_API_ORIGIN'] !== '' ? 'api' : 'database');
  if (via === 'api') return runIngestViaApi(args, env, cwd);
  const planned: IngestPlan = planIngest({
    paths: args.paths,
    ...(args.mode === undefined ? {} : { mode: args.mode }),
    ...(args.classification === undefined ? {} : { classification: args.classification }),
    ...(args.artifactKind === undefined ? {} : { artifactKind: args.artifactKind }),
    ...(args.revisionLabel === undefined ? {} : { revisionLabel: args.revisionLabel }),
    ...(args.driveRefs === undefined ? {} : { driveRefs: args.driveRefs }),
  });
  if (!planned.ok) throw new IngestCliError(planned.refusals.join('\n'), planned.refusals);
  const classification = planned.classification;

  if (planned.mode === 'reference' && args.referenceManifest === undefined) {
    throw new IngestCliError('reference mode requires --reference-manifest');
  }
  if (planned.mode === 'copy' && args.referenceManifest !== undefined) {
    throw new IngestCliError('--reference-manifest is only valid in reference mode');
  }
  validateIdentityArgs(args);

  const read = deps.readFile ?? (async (path: string) => readFile(path));
  const stat = deps.stat ?? (async (path: string) => lstat(path));
  const manifest =
    planned.mode === 'reference'
      ? parseReferenceManifest(
          (await read(resolve(cwd, args.referenceManifest!))).toString('utf8'),
          args.paths,
          cwd,
        )
      : undefined;

  const owner =
    deps.ownerPool ??
    createPool({
      connectionString: loadSecret('DATABASE_OWNER_URL', env, {
        allowInline: env['NODE_ENV'] === 'development' || env['NODE_ENV'] === 'test',
      }),
      maxConnections: 2,
    });
  let app: Pool | undefined = deps.appPool;
  const ownsOwner = deps.ownerPool === undefined;
  let ownsApp = false;
  try {
    if (app === undefined) {
      app = createPool({
        connectionString: loadSecret('DATABASE_URL', env, {
          allowInline: env['NODE_ENV'] === 'development' || env['NODE_ENV'] === 'test',
        }),
        maxConnections: 4,
      });
      ownsApp = true;
    }
    const identity = deps.identity ?? (await resolveIdentity(args, classification, env, owner));
    // The application connection binds a person only on an attestation (20260924001000). This
    // mode already holds the OWNER connection, whose operator could write the records directly,
    // so attestations come from it — per bind, because staging bytes can outlast the one-minute
    // life of a single attestation. Only on a pool this run created: a caller that hands in its
    // own application pool (the tests) decides how that pool attests.
    if (ownsApp) {
      const attestingOwner = owner;
      registerAttestationIssuer(app, (principal) =>
        withTransaction(attestingOwner, (tx) => issueAttestation(tx, principal)),
      );
    }
    await assertClearance(owner, identity, classification);

    const staged: Array<{
      readonly item: (typeof planned.items)[number];
      readonly bytes: Buffer;
      readonly sha256: string;
      readonly storeKey?: string;
      readonly reference?: ReferenceManifestEntry;
      readonly drive?: DriveFetched;
    }> = [];
    const drive =
      deps.drive ??
      (planned.items.some((i) => i.drive !== undefined) ? driveClientFromEnv(env) : undefined);
    for (const item of planned.items) {
      if (item.drive !== undefined) {
        if (drive === undefined) {
          throw new IngestCliError(
            'a Drive source needs KF_DRIVE_SERVICE_ACCOUNT_FILE (a permission-checked service-account key)',
          );
        }
        const fetched = await drive.fetch(item.drive.fileId, {
          ...(item.drive.revisionId === undefined ? {} : { revisionId: item.drive.revisionId }),
          ...(args.exportMimeType === undefined ? {} : { exportMimeType: args.exportMimeType }),
        });
        if (fetched.bytes.length === 0) {
          throw new IngestCliError(`Drive source is empty: ${item.path}`);
        }
        const sha256 = digestBytes(fetched.bytes);
        staged.push({
          item: { ...item, mediaType: fetched.mediaType },
          bytes: fetched.bytes,
          sha256,
          storeKey: evidenceStorageKey('ingest', identity.organizationId, sha256),
          drive: fetched,
        });
        continue;
      }
      const absolutePath = resolve(cwd, item.path);
      if (!(await stat(absolutePath)).isFile()) {
        throw new IngestCliError(`ingest path is not a regular file: ${item.path}`);
      }
      const bytes = await read(absolutePath);
      if (bytes.length === 0) throw new IngestCliError(`ingest path is empty: ${item.path}`);
      const sha256 = digestBytes(bytes);
      const storeKey =
        planned.mode === 'copy'
          ? evidenceStorageKey('ingest', identity.organizationId, sha256)
          : undefined;
      const reference = manifest?.get(absolutePath);
      if (planned.mode === 'reference' && reference === undefined) {
        throw new IngestCliError(`no manifest entry for ${item.path}`);
      }
      staged.push({
        item,
        bytes,
        sha256,
        ...(storeKey === undefined ? {} : { storeKey }),
        ...(reference === undefined ? {} : { reference }),
      });
    }

    // Copy mode holds the bytes, so the bytes are scanned; a Drive file is also held to the
    // path rules by its Drive name, which the planner could not see.
    if (planned.mode === 'copy') {
      refuseContent(
        staged.flatMap((source) => [
          source.drive === undefined ? undefined : deniedPathRule(source.drive.name),
          scanContent(source.item.path, source.bytes),
        ]),
      );
    }
    if (app === undefined) throw new IngestCliError('application database pool was not created');
    const store =
      deps.store ??
      (planned.mode === 'copy' ? await configuredStore(env, app) : referenceOnlyStore());
    const parser = deps.parser ?? new PandocDocumentParser();
    const atoms = createDocumentActionAtoms({ store, parser });
    const execute = deps.executeInTransaction ?? createFabricTransactionalDispatcher(atoms);
    const preflight = deps.preflightInTransaction ?? createFabricTransactionalPreflight(atoms);
    const acts = staged.map((source) => {
      const payload = actionPayload(
        planned.mode,
        source.item,
        source.bytes,
        source.drive === undefined ? args.revisionLabel : source.drive.revisionId,
        source.reference,
        source.storeKey,
        identity.organizationId,
        classification,
        source.drive,
      );
      const request: ActionRequest = {
        actionType: planned.mode === 'copy' ? 'attach_evidence' : 'register_external_artifact',
        actorId: identity.actorId,
        actingRoleId: identity.actingRoleId,
        targetIds: [],
        payload,
        ...(args.reason === undefined ? {} : { reason: args.reason }),
        idempotencyKey: `kf-ingest-v1-${digest({
          mode: planned.mode,
          organization_id: identity.organizationId,
          path: resolve(cwd, source.item.path),
          sha256: source.sha256,
          payload,
        })}`,
        organizationId: identity.organizationId,
        maxClassification: classification,
      };
      return { source, request };
    });
    // Rehearse every act BEFORE any byte is stored. The store is outside the transaction and
    // immutable, so a batch refused at its third act used to leave the first two files' bytes
    // behind with nothing referencing them. Passing is not authority: each act below repeats
    // every check under the final transaction. Rolled back — it writes nothing.
    await withTransaction(app, async (tx) => {
      for (const { request } of acts) {
        await preflight(tx, request, [
          {
            id: randomUUID(),
            object_type: 'artifact',
            lifecycle_state: 'draft',
            row_version: '0',
            organization_id: identity.organizationId,
            created_by: identity.actorId,
          },
        ]);
      }
      throw ROLLBACK;
    }).catch((error: unknown) => {
      if (error !== ROLLBACK) throw error;
    });
    // Every copy is parsed now, with no transaction open, one pandoc at a time: a source the
    // parser refuses refuses the batch before a byte is stored, and each act below only checks
    // that its parse is bound to the exact bytes it verified. Reference mode holds no bytes.
    const preparsed: PreparsedDocument[] = [];
    if (planned.mode === 'copy') {
      for (const { source } of acts) {
        preparsed.push(await preparseDocument(parser, source.bytes, source.item.mediaType));
      }
    }
    const pool = app;
    const items = await withPreparsedDocuments(preparsed, () =>
      withTransaction(pool, async (tx) => {
        const results: IngestItemResult[] = [];
        for (const { source, request } of acts) {
          if (planned.mode === 'copy') {
            const uploaded = await store.putIfAbsent(
              source.storeKey!,
              source.bytes,
              source.item.mediaType,
            );
            await verifyUpload(store, {
              key: source.storeKey!,
              claimedSha256: source.sha256,
              claimedSizeBytes: source.bytes.length,
            });
            if (uploaded.versionId === undefined) {
              throw new IngestCliError(
                `object store returned no immutable version for ${source.item.path}`,
              );
            }
          }
          const action: ActionResult = await execute(tx, request);
          const artifactId = action.objectIds[0];
          if (artifactId === undefined)
            throw new IngestCliError(`action returned no artifact for ${source.item.path}`);
          results.push({
            path: source.item.path,
            sha256: source.sha256,
            sizeBytes: source.bytes.length,
            actionId: action.actionId,
            artifactId,
            versionId: await versionForAction(tx, artifactId, action.actionId),
            replayed: action.replayed,
            ...(source.drive === undefined
              ? {}
              : {
                  drive: {
                    fileId: source.drive.fileId,
                    revisionId: source.drive.revisionId,
                    exporter: source.drive.exporter,
                  },
                }),
          });
        }
        return results;
      }),
    );
    return {
      mode: planned.mode,
      classification,
      organizationId: identity.organizationId,
      items,
    };
  } finally {
    if (ownsApp) await app?.end();
    if (ownsOwner) await owner.end();
  }
}

/** One file of a folder import, as it came out. */
export interface FolderItemOutcome {
  /** Relative to the folder's parent: what the record keeps as the file's source path. */
  readonly path: string;
  readonly outcome: 'added' | 'already_present' | 'refused';
  readonly artifactId?: string;
  /** Added before by this person under this name: the first act, replayed. */
  readonly replayed?: boolean;
  readonly sha256?: string;
  readonly sizeBytes?: number;
  /** Whether the Fabric read text out of the file, when it says. */
  readonly text?: string;
  /** Why it was refused, as the check that refused it put it. */
  readonly reason?: string;
  /** The API's or the act's refusal code, when there is one. */
  readonly code?: string;
}

export interface FolderIngestResult {
  readonly mode: 'copy';
  readonly folders: readonly string[];
  readonly classification: string;
  readonly organizationId: string;
  /** Hidden and system entries, symbolic links and special files: never read. */
  readonly leftOut: number;
  readonly added: number;
  readonly alreadyPresent: number;
  readonly refused: number;
  readonly items: readonly FolderItemOutcome[];
}

export interface FolderIngestDeps extends IngestRuntimeDeps {
  readonly fetch?: typeof fetch;
  /** The "already here?" lookup on the database path; defaults to existing.ts, as the person. */
  readonly findExisting?: (sha256: string) => Promise<ExistingArtifact | undefined>;
  /** Told as the run goes, so a long import shows its progress. */
  readonly onListed?: (files: number, leftOut: number) => void;
  readonly onItem?: (item: FolderItemOutcome) => void;
}

/**
 * Whether the paths name folders: true when every one is a folder, false when none is, and
 * refused when they are mixed — a folder is imported file by file, a list of files is admitted
 * all or nothing, and one run cannot be both.
 */
export async function namesFolders(paths: readonly string[], cwd: string): Promise<boolean> {
  const kinds = await Promise.all(
    paths.map(async (path) => {
      const status = await lstat(resolve(cwd, path)).catch(() => undefined);
      return { path, folder: status?.isDirectory() === true };
    }),
  );
  const folder = kinds.find((kind) => kind.folder);
  if (folder === undefined) return false;
  const file = kinds.find((kind) => !kind.folder);
  if (file !== undefined) {
    throw new IngestCliError(
      `name folders or files, not both: ${folder.path} is a folder and ${file.path} is not. ` +
        'A folder is imported file by file; a list of files is admitted all or nothing. Run ' +
        'them as two imports.',
    );
  }
  return true;
}

/** A refusal as the person running the import reads it, from whatever refused the file. */
function refusalOf(error: unknown): { reason: string; code?: string } {
  if (error instanceof IngestCliError) {
    const reason = error.refusals === undefined ? error.message : error.refusals.join('; ');
    return error.code === undefined ? { reason } : { reason, code: error.code };
  }
  if (error instanceof ActionRejected) return { reason: error.message, code: error.failure };
  if (error instanceof FolderRefused) return { reason: error.message };
  return { reason: error instanceof Error ? error.message : String(error) };
}

function folderOutcome(item: IngestItemResult | undefined, path: string): FolderItemOutcome {
  if (item === undefined) return { path, outcome: 'refused', reason: 'no record was returned' };
  return {
    path,
    outcome: item.existing === true ? 'already_present' : 'added',
    artifactId: item.artifactId,
    sha256: item.sha256,
    sizeBytes: item.sizeBytes,
    ...(item.existing === true ? {} : { replayed: item.replayed }),
    ...(item.text === undefined ? {} : { text: item.text }),
  };
}

/**
 * `kf ingest <folder>...`: every regular file under the folders (folder.ts says which), each
 * admitted by its own act, through the same single-file path an explicit file takes — the same
 * planner rules, content scan, rehearsal, parse and act — and each accepted or refused on its own.
 * A file whose exact bytes are already a record the person may read is answered "already present"
 * and adds nothing, so a run that failed half-way is finished by running it again.
 *
 * Copy mode only. Reference mode records named external documents against a manifest, one entry
 * per file, which a walk cannot write; a Drive source is not in a folder. Both are refused before
 * the folder is read.
 */
export async function runIngestFolders(
  args: IngestCliArgs,
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  deps: FolderIngestDeps = {},
): Promise<FolderIngestResult> {
  if (args.driveRefs !== undefined && args.driveRefs.length > 0) {
    throw new IngestCliError(
      'a folder import reads the folder only; run --drive sources as an ingest of their own',
    );
  }
  if (args.mode === undefined) {
    throw new IngestCliError(
      'no --mode given. A folder is imported with --mode=copy: each file in it is copied and ' +
        'recorded by an act of its own.',
    );
  }
  if (args.mode === 'reference' || args.referenceManifest !== undefined) {
    throw new IngestCliError(
      'a folder is imported with --mode=copy only. Reference mode records named external ' +
        'documents, each against its manifest entry: name those files instead of their folder.',
    );
  }
  if (args.mode !== 'copy') {
    throw new IngestCliError(`unknown --mode ${args.mode}; a folder is imported with --mode=copy`);
  }
  const classification = args.classification;
  if (classification === undefined) {
    throw new IngestCliError(
      'no --classification given. Every object needs a ceiling, and guessing one either ' +
        'over-discloses this import or hides it from the person who needed it.',
    );
  }
  const via =
    args.via ??
    (env['KF_API_ORIGIN'] !== undefined && env['KF_API_ORIGIN'] !== '' ? 'api' : 'database');
  if (via === 'api') apiCaller(args, env);
  else validateIdentityArgs(args);

  let listing: Awaited<ReturnType<typeof listFolders>>;
  try {
    listing = await listFolders(args.paths, cwd);
  } catch (error: unknown) {
    if (error instanceof FolderRefused) throw new IngestCliError(error.message);
    throw error;
  }
  deps.onListed?.(listing.files.length, listing.leftOut);
  const items: FolderItemOutcome[] = [];
  const settle = (item: FolderItemOutcome) => {
    items.push(item);
    deps.onItem?.(item);
  };
  const perFile: IngestCliArgs = { ...args, skipIfPresent: true };

  let organizationId: string;
  if (via === 'api') {
    organizationId = args.organizationId ?? '';
    for (const file of listing.files) {
      try {
        // Read once, as listed; the ingest below is handed these bytes and opens nothing.
        const bytes = await readListedFile(file);
        const result = await runIngestViaApi(
          { ...perFile, paths: [file.path] },
          env,
          file.base,
          deps.fetch ?? fetch,
          async () => bytes,
        );
        settle(folderOutcome(result.items[0], file.sourcePath));
      } catch (error: unknown) {
        settle({ path: file.sourcePath, outcome: 'refused', ...refusalOf(error) });
      }
    }
  } else {
    // The pools, the person and the store are settled once for the run; each file then takes
    // runIngest's own path with them.
    const owner =
      deps.ownerPool ??
      createPool({
        connectionString: loadSecret('DATABASE_OWNER_URL', env, {
          allowInline: env['NODE_ENV'] === 'development' || env['NODE_ENV'] === 'test',
        }),
        maxConnections: 2,
      });
    const app =
      deps.appPool ??
      createPool({
        connectionString: loadSecret('DATABASE_URL', env, {
          allowInline: env['NODE_ENV'] === 'development' || env['NODE_ENV'] === 'test',
        }),
        maxConnections: 4,
      });
    try {
      // As runIngest does for a pool it creates: the owner connection attests each bind.
      if (deps.appPool === undefined) {
        registerAttestationIssuer(app, (principal) =>
          withTransaction(owner, (tx) => issueAttestation(tx, principal)),
        );
      }
      const identity = deps.identity ?? (await resolveIdentity(args, classification, env, owner));
      await assertClearance(owner, identity, classification);
      organizationId = identity.organizationId;
      const store = deps.store ?? (await configuredStore(env, app));
      const findExisting =
        deps.findExisting ??
        ((sha256: string) =>
          withTransaction(app, (tx) =>
            readableArtifactWithBytes(
              tx,
              { ...identity, maxClassification: classification },
              sha256,
            ),
          ));
      for (const file of listing.files) {
        try {
          // Read once, as listed; runIngest is handed these bytes and opens nothing.
          const bytes = await readListedFile(file);
          const sha256 = digestBytes(bytes);
          const existing = bytes.length === 0 ? undefined : await findExisting(sha256);
          if (existing !== undefined) {
            settle({
              path: file.sourcePath,
              outcome: 'already_present',
              artifactId: existing.artifactId,
              sha256,
              sizeBytes: bytes.length,
            });
            continue;
          }
          const result = await runIngest(
            { ...perFile, paths: [file.path], via: 'database' },
            env,
            file.base,
            {
              ...deps,
              ownerPool: owner,
              appPool: app,
              identity,
              store,
              stat: async () => ({ isFile: () => true }),
              readFile: async () => bytes,
            },
          );
          settle(folderOutcome(result.items[0], file.sourcePath));
        } catch (error: unknown) {
          settle({ path: file.sourcePath, outcome: 'refused', ...refusalOf(error) });
        }
      }
    } finally {
      if (deps.appPool === undefined) await app.end();
      if (deps.ownerPool === undefined) await owner.end();
    }
  }
  const count = (outcome: FolderItemOutcome['outcome']) =>
    items.filter((item) => item.outcome === outcome).length;
  return {
    mode: 'copy',
    folders: args.paths,
    classification,
    organizationId,
    leftOut: listing.leftOut,
    added: count('added'),
    alreadyPresent: count('already_present'),
    refused: count('refused'),
    items,
  };
}

const OUTCOME_WORD: Readonly<Record<FolderItemOutcome['outcome'], string>> = {
  added: 'added',
  already_present: 'already present',
  refused: 'refused',
};

/** One line per file, as it settles: what happened, the path, and the record or the reason. */
export function formatFolderItem(item: FolderItemOutcome): string {
  const notes = [
    ...(item.replayed === true ? ['added before by you; the first act replayed'] : []),
    ...(item.text === 'unreadable'
      ? ['kept, but its text could not be read, so it is found by its name only']
      : []),
  ];
  const detail =
    item.outcome === 'refused'
      ? (item.reason ?? 'refused')
      : `${item.artifactId ?? ''}${notes.length === 0 ? '' : ` (${notes.join('; ')})`}`;
  return `${OUTCOME_WORD[item.outcome]}\t${item.path}\t${detail}\n`;
}

export function formatFolderSummary(result: FolderIngestResult): string {
  return (
    `${String(result.added)} added, ${String(result.alreadyPresent)} already present, ` +
    `${String(result.refused)} refused` +
    (result.leftOut === 0
      ? ''
      : `; ${String(result.leftOut)} hidden or system item(s) or link(s) left out`) +
    '\n'
  );
}

export function formatIngestResult(result: IngestResult, json: boolean): string {
  if (json) return `${JSON.stringify(result)}\n`;
  const lines = [`ingested ${String(result.items.length)} item(s) in ${result.mode} mode`];
  for (const item of result.items) {
    lines.push(`${item.path}\t${item.artifactId}\t${item.versionId}\t${item.sha256}`);
  }
  return `${lines.join('\n')}\n`;
}

export async function runIngestCommand(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  output: NodeJS.WritableStream = process.stdout,
  errorOutput: NodeJS.WritableStream = process.stderr,
  cwd = process.cwd(),
  folderDeps: FolderIngestDeps = {},
): Promise<number> {
  try {
    const args = parseIngestArgs(argv);
    if (await namesFolders(args.paths, cwd)) {
      // A folder: each file is its own act, so the run goes on past a refused file and the exit
      // status says whether any was refused.
      const result = await runIngestFolders(args, env, cwd, {
        ...folderDeps,
        ...(args.json
          ? {}
          : {
              onListed: (files: number, leftOut: number) =>
                output.write(
                  `importing ${String(files)} file(s)` +
                    (leftOut === 0 ? '' : `, leaving out ${String(leftOut)} hidden or system`) +
                    '\n',
                ),
              onItem: (item: FolderItemOutcome) => output.write(formatFolderItem(item)),
            }),
      });
      output.write(args.json ? `${JSON.stringify(result)}\n` : formatFolderSummary(result));
      return result.refused === 0 ? 0 : 1;
    }
    const result = await runIngest(args, env, cwd);
    output.write(formatIngestResult(result, args.json));
    return 0;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    if (detail === usage()) {
      output.write(`${detail}\n`);
      return 0;
    }
    errorOutput.write(`${detail}\n`);
    return 1;
  }
}

export function usage(): string {
  return (
    'kf ingest --mode=copy|reference --classification=<id> --identity=dev|oidc ' +
    '[--revision=<label>] [--kind=<artifact-kind>] [--reference-manifest=<file>] ' +
    '[--organization=<uuid> --acting-role=<uuid> --token-file=<file>] [--reason=<text>] ' +
    '[--via=api|database] ' +
    '[--json] <files... | folders...>\n' +
    '  files: one batch, admitted all or nothing, at most 250.\n' +
    `  folders: --mode=copy only. Every regular file under them (at most ${String(MAX_FOLDER_FILES)}; ` +
    'links not followed; hidden and system files left out) is its own act: added, already ' +
    'present (the same bytes are a record you can read), or refused with its reason. ' +
    'Exit 0 when none was refused, 1 otherwise; running it again adds only what is missing.'
  );
}
