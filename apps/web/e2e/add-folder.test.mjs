// Adding a folder on /add, in a real browser (SAS §8.8, §24B, §48).
//
// A production build of the web application against a fixture OIDC provider and a fixture API
// whose `POST /ingest` keeps what it holds by digest and answers `skipIfPresent` as the Fabric
// does. At desktop width and at phone width (390 × 844):
//
//   (a) a folder of three files — one of them the same bytes as another, under another name —
//       plus the operating system's litter is chosen with "Choose a folder": the litter is left
//       out and counted, each file is sent on its own with its place in the folder as its source
//       path, and the rows end added, added and already here;
//   (b) the server is out for one file mid-way: that row says so in plain words, "Try that file
//       again" sends only it, and nothing lands twice;
//   (c) choosing the same folder again answers every file "already here", adding nothing;
//   (d) no row shows a code, an identifier or a raw message, and the page scrolls vertically only.
//
// And on an iPhone, where a folder cannot be picked, the page offers no folder picker and says
// how to choose several files instead.
//
// What the API decides — that only a record the person may read is named — is
// tests/database/artifact-derivation-and-text.test.ts and the route's tests. Run with the other
// browser tests: `pnpm --filter @kf/web test:browser`.

/* global document */

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLIENT_ID = 'knowledge-fabric-web';
const SUBJECT = 'add-folder-subject';
const ROLE_ID = '01900000-0000-7000-8000-0000000000e1';
const ORGANIZATION_ID = '01900000-0000-7000-8000-0000000000e2';
const PERSON_ID = '01900000-0000-7000-8000-0000000000e3';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/** Every `POST /ingest` the fixture was sent, and the records it holds by digest. */
const ingests = [];
const held = new Map();
/** Source paths the fixture answers 503 for, once each: the server is out for that file. */
const outages = new Set();

function json(response, status, body) {
  const data = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  response.end(data);
}

function redirect(response, location) {
  response.writeHead(302, { location, 'cache-control': 'no-store' });
  response.end();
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
        signal: globalThis.AbortSignal.timeout(1_000),
      });
      if (response.status < 500) return;
    } catch {
      // still starting
    }
    await delay(150);
  }
  throw new Error(`Next did not become ready\n${logs()}`);
}

async function stopChild(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit'), delay(5_000, undefined, { ref: false })]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

/** KF_E2E_SCREENSHOTS=<dir> keeps a picture of each page, for a person to look at. */
async function shoot(page, name) {
  const dir = process.env.KF_E2E_SCREENSHOTS;
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
}

async function noSidewaysScroll(page, what) {
  const overflow = await page.evaluate(() => ({
    scroll: document.scrollingElement.scrollWidth,
    client: document.scrollingElement.clientWidth,
  }));
  assert.ok(
    overflow.scroll <= overflow.client,
    `${what} scrolls sideways: ${overflow.scroll} > ${overflow.client}`,
  );
}

/** What a person reads on /add holds no code, identifier, digest or snake_case name. */
async function plainWords(page, what) {
  const text = await page.locator('main').innerText();
  assert.doesNotMatch(text, /\b[a-z]+_[a-z_]+\b/, `${what} shows a snake_case name:\n${text}`);
  assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-/i, `${what} shows an identifier:\n${text}`);
  assert.doesNotMatch(text, /[0-9a-f]{40,}/i, `${what} shows a digest:\n${text}`);
  // The refusal codes the rows carry, one word or several, never appear in their words.
  const codes = await page
    .locator('[data-refusal]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-refusal')));
  for (const code of codes) {
    assert.ok(!text.includes(code), `${what} shows the code ${code}:\n${text}`);
  }
}

/** A folder on disk, as a person would have it, with an operating system's litter in it. */
function folder(root, name, width) {
  const top = join(root, name);
  mkdirSync(join(top, 'sub'), { recursive: true });
  const report = `Brake inspection, truck 7, at ${width} px\n`;
  writeFileSync(join(top, 'report.txt'), report);
  writeFileSync(join(top, 'sub', 'copy of report.txt'), report);
  writeFileSync(join(top, 'sub', 'torque.txt'), `Torque 4.2 Nm, at ${width} px\n`);
  writeFileSync(join(top, '.DS_Store'), 'litter');
  writeFileSync(join(top, 'Thumbs.db'), 'litter');
  return top;
}

const rowFor = (page, path) => page.locator(`[data-add-path="${path}"]`);

async function settled(page, count) {
  await page.waitForFunction(
    (expected) =>
      document.querySelectorAll('[data-add-path]').length === expected &&
      [...document.querySelectorAll('[data-add-path]')].every((row) =>
        ['added', 'existing', 'refused'].includes(row.getAttribute('data-add-status')),
      ),
    count,
  );
}

async function addFolder(page, origin, root, width) {
  const name = `Plant-${width}`;
  const top = folder(root, name, width);
  const sentBefore = ingests.length;
  outages.add(`${name}/sub/torque.txt`);

  await page.goto(`${origin}/add`);
  await page.getByRole('heading', { name: 'Add files' }).waitFor();
  assert.match(await page.locator('[data-add-limits]').innerText(), /10 MB a file.*1,000 files/);
  await noSidewaysScroll(page, `/add at ${width}`);

  // (a) Choose the folder: the litter is left out and counted, three files wait.
  await page.locator('input[name="folder"]').setInputFiles(top);
  await page.locator('[data-add-status="waiting"]').first().waitFor();
  assert.equal(await page.locator('[data-add-path]').count(), 3);
  assert.match(
    await page.locator('[data-add-notice]').innerText(),
    /2 hidden or system items were left out/,
  );
  await shoot(page, `add-folder-chosen-${width}`);
  await page.getByRole('button', { name: 'Add 3 files' }).click();
  await settled(page, 3);
  await shoot(page, `add-folder-first-run-${width}`);

  // One of the two identical files was added and the other is already here; which is which is
  // the order the browser listed them in.
  const pair = [
    await rowFor(page, `${name}/report.txt`).getAttribute('data-add-status'),
    await rowFor(page, `${name}/sub/copy of report.txt`).getAttribute('data-add-status'),
  ].sort();
  assert.deepEqual(pair, ['added', 'existing']);
  // (b) The server was out for one file: said in plain words, and offered again.
  const torque = rowFor(page, `${name}/sub/torque.txt`);
  assert.equal(await torque.getAttribute('data-add-status'), 'refused');
  assert.equal(await torque.getAttribute('data-refusal'), 'unavailable');
  assert.match(await torque.innerText(), /Not added\. The server couldn’t be reached\./);
  assert.match(
    await page.locator('[data-add-summary]').innerText(),
    /1 added, 1 already here, 1 not added/,
  );
  await plainWords(page, `/add after the first run at ${width}`);
  await noSidewaysScroll(page, `/add with results at ${width}`);

  const sent = ingests.slice(sentBefore);
  assert.equal(sent.length, 3, 'one request per file');
  for (const body of sent) {
    assert.equal(body.skipIfPresent, true, 'every file asks first');
    assert.equal(body.classification, 'internal');
    assert.ok(body.sourcePath.startsWith(`${name}/`), `kept from the folder: ${body.sourcePath}`);
    assert.equal(body.title, body.sourcePath.split('/').at(-1), 'titled by its file name');
  }
  assert.ok(!sent.some((body) => /DS_Store|Thumbs/.test(body.sourcePath)), 'no litter sent');

  await page.locator('[data-add-retry]').click();
  await page.waitForFunction(
    (path) =>
      document.querySelector(`[data-add-path="${path}"]`)?.getAttribute('data-add-status') ===
      'added',
    `${name}/sub/torque.txt`,
  );
  assert.equal(await page.locator('[data-add-retry]').count(), 0);
  assert.match(await page.locator('[data-add-summary]').innerText(), /2 added, 1 already here/);
  assert.equal(ingests.length - sentBefore, 4, 'the retry sent only the file that failed');
  await shoot(page, `add-folder-retried-${width}`);

  // (c) The same folder again: every file is already here, and nothing is added.
  const recordsBefore = held.size;
  await page.getByRole('button', { name: 'Clear the list' }).click();
  await page.locator('input[name="folder"]').setInputFiles(top);
  await page.getByRole('button', { name: 'Add 3 files' }).click();
  await settled(page, 3);
  assert.equal(await page.locator('[data-add-status="existing"]').count(), 3);
  assert.equal(held.size, recordsBefore, 'nothing landed twice');
  await plainWords(page, `/add after choosing the folder again at ${width}`);
  await noSidewaysScroll(page, `/add, all already here, at ${width}`);
  await shoot(page, `add-folder-again-${width}`);
}

async function signIn(context, origin) {
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${origin}/`);
  await page.locator('.kf-landing').getByRole('link', { name: 'Sign in' }).click();
  await page.waitForURL(`${origin}/`);
  return page;
}

test(
  'a folder on /add: one act per file, already here by content, retry without duplicates',
  {
    timeout: 600_000,
  },
  async () => {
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
          return redirect(response, callback.toString());
        }
        if (url.pathname === '/realms/kf/protocol/openid-connect/token') {
          const form = new globalThis.URLSearchParams(await requestBody(request));
          const transaction = codes.get(form.get('code') ?? '');
          assert.ok(transaction);
          assert.equal(
            createHash('sha256')
              .update(form.get('code_verifier') ?? '')
              .digest('base64url'),
            transaction.challenge,
          );
          const idToken = await new SignJWT({ nonce: transaction.nonce })
            .setProtectedHeader({ alg: 'RS256', kid: 'add-folder-key' })
            .setIssuer(issuer)
            .setAudience(CLIENT_ID)
            .setSubject(SUBJECT)
            .setIssuedAt()
            .setExpirationTime('1h')
            .sign(privateKey);
          return json(response, 200, {
            access_token: 'add-folder-access-token',
            token_type: 'Bearer',
            expires_in: 3600,
            id_token: idToken,
          });
        }
        if (url.pathname === '/realms/kf/protocol/openid-connect/certs') {
          return json(response, 200, {
            keys: [{ ...jwk, use: 'sig', alg: 'RS256', kid: 'add-folder-key' }],
          });
        }
        if (!url.pathname.startsWith('/api/')) return json(response, 404, { error: 'not_found' });
        if (url.pathname === '/api/readiness') {
          const checks = [{ id: 'fixture', scope: 'service', status: 'ok', detail: 'Ready.' }];
          return json(response, 200, {
            ready: true,
            checks,
            service: { ready: true, checks },
            institutional: { ready: true, checks: [] },
          });
        }
        if (url.pathname === '/api/session/contexts') {
          return json(response, 200, {
            personId: PERSON_ID,
            organizations: [
              {
                organizationId: ORGANIZATION_ID,
                legalName: 'Véracier Industries S.A.',
                clearance: 'internal',
                assignments: [{ assignmentId: ROLE_ID, roleId: 'performer', validTo: null }],
                refused: null,
              },
            ],
          });
        }
        if (
          request.headers.authorization !== 'Bearer add-folder-access-token' ||
          request.headers['x-kf-organization'] !== ORGANIZATION_ID ||
          request.headers['x-kf-acting-role'] !== ROLE_ID
        ) {
          return json(response, 401, { error: 'unidentified', message: 'context refused' });
        }
        if (request.method === 'POST' && url.pathname === '/api/ingest') {
          const body = JSON.parse(await requestBody(request));
          ingests.push(body);
          if (outages.delete(body.sourcePath)) {
            return json(response, 503, { error: 'unavailable', message: 'fixture outage' });
          }
          const bytes = Buffer.from(body.contentBase64, 'base64');
          const sha256 = createHash('sha256').update(bytes).digest('hex');
          const existing = held.get(sha256);
          if (existing !== undefined && body.skipIfPresent === true) {
            return json(response, 200, {
              artifactId: existing,
              existing: true,
              sha256,
              sizeBytes: bytes.length,
              replayed: false,
            });
          }
          const artifactId = `01900000-0000-7000-8000-${String(0xe00 + held.size + 1).padStart(12, '0')}`;
          held.set(sha256, artifactId);
          return json(response, 201, {
            artifactId,
            actionId: 'ingest-action',
            auditDigest: 'a'.repeat(64),
            sha256,
            sizeBytes: bytes.length,
            classification: body.classification,
            replayed: false,
          });
        }
        // Sign-in confirms the chosen context by reading the document library.
        if (url.pathname === '/api/documents') return json(response, 200, { documents: [] });
        return json(response, 404, { error: 'not_found', message: url.pathname });
      } catch (error) {
        return json(response, 500, { error: 'fixture_error', message: String(error) });
      }
    });
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;
    issuer = `${fixtureOrigin}/realms/kf`;
    webOrigin = `http://localhost:${await reservePort()}`;

    const runtime = mkdtempSync(join(tmpdir(), 'kf-web-add-folder-'));
    const declaration = join(WEB_ROOT, 'next-env.d.ts');
    const originalDeclaration = readFileSync(declaration);
    const secretPath = join(runtime, 'session-secret');
    writeFileSync(secretPath, `${Buffer.alloc(32, 7).toString('base64')}\n`, { mode: 0o600 });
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
    };
    delete env.KF_WEB_SESSION_SECRET;
    let logs = '';
    const collect = (chunk) => {
      logs = `${logs}${chunk}`.slice(-64 * 1024);
    };
    let browser;
    let web;
    try {
      if (process.env.KF_E2E_REUSE_BUILD !== distDir) {
        const build = spawn(
          process.execPath,
          [`${WEB_ROOT}/node_modules/next/dist/bin/next`, 'build', '--webpack'],
          { cwd: WEB_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        build.stdout.on('data', collect);
        build.stderr.on('data', collect);
        const [code] = await once(build, 'exit');
        if (code !== 0) throw new Error(`Next build failed with ${code}\n${logs}`);
      }
      const port = new URL(webOrigin).port;
      web = spawn(
        process.execPath,
        [
          `${WEB_ROOT}/node_modules/next/dist/bin/next`,
          'start',
          '--hostname',
          'localhost',
          '--port',
          port,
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

      const page = await signIn(await browser.newContext(), webOrigin);
      for (const [width, height] of [
        [1280, 900],
        [390, 844],
      ]) {
        await page.setViewportSize({ width, height });
        await addFolder(page, webOrigin, runtime, width);
      }

      // On an iPhone a folder cannot be picked: no picker, and the page says what to do instead.
      const phone = await signIn(
        await browser.newContext({
          userAgent: IPHONE,
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          isMobile: true,
        }),
        webOrigin,
      );
      await phone.goto(`${webOrigin}/add`);
      await phone.getByRole('heading', { name: 'Add files' }).waitFor();
      await phone.locator('label', { hasText: 'Choose files' }).waitFor();
      // Known once the page runs in the browser: the picker goes as soon as it is.
      await phone.locator('[data-folder-picker]').waitFor({ state: 'detached' });
      assert.match(
        await phone.locator('[data-add-limits]').innerText(),
        /On an iPhone or iPad a folder can’t be chosen/,
      );
      await noSidewaysScroll(phone, '/add on an iPhone');
      await shoot(phone, 'add-folder-iphone');
    } catch (error) {
      error.message = `${error.message}\n--- next logs ---\n${logs.slice(-4000)}`;
      throw error;
    } finally {
      await browser?.close();
      if (web !== undefined) await stopChild(web);
      fixture.close();
      writeFileSync(declaration, originalDeclaration);
      rmSync(join(WEB_ROOT, distDir), { recursive: true, force: true });
      rmSync(runtime, { recursive: true, force: true });
    }
  },
);
