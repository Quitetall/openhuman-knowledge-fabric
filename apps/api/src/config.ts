/**
 * Process configuration, resolved once at startup.
 *
 * Configuration is read here and nowhere else, so that a missing or malformed setting fails
 * at boot with a precise message rather than at the first request that happens to need it.
 */

import { isAbsolute, resolve } from 'node:path';
import { parseDestinationPublicKey, parsePushServers } from '@kf/authorization';
import { loadSecret } from '@kf/operations';
import type { S3Config } from '@kf/artifacts';

export interface ApiConfig {
  readonly host: string;
  readonly port: number;
  readonly logLevel: string;
  readonly databaseUrl: string | undefined;
  readonly environment: 'development' | 'test' | 'staging' | 'production';
  /**
   * What kind of records this process may serve.
   *
   * `development` is a visibly non-authoritative, fixed-identity workspace. `dogfood` may
   * be shared and therefore requires verified bearer identity even when Node itself runs in
   * development mode.
   */
  readonly deploymentProfile: 'development' | 'dogfood';
  /**
   * Whether a proxy in front of this process terminates TLS.
   *
   * Stated rather than assumed. This process serves HTTP; whether that is safe depends
   * entirely on what is in front of it, and that is a fact about the deployment which the
   * deployment has to assert.
   */
  readonly tlsTerminatedUpstream: boolean;
  /** Present only when an identity provider is configured. Absent means header identity. */
  readonly identity:
    { readonly issuer: string; readonly audience: string; readonly jwksUri: string } | undefined;
  /**
   * The kf-attestor socket (KF_ATTESTOR_SOCKET). The database binds a person for this process's
   * login only on an attestation that they are present, which only kf-attestor may issue
   * (20260924001000). Required under dogfood; absent in development, where the API attests
   * in-process through a development login that holds `kf_attestor`.
   */
  readonly attestorSocket?: string;
  /**
   * The retrieval engine's socket (KF_RETRIEVAL_SOCKET, §64A). Absent means search is lexical
   * only, and every answer says so in its withholding ledger (KF-SAS-RQ-216).
   */
  readonly retrievalSocket?: string;
  /** Evidence vault. Absent only in tests or intentionally metadata-only development. */
  readonly artifactStore?: S3Config;
  /** A second, durable store (ADR 0017): GCS via S3 interop, or any S3-wire bucket. */
  readonly durableStore?: S3Config;
  /** HMAC key used for short-lived master-record capability links. */
  readonly masterRecordLinkSecret?: string;
  /**
   * Where a person's urgent push may go, and the key it is sealed to (ADR 0040 decision 9,
   * 20261011500000): KF_NOTIFY_DESTINATION_PUBLIC_KEY, the public half of kf-notify's X25519 key
   * (32 bytes, base64url; not a secret), and KF_NOTIFY_PUSH_SERVERS, the push servers' origins.
   * Absent: PUT /notification-destination answers 503 and everyone is told by the digest.
   */
  readonly pushDestination?: { readonly publicKey: string; readonly servers: readonly string[] };
  /**
   * Whether the daily email digest can reach anyone (KF_EMAIL_DIGEST: `connected` once kf-notify's
   * relay, /etc/kf/notify/smtp.json, is in place). The relay is kf-notify's alone and this process
   * cannot read it, so the operator says so here; unset, the notification settings page says
   * plainly that email is not connected yet. Absent is not connected.
   */
  readonly emailDigest?: 'connected' | 'not_connected';
  /**
   * Bearer for the detailed GET /readiness report from a non-loopback caller. Absent means only
   * a direct loopback connection sees the detail; everyone else gets the bare verdict.
   */
  readonly readinessToken?: string;
  /**
   * How far back a caller may date an action (KF_EFFECTIVE_AT_BACKDATE_DAYS, default 30), and
   * which action types may go further (KF_EFFECTIVE_AT_BACKDATABLE_ACTIONS, comma-separated).
   */
  readonly effectiveAtBackdate?: {
    readonly maxDays: number;
    readonly backdatableActions: readonly string[];
  };
  /**
   * The compiled corpus-projection definitions (ADR 0013). A release tree carries generated/,
   * so the default resolves inside the checkout or release root the process runs from.
   */
  readonly projectionsArtifact?: string;
  /**
   * Where rendered records point (ADR 0015: a master record links its sources). The web origin
   * serves Object Views; the API origin serves bytes. Absent means a rendering carries no
   * links, which is honest for a process that does not know its own public name.
   */
  readonly publicOrigins?: { readonly web?: string; readonly api?: string };
}

class ConfigError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    // `cause` is carried so that an error re-thrown from another layer keeps the stack that
    // says where it actually came from. Without it the trace points at the catch block, which
    // is the least useful line in the file.
    super(message, options);
    this.name = 'ConfigError';
  }
}

function readPort(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new ConfigError(`PORT must be an integer in 1..65535, got ${JSON.stringify(raw)}`);
  }
  return n;
}

function readEnvironment(raw: string | undefined): ApiConfig['environment'] {
  // Required, not defaulted. Defaulting an unset NODE_ENV to `development` meant a unit file
  // or container that forgot it came up in the one posture that trusts x-kf-* headers as the
  // caller. The mistake has to fail loudly at boot, not quietly grant the most permissive mode.
  if (raw === undefined || raw === '') {
    throw new ConfigError(
      'NODE_ENV is required; set it explicitly to development, test, ' + 'staging or production',
    );
  }
  const value = raw;
  if (
    value === 'development' ||
    value === 'test' ||
    value === 'staging' ||
    value === 'production'
  ) {
    return value;
  }
  throw new ConfigError(
    `NODE_ENV must be development, test, staging or production, got ${JSON.stringify(raw)}`,
  );
}

function readDeploymentProfile(raw: string | undefined): ApiConfig['deploymentProfile'] {
  if (raw === undefined || raw === '') {
    throw new ConfigError(
      'KF_DEPLOYMENT_PROFILE is required; set it explicitly to development or dogfood',
    );
  }
  if (raw === 'development' || raw === 'dogfood') return raw;
  throw new ConfigError(
    `KF_DEPLOYMENT_PROFILE must be development or dogfood, got ${JSON.stringify(raw)}`,
  );
}

function requireHttpsUnlessLoopback(name: string, raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`${name} must be an absolute URL, got ${JSON.stringify(raw)}`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new ConfigError(`${name} must not contain credentials`);
  }
  const loopback =
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
  if (url.protocol !== 'https:' && !loopback) {
    throw new ConfigError(`${name} must use https unless it is loopback, got ${url.protocol}//`);
  }
}

/** A listener address that only this machine can connect to. */
function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const environment = readEnvironment(env['NODE_ENV']);
  const deploymentProfile = readDeploymentProfile(env['KF_DEPLOYMENT_PROFILE']);
  // Loopback by default under every profile. A wildcard listener is something a deployment
  // asks for by name, never something it gets for forgetting a variable.
  const host = env['HOST'] !== undefined && env['HOST'] !== '' ? env['HOST'] : '127.0.0.1';

  // The development profile is the only place header-supplied identity can exist. Naming it
  // in a deployed Node environment would make a non-authoritative mode look deployable, so
  // reject that contradiction before considering any credentials.
  if (
    deploymentProfile === 'development' &&
    environment !== 'development' &&
    environment !== 'test'
  ) {
    throw new ConfigError(
      'The development profile is allowed only when NODE_ENV=development or test; use ' +
        'KF_DEPLOYMENT_PROFILE=dogfood with verified bearer identity for a shared deployment.',
    );
  }

  // The development profile believes whatever x-kf-* headers say, classification included, so
  // anyone who can reach its socket is whoever they claim to be. Only this machine may reach it.
  if (deploymentProfile === 'development' && !isLoopbackHost(host)) {
    throw new ConfigError(
      `The development profile trusts caller-supplied identity headers and may listen only on ` +
        `loopback; HOST=${JSON.stringify(host)} is not. Use HOST=127.0.0.1, or ` +
        'KF_DEPLOYMENT_PROFILE=dogfood with verified bearer identity for anything reachable.',
    );
  }

  // Serving plain HTTP with nothing terminating TLS means bearer tokens cross the network in
  // clear. Refused rather than warned: the warning would be read once.
  const tlsTerminatedUpstream = env['KF_TLS_TERMINATED_UPSTREAM'] === '1';
  if (environment !== 'development' && environment !== 'test' && !tlsTerminatedUpstream) {
    throw new ConfigError(
      `This process serves HTTP. When NODE_ENV=${environment} it must sit behind a proxy that ` +
        'terminates TLS, and the deployment must say so by setting ' +
        'KF_TLS_TERMINATED_UPSTREAM=1. Without TLS every bearer token crosses the network in ' +
        'clear.',
    );
  }
  if (deploymentProfile === 'dogfood' && !tlsTerminatedUpstream && !isLoopbackHost(host)) {
    throw new ConfigError(
      'cleartext dogfood is permitted only on a loopback listener; set HOST=127.0.0.1 or ' +
        'terminate TLS upstream and set KF_TLS_TERMINATED_UPSTREAM=1',
    );
  }

  // A connection string is a credential. Outside development it must arrive as a file:
  // DATABASE_URL in the environment is readable from /proc/<pid>/environ by anything running
  // as the same user, is inherited by every child process, and is printed by crash reporters.
  const inlineAllowed = environment === 'development' || environment === 'test';
  let databaseUrl: string | undefined;
  try {
    databaseUrl =
      env['DATABASE_URL_FILE'] !== undefined || env['DATABASE_URL'] !== undefined
        ? loadSecret('DATABASE_URL', env, { allowInline: inlineAllowed })
        : undefined;
  } catch (err: unknown) {
    // Re-thrown as ConfigError so that "loadConfig throws ConfigError" stays true. The message
    // is kept verbatim — it is the one that says which file and why.
    throw new ConfigError(err instanceof Error ? err.message : String(err), { cause: err });
  }

  // Outside development a missing database URL means the process would start, pass its
  // liveness probe, and fail every real request. Refuse to boot instead.
  if (environment !== 'development' && environment !== 'test' && !databaseUrl) {
    throw new ConfigError(`DATABASE_URL is required when NODE_ENV=${environment}`);
  }

  // All three or none. A half-configured provider is the shape that silently falls back to
  // trusting headers, which is the failure this whole path exists to prevent.
  const issuer = env['OIDC_ISSUER'];
  const audience = env['OIDC_AUDIENCE'];
  const jwksUri = env['OIDC_JWKS_URI'];
  const identityParts = [issuer, audience, jwksUri].filter((v) => v !== undefined && v !== '');
  if (identityParts.length > 0 && identityParts.length < 3) {
    throw new ConfigError(
      'OIDC_ISSUER, OIDC_AUDIENCE and OIDC_JWKS_URI must all be set, or none of them. ' +
        'A partially configured identity provider falls back to trusting headers.',
    );
  }
  // The issuer names who is trusted and the JWKS URI is where the trusted keys come from. Over
  // plain HTTP anyone on the path substitutes their own keys and mints any identity. Loopback
  // is the one exception, as in the web client (apps/web/src/lib/oidc.ts): a workstation
  // Keycloak on localhost never crosses a network.
  if (identityParts.length === 3) {
    requireHttpsUnlessLoopback('OIDC_ISSUER', issuer!);
    requireHttpsUnlessLoopback('OIDC_JWKS_URI', jwksUri!);
  }
  const identity =
    identityParts.length === 3
      ? { issuer: issuer!, audience: audience!, jwksUri: jwksUri! }
      : undefined;

  // Dogfood is allowed to run with NODE_ENV=development on a workstation, but it may be
  // shared and its records still need an authenticated actor. NODE_ENV therefore cannot be
  // the identity boundary: the explicit deployment profile is.
  if (deploymentProfile === 'dogfood' && identity === undefined) {
    throw new ConfigError(
      'An identity provider is required when KF_DEPLOYMENT_PROFILE=dogfood. Set ' +
        'OIDC_ISSUER, OIDC_AUDIENCE and OIDC_JWKS_URI.',
    );
  }

  const attestorSocket =
    env['KF_ATTESTOR_SOCKET'] !== undefined && env['KF_ATTESTOR_SOCKET'] !== ''
      ? env['KF_ATTESTOR_SOCKET']
      : undefined;
  if (attestorSocket !== undefined && !isAbsolute(attestorSocket)) {
    throw new ConfigError(
      `KF_ATTESTOR_SOCKET must be an absolute path, got ${JSON.stringify(attestorSocket)}`,
    );
  }
  // Without the attestor the dogfood API could only attest to people itself, which its login
  // may not — every request would be refused at the first bind. Refused here, at boot, with the
  // reason, rather than as a wall of 401s.
  if (deploymentProfile === 'dogfood' && attestorSocket === undefined) {
    throw new ConfigError(
      'KF_ATTESTOR_SOCKET is required when KF_DEPLOYMENT_PROFILE=dogfood: the database binds a ' +
        'person for the API only on an attestation from kf-attestor (see kf-attestor.service).',
    );
  }

  const retrievalSocket =
    env['KF_RETRIEVAL_SOCKET'] !== undefined && env['KF_RETRIEVAL_SOCKET'] !== ''
      ? env['KF_RETRIEVAL_SOCKET']
      : undefined;
  if (retrievalSocket !== undefined && !isAbsolute(retrievalSocket)) {
    throw new ConfigError(
      `KF_RETRIEVAL_SOCKET must be an absolute path, got ${JSON.stringify(retrievalSocket)}`,
    );
  }

  const destinationKey = env['KF_NOTIFY_DESTINATION_PUBLIC_KEY'] ?? '';
  let pushDestination: { publicKey: string; servers: readonly string[] } | undefined;
  if (destinationKey !== '') {
    try {
      parseDestinationPublicKey(destinationKey);
    } catch {
      throw new ConfigError(
        'KF_NOTIFY_DESTINATION_PUBLIC_KEY must be the 32-byte X25519 public key, base64url',
      );
    }
    let servers: readonly string[];
    try {
      servers = parsePushServers(env['KF_NOTIFY_PUSH_SERVERS'] ?? 'https://ntfy.sh');
    } catch (error: unknown) {
      throw new ConfigError(
        `KF_NOTIFY_PUSH_SERVERS: ${error instanceof Error ? error.message : 'invalid'}`,
      );
    }
    pushDestination = { publicKey: destinationKey.trim(), servers };
  }

  const emailDigestRaw = (env['KF_EMAIL_DIGEST'] ?? '').trim();
  if (!['', 'connected', 'not_connected'].includes(emailDigestRaw)) {
    throw new ConfigError(
      `KF_EMAIL_DIGEST must be connected or not_connected, got ${JSON.stringify(emailDigestRaw)}`,
    );
  }
  const emailDigest = emailDigestRaw === 'connected' ? 'connected' : 'not_connected';

  const s3Endpoint = env['S3_ENDPOINT'];
  const s3Region = env['S3_REGION'];
  const s3AccessKeyId = env['S3_ACCESS_KEY_ID'];
  const s3Bucket = env['S3_BUCKET_ARTIFACTS'];
  const s3Parts = [s3Endpoint, s3Region, s3AccessKeyId, s3Bucket].filter(
    (value) => value !== undefined && value !== '',
  );
  const secretConfigured =
    (env['S3_SECRET_ACCESS_KEY'] !== undefined && env['S3_SECRET_ACCESS_KEY'] !== '') ||
    (env['S3_SECRET_ACCESS_KEY_FILE'] !== undefined && env['S3_SECRET_ACCESS_KEY_FILE'] !== '');
  if ((s3Parts.length > 0 || secretConfigured) && (s3Parts.length !== 4 || !secretConfigured)) {
    throw new ConfigError(
      'S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID, S3_BUCKET_ARTIFACTS and ' +
        'S3_SECRET_ACCESS_KEY[_FILE] must all be set, or none of them.',
    );
  }
  let artifactStore: S3Config | undefined;
  if (s3Parts.length === 4 && secretConfigured) {
    try {
      artifactStore = {
        endpoint: s3Endpoint!,
        region: s3Region!,
        accessKeyId: s3AccessKeyId!,
        secretAccessKey: loadSecret('S3_SECRET_ACCESS_KEY', env, { allowInline: inlineAllowed }),
        bucket: s3Bucket!,
        forcePathStyle: env['S3_FORCE_PATH_STYLE'] !== 'false',
      };
    } catch (error: unknown) {
      throw new ConfigError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
  }

  // The durable store is optional and independent of the working store; it is named
  // `durable` in content.artifact_store when the app declares it.
  const durableParts = [
    'S3_DURABLE_ENDPOINT',
    'S3_DURABLE_REGION',
    'S3_DURABLE_ACCESS_KEY_ID',
    'S3_DURABLE_BUCKET',
  ].map((name) => env[name]);
  const durableSet = durableParts.filter((value) => value !== undefined && value !== '');
  const durableSecret =
    (env['S3_DURABLE_SECRET_ACCESS_KEY'] !== undefined &&
      env['S3_DURABLE_SECRET_ACCESS_KEY'] !== '') ||
    (env['S3_DURABLE_SECRET_ACCESS_KEY_FILE'] !== undefined &&
      env['S3_DURABLE_SECRET_ACCESS_KEY_FILE'] !== '');
  if ((durableSet.length > 0 || durableSecret) && (durableSet.length !== 4 || !durableSecret)) {
    throw new ConfigError(
      'S3_DURABLE_ENDPOINT, S3_DURABLE_REGION, S3_DURABLE_ACCESS_KEY_ID, S3_DURABLE_BUCKET and ' +
        'S3_DURABLE_SECRET_ACCESS_KEY[_FILE] must all be set, or none of them.',
    );
  }
  let durableStore: S3Config | undefined;
  if (durableSet.length === 4 && durableSecret) {
    try {
      durableStore = {
        endpoint: durableParts[0]!,
        region: durableParts[1]!,
        accessKeyId: durableParts[2]!,
        secretAccessKey: loadSecret('S3_DURABLE_SECRET_ACCESS_KEY', env, {
          allowInline: inlineAllowed,
        }),
        bucket: durableParts[3]!,
        forcePathStyle: env['S3_DURABLE_FORCE_PATH_STYLE'] !== 'false',
      };
    } catch (error: unknown) {
      throw new ConfigError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
  }

  let masterRecordLinkSecret: string | undefined;
  if (
    (env['KF_MASTER_RECORD_LINK_SECRET'] !== undefined &&
      env['KF_MASTER_RECORD_LINK_SECRET'] !== '') ||
    (env['KF_MASTER_RECORD_LINK_SECRET_FILE'] !== undefined &&
      env['KF_MASTER_RECORD_LINK_SECRET_FILE'] !== '')
  ) {
    try {
      masterRecordLinkSecret = loadSecret('KF_MASTER_RECORD_LINK_SECRET', env, {
        allowInline: inlineAllowed,
      });
    } catch (error: unknown) {
      throw new ConfigError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
    if (masterRecordLinkSecret.length < 32) {
      throw new ConfigError('KF_MASTER_RECORD_LINK_SECRET must be at least 32 bytes');
    }
  }

  let readinessToken: string | undefined;
  if (
    (env['KF_READINESS_TOKEN'] !== undefined && env['KF_READINESS_TOKEN'] !== '') ||
    (env['KF_READINESS_TOKEN_FILE'] !== undefined && env['KF_READINESS_TOKEN_FILE'] !== '')
  ) {
    try {
      readinessToken = loadSecret('KF_READINESS_TOKEN', env, { allowInline: inlineAllowed });
    } catch (error: unknown) {
      throw new ConfigError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
    // Compared in constant time, so its length is the whole of its strength.
    if (readinessToken.length < 32) {
      throw new ConfigError('KF_READINESS_TOKEN must be at least 32 bytes');
    }
  }

  const backdateRaw = env['KF_EFFECTIVE_AT_BACKDATE_DAYS'];
  let backdateDays = 30;
  if (backdateRaw !== undefined && backdateRaw !== '') {
    backdateDays = Number(backdateRaw);
    if (!Number.isInteger(backdateDays) || backdateDays < 0 || backdateDays > 3650) {
      throw new ConfigError(
        `KF_EFFECTIVE_AT_BACKDATE_DAYS must be an integer in 0..3650, got ${JSON.stringify(backdateRaw)}`,
      );
    }
  }
  const backdatableActions = (env['KF_EFFECTIVE_AT_BACKDATABLE_ACTIONS'] ?? '')
    .split(',')
    .map((action) => action.trim())
    .filter((action) => action !== '');

  const origin = (name: string): string | undefined => {
    const value = env[name];
    if (value === undefined || value.trim() === '') return undefined;
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new ConfigError(
        `${name} must be an absolute http(s) origin, got ${JSON.stringify(value)}`,
      );
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new ConfigError(`${name} must be http or https, got ${parsed.protocol}`);
    }
    if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
      throw new ConfigError(`${name} is an origin, not a URL: no path, query or fragment`);
    }
    return parsed.origin;
  };
  const webOrigin = origin('KF_WEB_ORIGIN');
  const apiOrigin = origin('KF_API_ORIGIN');
  const publicOrigins =
    webOrigin === undefined && apiOrigin === undefined
      ? undefined
      : {
          ...(webOrigin === undefined ? {} : { web: webOrigin }),
          ...(apiOrigin === undefined ? {} : { api: apiOrigin }),
        };

  const projectionsArtifact =
    env['KF_PROJECTIONS_ARTIFACT'] !== undefined && env['KF_PROJECTIONS_ARTIFACT'] !== ''
      ? env['KF_PROJECTIONS_ARTIFACT']
      : resolve(process.cwd(), 'generated/projections/knowledge-fabric.projections.json');

  return {
    host,
    port: readPort(env['PORT'], 4000),
    logLevel: env['LOG_LEVEL'] ?? (environment === 'production' ? 'info' : 'debug'),
    databaseUrl,
    environment,
    deploymentProfile,
    projectionsArtifact,
    ...(publicOrigins === undefined ? {} : { publicOrigins }),
    tlsTerminatedUpstream,
    identity,
    ...(attestorSocket === undefined ? {} : { attestorSocket }),
    ...(retrievalSocket === undefined ? {} : { retrievalSocket }),
    ...(artifactStore === undefined ? {} : { artifactStore }),
    ...(durableStore === undefined ? {} : { durableStore }),
    ...(masterRecordLinkSecret === undefined ? {} : { masterRecordLinkSecret }),
    ...(pushDestination === undefined ? {} : { pushDestination }),
    emailDigest,
    ...(readinessToken === undefined ? {} : { readinessToken }),
    effectiveAtBackdate: { maxDays: backdateDays, backdatableActions },
  };
}

export { ConfigError };
