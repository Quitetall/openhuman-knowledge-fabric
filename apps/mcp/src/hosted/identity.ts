/**
 * The identity provider, as the hosted MCP server's own agent client reaches it (KF-ADR-0047
 * decision 2): redeem an authorization code for an offline grant, refresh it for a short access
 * token, and end it.
 *
 * The client is confidential (`KF_MCP_CLIENT_ID`, its secret in an owner-only file), and the only
 * holder of its secret, so a token issued to it was issued because this process asked. Keycloak
 * stamps `act.client_id` with the client's own id on every token issued to it (the realm's
 * hard-coded mapper, ADR 0035), so the access tokens minted here are a person's, through this
 * agent: `sub` the person, `azp` and `act.client_id` this client.
 *
 * Nothing here logs a token, and no error message carries one or the provider's own error body,
 * which can quote the request.
 */

const MAX_RESPONSE_BYTES = 128 * 1024;
const TIMEOUT_MS = 8_000;

export class GrantRefused extends Error {
  /**
   * `invalid_grant`: the provider says the grant is over (expired, revoked, ended, or a refresh
   * token reused); `refused`: it refused the request for another reason; `failed`: it answered
   * with a server error (5xx); `unavailable`: it did not answer.
   *
   * `failed` is its own kind because Keycloak 26.4 answers a code redemption with 500
   * (`ModelIllegalStateException: Session has already aged`) when the browser session the code
   * came from is older than the realm's offline-session maximum: an offline session copied from
   * it would be born expired. Measured 2026-12-24 (KF-ADR-0047, "How we will know").
   */
  constructor(
    readonly kind: 'invalid_grant' | 'refused' | 'failed' | 'unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'GrantRefused';
  }
}

export interface Grant {
  readonly accessToken: string;
  /** Seconds the access token lives, as the provider states it. */
  readonly accessExpiresIn: number;
  readonly refreshToken: string;
  /** Seconds the refresh token lives: for an offline grant, the offline session's idle bound or what is left of its lifespan, whichever is less. */
  readonly refreshExpiresIn: number;
  /** The person, from the access token's `sub`. */
  readonly subject: string;
  /** The client the access token was issued to (`azp`). */
  readonly authorizedParty: string;
  /** The provider's session the grant belongs to (`sid`), when it states one. */
  readonly sessionId?: string;
  /** Whether the refresh token is an offline token (Keycloak's `typ: Offline`). */
  readonly offline: boolean;
}

export interface IdentityProvider {
  redeem(code: string, codeVerifier: string, redirectUri: string): Promise<Grant>;
  refresh(refreshToken: string): Promise<Grant>;
  /**
   * End the grant a refresh token belongs to (RFC 7009 revocation): for an offline token, this
   * client's part of its offline session, and nothing else. Measured on Keycloak 26.4.7: the
   * logout endpoint given the same token also ends the person's browser session that shares its
   * `sid`, signing them out of the web application; revocation leaves that session alone, and
   * leaves the person's other grants alone (docs/deployment/identity-and-login.md).
   */
  end(refreshToken: string): Promise<void>;
}

export interface ProviderEndpoints {
  readonly tokenEndpoint: string;
  readonly revocationEndpoint: string;
  readonly jwksUri: string;
}

/** A JWT's payload, read without verifying it: only for what the provider just told us. */
export function claimsOf(jwt: string): Record<string, unknown> {
  const payload = jwt.split('.')[1];
  if (payload === undefined) return {};
  try {
    const value: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function loopbackOrHttps(raw: unknown, name: string): string {
  if (typeof raw !== 'string' || raw === '') throw new Error(`the provider names no ${name}`);
  const url = new URL(raw);
  const loopback =
    url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !loopback) {
    throw new Error(`the provider's ${name} must be https unless it is loopback`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error(`the provider's ${name} must not carry credentials`);
  }
  return url.toString();
}

async function bounded(response: Response): Promise<string> {
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new GrantRefused('refused', 'the identity provider answered with more than a grant');
  }
  return text;
}

/** The provider's endpoints from its discovery document, checked against the issuer. */
export async function discoverProvider(
  issuer: string,
  fetcher: typeof fetch = fetch,
): Promise<ProviderEndpoints> {
  const response = await fetcher(`${issuer}/.well-known/openid-configuration`, {
    headers: { accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`the provider's discovery answered ${String(response.status)}`);
  const data = JSON.parse(await bounded(response)) as Record<string, unknown>;
  if (data['issuer'] !== issuer) throw new Error('the provider discovery names another issuer');
  return {
    tokenEndpoint: loopbackOrHttps(data['token_endpoint'], 'token endpoint'),
    revocationEndpoint: loopbackOrHttps(data['revocation_endpoint'], 'revocation endpoint'),
    jwksUri: loopbackOrHttps(data['jwks_uri'], 'JWKS URI'),
  };
}

export function keycloakProvider(options: {
  readonly endpoints: ProviderEndpoints;
  readonly clientId: string;
  readonly clientSecret: () => string;
  readonly fetcher?: typeof fetch;
}): IdentityProvider {
  const fetcher = options.fetcher ?? fetch;
  const basic = () =>
    Buffer.from(
      `${encodeURIComponent(options.clientId)}:${encodeURIComponent(options.clientSecret())}`,
    ).toString('base64');

  async function post(url: string, form: Record<string, string>): Promise<Response> {
    try {
      return await fetcher(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
          authorization: `Basic ${basic()}`,
        },
        body: new URLSearchParams(form),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GrantRefused('unavailable', 'the identity provider did not answer');
    }
  }

  async function grant(form: Record<string, string>): Promise<Grant> {
    const response = await post(options.endpoints.tokenEndpoint, form);
    const text = await bounded(response);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = {};
    }
    if (!response.ok) {
      // RFC 6749 §5.2: `invalid_grant` is the grant being over; anything else is a refusal of
      // this request. The error description can quote what was sent, so it is not repeated.
      throw new GrantRefused(
        body['error'] === 'invalid_grant'
          ? 'invalid_grant'
          : response.status >= 500
            ? 'failed'
            : 'refused',
        `the identity provider refused the grant (${String(response.status)} ${typeof body['error'] === 'string' ? body['error'] : 'error'})`,
      );
    }
    const accessToken = body['access_token'];
    const refreshToken = body['refresh_token'];
    const accessExpiresIn = body['expires_in'];
    const refreshExpiresIn = body['refresh_expires_in'];
    if (typeof accessToken !== 'string' || accessToken === '' || accessToken.length > 16_000) {
      throw new GrantRefused('refused', 'the identity provider returned no access token');
    }
    if (typeof refreshToken !== 'string' || refreshToken === '' || refreshToken.length > 16_000) {
      throw new GrantRefused('refused', 'the identity provider returned no refresh token');
    }
    if (typeof accessExpiresIn !== 'number' || accessExpiresIn < 1) {
      throw new GrantRefused('refused', 'the identity provider stated no access-token lifetime');
    }
    const access = claimsOf(accessToken);
    const refresh = claimsOf(refreshToken);
    const subject = access['sub'];
    const azp = access['azp'];
    if (typeof subject !== 'string' || subject === '' || subject.length > 512) {
      throw new GrantRefused('refused', 'the access token names no person');
    }
    if (azp !== options.clientId) {
      throw new GrantRefused('refused', 'the access token was issued to another client');
    }
    const sid = access['sid'] ?? refresh['sid'];
    // Keycloak omits refresh_expires_in (or states 0) for an offline token with no lifespan
    // limit; the realm always sets one (realm-policy.ts), so 0 here reads as "the provider did
    // not say", and the refresh token's own `exp` is asked instead.
    let refreshLife = typeof refreshExpiresIn === 'number' ? refreshExpiresIn : 0;
    if (refreshLife < 1 && typeof refresh['exp'] === 'number') {
      refreshLife = Math.max(0, refresh['exp'] - Math.floor(Date.now() / 1000));
    }
    return {
      accessToken,
      accessExpiresIn,
      refreshToken,
      refreshExpiresIn: refreshLife,
      subject,
      authorizedParty: azp,
      ...(typeof sid === 'string' && sid !== '' ? { sessionId: sid } : {}),
      offline: refresh['typ'] === 'Offline',
    };
  }

  return {
    redeem(code, codeVerifier, redirectUri) {
      if (code === '' || code.length > 4096) {
        return Promise.reject(new GrantRefused('refused', 'the authorization code is invalid'));
      }
      return grant({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      });
    },
    refresh(refreshToken) {
      return grant({ grant_type: 'refresh_token', refresh_token: refreshToken });
    },
    async end(refreshToken) {
      const response = await post(options.endpoints.revocationEndpoint, {
        token: refreshToken,
        token_type_hint: 'refresh_token',
      });
      await bounded(response);
      // RFC 7009 §2.2: 200 whether or not the token was still live — already ended is the state
      // wanted. Anything else is a refusal the caller must hear about.
      if (response.status === 200) return;
      throw new GrantRefused(
        'refused',
        `the identity provider refused to revoke the grant (${String(response.status)})`,
      );
    },
  };
}
