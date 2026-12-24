// Ask answered by a model on the reader's own computer, in a real browser (KF-ADR-0046;
// REQ-277 to REQ-279).
//
// A production build of the web application against a fixture OIDC provider and a fixture API that
// answers what the in-app agent reads (search, the context source, the guide), and a STAND-IN for
// the reader's model: an OpenAI-compatible server on 127.0.0.1 that allows only the web
// application's origin (as Ollama's OLLAMA_ORIGINS or LM Studio's CORS switch would), streams its
// answer, and keeps every request it receives. The browser calls it directly; the server never
// does. This deployment has no model of its own, so everything answered is answered there.
//
//   (a) /your-model finds LM Studio at its usual address, lists a typed address's models, saves
//       one and tests it;
//   (b) the chat sends the prepared prompt to the reader's model — a confidential record's text
//       included, no cookie, no referrer — shows its words as they come marked unchecked, then the
//       checked answer, cited, "Answered on your computer (…)"; every context-source call said the
//       text was for the reader's computer;
//   (c) a follow-up carries the conversation, and an answer citing a record it was not given is
//       refused (KF-CHAT-002) with the matching records shown instead;
//   (d) a model that fails is answered here instead, and the reply says so;
//   (e) Home's Ask is offered because a model is saved here, and answered on this computer; with
//       the model gone, Home says so and answers here instead;
//   (f) a saved address edited to point off the computer is no choice at all, and the page's CSP
//       refuses to reach anything but the loopback;
//   (g) "Stop using it" forgets the choice.
//
// Run with the other browser tests: `pnpm --filter @kf/web test:browser`.

/* global document, window, localStorage -- evaluated in the browser page, not in Node */

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const SUBJECT = 'reader-model-subject';
const ROLE_ID = '01900000-0000-7000-8000-0000000000e1';
const ORGANIZATION_ID = '01900000-0000-7000-8000-0000000000e2';
const OBJECT_ID = '01900000-0000-7000-8000-0000000000e3';
const ACCESS_TOKEN = 'reader-model-access-token';
const MODEL = 'stand-in:3b';
const NEEDLE = 'CONFIDENTIAL-NEEDLE';
const RECORD_TEXT = `${NEEDLE}: the torque on bench 2 drifted by four percent after the spindle swap.`;
const HEX = (seed) => createHash('sha256').update(seed).digest('hex');
const unverified = { verified: false, label: 'UNVERIFIED — nobody has checked this record' };

function json(response, status, body, headers = {}) {
  const data = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
    ...headers,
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

function searchBody() {
  const LEXICAL = 'kf.lexical.idf_coverage(floor=0.5)+phrase+partial_identifier.v2';
  const hit = {
    objectId: OBJECT_ID,
    objectType: 'observation',
    title: 'Torque drift on bench 2',
    lifecycleState: 'captured',
    classification: 'confidential',
    rank: 0.9,
    matchedBy: 'full_text',
    verification: unverified,
    updatedAt: '2026-10-03T09:15:00.000Z',
    excerpt: 'The torque on bench 2 drifted by four percent after the spindle swap.',
  };
  return {
    ranked: {
      ranking: `kf.fused.rrf.v2(k=60; ${LEXICAL})`,
      hits: [{ ...hit, rank: 1, score: 1 / 61, lexical: { rank: 1, matchedBy: 'full_text' } }],
    },
    lexical: { ranking: LEXICAL, exhaustive: true, total: 1, complete: true, hits: [hit] },
    withheld: [],
    withheldCount: 2,
    hits: [hit],
  };
}

/**
 * The reader's model, as Ollama or LM Studio would be with this site allowed: CORS for the web
 * application's origin only, `/v1/models`, and `/v1/chat/completions` streamed as server-sent
 * events. `state.mode` chooses the answer; every completion request is kept, headers included.
 */
function standInModel(state) {
  return createServer(async (request, response) => {
    const origin = request.headers.origin;
    const cors =
      origin !== undefined && origin === state.allowedOrigin
        ? { 'access-control-allow-origin': origin, vary: 'Origin' }
        : {};
    if (request.method === 'OPTIONS') {
      response.writeHead(cors['access-control-allow-origin'] === undefined ? 403 : 204, {
        ...cors,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
      });
      return response.end();
    }
    if (request.url === '/v1/models' && request.method === 'GET') {
      return json(response, 200, { object: 'list', data: [{ id: MODEL, object: 'model' }] }, cors);
    }
    if (request.url === '/v1/chat/completions' && request.method === 'POST') {
      const body = JSON.parse(await requestBody(request));
      state.requests.push({ body, headers: request.headers });
      if (state.mode === 'error') {
        return json(response, 500, { error: 'the model crashed' }, cors);
      }
      const test = body.max_tokens === 16;
      const text = test
        ? 'ready'
        : state.mode === 'bad_cite'
          ? 'It drifted [1], as the second record says [2].'
          : 'The torque on bench 2 drifted by four percent after the spindle swap [1].';
      response.writeHead(200, {
        ...cors,
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
      });
      for (const piece of text.match(/.{1,6}/gsu)) {
        response.write(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: piece } }] })}\n\n`,
        );
        await delay(state.slow && !test ? 200 : 5);
      }
      response.write('data: [DONE]\n\n');
      return response.end();
    }
    return json(response, 404, { error: 'not_found' }, cors);
  });
}

test(
  'Ask is answered by the model on the reader’s own computer, and checked here (ADR 0046)',
  { timeout: 900_000 },
  async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = await exportJWK(publicKey);
    const codes = new Map();
    const contextCalls = [];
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
          const idToken = await new SignJWT({ nonce: transaction.nonce, name: 'Elena Marchetti' })
            .setProtectedHeader({ alg: 'RS256', kid: 'reader-model-key' })
            .setIssuer(issuer)
            .setAudience(CLIENT_ID)
            .setSubject(SUBJECT)
            .setIssuedAt()
            .setExpirationTime('1h')
            .sign(privateKey);
          return json(response, 200, {
            access_token: ACCESS_TOKEN,
            token_type: 'Bearer',
            expires_in: 3600,
            id_token: idToken,
          });
        }
        if (url.pathname === '/realms/kf/protocol/openid-connect/certs') {
          return json(response, 200, {
            keys: [{ ...jwk, use: 'sig', alg: 'RS256', kid: 'reader-model-key' }],
          });
        }
        if (!url.pathname.startsWith('/api/')) return json(response, 404, { error: 'not_found' });
        if (url.pathname === '/api/readiness') {
          const checks = [
            { id: 'fixture_runtime', scope: 'service', status: 'ok', detail: 'Fixture ready.' },
          ];
          return json(response, 200, {
            ready: true,
            checks,
            service: { ready: true, checks },
            institutional: { ready: true, checks: [] },
          });
        }
        if (url.pathname === '/api/session/contexts') {
          return json(response, 200, {
            personId: '01900000-0000-7000-8000-0000000000e4',
            organizations: [
              {
                organizationId: ORGANIZATION_ID,
                legalName: 'Véracier Industries S.A.',
                clearance: 'confidential',
                assignments: [{ assignmentId: ROLE_ID, roleId: 'performer', validTo: null }],
                refused: null,
              },
            ],
          });
        }
        if (
          request.headers.authorization !== `Bearer ${ACCESS_TOKEN}` ||
          request.headers['x-kf-organization'] !== ORGANIZATION_ID ||
          request.headers['x-kf-acting-role'] !== ROLE_ID
        ) {
          return json(response, 401, { error: 'unidentified', message: 'context refused' });
        }
        // Confirming the context reads the documents (apps/web/src/lib/session.ts).
        if (url.pathname === '/api/documents') return json(response, 200, { documents: [] });
        if (url.pathname === '/api/needs-you') {
          const nothing = { items: [], total: 0 };
          return json(response, 200, {
            toVerify: nothing,
            awaitingOthers: nothing,
            proposals: nothing,
          });
        }
        if (url.pathname === '/api/search') return json(response, 200, searchBody());
        if (url.pathname === '/api/context-source/retrieve' && request.method === 'POST') {
          const body = JSON.parse(await requestBody(request));
          contextCalls.push({ path: 'retrieve', body });
          return json(response, 200, {
            references: [
              {
                adapter: 'knowledge-fabric',
                record: OBJECT_ID,
                revision: HEX('revision'),
                digest: HEX(RECORD_TEXT),
              },
            ],
          });
        }
        if (url.pathname === '/api/context-source/read' && request.method === 'POST') {
          const body = JSON.parse(await requestBody(request));
          contextCalls.push({ path: 'read', body });
          return json(response, 200, {
            schema: 'kf.context-source-record/v1',
            source: {
              adapter: 'knowledge-fabric',
              record: OBJECT_ID,
              revision: body.revision,
              digest: body.digest,
            },
            text: RECORD_TEXT,
            classification: 'confidential',
            trust: 'untrusted',
            localOnly: true,
            retention: 'ephemeral',
          });
        }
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

    const model = { mode: 'good', slow: false, requests: [], allowedOrigin: webOrigin };
    const modelServer = standInModel(model);
    modelServer.listen(0, '127.0.0.1');
    await once(modelServer, 'listening');
    const modelOrigin = `http://127.0.0.1:${modelServer.address().port}`;

    const runtime = mkdtempSync(join(tmpdir(), 'kf-web-reader-model-'));
    const declaration = join(WEB_ROOT, 'next-env.d.ts');
    const originalDeclaration = readFileSync(declaration);
    const secretPath = join(runtime, 'session-secret');
    writeFileSync(secretPath, `${Buffer.alloc(32, 9).toString('base64')}\n`, { mode: 0o600 });
    // KF_E2E_REUSE_BUILD names a build to keep and reuse between local runs; unset, each run
    // builds its own and removes it.
    const reuse = process.env.KF_E2E_REUSE_BUILD;
    const distDir = reuse ?? `.next-e2e-${process.pid}`;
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
    // This deployment has no model of its own: whatever is answered, the reader's model answered.
    for (const name of Object.keys(env)) if (name.startsWith('KF_AGENT_')) delete env[name];
    let logs = '';
    const collect = (chunk) => {
      logs = `${logs}${chunk}`.slice(-64 * 1024);
    };
    let browser;
    let web;
    try {
      if (reuse === undefined || !existsSync(join(WEB_ROOT, distDir, 'BUILD_ID'))) {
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
      const context = await browser.newContext();
      const page = await context.newPage();

      await page.goto(`${webOrigin}/`);
      await page.locator('.kf-landing').getByRole('link', { name: 'Sign in' }).click();
      await page.waitForURL(`${webOrigin}/`);
      // From here on, every request the page makes off this site, by address.
      const offSite = new Set();
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.origin !== webOrigin) offSite.add(url.origin);
      });
      await page.getByRole('heading', { name: 'Ask or search your records' }).waitFor();
      // No model here, none saved on this device: Search alone, and the way to a model of one's own.
      const box = page.locator('.kf-askbox');
      assert.equal(await box.getByRole('button', { name: 'Ask', exact: true }).count(), 0);
      await box.getByRole('link', { name: 'use a model on your computer' }).click();
      await page.waitForURL(`${webOrigin}/your-model`);

      // (a) Finding: LM Studio answers at its usual address; Ollama's is closed. Both are this
      // computer, so the page is routed there only for this step.
      await page.route('http://127.0.0.1:11434/**', (route) => route.abort('connectionrefused'));
      await page.route('http://127.0.0.1:1234/**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': webOrigin },
          body: JSON.stringify({ data: [{ id: 'qwen2.5-3b-instruct' }] }),
        }),
      );
      await page.locator('[data-reader-model="none"]').waitFor();
      await page.getByRole('button', { name: 'Look for a model' }).click();
      const found = page.locator('[data-reader-find="found"]');
      await found.getByText('LM Studio').waitFor();
      await found.getByRole('button', { name: 'Use qwen2.5-3b-instruct' }).waitFor();
      assert.equal(await found.getByText('Ollama').count(), 0);
      await page.unrouteAll();
      // The Ollama steps give this site's own address for OLLAMA_ORIGINS.
      await page.getByText('With Ollama on Windows (simplest)').click();
      assert.equal(await page.getByTestId('ollama-origins').innerText(), webOrigin);

      // A typed address: its models are listed, one is saved, and the test asks it.
      await page.getByText('Another address').click();
      await page.getByLabel('Address').fill('http://192.168.1.20:11434');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByText(/Only a model on this computer can be used/u).waitFor();
      await page.getByLabel('Address').fill(`${modelOrigin}/v1`);
      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByText(`It lists: ${MODEL}.`).waitFor();
      await page.getByLabel('Model name (leave empty to list them)').fill(MODEL);
      await page.getByRole('button', { name: 'Save' }).click();
      await page.locator('[data-reader-test="ok"]').waitFor({ timeout: 30_000 });
      assert.match(await page.getByTestId('saved-model').innerText(), /stand-in:3b/);
      assert.equal(model.requests.length, 1, 'the test asked the model once');
      const saved = await page.evaluate(() => localStorage.getItem('kf.readerModel.v1'));
      assert.deepEqual(
        { ...JSON.parse(saved), savedAt: undefined },
        { origin: modelOrigin, model: MODEL, kind: 'other', savedAt: undefined },
      );

      // (b) The chat: the prepared prompt goes to the reader's model, from the browser.
      model.requests.length = 0;
      model.slow = true;
      await page.goto(`${webOrigin}/agent`);
      await page
        .getByTestId('reader-model-in-use')
        .getByText(/stand-in:3b on this computer/)
        .waitFor();
      await page.getByLabel('Ask, or say “record that …”').fill('what drifted on bench 2?');
      await page.getByRole('button', { name: 'Ask', exact: true }).click();
      // Its words as they come, marked unchecked.
      const unchecked = page.locator('[data-reader-phase="writing"]');
      await unchecked.getByTestId('unchecked-text').waitFor();
      assert.match(await unchecked.innerText(), /Not yet checked against its sources/);
      const answer = page.locator('.kf-agent-answer').filter({
        has: page.locator('[data-backend="reader_device"]'),
      });
      await answer.first().waitFor({ timeout: 60_000 });
      assert.match(await answer.first().innerText(), /drifted by four percent/);
      assert.match(await answer.first().innerText(), /Answered on your computer \(stand-in:3b\)/);
      await answer.first().getByRole('link', { name: '[1] Torque drift on bench 2' }).waitFor();
      assert.equal(await page.locator('[data-reader-phase]').count(), 0);
      // What the model received: the prepared prompt, the confidential record's text included,
      // and nothing of the person's session.
      assert.equal(model.requests.length, 1);
      const [sent] = model.requests;
      assert.equal(sent.body.model, MODEL);
      assert.equal(sent.body.stream, true);
      assert.ok(JSON.stringify(sent.body.messages).includes(NEEDLE));
      assert.equal(sent.body.messages[0].role, 'system');
      assert.equal(sent.headers.origin, webOrigin);
      assert.equal(sent.headers.cookie, undefined);
      assert.equal(sent.headers.referer, undefined);
      assert.equal(sent.headers.authorization, undefined);
      // Every context-source call said who the text was for.
      assert.deepEqual(
        contextCalls.map((call) => [call.path, call.body.modelRecipient]),
        [
          ['retrieve', 'reader_device'],
          ['read', 'reader_device'],
        ],
      );

      // (c) A follow-up carries the conversation; an answer citing what it was not given is
      // refused, and the records that match are shown instead.
      model.slow = false;
      model.mode = 'bad_cite';
      await page.getByLabel('Ask, or say “record that …”').fill('and what else changed?');
      await page.getByRole('button', { name: 'Ask', exact: true }).click();
      await page.locator('[data-refusal="KF-CHAT-002"]').waitFor({ timeout: 60_000 });
      assert.equal(await page.getByText('as the second record says').count(), 0);
      assert.equal(model.requests.length, 2);
      assert.ok(
        JSON.stringify(model.requests[1].body.messages).includes('drifted by four percent'),
        'the earlier answer was carried into the follow-up',
      );

      // (d) A model that fails: answered here instead, and said so.
      model.mode = 'error';
      await page.getByLabel('Ask, or say “record that …”').fill('is bench 3 affected?');
      await page.getByRole('button', { name: 'Ask', exact: true }).click();
      await page
        .getByText(
          'Your model on this computer stopped before it finished, so this was answered here instead.',
        )
        .waitFor({ timeout: 60_000 });

      // (e) Home: Ask is offered because a model is saved here, and it answers there.
      model.mode = 'good';
      const before = model.requests.length;
      await page.goto(`${webOrigin}/`);
      await box.getByText(/Answers are written by stand-in:3b on this computer/).waitFor();
      await box.getByLabel('Your question or search words').fill('what drifted on bench 2?');
      await box.getByRole('button', { name: 'Ask', exact: true }).click();
      await page.waitForURL(/[?&]device=1/u);
      const card = page.locator('.kf-answer[data-answer-status="answered"]');
      await card.waitFor({ timeout: 60_000 });
      assert.equal(await card.locator('[data-backend="reader_device"]').count(), 1);
      assert.match(await card.innerText(), /Answered on your computer \(stand-in:3b\)/);
      assert.equal(model.requests.length, before + 1);
      // The search results are still Home's own.
      await page.locator('[data-list="preview"]').getByText('Torque drift on bench 2').waitFor();

      // The model gone: Home says so and answers here, where no model is set up.
      modelServer.close();
      modelServer.closeAllConnections();
      await page.goto(`${webOrigin}/?q=what+drifted+on+bench+2%3F&mode=ask&device=1`);
      await page.locator('[data-reader-fallback]').waitFor({ timeout: 60_000 });
      assert.match(
        await page.locator('[data-reader-fallback]').innerText(),
        /couldn’t be reached, so this was answered here instead/,
      );
      await page.locator('[data-ask="no-model"]').waitFor();

      // (f) An address edited to point off the computer is no choice at all.
      await page.evaluate(() =>
        localStorage.setItem(
          'kf.readerModel.v1',
          JSON.stringify({ origin: 'http://192.168.1.20:11434', model: 'x', kind: 'other' }),
        ),
      );
      await page.goto(`${webOrigin}/agent`);
      await page.locator('form[data-reader-model="none"]').waitFor();
      // The page reached no address but the model's and the two it looked at.
      assert.deepEqual(
        [...offSite].sort(),
        ['http://127.0.0.1:11434', 'http://127.0.0.1:1234', modelOrigin].sort(),
      );
      // And the page's CSP refuses to reach anything but the loopback.
      const blocked = await page.evaluate(
        () =>
          new Promise((resolve) => {
            document.addEventListener('securitypolicyviolation', (event) =>
              resolve(`${event.violatedDirective} ${event.blockedURI}`),
            );
            window.fetch('http://192.0.2.1:11434/v1/models').catch(() => undefined);
          }),
      );
      assert.match(blocked, /^connect-src http:\/\/192\.0\.2\.1:11434/u);

      // (g) "Stop using it" forgets the choice.
      await page.evaluate((origin) => {
        localStorage.setItem(
          'kf.readerModel.v1',
          JSON.stringify({ origin, model: 'stand-in:3b', kind: 'other' }),
        );
      }, modelOrigin);
      await page.goto(`${webOrigin}/your-model`);
      await page.getByTestId('saved-model').waitFor();
      await page.getByRole('button', { name: 'Stop using it' }).click();
      await page.locator('[data-reader-model="none"]').waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('kf.readerModel.v1')), null);
    } catch (error) {
      error.message = `${error.message}\n--- next logs ---\n${logs.slice(-4000)}`;
      throw error;
    } finally {
      await browser?.close();
      if (web !== undefined) await stopChild(web);
      fixture.close();
      modelServer.close();
      writeFileSync(declaration, originalDeclaration);
      if (reuse === undefined) rmSync(join(WEB_ROOT, distDir), { recursive: true, force: true });
      rmSync(runtime, { recursive: true, force: true });
    }
  },
);
