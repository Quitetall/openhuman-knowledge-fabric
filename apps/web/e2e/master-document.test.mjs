// The master document in a real browser (KF-ADR-0045; KF-SAS-RQ-267).
//
// A production build of the web application against a fixture OIDC provider and a fixture API
// whose /master-document answers as `kf-master-document-v2` does:
//
//   (a) the title block says whose view, as of when, what it covers and how many are withheld —
//       a count, never a name;
//   (b) the contents are by subject — the company, then a product, then a project — and each
//       subject reads in its parts, in the template's order;
//   (c) a citation links to its record and says its kind, state, revision, date and who verified
//       it, in words; a record that says something reads as prose, one that does not in a table;
//   (d) an open item, and one that needs the reader, are marked where they stand; the overview
//       says it is generated;
//   (e) no id, digest or snake-case code is on the page;
//   (f) "Show more" pages one part of one subject;
//   (g) at phone width (390 × 844) nothing scrolls sideways, and a printed page drops the
//       navigation;
//   (h) the first visit starts the reader's cursor, and the API is then asked what changed since
//       it: the title block counts it and the changed record is marked where it stands;
//   (i) Mark as read moves the cursor to the reading's own instant;
//   (j) both downloads arrive as files, asked of the API with this origin and the cursor.
//
// Run with the other browser tests: `pnpm --filter @kf/web test:browser`.

/* global document, getComputedStyle -- evaluated in the browser page, not in Node */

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
const SUBJECT = 'master-document-subject';
const ROLE_ID = '01900000-0000-7000-8000-0000000000d1';
const ORGANIZATION_ID = '01900000-0000-7000-8000-0000000000d2';
const PRODUCT_ID = '01900000-0000-7000-8000-0000000000d3';
const PROJECT_ID = '01900000-0000-7000-8000-0000000000d4';
const NCR_ID = '01900000-0000-7000-8000-0000000000d5';
const CI_ID = '01900000-0000-7000-8000-0000000000d6';
const WP_ID = '01900000-0000-7000-8000-0000000000d7';
const REQ_ID = '01900000-0000-7000-8000-0000000000d8';
const NEXT_ID = '01900000-0000-7000-8000-0000000000d9';
const OVERVIEW_ID = '01900000-0000-7000-8000-0000000000da';
const VERIFIER_ID = '01900000-0000-7000-8000-0000000000db';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const verified = {
  verified: true,
  basis: 'reviewed_individually',
  verifiedAt: '2026-12-01T09:00:00.000Z',
  verifiedBy: VERIFIER_ID,
  label: `verified reviewed individually by ${VERIFIER_ID} at 2026-12-01T09:00:00.000Z`,
};
const unverified = { verified: false, label: 'UNVERIFIED — nobody has checked this record' };

function citation(objectId, objectType, kind, title, state, overrides = {}) {
  return {
    objectId,
    objectType,
    kind,
    title,
    displayTitle: title,
    lifecycleState: state.toLowerCase().replace(/ /g, '_'),
    state,
    classification: 'internal',
    verification: unverified,
    checked: { verified: false, by: null, on: null, how: null },
    revision: 1,
    createdAt: '2026-11-02T08:00:00.000Z',
    updatedAt: '2026-12-03T10:00:00.000Z',
    text: [],
    facts: [],
    open: false,
    needs: null,
    change: null,
    ...overrides,
  };
}

const PRODUCT = citation(
  PRODUCT_ID,
  'product_system',
  'Product or System',
  'AeroValve AV-3000 — servo-valve hydraulique',
  'Active',
  { text: [{ label: 'Description', value: 'Servo-valve for primary flight controls.' }] },
);
const PROJECT = citation(
  PROJECT_ID,
  'initiative_project',
  'Initiative or Project',
  'Montée en cadence AV-3000 pour Aeronord (+30 %)',
  'Active',
);
const NCR = citation(NCR_ID, 'nonconformity', 'Nonconformity', 'Porosité alésage n°2', 'Open', {
  verification: verified,
  checked: {
    verified: true,
    by: 'Hélène Daubrac',
    on: '2026-12-01T09:00:00.000Z',
    how: 'reviewed individually',
  },
  revision: 3,
  text: [{ label: 'Description', value: 'Porosity found at the second bore during inspection.' }],
  facts: [{ label: 'Severity', value: 'Minor' }],
  open: true,
  needs: 'verify',
});

function documentBody(page) {
  const company = {
    key: 'organization',
    kind: 'company',
    title: 'Véracier SAS',
    subject: citation(ORGANIZATION_ID, 'organization', 'Organization', 'Véracier SAS', 'Active'),
    count: 2,
    open: 0,
    parts: [
      {
        id: 'purpose',
        title: 'Purpose',
        count: 1,
        open: 0,
        items: [
          citation(ORGANIZATION_ID, 'organization', 'Organization', 'Véracier SAS', 'Active'),
        ],
        next: null,
      },
      {
        id: 'requirements',
        title: 'Requirements',
        count: 1,
        open: 0,
        items: [
          citation(REQ_ID, 'requirement', 'Requirement', 'Taux de fuite', 'Approved', {
            text: [
              {
                label: 'Statement',
                value: 'The valve SHALL leak less than one drop a minute at rated pressure.',
              },
            ],
          }),
        ],
        next: null,
      },
    ],
  };
  const product = {
    key: PRODUCT_ID,
    kind: 'subject',
    title: PRODUCT.title,
    subject: PRODUCT,
    count: 4,
    open: 1,
    parts: [
      { id: 'purpose', title: 'Purpose', count: 1, open: 0, items: [PRODUCT], next: null },
      {
        id: 'design',
        title: 'Design and decisions',
        count: 1,
        open: 0,
        items: [
          citation(
            CI_ID,
            'configuration_item',
            'Configuration Item',
            'Corps de vanne',
            'Released',
            {
              facts: [
                { label: 'Part number', value: 'AV3-0001' },
                { label: 'Revision', value: 'C' },
              ],
            },
          ),
        ],
        next: null,
      },
      {
        id: 'open_issues',
        title: 'Open issues',
        count: 2,
        open: 1,
        items:
          page === 'open_issues'
            ? [citation(NEXT_ID, 'capa', 'CAPA', 'Action corrective fonderie', 'Closed')]
            : [NCR],
        next: page === 'open_issues' ? null : NCR_ID,
      },
    ],
  };
  const project = {
    key: PROJECT_ID,
    kind: 'subject',
    title: PROJECT.title,
    subject: PROJECT,
    count: 2,
    open: 0,
    parts: [
      { id: 'purpose', title: 'Purpose', count: 1, open: 0, items: [PROJECT], next: null },
      {
        id: 'current_state',
        title: 'Current state',
        count: 1,
        open: 0,
        items: [
          citation(
            WP_ID,
            'work_package',
            'Work Package',
            'Ligne d’usinage n°2 à Toulouse',
            'In progress',
          ),
        ],
        next: null,
      },
    ],
  };
  return {
    format: 'kf-master-document-v2',
    asOf: '2026-12-24T10:30:00.000Z',
    reader: { name: 'Hélène Daubrac', role: 'Chief executive', organization: 'Véracier SAS' },
    claim: {
      status: 'compiled',
      id: '01900000-0000-7000-8000-0000000000dc',
      compiledAt: '2026-11-28T10:00:00.000Z',
      lastCompiledAt: '2026-12-24T10:00:00.000Z',
      corpusDigest: 'c'.repeat(64),
      memberCount: 8,
      currency: 'current',
    },
    scope: { covers: 8, readable: 8, noLongerInScope: 0, withheld: 4 },
    needsYou: 1,
    open: 1,
    since: null,
    overview: {
      overview: { id: OVERVIEW_ID, title: 'What we are doing', verification: unverified },
      projection: { projectionDigest: 'e'.repeat(64) },
      sections: [
        {
          id: 'products',
          title: 'Products',
          statements: [
            {
              objectId: PRODUCT_ID,
              objectType: 'product_system',
              title: PRODUCT.title,
              lifecycleState: 'active',
              verification: verified,
              text: 'AeroValve AV-3000 — servo-valve hydraulique is a product.',
            },
          ],
          total: 1,
        },
      ],
      withheld: 0,
      statementCount: 1,
      corpusMemberCount: 8,
    },
    outline:
      page === 'open_issues'
        ? {
            status: 'ready',
            definition: { id: 'master_document', version: 1 },
            subjectsVersion: 1,
            digest: 'a'.repeat(64),
            subjects: [{ ...product, parts: [product.parts[2]] }],
          }
        : {
            status: 'ready',
            definition: { id: 'master_document', version: 1 },
            subjectsVersion: 1,
            digest: 'a'.repeat(64),
            subjects: [company, product, project],
          },
    catalogue: [],
  };
}

/** What the API says when asked `?since=`: the work package changed, one record left. */
function sinceMarked(body, since) {
  if (since === null) return body;
  const mark = (item) => (item.objectId === WP_ID ? { ...item, change: 'changed' } : item);
  return {
    ...body,
    since: { cursor: since, changed: 1, added: 0, left: 1 },
    outline: {
      ...body.outline,
      subjects: body.outline.subjects.map((subject) => ({
        ...subject,
        parts: subject.parts.map((part) => ({ ...part, items: part.items.map(mark) })),
      })),
    },
  };
}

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
  const deadline = Date.now() + 30_000;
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

test(
  'the master document reads as a document: by subject, cited, open items marked (KF-ADR-0045)',
  { timeout: 300_000 },
  async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = await exportJWK(publicKey);
    const codes = new Map();
    const reads = [];
    const exports = [];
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
          const idToken = await new SignJWT({ nonce: transaction.nonce, name: 'Hélène Daubrac' })
            .setProtectedHeader({ alg: 'RS256', kid: 'md-key' })
            .setIssuer(issuer)
            .setAudience(CLIENT_ID)
            .setSubject(SUBJECT)
            .setIssuedAt()
            .setExpirationTime('1h')
            .sign(privateKey);
          return json(response, 200, {
            access_token: 'md-access-token',
            token_type: 'Bearer',
            expires_in: 3600,
            id_token: idToken,
          });
        }
        if (url.pathname === '/realms/kf/protocol/openid-connect/certs') {
          return json(response, 200, {
            keys: [{ ...jwk, use: 'sig', alg: 'RS256', kid: 'md-key' }],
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
            personId: '01900000-0000-7000-8000-0000000000dd',
            organizations: [
              {
                organizationId: ORGANIZATION_ID,
                legalName: 'Véracier SAS',
                clearance: 'restricted',
                assignments: [{ assignmentId: ROLE_ID, roleId: 'ceo', validTo: null }],
                refused: null,
              },
            ],
          });
        }
        if (
          request.headers.authorization !== 'Bearer md-access-token' ||
          request.headers['x-kf-organization'] !== ORGANIZATION_ID ||
          request.headers['x-kf-acting-role'] !== ROLE_ID
        ) {
          return json(response, 401, { error: 'unidentified', message: 'context refused' });
        }
        // The sign-in confirms its one context by reading the documents (lib/session.ts).
        if (url.pathname === '/api/documents') return json(response, 200, { documents: [] });
        if (url.pathname === '/api/needs-you') {
          const none = { items: [], total: 0 };
          return json(response, 200, { toVerify: none, awaitingOthers: none, proposals: none });
        }
        if (url.pathname === '/api/master-document') {
          reads.push(Object.fromEntries(url.searchParams));
          const paged =
            url.searchParams.get('subject') === PRODUCT_ID &&
            url.searchParams.get('part') === 'open_issues';
          return json(
            response,
            200,
            sinceMarked(
              documentBody(paged ? 'open_issues' : undefined),
              url.searchParams.get('since'),
            ),
          );
        }
        if (url.pathname === '/api/master-document/export') {
          exports.push(Object.fromEntries(url.searchParams));
          const pdf = url.searchParams.get('format') === 'pdf';
          const body = pdf
            ? Buffer.from('%PDF-1.4\n% fixture\n%%EOF\n', 'latin1')
            : Buffer.from('# Master document — Véracier SAS\n', 'utf8');
          response.writeHead(200, {
            'content-type': pdf ? 'application/pdf' : 'text/markdown; charset=utf-8',
            'content-disposition': `attachment; filename="master-document-2026-12-24.${pdf ? 'pdf' : 'md'}"`,
            'content-length': body.length,
            'cache-control': 'private, no-store',
          });
          return response.end(body);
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

    const runtime = mkdtempSync(join(tmpdir(), 'kf-web-master-document-'));
    const declaration = join(WEB_ROOT, 'next-env.d.ts');
    const originalDeclaration = readFileSync(declaration);
    const secretPath = join(runtime, 'session-secret');
    writeFileSync(secretPath, `${Buffer.alloc(32, 7).toString('base64')}\n`, { mode: 0o600 });
    const distDir = `.next-e2e-${process.pid}`;
    const reused = process.env.KF_E2E_REUSE_BUILD === distDir;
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
      if (!reused) {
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
      const context = await browser.newContext({ acceptDownloads: true });
      const page = await context.newPage();
      const shoot = async (target, name) => {
        const dir = process.env.KF_E2E_SCREENSHOTS;
        if (dir) await target.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
      };

      await page.goto(`${webOrigin}/`);
      await page.locator('.kf-landing').getByRole('link', { name: 'Sign in' }).click();
      await page.waitForURL(`${webOrigin}/`);
      await page.goto(`${webOrigin}/master-document`);
      const main = page.locator('main');
      await main.getByRole('heading', { name: 'Véracier SAS', level: 1 }).waitFor();
      await shoot(page, 'master-document');

      // (a) The title block.
      const block = main.locator('.kf-md-titleblock');
      await block.getByText('Hélène Daubrac, Chief executive').waitFor();
      await block
        .getByText(/24 Dec 2026/)
        .first()
        .waitFor();
      assert.equal(await block.locator('[data-covers]').getAttribute('data-covers'), '8');
      // When it was last put together: the claim was first compiled on 28 November and put
      // together again, by a compilation that reused it, on 24 December (§58).
      assert.equal(
        await block.locator('[data-covers]').innerText(),
        '8 records, put together 24 Dec 2026',
      );
      const withheld = block.locator('[data-withheld]');
      assert.equal(await withheld.getAttribute('data-withheld'), '4');
      assert.match(await withheld.innerText(), /4 records you could be granted.*never named/);
      await block.getByText(/1 open · 1 need you/).waitFor();

      // (b) Contents by subject, company first; each subject's parts in the template's order.
      const contents = main.locator('nav.kf-md-contents > ol > li > a');
      assert.deepEqual(await contents.allInnerTexts(), [
        'Véracier SAS',
        'AeroValve AV-3000 — servo-valve hydraulique',
        'Montée en cadence AV-3000 pour Aeronord (+30 %)',
      ]);
      const subjects = await main
        .locator('section.kf-md-subject')
        .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-subject')));
      assert.deepEqual(subjects, ['organization', PRODUCT_ID, PROJECT_ID]);
      const product = main.locator(`section[data-subject="${PRODUCT_ID}"]`);
      const parts = await product
        .locator('section.kf-md-part')
        .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-part')));
      assert.deepEqual(parts, ['design', 'open_issues']);
      await product
        .locator('.kf-md-purpose')
        .getByText(/Servo-valve for primary flight/)
        .waitFor();

      // (c) A citation: a link to its record, kind and state, revision, date, who verified it.
      const ncr = product.locator(`article[data-record="${NCR_ID}"]`);
      assert.equal(
        await ncr.getByRole('link', { name: 'Porosité alésage n°2' }).getAttribute('href'),
        `/objects/${NCR_ID}`,
      );
      const source = await ncr.locator('.kf-md-source').innerText();
      for (const words of [
        'Nonconformity',
        'Open',
        'Revision 3',
        'Updated 3 Dec 2026',
        'Verified by Hélène Daubrac on 1 Dec 2026',
      ]) {
        assert.ok(source.includes(words), `${words} in ${source}`);
      }
      await ncr.getByText('Porosity found at the second bore during inspection.').waitFor();
      await ncr.locator('[data-state="verified"]').waitFor();
      // A record with nothing to say beyond its title reads in a table.
      const project = main.locator(`section[data-subject="${PROJECT_ID}"]`);
      await project.locator(`table.kf-md-table tr[data-record="${WP_ID}"]`).waitFor();

      // (d) Marks in place; the overview labelled generated.
      assert.equal(await ncr.getAttribute('data-needs'), 'verify');
      assert.equal(await ncr.getAttribute('data-open'), '');
      await ncr.locator('[data-mark="open"]').getByText('Open').waitFor();
      await ncr.locator('[data-mark="needs"]').getByText('Needs you: to verify').waitFor();
      await main.locator('[data-panel="overview"] [data-generated]').waitFor();
      assert.equal(
        await main
          .locator('section.kf-md-part[data-part="open_issues"] .kf-md-part-title')
          .innerText(),
        'Open issues (2, 1 open)',
      );

      // (e) No id, digest or code a person cannot read.
      const text = await main.innerText();
      assert.doesNotMatch(text, UUID);
      assert.doesNotMatch(text, /\b[0-9a-f]{16,}\b/);
      assert.doesNotMatch(text, /\b[a-z]+_[a-z_]+\b/);
      const titles = await main
        .locator('[title]')
        .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('title')));
      for (const title of titles) assert.doesNotMatch(title, UUID);

      // (f) Show more pages one part of one subject.
      await product.getByRole('link', { name: /Show more of open issues/ }).click();
      await page.waitForURL(/subject=/);
      const asked = reads.at(-1);
      assert.deepEqual(
        { subject: asked.subject, part: asked.part, after: asked.after },
        { subject: PRODUCT_ID, part: 'open_issues', after: NCR_ID },
      );
      await main.getByRole('link', { name: 'Action corrective fonderie' }).waitFor();
      await main.getByRole('link', { name: 'Back to the whole document' }).waitFor();

      // (g) Phone width and print.
      const phone = await context.newPage();
      await phone.setViewportSize({ width: 390, height: 844 });
      await phone.goto(`${webOrigin}/master-document`);
      await phone.locator('section.kf-md-subject').first().waitFor();
      await shoot(phone, 'master-document-phone');
      const overflow = await phone.evaluate(() => ({
        scroll: document.scrollingElement.scrollWidth,
        client: document.scrollingElement.clientWidth,
      }));
      assert.ok(
        overflow.scroll <= overflow.client,
        `the master document at 390px scrolls sideways: ${overflow.scroll} > ${overflow.client}`,
      );
      const cell = await phone
        .locator(`tr[data-record="${WP_ID}"] td`)
        .first()
        .evaluate((node) => getComputedStyle(node).display);
      assert.equal(cell, 'block', 'a table row stacks at phone width');
      await phone.emulateMedia({ media: 'print' });
      assert.equal(
        await phone.locator('header.kf-masthead').evaluate((n) => getComputedStyle(n).display),
        'none',
      );
      assert.equal(
        await phone
          .locator('.kf-md-actions')
          .first()
          .evaluate((n) => getComputedStyle(n).display),
        'none',
      );
      await phone.close();

      // (h) The first visit started the cursor at the reading's instant; the next reading asks
      // what changed since it, counts it, and marks the changed record in place.
      const AS_OF = '2026-12-24T10:30:00.000Z';
      // Scoped to the page's path: asked at the origin's root, the jar would not return it.
      const cursorCookie = async () =>
        (await context.cookies(`${webOrigin}/master-document`)).find((c) =>
          c.name.startsWith('kf-md-read-'),
        );
      for (let i = 0; i < 100 && (await cursorCookie()) === undefined; i += 1) await delay(100);
      const cookie = await cursorCookie();
      assert.ok(cookie, 'the first visit sets the read cursor');
      assert.equal(decodeURIComponent(cookie.value), AS_OF);
      assert.equal(cookie.httpOnly, true);
      assert.doesNotMatch(cookie.name, UUID);
      await page.goto(`${webOrigin}/master-document`);
      const since = main.locator('.kf-md-titleblock [data-since-changed]');
      await since.waitFor();
      assert.equal(reads.at(-1).since, AS_OF);
      assert.equal(await since.getAttribute('data-since-changed'), '1');
      assert.match(await since.innerText(), /1 changed, 0 added.*1 no longer in it/);
      const changed = main.locator(`[data-record="${WP_ID}"]`).first();
      assert.equal(await changed.getAttribute('data-change'), 'changed');
      await changed
        .locator('[data-mark="change"]')
        .getByText('Changed since you last read')
        .waitFor();

      // (i) Mark as read: the cursor moves to the instant of the reading shown.
      await context.addCookies([{ ...cookie, value: '2026-12-01T00:00:00.000Z' }]);
      await page.goto(`${webOrigin}/master-document`);
      await main.getByRole('button', { name: 'Mark as read' }).click();
      await page.waitForURL(/read=1/);
      await main.locator('[data-marked-read]').waitFor();
      assert.equal(decodeURIComponent((await cursorCookie()).value), AS_OF);

      // (j) Both downloads, asked of the API with this deployment's origin and the cursor.
      for (const [format, name, head] of [
        ['pdf', 'PDF', '%PDF-'],
        ['markdown', 'Markdown', '# Master document'],
      ]) {
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          main.locator(`a[data-download="${format}"]`).getByText(name).click(),
        ]);
        assert.equal(
          download.suggestedFilename(),
          `master-document-2026-12-24.${format === 'pdf' ? 'pdf' : 'md'}`,
        );
        const file = await download.path();
        assert.ok(readFileSync(file).toString('utf8').startsWith(head), `${format} file`);
        assert.deepEqual(exports.at(-1), { format, base: webOrigin, since: AS_OF });
      }
    } finally {
      await browser?.close();
      if (web !== undefined) await stopChild(web);
      fixture.close();
      writeFileSync(declaration, originalDeclaration);
      if (!reused) rmSync(join(WEB_ROOT, distDir), { recursive: true, force: true });
      rmSync(runtime, { recursive: true, force: true });
    }
  },
);
