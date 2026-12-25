import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NEW_CONNECTION_COOKIE } from '../../../lib/auth';
import { POST } from './route';

const ORIGIN = 'https://kf.example.test';

beforeEach(() => {
  vi.stubEnv('KF_DEPLOYMENT_PROFILE', 'dogfood');
  vi.stubEnv('KF_WEB_OIDC_REDIRECT_URI', `${ORIGIN}/auth/callback`);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const forget = (origin: string | undefined) =>
  POST(
    new NextRequest(`${ORIGIN}/assistants/forget`, {
      method: 'POST',
      headers: origin === undefined ? {} : { origin },
    }),
  );

describe('/assistants/forget', () => {
  it('clears the cookie that carried a new connection token, and nothing else', async () => {
    const response = forget(ORIGIN);
    expect(response.status).toBe(204);
    const cleared = response.cookies.get(NEW_CONNECTION_COOKIE);
    expect(cleared?.value).toBe('');
    expect(cleared?.expires?.valueOf()).toBe(0);
    expect(cleared?.httpOnly).toBe(true);
    expect(response.cookies.getAll()).toHaveLength(1);
  });

  it('refuses a request from another origin, or naming none', () => {
    for (const origin of ['https://evil.example', undefined]) {
      const response = forget(origin);
      expect(response.status).toBe(403);
      expect(response.cookies.getAll()).toHaveLength(0);
    }
  });
});
