/**
 * A folder added on /add against a real stack: Keycloak's own login, the web's server action, the
 * API's content check and the database's read grant, end to end.
 *
 * Opt-in only (`KF_ADD_FOLDER_LIVE=1`): it needs the Véracier fixture stack running and the persona
 * passwords on this machine, which neither CI nor a fresh checkout has. A folder of three small
 * files — two new ones made unique to this run, and a copy of the first under another name — is
 * chosen with "Choose a folder": two are added and one is already here (same bytes), each added
 * file opens as its record, and choosing the folder again answers all three "already here", so a
 * rerun adds nothing. The mocked browser test (add-folder.test.mjs) covers the failure and retry.
 *
 * It adds two small public text files to the fixture each time it runs; they are records like any
 * other. "Already here" names only a record its sender may read; public files are read by anyone,
 * so this walk does not rest on the author's read grant (REQ-280), which author-reads-live walks.
 * Passwords are read from the personas file and typed into Keycloak's form; they are never logged
 * or put in an assertion message.
 */

/* global document */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const LIVE = process.env.KF_ADD_FOLDER_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/, '');
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
/** Who adds the folder: a person whose role may add files. */
const PERSONA = process.env.KF_VERACIER_ADD_PERSONA ?? 'youssef.amrani';
const STEP_TIMEOUT = 30_000;

/** The password for `username`, from the tab-separated personas file. */
function password(username) {
  const line = readFileSync(PERSONAS, 'utf8')
    .split('\n')
    .filter((entry) => entry.trim() !== '' && !entry.startsWith('#'))
    .map((entry) => entry.split('\t'))
    .find((fields) => fields[0] === username && (fields[1] ?? '') !== '');
  if (line === undefined) throw new Error(`no password for ${username} in the personas file`);
  return line[1];
}

/** Sign in through Keycloak's form, and take the context the picker offers when it asks. */
async function signIn(browser, username, secret) {
  const context = await browser.newContext();
  context.setDefaultTimeout(STEP_TIMEOUT);
  context.setDefaultNavigationTimeout(STEP_TIMEOUT);
  const page = await context.newPage();
  await page.goto(`${WEB}/add`);
  if (!page.url().startsWith(WEB)) {
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(secret);
    await page.locator('#kc-login').click();
  }
  await page.waitForURL((url) => url.href.startsWith(WEB) && !url.pathname.startsWith('/auth/'));
  if (new URL(page.url()).pathname === '/session/select') {
    const picker = page.locator('form[action="/auth/context"]:has(input[type="radio"])');
    await picker.waitFor();
    const radios = picker.locator('input[type="radio"][name="actingRoleId"]');
    const checked = picker.locator('input[type="radio"][name="actingRoleId"]:checked');
    if ((await checked.count()) === 0) await radios.first().check();
    await picker.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/session/'));
  }
  return { context, page };
}

async function settled(page, count) {
  await page.waitForFunction(
    (expected) =>
      document.querySelectorAll('[data-add-path]').length === expected &&
      [...document.querySelectorAll('[data-add-path]')].every((row) =>
        ['added', 'existing', 'refused'].includes(row.getAttribute('data-add-status')),
      ),
    count,
    { timeout: 120_000 },
  );
}

async function statuses(page) {
  return page
    .locator('[data-add-path]')
    .evaluateAll((rows) =>
      Object.fromEntries(
        rows.map((row) => [row.getAttribute('data-add-path'), row.getAttribute('data-add-status')]),
      ),
    );
}

test(
  'Véracier: a folder on /add adds each file once, and a rerun adds nothing',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_ADD_FOLDER_LIVE=1 with the Véracier fixture stack running',
    timeout: 300_000,
  },
  async () => {
    const run = randomUUID();
    const root = mkdtempSync(join(tmpdir(), 'kf-add-folder-live-'));
    const name = `Bench notes ${run.slice(0, 8)}`;
    const top = join(root, name);
    mkdirSync(join(top, 'week 2'), { recursive: true });
    const first = `Bench note ${run}: torque 4.2 Nm on the AV-3000 housing.\n`;
    writeFileSync(join(top, 'torque.txt'), first);
    writeFileSync(join(top, 'week 2', 'leak test.txt'), `Bench note ${run}: leak test passed.\n`);
    writeFileSync(join(top, 'week 2', 'torque (copy).txt'), first);
    writeFileSync(join(top, '.DS_Store'), 'litter');

    const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
    const launchOptions = { headless: true };
    if (process.env.KF_BROWSER_EXECUTABLE) {
      launchOptions.executablePath = process.env.KF_BROWSER_EXECUTABLE;
    }
    const browser = await playwright.chromium.launch(launchOptions);
    try {
      const { context, page } = await signIn(browser, PERSONA, password(PERSONA));
      await page.goto(`${WEB}/add`);
      await page.getByRole('heading', { name: 'Add files' }).waitFor();
      // Public, so the walk does not rest on the author's read grant (REQ-280): a record its
      // sender may not read is never named back as already here.
      await page.locator('select[name="classification"]').selectOption('public');
      await page.locator('input[name="folder"]').setInputFiles(top);
      await page.locator('[data-add-status="waiting"]').first().waitFor();
      assert.match(await page.locator('[data-add-notice]').innerText(), /1 hidden or system item/);
      await page.getByRole('button', { name: 'Add 3 files' }).click();
      await settled(page, 3);

      const once = await statuses(page);
      const refused = await page
        .locator('[data-add-status="refused"]')
        .evaluateAll((rows) => rows.map((row) => row.innerText));
      assert.deepEqual(refused, [], 'nothing refused');
      assert.equal(once[`${name}/week 2/leak test.txt`], 'added');
      assert.deepEqual(
        [once[`${name}/torque.txt`], once[`${name}/week 2/torque (copy).txt`]].sort(),
        ['added', 'existing'],
        'the copy is the same bytes, so one of the two is already here',
      );

      // Choose the folder again: every file is already here.
      await page.getByRole('button', { name: 'Clear the list' }).click();
      await page.locator('input[name="folder"]').setInputFiles(top);
      await page.getByRole('button', { name: 'Add 3 files' }).click();
      await settled(page, 3);
      assert.equal(await page.locator('[data-add-status="existing"]').count(), 3);

      // An added file is a record: its link opens its page.
      const open = page.locator('[data-add-status="existing"] a').first();
      const href = await open.getAttribute('href');
      assert.match(href ?? '', /^\/objects\//);
      await open.click();
      await page.waitForURL(`${WEB}${href}`);
      await context.close();
    } finally {
      await browser.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
