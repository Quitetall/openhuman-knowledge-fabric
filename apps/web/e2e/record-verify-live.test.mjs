/**
 * One-click Verify on a record's own page, against a real stack: Keycloak's login form, the web's
 * server action, `POST /needs-you/verify`, `verify_record`'s checks and the database's own
 * separation of duty. At phone width (390 × 844):
 *
 *   - the group finance director records two notes from /capture;
 *   - the group technical director, who acts with technical authority, opens the first and
 *     verifies it with one click; the page then says it was checked, by her name;
 *   - the finance director opening the second, his own, sees no button and is told someone else
 *     has to check it;
 *   - the chief executive, who does not act with that authority, sees no button and is told why.
 *
 * Opt-in only (`KF_RECORD_VERIFY_LIVE=1`), like veracier-live.test.mjs: it needs a stack with the
 * Véracier sample loaded and the persona passwords on this machine. Passwords are read from the
 * personas file and typed into Keycloak's form; they are never logged or put in an assertion
 * message.
 */

/* global document */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const LIVE = process.env.KF_RECORD_VERIFY_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/, '');
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
// The author reads organization-wide (a group director). An entity-scoped author would open their
// own internal note too, by its author grant (REQ-280; author-reads-live.test.mjs).
const AUTHOR = 'antoine.morel';
const VERIFIER = 'farida.benziane';
const NO_AUTHORITY = 'helene.daubrac';
const STEP_TIMEOUT = 30_000;

function password(username) {
  for (const line of readFileSync(PERSONAS, 'utf8').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [name, secret] = line.split('\t');
    if (name === username && secret) return secret;
  }
  throw new Error(`no password for ${username} in the personas file`);
}

/** Sign in through Keycloak's own form, choosing the context the picker preselects. */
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

/** Record a note from /capture; answers the new observation's page. */
async function captureNote(page, body) {
  await page.goto(`${WEB}/capture`);
  await page.getByRole('heading', { name: 'Quick note' }).waitFor();
  await page.getByLabel('What happened').fill(body);
  await page.getByRole('button', { name: 'Record observation' }).click();
  const recorded = page.locator('[data-observation]');
  await shows(page, recorded, 'the recorded observation');
  const href = await recorded.locator('a').first().getAttribute('href');
  assert.match(href ?? '', /^\/objects\/[0-9a-f-]{36}$/);
  return href;
}

async function noSidewaysScroll(page, what) {
  const overflow = await page.evaluate(() => ({
    scroll: document.scrollingElement.scrollWidth,
    client: document.scrollingElement.clientWidth,
  }));
  assert.ok(overflow.scroll <= overflow.client, `${what} scrolls sideways`);
}

/** Open a record and wait for its Verify section, refreshing a stale master record on the way. */
async function openRecord(page, href) {
  await page.goto(`${WEB}${href}`);
  await shows(page, page.locator('[data-record-verify]'), 'the record’s Verification section');
  return page.locator('main').innerText();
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
  'live: a technical authority verifies with one click; the author and a non-authority are told why',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_RECORD_VERIFY_LIVE=1 with the Véracier sample loaded',
    timeout: 300_000,
  },
  async () => {
    const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
    const launch = { headless: true };
    if (process.env.KF_BROWSER_EXECUTABLE)
      launch.executablePath = process.env.KF_BROWSER_EXECUTABLE;
    const browser = await playwright.chromium.launch(launch);
    try {
      const stamp = new Date().toISOString();
      const author = await signIn(browser, AUTHOR);
      const first = await captureNote(author.page, `Banc 4 : rail mesuré à 3,31 V (${stamp}, a)`);
      const second = await captureNote(author.page, `Banc 4 : rail mesuré à 3,30 V (${stamp}, b)`);

      // The author: their own record, no button, and why.
      const own = await openRecord(author.page, second);
      assert.equal(
        await author.page.getByRole('button', { name: 'Verify', exact: true }).count(),
        0,
        'no Verify button on your own record',
      );
      assert.ok(own.includes('You added this record, or an agent added it for you'));
      await noSidewaysScroll(author.page, 'an own record at 390px');
      await author.context.close();

      // Technical authority: one click.
      const verifier = await signIn(browser, VERIFIER);
      await openRecord(verifier.page, first);
      await verifier.page.getByRole('button', { name: 'Verify', exact: true }).click();
      await verifier.page.waitForURL(`${WEB}${first}?verify=**`, { timeout: 60_000 });
      assert.equal(
        new URL(verifier.page.url()).searchParams.get('verify'),
        'done',
        'the verification was accepted',
      );
      await shows(
        verifier.page,
        verifier.page.locator('[data-verify="verified"]'),
        'who checked it',
      );
      assert.match(
        await verifier.page.locator('[data-verify="verified"]').innerText(),
        /^Checked by .+ on /,
      );
      assert.equal(
        await verifier.page.locator('header [data-state]').first().getAttribute('data-state'),
        'verified',
      );
      await noSidewaysScroll(verifier.page, 'a verified record at 390px');
      await verifier.context.close();

      // No verifying authority: no button, and why.
      const reader = await signIn(browser, NO_AUTHORITY);
      const text = await openRecord(reader.page, second);
      assert.equal(
        await reader.page.getByRole('button', { name: 'Verify', exact: true }).count(),
        0,
        'no Verify button without the authority',
      );
      assert.ok(text.includes('Only someone acting with technical authority can verify records'));
      await reader.context.close();
    } finally {
      await browser.close();
    }
  },
);
