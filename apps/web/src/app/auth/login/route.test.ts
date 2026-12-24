import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OIDC_TRANSACTION_COOKIE } from '../../../lib/auth';
import { GET } from './route';

const ISSUER = 'https://id.example.test/realms/kf';
const ORIGIN = 'https://kf.example.test';
const ENV = {
  KF_DEPLOYMENT_PROFILE: 'dogfood',
  KF_WEB_OIDC_ISSUER: ISSUER,
  KF_WEB_OIDC_CLIENT_ID: 'knowledge-fabric-web',
  KF_WEB_OIDC_REDIRECT_URI: `${ORIGIN}/auth/callback`,
  KF_WEB_SESSION_SECRET: Buffer.alloc(32, 7).toString('base64'),
};

beforeEach(() => {
  for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
            token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
            jwks_uri: `${ISSUER}/protocol/openid-connect/certs`,
          }),
          { status: 200 },
        ),
    ),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function login(query: string): Promise<URL> {
  const response = await GET(new NextRequest(`${ORIGIN}/auth/login${query}`));
  expect(response.status).toBe(307);
  expect(response.headers.getSetCookie().join('\n')).toContain(OIDC_TRANSACTION_COOKIE);
  return new URL(response.headers.get('location') ?? '');
}

describe('GET /auth/login', () => {
  it('sends a listed identity provider to Keycloak as kc_idp_hint', async () => {
    vi.stubEnv('KF_WEB_IDP_HINTS', 'google');
    const location = await login('?next=/&idp=google');
    expect(location.origin + location.pathname).toBe(`${ISSUER}/protocol/openid-connect/auth`);
    expect(location.searchParams.get('kc_idp_hint')).toBe('google');
  });

  it('drops a hint the deployment does not list, and signs in on Keycloak’s own page', async () => {
    vi.stubEnv('KF_WEB_IDP_HINTS', 'google');
    expect((await login('?next=/&idp=evil')).searchParams.has('kc_idp_hint')).toBe(false);
    vi.stubEnv('KF_WEB_IDP_HINTS', '');
    expect((await login('?next=/&idp=google')).searchParams.has('kc_idp_hint')).toBe(false);
    expect((await login('?next=/')).searchParams.has('kc_idp_hint')).toBe(false);
  });
});
