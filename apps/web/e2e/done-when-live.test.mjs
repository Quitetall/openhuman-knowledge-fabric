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
 * A second test walks the people and notification pages as the walker at 390 px: their role in
 * words, every role's scope, and their notification settings — the choices saved and read back
 * through the real API and database, and a test push that must arrive at a stand-in ntfy server
 * this test serves on loopback (`KF_DONE_WHEN_NTFY_PORT`, default 18990). The stack's API must be
 * started with `KF_NOTIFY_DESTINATION_PUBLIC_KEY` (any X25519 public key; no notifier runs) and
 * `KF_NOTIFY_PUSH_SERVERS=http://127.0.0.1:18990`, as the CI live job starts it; without them the
 * page says the server cannot send to phones, and the test fails saying so.
 *
 * Passwords are read from the personas file and typed into Keycloak's form; they are never logged
 * or put in an assertion message.
 */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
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
const NTFY_PORT = Number(process.env.KF_DONE_WHEN_NTFY_PORT ?? '18990');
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

/**
 * A stand-in ntfy server on loopback: it keeps every message and echoes it as ntfy does, so the
 * API's sender accepts it. Nothing is sent to a real push server.
 */
async function standInNtfy() {
  const received = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      received.push({ path: request.url ?? '', title: request.headers['title'], body });
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ id: 'x', event: 'message', topic: 't', message: body }));
    });
  });
  server.listen(NTFY_PORT, '127.0.0.1');
  await once(server, 'listening');
  return { received, close: () => new Promise((resolve) => server.close(resolve)) };
}

test(
  'People, every role and the notification settings work on the live stack, at 390 px',
  { skip, timeout: 300_000 },
  async () => {
    const all = passwords();
    const browser = await launch();
    const ntfy = await standInNtfy();
    try {
      const { context, page } = await signIn(browser, WALKER, password(all, WALKER), PHONE);

      // People: the walker's role in words, and from there every role's scope.
      await open(page, '/people');
      assert.ok((await page.locator('[data-my-role]').count()) >= 1, 'the walker sees a role');
      assert.deepEqual(await houseRuleProblems(page), [], '/people');
      await page.getByRole('link', { name: 'Every role in this organization' }).click();
      await page.waitForURL(`${WEB}/people/roles`);
      assert.ok((await page.locator('[data-role-preset]').count()) >= 1, 'the roles are listed');
      assert.deepEqual(await houseRuleProblems(page), [], '/people/roles');

      // Notifications: the choices are the walker's own act, saved and read back.
      await open(page, '/settings/notifications');
      const phone = await page.locator('[data-phone]').getAttribute('data-phone');
      assert.notEqual(
        phone,
        'unavailable',
        'the stack API was started without KF_NOTIFY_DESTINATION_PUBLIC_KEY and ' +
          `KF_NOTIFY_PUSH_SERVERS=http://127.0.0.1:${String(NTFY_PORT)}`,
      );
      assert.deepEqual(await houseRuleProblems(page), [], '/settings/notifications');
      const emailWas = await page.getByLabel('Do not email me').isChecked();
      await page.getByLabel(emailWas ? 'Send it each morning' : 'Do not email me').check();
      await page.getByRole('button', { name: 'Save my choices' }).click();
      await page.waitForURL(/done=Saved/);
      assert.equal(await page.getByLabel('Do not email me').isChecked(), !emailWas);
      // Open the page afresh before saving again: the address already says "done=Saved", so the
      // wait below would return before the second save's reload, and the steps after it would act
      // on a page that reload then replaces (CI, 2026-12-25: the test push was never sent).
      await open(page, '/settings/notifications');
      await page.getByLabel(emailWas ? 'Do not email me' : 'Send it each morning').check();
      await page.getByRole('button', { name: 'Save my choices' }).click();
      await page.waitForURL(/done=Saved/);
      assert.equal(await page.getByLabel('Do not email me').isChecked(), emailWas);

      // A phone: the test push arrives at the stand-in server, then the address is saved sealed.
      const topic = `kf-live-${randomBytes(16).toString('hex')}`;
      const steps = page.locator('details.kf-notify-steps');
      if ((await steps.getAttribute('open')) === null) await steps.locator('summary').click();
      await page
        .getByLabel('Your ntfy address')
        .fill(`http://127.0.0.1:${String(NTFY_PORT)}/${topic}`);
      await page.getByRole('button', { name: 'Send a test and connect' }).click();
      // The address still says "Saved." from the choices above, so wait for this outcome itself.
      await page.waitForURL(
        (url) =>
          url.searchParams.has('refused') ||
          (url.searchParams.get('done') ?? '').startsWith('Your phone is connected'),
      );
      assert.equal(new URL(page.url()).searchParams.get('refused'), null, 'the test was refused');
      assert.deepEqual(
        ntfy.received.map(({ path, title }) => [path, title]),
        [[`/${topic}`, 'Knowledge Fabric']],
      );
      assert.match(ntfy.received[0].body, /This is a test/);
      assert.equal(await page.locator('[data-phone]').getAttribute('data-phone'), 'connected');
      assert.ok(!(await page.locator('body').innerText()).includes(topic), 'never shown back');
      assert.deepEqual(await houseRuleProblems(page), [], '/settings/notifications, connected');
      await page.getByRole('button', { name: 'Disconnect my phone' }).click();
      await page.waitForURL(/disconnected/);
      assert.equal(await page.locator('[data-phone]').getAttribute('data-phone'), 'none');
      await context.close();
    } finally {
      await ntfy.close();
      await browser.close();
    }
  },
);
