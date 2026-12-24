/**
 * The owner's done-when rule against a live Véracier stack: "No page in the navigation is a stub,
 * a dead end, a raw error or a data dump" — walked in a real browser, through the real realm, as
 * a person with the widest reach, at desktop width and at 390 px.
 *
 * Opt-in (`KF_DONE_WHEN_LIVE=1`, as veracier-live.test.mjs is by its own): it needs the fixture stack running and
 * the persona passwords on this machine. Every page the primary navigation offers (the "More" menu
 * included) is opened and held to house-rule.mjs: a main region, no sideways scroll, and no raw
 * id, digest, snake_case code, error or JSON in anything a person can see. Every failing page is
 * reported at once, by path and offence, so one run lists everything left to fix. Before the walk
 * the check is shown to fail on an offence planted in a live page, so a green walk is not a check
 * that could not fail.
 *
 *   KF_DONE_WHEN_LIVE=1 KF_VERACIER_WEB=http://localhost:3900 \
 *     KF_VERACIER_PERSONAS=<file> node --test e2e/done-when-live.test.mjs
 *
 * Passwords are read from the personas file and typed into Keycloak's form; they are never logged
 * or put in an assertion message.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { houseRuleProblems, navigationPaths } from './house-rule.mjs';

const LIVE = process.env.KF_DONE_WHEN_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/, '');
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
const STEP_TIMEOUT = 45_000;
/** The chief executive: the widest reach in the fixture, so every panel has something in it. */
const WALKER = process.env.KF_DONE_WHEN_PERSON ?? 'helene.daubrac';
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };

function passwords() {
  return new Map(
    readFileSync(PERSONAS, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith('#'))
      .map((line) => line.split('\t'))
      .filter((fields) => fields.length >= 2 && fields[0] !== '' && fields[1] !== '')
      .map((fields) => [fields[0], fields[1]]),
  );
}

function password(all, username) {
  const value = all.get(username);
  if (value === undefined) throw new Error(`no password for ${username} in the personas file`);
  return value;
}

/**
 * Sign in as `username` in a fresh context at `viewport`, and take the context the picker
 * preselects (or the first), at the person's clearance.
 */
async function signIn(browser, username, secret, viewport = DESKTOP) {
  const context = await browser.newContext({ viewport });
  context.setDefaultTimeout(STEP_TIMEOUT);
  context.setDefaultNavigationTimeout(STEP_TIMEOUT);
  const page = await context.newPage();
  await page.goto(`${WEB}/search`);
  if (!page.url().startsWith(WEB)) {
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(secret);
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
    await page.waitForURL(`${WEB}/search**`);
  }
  return { context, page };
}

async function launch() {
  const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
  const options = { headless: true };
  if (process.env.KF_BROWSER_EXECUTABLE) options.executablePath = process.env.KF_BROWSER_EXECUTABLE;
  if (process.env.KF_BROWSER_CHANNEL) options.channel = process.env.KF_BROWSER_CHANNEL;
  return playwright.chromium.launch(options);
}

/** Open `path` and wait until the page has settled enough to be read. */
async function open(page, path) {
  await page.goto(`${WEB}${path}`);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page
    .locator('main')
    .first()
    .waitFor({ timeout: STEP_TIMEOUT })
    .catch(() => undefined);
}

const skip = LIVE
  ? false
  : 'live stack walk; set KF_DONE_WHEN_LIVE=1 with the Véracier fixture stack running';

test(
  'every page in the navigation keeps the house rule, at desktop width and at 390 px',
  { skip, timeout: 600_000 },
  async () => {
    const all = passwords();
    const browser = await launch();
    try {
      const failures = [];
      for (const [width, viewport] of [
        ['desktop', DESKTOP],
        ['390 px', PHONE],
      ]) {
        const { context, page } = await signIn(browser, WALKER, password(all, WALKER), viewport);
        await open(page, '/');
        const paths = await navigationPaths(page);
        assert.ok(paths.length >= 8, `the navigation offers its pages: ${paths.join(' ')}`);

        // The check can fail here, on this stack: an id planted in a live page is reported, and
        // removing it clears the report.
        if (width === '390 px') {
          await open(page, '/status');
          await page.evaluate(() => {
            const planted = globalThis.document.createElement('p');
            planted.id = 'kf-planted-offence';
            planted.textContent = 'Record 01900000-0000-7000-8000-0000000000f1, role_assignment';
            globalThis.document.querySelector('main')?.append(planted);
          });
          const planted = await houseRuleProblems(page);
          assert.ok(
            planted.some((p) => p.startsWith('shows a raw id:')),
            planted.join('; '),
          );
          assert.ok(
            planted.some((p) => p.startsWith('shows a code:')),
            planted.join('; '),
          );
          await page.evaluate(() =>
            globalThis.document.getElementById('kf-planted-offence')?.remove(),
          );
          assert.ok(!(await houseRuleProblems(page)).some((p) => p.includes('0000000000f1')));
        }

        for (const path of paths) {
          await open(page, path);
          for (const problem of await houseRuleProblems(page)) {
            failures.push(`${path} at ${width}: ${problem}`);
          }
        }
        await context.close();
      }
      assert.deepEqual(failures, [], `pages that break the house rule:\n${failures.join('\n')}`);
    } finally {
      await browser.close();
    }
  },
);
