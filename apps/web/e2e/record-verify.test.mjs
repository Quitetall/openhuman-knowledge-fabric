// One-click Verify on a record's own page, and plain words where a person may not (SAS §24B;
// KF-SAS-RQ-228 to RQ-231, RQ-263).
//
// A production build of the web application against a fixture OIDC provider and a fixture API
// standing in for the Fabric. At desktop width and at phone width (390 × 844):
//
//   (a) a record someone else wrote is verified with one click: the page posts Needs you's own
//       act — `POST /needs-you/verify` with the version it was read at and Needs you's default
//       reason — and then says so, with the chip turned to verified;
//   (b) a record the person wrote, and one they lack the authority for, show no button and say
//       why in words;
//   (c) a refusal on the click (the record changed meanwhile) is a sentence, never the API's
//       message or code;
//   (d) the page lists no act as text;
//   (e) a controlled document's own page carries the same chip, Verify and history sentences,
//       and shows its digest only under Technical details;
//   (f) every one of those pages scrolls vertically only.
//
// The fixture API stands in for the Fabric; what the API decides is
// tests/database/agents-as-colleagues.test.ts. Run with the other browser tests:
// `pnpm --filter @kf/web test:browser`.

/* global document */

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
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLIENT_ID = 'knowledge-fabric-web';
const SUBJECT = 'verify-subject';
const ROLE_ID = '01900000-0000-7000-8000-0000000000f1';
const ORGANIZATION_ID = '01900000-0000-7000-8000-0000000000f2';
const PERSON_ID = '01900000-0000-7000-8000-0000000000f3';
const OTHERS = '01900000-0000-7000-8000-0000000000f4';
const MINE = '01900000-0000-7000-8000-0000000000f5';
const NOT_MINE_TO = '01900000-0000-7000-8000-0000000000f6';
const MOVED = '01900000-0000-7000-8000-0000000000f7';
const DOCUMENT_ID = '01900000-0000-7000-8000-0000000000f8';
const DIGEST = 'e3'.repeat(32);
const REASON = 'Read it and checked it against the source';

/** Each record the fixture holds: its title, kind, and what the API says about verifying it. */
const RECORDS = new Map([
  [OTHERS, { title: 'Choix du fournisseur de rivets', type: 'decision_record', why: null }],
  [MINE, { title: 'Mesure banc 4 : rail à 3,31 V', type: 'observation', why: 'own_record' }],
  [NOT_MINE_TO, { title: 'Pénalités de retard AV-3000', type: 'risk', why: 'not_authority' }],
  [MOVED, { title: 'Plan de contrôle soudure', type: 'decision_record', why: null }],
  [DOCUMENT_ID, { title: 'Procédure de contrôle qualité', type: 'controlled_document', why: null }],
]);
const verified = new Set();
const verifies = [];

const VERIFIED_AT = '2026-12-24T09:00:00.000Z';

function standing(id) {
  const record = RECORDS.get(id);
  if (verified.has(id)) {
    return {
      recordId: id,
      verification: {
        verified: true,
        basis: 'reviewed_individually',
        verifiedAt: VERIFIED_AT,
        verifiedBy: PERSON_ID,
        label: `verified reviewed individually by ${PERSON_ID} at ${VERIFIED_AT}`,
      },
      rowVersion: 6,
      verifiedByName: 'Farida Benziane',
      verify: { allowed: false, why: 'verified' },
    };
  }
  return {
    recordId: id,
    verification: { verified: false, label: 'UNVERIFIED — nobody has checked this record' },
    rowVersion: 5,
    verifiedByName: null,
    verify: record.why === null ? { allowed: true } : { allowed: false, why: record.why },
  };
}

const HISTORY = [
  {
    seq: '7',
    action_type: 'attach_evidence',
    actor_id: '01900000-0000-7000-8000-0000000000fa',
    actor_name: 'Hélène Daubrac',
    acting_role_id: ROLE_ID,
    recorded_at: '2026-12-20T10:00:00.000Z',
    effective_at: '2026-12-20T10:00:00.000Z',
    digest: 'a'.repeat(64),
    reason: null,
  },
];

function objectView(id) {
  const record = RECORDS.get(id);
  return {
    result: {
      projectionDigest: 'p'.repeat(64),
      source: { corpusDigest: 'c'.repeat(64) },
      sections: [
        {
          id: 'subject',
          members: [
            {
              objectId: id,
              objectType: record.type,
              classification: 'internal',
              contentDigest: 'd'.repeat(64),
              itemState: 'included',
              lifecycleState: 'draft',
              title: record.title,
              verification: standing(id).verification,
            },
          ],
        },
      ],
      edges: [],
    },
    facets: {
      history: { objectId: id, events: HISTORY },
      // The API still offers these; the page must not print them as text.
      availableActions: [
        { actionType: 'close_decision', toStates: ['closed'], requiresChoice: false },
      ],
    },
  };
}

const DOCUMENT = {
  id: DOCUMENT_ID,
  title: 'Procédure de contrôle qualité',
  documentNumber: 'VER-QP-012',
  revision: 'R03',
  documentClass: 'procedure',
  lifecycleState: 'draft',
  rowVersion: '5',
  mediaType: 'text/markdown',
  sha256: DIGEST,
  parsedBlockCount: 1,
  owningRole: 'technical_authority',
  contentVersionId: 'fixture-artifact-version',
  sizeBytes: 321,
  parser: 'kf-markdown',
  parserVersion: '1.0.0',
  projectionContract: 'kf.pandoc-atoms.v2',
  conversionLoss: [],
  contentDigest: 'b'.repeat(64),
  sourceProvenance: { status: 'not_recorded' },
  parsedBlocks: [
    {
      ordinal: 1,
      kind: 'paragraph',
      level: null,
      text: 'Chaque soudure est contrôlée avant expédition.',
      attributes: {},
      digest: 'c'.repeat(64),
    },
  ],
};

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

/** What a person reads: the page's text with every closed disclosure left closed. */
const readable = (page) => page.locator('main').innerText();

/** (a) One click verifies a record someone else wrote, as Needs you's act. */
async function verifyOthers(page, origin, width) {
  await page.goto(`${origin}/objects/${OTHERS}`);
  await page.locator('[data-verify="offered"]').waitFor();
  const before = verifies.length;
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await page.waitForURL(`${origin}/objects/${OTHERS}?verify=done`);
  await page.locator('[data-verify-outcome="done"]').waitFor();
  assert.equal(verifies.length, before + 1, 'one click is one act');
  const sent = verifies.at(-1);
  assert.equal(sent.recordId, OTHERS);
  assert.equal(sent.expectedVersion, 5, 'the version the page was read at');
  assert.equal(sent.reason, REASON);
  assert.ok(typeof sent.idempotencyKey === 'string' && sent.idempotencyKey.length >= 8);
  assert.equal(
    await page.locator('header [data-state]').first().getAttribute('data-state'),
    'verified',
  );
  const text = await readable(page);
  assert.match(text, /Checked by Farida Benziane on /);
  for (const listed of ['Available actions', 'close_decision', 'Close decision']) {
    assert.ok(!text.includes(listed), `no act is listed as text (${listed})`);
  }
  await noSidewaysScroll(page, `a verified record at ${width}px`);
  await shoot(page, `record-verified-${width}`);
}

/** (b) No button where the act would refuse: the reason, in words. */
async function whyNot(page, origin, width) {
  for (const [id, words] of [
    [MINE, 'You added this record, or an agent added it for you, so someone else has to check it.'],
    [NOT_MINE_TO, 'Only someone acting with technical authority can verify records.'],
  ]) {
    await page.goto(`${origin}/objects/${id}`);
    await page.locator('[data-record-verify]').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Verify', exact: true }).count(), 0);
    const text = await readable(page);
    assert.ok(text.includes(words), `${RECORDS.get(id).type}: says why in words`);
    assert.ok(!/own_record|not_authority/.test(text), 'no code reaches the reader');
    await noSidewaysScroll(page, `a record that cannot be verified at ${width}px`);
  }
  await shoot(page, `record-why-not-${width}`);
}

/** (c) A refusal on the click is a sentence. */
async function refused(page, origin, width) {
  await page.goto(`${origin}/objects/${MOVED}`);
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await page.waitForURL(`${origin}/objects/${MOVED}?verify=changed`);
  const text = await readable(page);
  assert.match(text, /Not verified\. This record changed after you opened it\./);
  assert.ok(!text.includes('row_version'), 'never the API’s message');
  assert.ok(!text.includes('version_conflict'), 'never the API’s code');
  await noSidewaysScroll(page, `a refused verification at ${width}px`);
}

/** (e) The document page: chip, Verify, history sentences; the digest only on request. */
async function documentPage(page, origin, width) {
  await page.goto(`${origin}/documents/${DOCUMENT_ID}`);
  await page.locator('[data-record-verify]').waitFor();
  assert.equal(
    await page.locator('[data-record-header] [data-state]').getAttribute('data-state'),
    'unverified',
  );
  const text = await readable(page);
  assert.match(text, /Hélène Daubrac attached evidence/);
  assert.ok(!text.includes(DIGEST), 'the digest is not on the page until asked for');
  assert.ok(!/\(\w+_\w+\)/.test(text), 'no code in brackets reaches the reader');
  await noSidewaysScroll(page, `the document page at ${width}px`);
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await page.waitForURL(`${origin}/documents/${DOCUMENT_ID}?verify=done`);
  await page.locator('[data-verify-outcome="done"]').waitFor();
  assert.equal(verifies.at(-1).recordId, DOCUMENT_ID);
  assert.equal(
    await page.locator('[data-record-header] [data-state]').getAttribute('data-state'),
    'verified',
  );
  await shoot(page, `document-verified-${width}`);
}

test(
  'one-click Verify on a record, and why not in words (SAS §24B)',
  { timeout: 600_000 },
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
            .setProtectedHeader({ alg: 'RS256', kid: 'verify-key' })
            .setIssuer(issuer)
            .setAudience(CLIENT_ID)
            .setSubject(SUBJECT)
            .setIssuedAt()
            .setExpirationTime('1h')
            .sign(privateKey);
          return json(response, 200, {
            access_token: 'verify-access-token',
            token_type: 'Bearer',
            expires_in: 3600,
            id_token: idToken,
          });
        }
        if (url.pathname === '/realms/kf/protocol/openid-connect/certs') {
          return json(response, 200, {
            keys: [{ ...jwk, use: 'sig', alg: 'RS256', kid: 'verify-key' }],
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
                assignments: [
                  { assignmentId: ROLE_ID, roleId: 'technical_authority', validTo: null },
                ],
                refused: null,
              },
            ],
          });
        }
        if (
          request.headers.authorization !== 'Bearer verify-access-token' ||
          request.headers['x-kf-organization'] !== ORGANIZATION_ID ||
          request.headers['x-kf-acting-role'] !== ROLE_ID
        ) {
          return json(response, 401, { error: 'unidentified', message: 'context refused' });
        }
        if (request.method === 'POST' && url.pathname === '/api/needs-you/verify') {
          const body = JSON.parse(await requestBody(request));
          verifies.push(body);
          if (body.recordId === MOVED) {
            return json(response, 409, {
              error: 'version_conflict',
              message: 'expected row_version 5, found 6',
            });
          }
          verified.add(body.recordId);
          return json(response, 201, {
            recordId: body.recordId,
            actionId: 'verify-action',
            replayed: false,
            basis: 'reviewed_individually',
          });
        }
        if (url.pathname === '/api/documents') return json(response, 200, { documents: [] });
        if (url.pathname === `/api/documents/${DOCUMENT_ID}`) return json(response, 200, DOCUMENT);
        const [, , kind, id, rest] = url.pathname.split('/');
        if (kind === 'objects' && RECORDS.has(id)) {
          if (rest === undefined) return json(response, 200, objectView(id));
          if (rest === 'verification') return json(response, 200, standing(id));
          if (rest === 'history') return json(response, 200, { objectId: id, events: HISTORY });
          if (rest === 'available-actions') {
            return json(response, 200, {
              objectId: id,
              objectType: 'controlled_document',
              state: 'draft',
              actions: [],
            });
          }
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

    const runtime = mkdtempSync(join(tmpdir(), 'kf-web-verify-'));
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
      const page = await (await browser.newContext()).newPage();
      page.setDefaultTimeout(60_000);

      await page.goto(`${webOrigin}/`);
      // One live assignment: sign-in lands on Home with no picker in between.
      await page.locator('.kf-landing').getByRole('link', { name: 'Sign in' }).click();
      await page.waitForURL(`${webOrigin}/`);

      for (const [width, height] of [
        [1280, 900],
        [390, 844],
      ]) {
        verified.clear();
        await page.setViewportSize({ width, height });
        await verifyOthers(page, webOrigin, width);
        await whyNot(page, webOrigin, width);
        await refused(page, webOrigin, width);
        await documentPage(page, webOrigin, width);
      }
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
