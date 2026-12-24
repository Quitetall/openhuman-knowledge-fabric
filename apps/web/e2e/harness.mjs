/* global AbortSignal, URLSearchParams */
/**
 * A production build of the web application against a fixture OIDC provider and a fixture API,
 * for the browser tests that check pages rather than sign-in: the same harness joining.test.mjs
 * and experience.test.mjs each spell out, once.
 *
 *   const h = await startWeb({ api: async (request, url, body) => answer | undefined });
 *   const page = await h.page({ width: 390, height: 844 });   // signed in, context chosen
 *   const anyone = await h.signedOut({ width: 390, height: 844 });
 *   ...
 *   await h.close();
 *
 * The OIDC provider signs one subject in with no form; `GET /api/session/contexts` offers one
 * assignment, so sign-in lands on the page asked for without the picker. Every other `/api/…`
 * request is handed to `api`, with the bearer token and context headers already checked;
 * returning `undefined` answers 404. `answer` is `{ status, body }`.
 */

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLIENT_ID = 'knowledge-fabric-web';
export const ROLE_ID = '01900000-0000-7000-8000-0000000000d1';
export const ORGANIZATION_ID = '01900000-0000-7000-8000-0000000000d2';
export const PERSON_ID = '01900000-0000-7000-8000-0000000000d3';
const TOKEN = 'harness-access-token';

function json(response, status, body) {
  const data = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  response.end(data);
}

async function requestBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function reservePort() {
  const server = createServer();
  server.listen(0, 'localhost');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

async function waitForWeb(origin, child, logs) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Next exited with ${child.exitCode}\n${logs()}`);
    try {
      const response = await globalThis.fetch(`${origin}/status`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.status < 500) return;
    } catch {
      // still starting
    }
    await delay(250);
  }
  throw new Error(`Next did not become ready\n${logs()}`);
}

async function stopChild(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit'), delay(5_000, undefined, { ref: false })]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

/** Build and start the web application; see the header. */
export async function startWeb({
  api,
  env: extraEnv = {},
  legalName = 'Véracier Industries S.A.',
}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  const codes = new Map();
  let fixtureOrigin = '';
  let webOrigin = '';
  let issuer = '';
  const fixture = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', fixtureOrigin);
      if (url.pathname === '/realms/kf/.well-known/openid-configuration') {
        return json(response, 200, {
          issuer,
          authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
          token_endpoint: `${issuer}/protocol/openid-connect/token`,
          jwks_uri: `${issuer}/protocol/openid-connect/certs`,
          end_session_endpoint: `${issuer}/protocol/openid-connect/logout`,
        });
      }
      if (url.pathname === '/realms/kf/protocol/openid-connect/auth') {
        const code = randomBytes(24).toString('base64url');
        codes.set(code, {
          challenge: url.searchParams.get('code_challenge'),
          nonce: url.searchParams.get('nonce'),
        });
        const callback = new URL('/auth/callback', webOrigin);
        callback.searchParams.set('code', code);
        callback.searchParams.set('state', url.searchParams.get('state') ?? '');
        response.writeHead(302, { location: callback.toString(), 'cache-control': 'no-store' });
        return response.end();
      }
      if (url.pathname === '/realms/kf/protocol/openid-connect/token') {
        const form = new URLSearchParams(await requestBody(request));
        const transaction = codes.get(form.get('code') ?? '');
        assert.ok(transaction);
        assert.equal(
          createHash('sha256')
            .update(form.get('code_verifier') ?? '')
            .digest('base64url'),
          transaction.challenge,
        );
        const idToken = await new SignJWT({ nonce: transaction.nonce })
          .setProtectedHeader({ alg: 'RS256', kid: 'harness-key' })
          .setIssuer(issuer)
          .setAudience(CLIENT_ID)
          .setSubject('harness-subject')
          .setIssuedAt()
          .setExpirationTime('1h')
          .sign(privateKey);
        return json(response, 200, {
          access_token: TOKEN,
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: idToken,
        });
      }
      if (url.pathname === '/realms/kf/protocol/openid-connect/certs') {
        return json(response, 200, {
          keys: [{ ...jwk, use: 'sig', alg: 'RS256', kid: 'harness-key' }],
        });
      }
      if (!url.pathname.startsWith('/api/')) return json(response, 404, { error: 'not_found' });
      const body = request.method === 'GET' ? undefined : await requestBody(request);
      if (url.pathname === '/api/session/contexts') {
        return json(response, 200, {
          personId: PERSON_ID,
          organizations: [
            {
              organizationId: ORGANIZATION_ID,
              legalName,
              clearance: 'confidential',
              assignments: [
                { assignmentId: ROLE_ID, roleId: 'technical_authority', validTo: null },
              ],
              refused: null,
            },
          ],
        });
      }
      const open = url.pathname === '/api/readiness';
      if (
        !open &&
        (request.headers.authorization !== `Bearer ${TOKEN}` ||
          request.headers['x-kf-organization'] !== ORGANIZATION_ID ||
          request.headers['x-kf-acting-role'] !== ROLE_ID)
      ) {
        return json(response, 401, { error: 'unidentified', message: 'context refused' });
      }
      const answer = await api(request, url, body === undefined ? undefined : body);
      if (answer === undefined) return json(response, 404, { error: 'not_found' });
      return json(response, answer.status ?? 200, answer.body);
    } catch (error) {
      return json(response, 500, { error: 'fixture_error', message: String(error) });
    }
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;
  issuer = `${fixtureOrigin}/realms/kf`;
  webOrigin = `http://localhost:${await reservePort()}`;

  const runtime = mkdtempSync(join(tmpdir(), 'kf-web-harness-'));
  const declaration = join(WEB_ROOT, 'next-env.d.ts');
  const originalDeclaration = readFileSync(declaration);
  const secretPath = join(runtime, 'session-secret');
  writeFileSync(secretPath, `${Buffer.alloc(32, 9).toString('base64')}\n`, { mode: 0o600 });
  const distDir = `.next-e2e-${process.pid}`;
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    KF_NEXT_DIST_DIR: distDir,
    KF_DEPLOYMENT_PROFILE: 'dogfood',
    KF_WEB_OIDC_ISSUER: issuer,
    KF_WEB_OIDC_CLIENT_ID: CLIENT_ID,
    KF_WEB_OIDC_REDIRECT_URI: `${webOrigin}/auth/callback`,
    KF_WEB_SESSION_SECRET_FILE: secretPath,
    KF_API_URL: `${fixtureOrigin}/api`,
    KF_WEB_ORGANIZATION: ORGANIZATION_ID,
    ...extraEnv,
  };
  delete env.KF_WEB_SESSION_SECRET;
  let logs = '';
  const collect = (chunk) => {
    logs = `${logs}${chunk}`.slice(-64 * 1024);
  };
  let browser;
  let web;
  const close = async () => {
    await browser?.close();
    if (web !== undefined) await stopChild(web);
    fixture.close();
    writeFileSync(declaration, originalDeclaration);
    rmSync(join(WEB_ROOT, distDir), { recursive: true, force: true });
    rmSync(runtime, { recursive: true, force: true });
  };
  try {
    const build = spawn(
      process.execPath,
      [`${WEB_ROOT}/node_modules/next/dist/bin/next`, 'build', '--webpack'],
      { cwd: WEB_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    build.stdout.on('data', collect);
    build.stderr.on('data', collect);
    const [code] = await once(build, 'exit');
    if (code !== 0) throw new Error(`Next build failed with ${code}\n${logs}`);
    web = spawn(
      process.execPath,
      [
        `${WEB_ROOT}/node_modules/next/dist/bin/next`,
        'start',
        '--hostname',
        'localhost',
        '--port',
        new URL(webOrigin).port,
      ],
      { cwd: WEB_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    web.stdout.on('data', collect);
    web.stderr.on('data', collect);
    await waitForWeb(webOrigin, web, () => logs);
    const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
    const launch = { headless: true };
    if (process.env.KF_BROWSER_EXECUTABLE)
      launch.executablePath = process.env.KF_BROWSER_EXECUTABLE;
    if (process.env.KF_BROWSER_CHANNEL) launch.channel = process.env.KF_BROWSER_CHANNEL;
    browser = await playwright.chromium.launch(launch);
  } catch (error) {
    await close();
    error.message = `${error.message}\n--- next logs ---\n${logs.slice(-4000)}`;
    throw error;
  }

  /** A signed-in page at `viewport` (one context each, so cookies are per viewport). */
  const page = async (viewport = { width: 1280, height: 900 }) => {
    const context = await browser.newContext({ viewport });
    context.setDefaultTimeout(30_000);
    const signedIn = await context.newPage();
    try {
      await signedIn.goto(`${webOrigin}/auth/login?next=/status`);
      await signedIn.waitForURL(`${webOrigin}/status`);
    } catch (error) {
      // Where sign-in stopped, and what the page and the server said, rather than a bare timeout.
      const text = await signedIn
        .locator('body')
        .innerText({ timeout: 2_000 })
        .catch(() => '(no page)');
      const detail =
        `sign-in stopped at ${signedIn.url()}: ${text.slice(0, 600)}` +
        `\n--- next logs ---\n${logs.slice(-3000)}`;
      // The test runner prints the stack, written when the error was made, not the message.
      error.message = `${error.message}\n${detail}`;
      error.stack = `${error.stack}\n${detail}`;
      throw error;
    }
    return signedIn;
  };
  /** A page at `viewport` that has not signed in, for what anyone may open. */
  const signedOut = async (viewport = { width: 1280, height: 900 }) => {
    const context = await browser.newContext({ viewport });
    context.setDefaultTimeout(30_000);
    return context.newPage();
  };
  return { webOrigin, page, signedOut, close, logs: () => logs };
}
