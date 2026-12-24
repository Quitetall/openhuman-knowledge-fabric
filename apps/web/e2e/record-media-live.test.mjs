/**
 * A photo and a voice note captured on a phone, then seen and heard on their records, against a
 * real stack: Keycloak's login form, `/capture`, `POST /ingest`, the object store, the API's
 * source route and the web's authorized proxy in front of it. At phone width (390 × 844):
 *
 *   - a PNG chosen in the photo field and a voice note recorded from the browser's (fake)
 *     microphone are recorded as one observation;
 *   - the photo's record shows the photo itself, decoded at its real size and fitted to the page,
 *     with the record's title as its alternative text, served inline as `image/png`;
 *   - the voice note's record plays the recording in the page;
 *   - neither page scrolls sideways.
 *
 * The capturer is a group director (`KF_RECORD_MEDIA_PERSONA`, default antoine.morel), who can
 * read the internal records a capture makes.
 *
 * Opt-in only (`KF_RECORD_MEDIA_LIVE=1`), like veracier-live.test.mjs: it needs a stack with the
 * Véracier sample loaded and the persona passwords on this machine. Passwords are read from the
 * personas file and typed into Keycloak's form; they are never logged or put in an assertion
 * message.
 */

/* global document, setTimeout, clearTimeout */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import test from 'node:test';

const LIVE = process.env.KF_RECORD_MEDIA_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/, '');
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
// A group director: reading organization-wide up to restricted covers the internal records a
// capture makes. An entity-scoped person reads only `public` organization-wide, so the records
// they capture are not theirs to open (reported; a question for the access model, not this page).
const PERSONA = process.env.KF_RECORD_MEDIA_PERSONA ?? 'antoine.morel';
const STEP_TIMEOUT = 30_000;

function password(username) {
  for (const line of readFileSync(PERSONAS, 'utf8').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [name, secret] = line.split('\t');
    if (name === username && secret) return secret;
  }
  throw new Error(`no password for ${username} in the personas file`);
}

/** A real PNG in one colour chosen at random, so each run stores a new photo. */
function png(width, height) {
  const colour = randomBytes(3);
  const row = Buffer.alloc(width * 3 + 1);
  for (let x = 0; x < width; x += 1) row.set(colour, 1 + x * 3);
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

/** Sign in through Keycloak's own form, choosing the context the picker preselects. */
async function signIn(browser, username) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  context.setDefaultTimeout(STEP_TIMEOUT);
  context.setDefaultNavigationTimeout(STEP_TIMEOUT);
  await context.grantPermissions(['microphone'], { origin: WEB });
  const page = await context.newPage();
  await page.goto(`${WEB}/capture`);
  if (!page.url().startsWith(WEB)) {
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(password(username));
    await page.locator('#kc-login').click();
  }
  await page.waitForURL((url) => url.href.startsWith(WEB) && !url.pathname.startsWith('/auth/'));
  if (new URL(page.url()).pathname === '/session/select') {
    const picker = page.locator('form[action="/auth/context"]:has(input[type="radio"])');
    await picker.waitFor();
    const checked = picker.locator('input[type="radio"][name="actingRoleId"]:checked');
    if ((await checked.count()) === 0) {
      await picker.locator('input[type="radio"][name="actingRoleId"]').first().check();
    }
    await picker.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/session/'));
  }
  return { context, page };
}

async function noSidewaysScroll(page, what) {
  const overflow = await page.evaluate(() => ({
    scroll: document.scrollingElement.scrollWidth,
    client: document.scrollingElement.clientWidth,
  }));
  assert.ok(overflow.scroll <= overflow.client, `${what} scrolls sideways`);
}

/** Wait for what a page should show; when it doesn't, say what the page showed instead. */
async function shows(page, locator, what, timeout = 60_000) {
  try {
    await locator.waitFor({ timeout });
  } catch (error) {
    const path = new URL(page.url()).pathname;
    const text = (
      await page
        .locator('body')
        .innerText()
        .catch(() => '')
    ).replace(/\s+/g, ' ');
    throw new Error(`${what} did not appear on ${path}; the page said: ${text.slice(0, 600)}`, {
      cause: error,
    });
  }
}

test(
  'live: a phone capture’s photo is shown and its voice note plays on their records',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_RECORD_MEDIA_LIVE=1 with the Véracier sample loaded',
    timeout: 240_000,
  },
  async () => {
    const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
    const launch = {
      headless: true,
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    };
    if (process.env.KF_BROWSER_EXECUTABLE)
      launch.executablePath = process.env.KF_BROWSER_EXECUTABLE;
    const browser = await playwright.chromium.launch(launch);
    try {
      const { page } = await signIn(browser, PERSONA);
      await page.goto(`${WEB}/capture`);
      await page.getByRole('heading', { name: 'Quick note' }).waitFor();
      const name = `live-photo-${Date.now()}.png`;
      await page
        .getByLabel('Photo', { exact: true })
        .setInputFiles({ name, mimeType: 'image/png', buffer: png(1200, 900) });
      await page.getByRole('button', { name: 'Record a voice note' }).click();
      await page.getByText(/Recording 0:0[2-9]/).waitFor({ timeout: 15_000 });
      await page.getByRole('button', { name: 'Stop recording' }).click();
      await page.locator('audio').waitFor();
      await page.getByRole('button', { name: 'Record observation' }).click();
      await shows(page, page.locator('[data-observation]'), 'the recorded observation');

      const photoHref = await page.locator('[data-attached="photo"] a').getAttribute('href');
      const voiceHref = await page.locator('[data-attached="voice"] a').getAttribute('href');
      assert.match(photoHref ?? '', /^\/objects\//);
      assert.match(voiceHref ?? '', /^\/objects\//);

      await page.goto(`${WEB}${photoHref}`);
      const img = page.locator('[data-media-preview="photo"] img');
      await shows(page, img, 'the photo');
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
      assert.equal(shown.natural, 1200, 'the stored photo decodes at its own size');
      assert.ok(shown.width > 0 && shown.width < shown.viewport, 'the photo fits a phone screen');
      assert.equal(shown.alt, `Photo: ${name}`, 'the alt text is the record’s title');
      const served = await page.evaluate(async (src) => {
        const response = await globalThis.fetch(src);
        return {
          status: response.status,
          type: response.headers.get('content-type'),
          disposition: response.headers.get('content-disposition'),
        };
      }, shown.src);
      assert.equal(served.status, 200);
      assert.equal(served.type, 'image/png');
      assert.match(served.disposition ?? '', /^inline/);
      await noSidewaysScroll(page, 'the photo record at 390px');

      await page.goto(`${WEB}${voiceHref}`);
      const audio = page.locator('[data-media-preview="voice"] audio');
      await shows(page, audio, 'the voice note’s player');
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
                resolve(element.currentTime);
              }
            });
            element.play().catch(reject);
          }),
      );
      assert.ok(played > 0, 'the voice note plays on its record');
      await noSidewaysScroll(page, 'the voice record at 390px');
    } finally {
      await browser.close();
    }
  },
);
