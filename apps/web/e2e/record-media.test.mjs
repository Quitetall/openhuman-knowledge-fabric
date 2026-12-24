// A record's own file, shown on its page in a real browser (SAS §24B; KF-SAS-RQ-273).
//
// A production build of the web application against a fixture OIDC provider and a fixture API
// standing in for the Fabric. At desktop width and at phone width (390 × 844):
//
//   (a) a photo record shows the photo itself, decoded, no wider than the page, with the
//       record's title as its alternative text — and its digest and media type are not on the
//       page until "File details" is opened;
//   (b) a voice-note record plays in the page, and a byte-range request like the one Safari on an
//       iPhone opens with (it plays nothing without ranges) crosses the web's authorized proxy
//       to the API and comes back partial;
//   (c) a photo the browser cannot decode (HEIC on Chromium) is replaced by a plain sentence,
//       never a broken frame;
//   (d) a PDF shows the text read from it; one whose text could not be read says so plainly;
//   (e) every one of those pages scrolls vertically only.
//
// Every byte of every file comes through `/documents/:id/source`, the same proxy a download
// uses; the fixture refuses any other path to it. What the API answers (inline media types,
// byte ranges, the parsed text) is apps/api/src/routes/documents-source.test.ts. Run with the
// other browser tests: `pnpm --filter @kf/web test:browser`.

/* global document, fetch, setTimeout, clearTimeout */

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
import { crc32, deflateSync } from 'node:zlib';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLIENT_ID = 'knowledge-fabric-web';
const SUBJECT = 'media-subject';
const ROLE_ID = '01900000-0000-7000-8000-0000000000e1';
const ORGANIZATION_ID = '01900000-0000-7000-8000-0000000000e2';
const PERSON_ID = '01900000-0000-7000-8000-0000000000e3';
const PHOTO_ID = '01900000-0000-7000-8000-0000000000e4';
const VOICE_ID = '01900000-0000-7000-8000-0000000000e5';
const HEIC_ID = '01900000-0000-7000-8000-0000000000e6';
const PDF_ID = '01900000-0000-7000-8000-0000000000e7';
const SCAN_ID = '01900000-0000-7000-8000-0000000000e8';

/** A real PNG, `width` × `height`, one colour: wide enough that a phone must scale it down. */
function png(width, height) {
  const row = Buffer.alloc(width * 3 + 1);
  for (let x = 0; x < width; x += 1) row.set([0x2e, 0x6d, 0xa4], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A real WAV: one second of a 440 Hz tone, 8 kHz mono 16-bit PCM. */
function wav() {
  const rate = 8000;
  const samples = Buffer.alloc(rate * 2);
  for (let i = 0; i < rate; i += 1) {
    samples.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + samples.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

const PHOTO_WIDTH = 1600;
const FILES = new Map([
  [
    PHOTO_ID,
    { title: 'Photo: leak under press 4', type: 'image/png', bytes: png(PHOTO_WIDTH, 1200) },
  ],
  [VOICE_ID, { title: 'Voice note: hall B walk-round', type: 'audio/wav', bytes: wav() }],
  [HEIC_ID, { title: 'Photo: IMG_0042.heic', type: 'image/heic', bytes: randomBytes(512) }],
  [
    PDF_ID,
    { title: 'Rapport annuel 2025', type: 'application/pdf', bytes: Buffer.from('%PDF-1.4\n') },
  ],
  [
    SCAN_ID,
    { title: 'Scanned delivery note', type: 'application/pdf', bytes: Buffer.from('%PDF-1.4\n') },
  ],
]);
const PARSED = new Map([
  [
    PDF_ID,
    { recordId: PDF_ID, text: 'Rapport annuel\n\nÉmissions de carbone : 12 t', truncated: false },
  ],
  [SCAN_ID, { recordId: SCAN_ID, text: null, truncated: false }],
]);
const ranges = new Map();

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The Object View the API answers for one artifact record. */
function objectView(id) {
  const file = FILES.get(id);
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
              objectType: 'artifact',
              classification: 'internal',
              contentDigest: 'd'.repeat(64),
              itemState: 'included',
              title: file.title,
              content: {
                'content.artifact_version': [
                  {
                    sha256: sha256(file.bytes),
                    media_type: file.type,
                    size_bytes: file.bytes.length,
                    version_no: 1,
                    revision_label: null,
                  },
                ],
              },
            },
          ],
        },
      ],
      edges: [],
    },
    facets: {},
  };
}

/** The API's source answer: the whole file, or the one byte range asked for. */
function source(request, response, id) {
  const file = FILES.get(id);
  const range = request.headers.range;
  if (range !== undefined) ranges.set(id, [...(ranges.get(id) ?? []), range]);
  const headers = {
    'content-type': file.type,
    'content-disposition': `inline; filename="file"`,
    'accept-ranges': 'bytes',
    etag: `"sha256:${sha256(file.bytes)}"`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-store',
  };
  const match = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
  if (match !== null) {
    const start = Number(match[1]);
    const end =
      match[2] === '' ? file.bytes.length - 1 : Math.min(Number(match[2]), file.bytes.length - 1);
    const part = file.bytes.subarray(start, end + 1);
    response.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${file.bytes.length}`,
      'content-length': part.length,
    });
    return response.end(part);
  }
  response.writeHead(200, { ...headers, 'content-length': file.bytes.length });
  return response.end(file.bytes);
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

/** (a) The photo, decoded and fitted to the page; its identifiers only on request. */
async function photo(page, origin, width) {
  await page.goto(`${origin}/objects/${PHOTO_ID}`);
  const img = page.locator('[data-media-preview="photo"] img');
  await img.waitFor();
  await page.waitForFunction(
    () => document.querySelector('[data-media-preview="photo"] img')?.complete === true,
  );
  const shown = await img.evaluate((element) => ({
    natural: element.naturalWidth,
    width: element.getBoundingClientRect().width,
    viewport: document.documentElement.clientWidth,
    alt: element.getAttribute('alt'),
    src: element.getAttribute('src'),
  }));
  assert.equal(shown.natural, PHOTO_WIDTH, `the photo decodes at ${width}px`);
  assert.ok(
    shown.width > 0 && shown.width < shown.viewport,
    `the photo fits the page at ${width}px`,
  );
  assert.equal(shown.alt, 'Photo: leak under press 4', 'the alt text is the record’s title');
  assert.equal(shown.src, `/documents/${PHOTO_ID}/source?disposition=inline`);
  const visible = await page.locator('main').innerText();
  const digest = sha256(FILES.get(PHOTO_ID).bytes);
  assert.ok(!visible.includes(digest.slice(0, 16)), 'no digest is on the page until asked for');
  assert.ok(!visible.includes('image/png'), 'no media type is on the page until asked for');
  assert.match(visible, /Photo \(PNG\)/);
  await page.locator('[data-artifact-details] summary').click();
  assert.ok((await page.locator('[data-artifact-details]').innerText()).includes(digest));
  await noSidewaysScroll(page, `the photo record at ${width}px`);
  await shoot(page, `record-photo-${width}`);
}

/** (b) The voice note plays, and a range request crosses the proxy. */
async function voice(page, origin, width) {
  ranges.delete(VOICE_ID);
  await page.goto(`${origin}/objects/${VOICE_ID}`);
  const audio = page.locator('[data-media-preview="voice"] audio');
  await audio.waitFor();
  assert.equal(await audio.getAttribute('aria-label'), 'Voice note: hall B walk-round');
  const played = await audio.evaluate(
    (element) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`stuck: readyState ${element.readyState}`)),
          20_000,
        );
        element.addEventListener('timeupdate', () => {
          if (element.currentTime > 0) {
            clearTimeout(timer);
            resolve({ duration: element.duration, time: element.currentTime });
          }
        });
        element.play().catch(reject);
      }),
  );
  assert.ok(Math.abs(played.duration - 1) < 0.05, `the voice note is a second long at ${width}px`);
  assert.ok(played.time > 0, `the voice note plays at ${width}px`);
  // Chromium fetches a file this small whole, so the page asks for a range the way Safari
  // opens a media load (bytes=0-1), signed in as the person, through the same path.
  const partial = await page.evaluate(
    async (src) => {
      const response = await fetch(src, { headers: { range: 'bytes=0-1' } });
      return {
        status: response.status,
        contentRange: response.headers.get('content-range'),
        acceptRanges: response.headers.get('accept-ranges'),
        length: (await response.arrayBuffer()).byteLength,
      };
    },
    await audio.getAttribute('src'),
  );
  assert.deepEqual(
    partial,
    {
      status: 206,
      contentRange: `bytes 0-1/${FILES.get(VOICE_ID).bytes.length}`,
      acceptRanges: 'bytes',
      length: 2,
    },
    `a byte range comes back partial through the proxy at ${width}px`,
  );
  assert.ok(
    (ranges.get(VOICE_ID) ?? []).includes('bytes=0-1'),
    'the range reaches the API through the proxy',
  );
  const box = await audio.evaluate((element) => element.getBoundingClientRect().width);
  assert.ok(box <= (await page.evaluate(() => document.documentElement.clientWidth)));
  await noSidewaysScroll(page, `the voice record at ${width}px`);
  await shoot(page, `record-voice-${width}`);
}

/** (c) A photo this browser cannot decode is a sentence, not a broken frame. */
async function undecodable(page, origin, width) {
  await page.goto(`${origin}/objects/${HEIC_ID}`);
  await page.locator('[data-media-preview="unsupported"]').waitFor();
  assert.match(
    await page.locator('[data-media-preview="unsupported"]').innerText(),
    /This browser can’t show this photo\. Download it to see it\./,
  );
  assert.equal(await page.locator('[data-media-preview="photo"] img').count(), 0);
  await page.locator('a[data-artifact-link="download"]').waitFor();
  await noSidewaysScroll(page, `the HEIC record at ${width}px`);
}

/** (d) A PDF's read text, and a scan's plain statement that none could be read. */
async function pdfText(page, origin, width) {
  await page.goto(`${origin}/objects/${PDF_ID}`);
  const read = page.locator('[data-artifact-text="parsed"]');
  await read.waitFor();
  const text = await read.innerText();
  assert.match(text, /Text read from this file/);
  assert.match(text, /Émissions de carbone : 12 t/);
  await noSidewaysScroll(page, `the PDF record at ${width}px`);
  await page.goto(`${origin}/objects/${SCAN_ID}`);
  const unread = page.locator('[data-artifact-text="unread"]');
  await unread.waitFor();
  assert.match(await unread.innerText(), /couldn’t be read, so search finds it by its name only/);
  await noSidewaysScroll(page, `the scanned PDF record at ${width}px`);
  await shoot(page, `record-scan-${width}`);
}

test(
  'a record shows its photo, plays its voice note, and says what it read (SAS §24B)',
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
            .setProtectedHeader({ alg: 'RS256', kid: 'media-key' })
            .setIssuer(issuer)
            .setAudience(CLIENT_ID)
            .setSubject(SUBJECT)
            .setIssuedAt()
            .setExpirationTime('1h')
            .sign(privateKey);
          return json(response, 200, {
            access_token: 'media-access-token',
            token_type: 'Bearer',
            expires_in: 3600,
            id_token: idToken,
          });
        }
        if (url.pathname === '/realms/kf/protocol/openid-connect/certs') {
          return json(response, 200, {
            keys: [{ ...jwk, use: 'sig', alg: 'RS256', kid: 'media-key' }],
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
          request.headers.authorization !== 'Bearer media-access-token' ||
          request.headers['x-kf-organization'] !== ORGANIZATION_ID ||
          request.headers['x-kf-acting-role'] !== ROLE_ID
        ) {
          return json(response, 401, { error: 'unidentified', message: 'context refused' });
        }
        if (url.pathname === '/api/documents') return json(response, 200, { documents: [] });
        const [, , kind, id, rest] = url.pathname.split('/');
        if (kind === 'objects' && FILES.has(id) && rest === undefined) {
          return json(response, 200, objectView(id));
        }
        if (kind === 'objects' && PARSED.has(id) && rest === 'text') {
          return json(response, 200, PARSED.get(id));
        }
        if (
          kind === 'documents' &&
          FILES.has(id) &&
          rest === 'source' &&
          url.searchParams.get('disposition') === 'inline'
        ) {
          return source(request, response, id);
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

    const runtime = mkdtempSync(join(tmpdir(), 'kf-web-media-'));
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
      // Playing without a click: the test asks the element to play, as a person's tap would.
      const launch = { headless: true, args: ['--autoplay-policy=no-user-gesture-required'] };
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
        await page.setViewportSize({ width, height });
        await photo(page, webOrigin, width);
        await voice(page, webOrigin, width);
        await undecodable(page, webOrigin, width);
        await pdfText(page, webOrigin, width);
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
