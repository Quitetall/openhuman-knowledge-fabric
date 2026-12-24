import { timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey, type JWTPayload } from 'jose';
import type { DogfoodIdentityConfig, OidcTransaction, WebSession } from './auth';

export interface OidcMetadata {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly endSessionEndpoint?: string;
}

function endpoint(raw: unknown, name: string): string {
  if (typeof raw !== 'string' || raw === '') throw new Error(`OIDC ${name} is missing`);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`OIDC ${name} is not an absolute URL`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error(`OIDC ${name} must not contain credentials`);
  }
  const loopback =
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
  if (url.protocol !== 'https:' && !loopback) {
    throw new Error(`OIDC ${name} must use HTTPS unless it is loopback`);
  }
  return url.toString();
}

const MAX_OIDC_RESPONSE_BYTES = 128 * 1024;

/**
 * The only JWS algorithm an ID token may use: what the realm signs with
 * (deploy/keycloak/knowledge-fabric-realm.json, `defaultSignatureAlgorithm`). Without a list the
 * token's own header chooses, limited only by which keys the set holds. Mirrors the API's
 * OIDC_SIGNING_ALGORITHMS in @kf/authorization.
 */
const ID_TOKEN_ALGORITHMS = ['RS256'];

/**
 * Read a response body, refusing to hold more than the cap in memory.
 *
 * `await response.text()` then checking `.length` bounds what is ACCEPTED and not what is
 * buffered: by the time the check runs, the whole body is already a string. A hostile or
 * compromised identity provider could make this process materialise an arbitrarily large
 * response before the limit had any say. The deadline on the request bounds how long that
 * takes, which is not the same as bounding how much it costs.
 *
 * Reading the stream and stopping at the cap makes the limit mean what it says. Falls back to
 * `text()` only when a response has no readable body stream — a test double, mostly — and the
 * cap is still applied there, because the fallback should be the same contract with a worse
 * memory profile rather than a way around it.
 */
async function boundedText(response: Response): Promise<string> {
  const stream = response.body;
  if (stream === null) {
    const whole = await response.text();
    if (Buffer.byteLength(whole, 'utf8') > MAX_OIDC_RESPONSE_BYTES) {
      throw new Error('OIDC response exceeded 128 KiB');
    }
    return whole;
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_OIDC_RESPONSE_BYTES) {
        // Cancel rather than drain: there is no reason to keep pulling bytes we have already
        // decided to refuse.
        await reader.cancel();
        throw new Error('OIDC response exceeded 128 KiB');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function json(
  url: string,
  init: RequestInit,
  fetcher: typeof fetch,
): Promise<Record<string, unknown>> {
  const response = await fetcher(url, init);
  const body = await boundedText(response);
  if (!response.ok) throw new Error(`OIDC endpoint refused request with HTTP ${response.status}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('OIDC endpoint returned invalid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('OIDC endpoint returned a non-object response');
  }
  return parsed as Record<string, unknown>;
}

export async function discoverOidc(
  config: DogfoodIdentityConfig,
  fetcher: typeof fetch = fetch,
): Promise<OidcMetadata> {
  const discoveryUrl = `${config.issuer}/.well-known/openid-configuration`;
  const data = await json(
    discoveryUrl,
    {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    },
    fetcher,
  );
  if (data['issuer'] !== config.issuer) throw new Error('OIDC discovery issuer does not match');
  const logout = data['end_session_endpoint'];
  return {
    issuer: config.issuer,
    authorizationEndpoint: endpoint(data['authorization_endpoint'], 'authorization endpoint'),
    tokenEndpoint: endpoint(data['token_endpoint'], 'token endpoint'),
    jwksUri: endpoint(data['jwks_uri'], 'JWKS URI'),
    ...(typeof logout === 'string' && logout !== ''
      ? { endSessionEndpoint: endpoint(logout, 'end session endpoint') }
      : {}),
  };
}

/**
 * The identity provider a sign-in asked for, when the deployment lists it (`KF_WEB_IDP_HINTS`);
 * undefined for anything else, which then signs in on Keycloak's own page. Never forwarded
 * unlisted: the value comes from a URL anybody can write.
 */
export function identityProviderHint(
  config: DogfoodIdentityConfig,
  requested: string | null | undefined,
): string | undefined {
  if (typeof requested !== 'string') return undefined;
  return config.identityProviderHints.includes(requested) ? requested : undefined;
}

export function authorizationUrl(
  metadata: OidcMetadata,
  config: DogfoodIdentityConfig,
  transaction: OidcTransaction,
  identityProvider?: string | null,
): URL {
  const url = new URL(metadata.authorizationEndpoint);
  const hint = identityProviderHint(config, identityProvider);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: 'openid profile',
    state: transaction.state,
    nonce: transaction.nonce,
    code_challenge: transaction.challenge,
    code_challenge_method: 'S256',
    // Keycloak's identity-provider redirector sends the person straight to that provider; an
    // alias the realm does not have falls back to Keycloak's own sign-in page.
    ...(hint === undefined ? {} : { kc_idp_hint: hint }),
  }).toString();
  return url;
}

function sameSecret(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface ExchangeOptions {
  readonly fetcher?: typeof fetch;
  readonly keys?: JWTVerifyGetKey;
  readonly nowSeconds?: number;
}

function validatedSubject(payload: JWTPayload, nonce: string): string {
  if (typeof payload.nonce !== 'string' || !sameSecret(payload.nonce, nonce)) {
    throw new Error('OIDC ID token nonce does not match authorization transaction');
  }
  if (typeof payload.sub !== 'string' || payload.sub === '' || payload.sub.length > 512) {
    throw new Error('OIDC ID token has no usable subject');
  }
  return payload.sub;
}

/** A verified login: the session to seal, and the ID token kept only for logout. */
export interface AuthenticatedLogin {
  readonly session: WebSession;
  /** Sent back as `id_token_hint` so logout ends the provider session without a prompt. */
  readonly idToken: string;
  /**
   * What the provider calls the person (`name`, else `preferred_username`), for the header only.
   * Never authority: who the person is in KF is the subject, resolved by the API.
   */
  readonly displayName?: string;
}

function displayNameOf(payload: JWTPayload): string | undefined {
  for (const claim of ['name', 'preferred_username']) {
    const value = payload[claim];
    if (typeof value === 'string' && value.trim() !== '' && value.length <= 200) {
      return value.trim();
    }
  }
  return undefined;
}

export async function exchangeAuthorizationCode(
  metadata: OidcMetadata,
  config: DogfoodIdentityConfig,
  transaction: OidcTransaction,
  code: string,
  options: ExchangeOptions = {},
): Promise<AuthenticatedLogin> {
  if (code === '' || code.length > 4096) throw new Error('OIDC authorization code is invalid');
  const fetcher = options.fetcher ?? fetch;
  const token = await json(
    metadata.tokenEndpoint,
    {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        code,
        code_verifier: transaction.verifier,
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    },
    fetcher,
  );
  const accessToken = token['access_token'];
  const idToken = token['id_token'];
  const expiresIn = token['expires_in'];
  if (typeof accessToken !== 'string' || accessToken === '' || accessToken.length > 12_000) {
    throw new Error('OIDC token response has no usable access token');
  }
  if (typeof idToken !== 'string' || idToken === '' || idToken.length > 12_000) {
    throw new Error('OIDC token response has no usable ID token');
  }
  if (!Number.isInteger(expiresIn) || (expiresIn as number) < 1) {
    throw new Error('OIDC token response has no usable access-token expiry');
  }

  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const keys = options.keys ?? createRemoteJWKSet(new URL(metadata.jwksUri));
  const verified = await jwtVerify(idToken, keys, {
    issuer: config.issuer,
    audience: config.clientId,
    algorithms: ID_TOKEN_ALGORITHMS,
    currentDate: new Date(nowSeconds * 1000),
    clockTolerance: 30,
  });
  const subject = validatedSubject(verified.payload, transaction.nonce);
  // No refresh token is retained. Dogfood session cannot outlive access token and is capped at
  // eight hours even if a provider is misconfigured with an unexpectedly long lifetime.
  const lifetime = Math.min(expiresIn as number, 8 * 60 * 60);
  const displayName = displayNameOf(verified.payload);
  return {
    session: {
      version: 1,
      accessToken,
      subject,
      expiresAt: nowSeconds + lifetime,
    },
    idToken,
    ...(displayName === undefined ? {} : { displayName }),
  };
}

/**
 * RP-initiated logout at the provider.
 *
 * `id_token_hint` names the session being ended. Without it Keycloak cannot tell which session
 * is meant and asks the person to confirm; one who closes that page leaves the SSO session
 * alive, and on a shared machine the next person to press "sign in" is signed in as them.
 */
export function logoutUrl(
  metadata: OidcMetadata,
  config: DogfoodIdentityConfig,
  destination: string,
  idTokenHint?: string,
): URL | undefined {
  if (metadata.endSessionEndpoint === undefined) return undefined;
  const url = new URL(metadata.endSessionEndpoint);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    post_logout_redirect_uri: destination,
    ...(idTokenHint === undefined ? {} : { id_token_hint: idTokenHint }),
  }).toString();
  return url;
}
