/**
 * A person opens what they themselves added (REQ-280), against a real stack: Keycloak's login
 * form, `/capture`, `POST /capture/observation`, `POST /ingest`, the dispatcher's author grant and
 * the record pages that read through it. At phone width (390 × 844):
 *
 *   - an entity-scoped person (`KF_AUTHOR_READS_PERSONA`, default youssef.amrani: reads `public`
 *     organization-wide, cleared to `internal`) writes a note, attaches a photo at the form's
 *     default (`internal`), and records it;
 *   - the observation's page and the photo's page each open as the record, titled, and neither
 *     scrolls sideways — before REQ-280 both answered "Record not found";
 *   - a colleague with the same reach and no grant (`KF_AUTHOR_READS_COLLEAGUE`, default
 *     mathieu.roux) opening the same two links is told there is no such record.
 *
 * Opt-in only (`KF_AUTHOR_READS_LIVE=1`), like veracier-live.test.mjs: it needs a stack with the
 * Véracier sample loaded and the persona passwords on this machine. Passwords are read from the
 * personas file and typed into Keycloak's form; they are never logged or put in an assertion
 * message.
 */

/* global document */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import test from 'node:test';

const LIVE = process.env.KF_AUTHOR_READS_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/, '');
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
const AUTHOR = process.env.KF_AUTHOR_READS_PERSONA ?? 'youssef.amrani';
const COLLEAGUE = process.env.KF_AUTHOR_READS_COLLEAGUE ?? 'mathieu.roux';
const STEP_TIMEOUT = 30_000;
const NOT_FOUND = 'Record not found';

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

/** Sign in at phone width through Keycloak's own form, choosing the context the picker preselects. */
async function signIn(browser, username) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  context.setDefaultTimeout(STEP_TIMEOUT);
  context.setDefaultNavigationTimeout(STEP_TIMEOUT);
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

/**
 * Open a record page and return its heading. A typed address is the person's own navigation, so a
 * stale master record is refreshed without a click; the button is pressed if the page asks anyway.
 */
async function openRecord(page, href) {
  await page.goto(`${WEB}${href}`);
  const heading = page.locator('main h1').first();
  await shows(page, heading, `the page at ${href}`);
  if ((await heading.innerText()) === 'Your master record is out of date') {
    await page
      .getByRole('button', { name: 'Refresh my master record and view this object' })
      .click();
    await page.waitForURL(`${WEB}${href}`);
    await shows(page, heading, `the page at ${href} after refreshing`);
  }
  return (await heading.innerText()).trim();
}

test(
  'live: an entity-scoped person opens the note and photo they captured; a colleague cannot',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_AUTHOR_READS_LIVE=1 with the Véracier sample loaded',
    timeout: 300_000,
  },
  async () => {
    const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
    const launch = { headless: true };
    if (process.env.KF_BROWSER_EXECUTABLE)
      launch.executablePath = process.env.KF_BROWSER_EXECUTABLE;
    const browser = await playwright.chromium.launch(launch);
    try {
      const author = await signIn(browser, AUTHOR);
      const { page } = author;
      await page.goto(`${WEB}/capture`);
      await page.getByRole('heading', { name: 'Quick note' }).waitFor();
      const stamp = Date.now();
      const title = `Poste 3, bobine ${stamp}: sertissage hors tolérance`;
      await page.getByLabel('What happened').fill(`${title}\nLot mis de côté pour la qualité.`);
      const photo = `live-author-${stamp}.png`;
      await page
        .getByLabel('Photo', { exact: true })
        .setInputFiles({ name: photo, mimeType: 'image/png', buffer: png(640, 480) });
      await page.getByRole('button', { name: 'Record observation' }).click();
      await shows(page, page.locator('[data-observation]'), 'the recorded observation');

      const noteHref = await page
        .locator('[data-observation] a[href^="/objects/"]')
        .first()
        .getAttribute('href');
      const photoHref = await page.locator('[data-attached="photo"] a').getAttribute('href');
      assert.match(noteHref ?? '', /^\/objects\//);
      assert.match(photoHref ?? '', /^\/objects\//);

      assert.equal(await openRecord(page, noteHref), title, 'the author opens their note');
      await noSidewaysScroll(page, 'the note at 390px');
      const photoHeading = await openRecord(page, photoHref);
      assert.notEqual(photoHeading, NOT_FOUND, 'the author opens their photo');
      await noSidewaysScroll(page, 'the photo record at 390px');
      await author.context.close();

      const colleague = await signIn(browser, COLLEAGUE);
      assert.equal(
        await openRecord(colleague.page, noteHref),
        NOT_FOUND,
        'a colleague with the same reach does not read the note',
      );
      assert.equal(
        await openRecord(colleague.page, photoHref),
        NOT_FOUND,
        'a colleague with the same reach does not read the photo',
      );
      await colleague.context.close();
    } finally {
      await browser.close();
    }
  },
);
