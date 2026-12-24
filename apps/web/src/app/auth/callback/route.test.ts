import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Api from '../../../lib/api';
import { ApiError } from '../../../lib/api';
import {
  ID_TOKEN_HINT_COOKIE,
  makePkceTransaction,
  OIDC_TRANSACTION_COOKIE,
  sealOidcTransaction,
  SESSION_COOKIE,
} from '../../../lib/auth';

const contexts = vi.hoisted(() => ({ next: undefined as unknown }));

vi.mock('../../../lib/oidc', () => ({
  discoverOidc: vi.fn(async () => ({
    issuer: 'https://id.example.test/realms/kf',
    authorizationEndpoint: 'https://id.example.test/realms/kf/protocol/openid-connect/auth',
    tokenEndpoint: 'https://id.example.test/realms/kf/protocol/openid-connect/token',
    jwksUri: 'https://id.example.test/realms/kf/protocol/openid-connect/certs',
  })),
  exchangeAuthorizationCode: vi.fn(async () => ({
    session: {
      version: 1,
      accessToken: 'access.token',
      subject: 'keycloak-subject',
      expiresAt: Math.floor(Date.now() / 1000) + 300,
    },
    idToken: 'the.id.token',
    displayName: 'Camille',
  })),
}));

vi.mock('../../../lib/api', async (actual) => ({
  ...(await actual<typeof Api>()),
  getSessionContexts: vi.fn(async () => {
    if (contexts.next instanceof Error) throw contexts.next;
    return contexts.next;
  }),
}));

const { GET } = await import('./route');

const ORIGIN = 'https://kf.example.test';
const SECRET = Buffer.alloc(32, 7);
const ENV = {
  KF_DEPLOYMENT_PROFILE: 'dogfood',
  KF_WEB_OIDC_ISSUER: 'https://id.example.test/realms/kf',
  KF_WEB_OIDC_CLIENT_ID: 'knowledge-fabric-web',
  KF_WEB_OIDC_REDIRECT_URI: `${ORIGIN}/auth/callback`,
  KF_WEB_SESSION_SECRET: SECRET.toString('base64'),
};

beforeEach(() => {
  for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
});

afterEach(() => {
  vi.unstubAllEnvs();
  contexts.next = undefined;
});

async function callback(): Promise<Response> {
  const transaction = makePkceTransaction('/');
  const sealed = await sealOidcTransaction(transaction, SECRET);
  return GET(
    new NextRequest(`${ORIGIN}/auth/callback?state=${transaction.state}&code=the-code`, {
      headers: { cookie: `${OIDC_TRANSACTION_COOKIE}=${sealed}` },
    }),
  );
}

/** Cookies the response sets with a value, by name. */
function set(response: Response): string[] {
  return response.headers
    .getSetCookie()
    .filter((line) => !/expires=Thu, 01 Jan 1970/i.test(line))
    .map((line) => line.slice(0, line.indexOf('=')));
}

describe('GET /auth/callback', () => {
  it.each(['unknown_subject', 'revoked_identity'])(
    'tells a person whose account is %s so, with no session, and keeps what Sign out needs',
    async (code) => {
      contexts.next = new ApiError(401, code, 'refused', undefined);
      const response = await callback();
      const location = new URL(response.headers.get('location') ?? '');
      expect(location.pathname).toBe('/auth/error');
      expect(location.searchParams.get('code')).toBe(code);
      expect(set(response)).not.toContain(SESSION_COOKIE);
      // auth/logout sends it as id_token_hint, ending the provider's session too.
      expect(set(response)).toContain(ID_TOKEN_HINT_COOKIE);
    },
  );

  it('still sends any other failure to list contexts to the picker', async () => {
    contexts.next = new ApiError(503, 'attestor_unavailable', 'later', undefined);
    const response = await callback();
    expect(new URL(response.headers.get('location') ?? '').pathname).toBe('/session/select');
    expect(set(response)).toContain(SESSION_COOKIE);
  });
});
