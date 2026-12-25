/**
 * A qualification pack from its first word to a qualified person, against a live Véracier stack,
 * through the real realm and the real API, as the people who would do it (ADR 0038 decisions 3,
 * 6 and 13; ADR 0040 decision 12; SAS §24A; KF-SAS-RQ-047).
 *
 *   1. The quality director drafts a pack on the drafting page: its title and outcomes typed, its
 *      owner and acceptor roles chosen in words, each resource found by search and picked, the
 *      second requirement placed after the first. No identifier or revision is typed.
 *   2. He opens its review page: he drafted it, so it offers him nothing and says another person
 *      approves it.
 *   3. The technical authority opens the same page, approves it, and assigns it to an AV-3000
 *      engineer with the programme director as her contact, each found by name and picked.
 *   4. The engineer opens Start Here, reads what the pack requires, acknowledges the specification
 *      and offers the test report that shows she knows where the leak test lives, picked from her
 *      own search.
 *   5. The programme director credits it from Needs you, which closes the record; the engineer's
 *      Start Here then says she is qualified.
 *
 * Every page is held to the house rule at the width it is used at. Each run drafts a pack under a
 * title of its own, so a stack walked twice holds two packs and both are real.
 *
 * Opt-in (`KF_QUALIFICATION_LIVE=1`): it needs the fixture stack running (`stack.sh up` and
 * `load --sample`) and the persona passwords on this machine.
 *
 *   KF_QUALIFICATION_LIVE=1 KF_VERACIER_WEB=http://localhost:3900 \
 *     KF_VERACIER_PERSONAS=<file> node --test e2e/qualification-live.test.mjs
 *
 * Passwords are read from the personas file and typed into Keycloak's form; they are never logged
 * or put in an assertion message.
 */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { houseRuleProblems } from './house-rule.mjs';

const LIVE = process.env.KF_QUALIFICATION_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/, '');
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
const STEP_TIMEOUT = 60_000;
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };

/** Who does what: the fixture's quality director, technical authority, engineer and contact. */
const DRAFTER = 'karim.hadj.ali';
const APPROVER = 'farida.benziane';
const JOINER = { username: 'pauline.besson', name: 'Pauline Besson' };
const CONTACT = { username: 'audrey.lescure', name: 'Audrey Lescure' };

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

/** Sign in as `username` at `viewport` and take the context the picker preselects. */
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

async function open(page, path) {
  await page.goto(`${WEB}${path}`);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.locator('main').first().waitFor({ timeout: STEP_TIMEOUT });
}

/**
 * Wait for a gesture's answer, which every page here gives as `?done=` or `?refused=`, and
 * require it to be done: a refusal fails the walk in the page's own words.
 */
async function done(page, path) {
  await page.waitForURL((url) => url.pathname === path && /[?&](done|refused)=/.test(url.search));
  const refused = new URL(page.url()).searchParams.get('refused');
  assert.equal(refused, null, `refused on ${path}: ${refused}`);
  return new URL(page.url()).searchParams.get('done') ?? '';
}

/** Search with a picker inside `scope` and pick the record whose button names `title`. */
async function pick(scope, label, words, title) {
  await scope.getByLabel(label).fill(words);
  await scope.getByLabel(label).press('Enter');
  const choice = scope.getByRole('button', { name: new RegExp(`^(Add|Choose): ${title}`) }).first();
  await choice.waitFor();
  await choice.click();
}

const skip = LIVE
  ? false
  : 'live stack walk; set KF_QUALIFICATION_LIVE=1 with the Véracier fixture stack running';

test(
  'a pack is drafted, approved by another person, assigned, and qualified from Start Here',
  { skip, timeout: 900_000 },
  async () => {
    const all = passwords();
    // A title of this run's own; short enough that no part of it reads as a digest.
    const run = randomBytes(3)
      .toString('base64url')
      .replace(/[^A-Za-z]/g, 'x');
    const title = `AV-3000 newcomer ${run}`;
    const browser = await launch();
    try {
      // 1. Drafted by the quality director, by choosing.
      const director = await signIn(browser, DRAFTER, password(all, DRAFTER));
      let page = director.page;
      await open(page, '/qualification/packs/new');
      const fields = page.locator('[data-pack-fields]');
      await fields.getByLabel('Title', { exact: true }).fill(title);
      await fields.getByLabel('Maintained by', { exact: true }).selectOption({
        label: 'Quality director',
      });
      const first = page.locator('[data-requirement="1"]');
      await first.getByLabel('Stage').selectOption('role_read_in');
      await first
        .getByLabel('What must be true')
        .fill('Has read specification SP-AV3000 Rev F before working on the valve.');
      await first
        .getByLabel('Because')
        .fill('Work would be done against a specification the programme no longer builds to.');
      await pick(
        first,
        'Find a resource for requirement 1',
        'SP-AV3000',
        'Spécification SP-AV3000',
      );
      await first.locator('[data-resource]').waitFor();
      await page.getByRole('button', { name: 'Add a requirement' }).click();
      const second = page.locator('[data-requirement="2"]');
      await second.getByLabel('Stage').selectOption('references');
      await second
        .getByLabel('What must be true')
        .fill('Knows where the lot 2024-0312 test reports are recorded.');
      await second.getByLabel('Evidence that counts').selectOption('locate');
      await second.getByLabel('Accepted by', { exact: true }).selectOption('contact');
      await second.getByLabel('Without it, work would be').selectOption('unsafe');
      await second
        .getByLabel('Because')
        .fill('A valve could leave the line without anyone reading the test that should stop it.');
      await pick(second, 'Find a resource for requirement 2', 'étanchéité', 'Lot 2024-0312');
      await second
        .locator('[data-prerequisites]')
        .getByLabel(/^Requirement 1/)
        .check();
      assert.deepEqual(await houseRuleProblems(page), [], 'the filled drafting page');
      await page.getByRole('button', { name: 'Check' }).click();
      await page.getByText('Nothing to fix.').waitFor();
      await page.getByRole('button', { name: 'Draft the pack' }).click();
      await page.locator('#kf-pack-outcome[data-pack]').waitFor();
      const packId = await page.locator('#kf-pack-outcome').getAttribute('data-pack');
      assert.match(packId ?? '', /^[0-9a-f-]{36}$/);

      // 2. The drafter's own review: nothing offered, and who approves it, said.
      await page.getByRole('link', { name: 'Review the pack' }).click();
      await page.waitForURL(`${WEB}/qualification/packs/${packId}`);
      const approval = page.locator('[data-approval]');
      await approval.waitFor();
      assert.match(await approval.innerText(), /You drafted this revision, so you do not approve/);
      assert.equal(await approval.getByRole('button').count(), 0);
      assert.deepEqual(await houseRuleProblems(page), [], 'the review page, for its drafter');
      await director.context.close();

      // 3. Approved and assigned by the technical authority.
      const authority = await signIn(browser, APPROVER, password(all, APPROVER));
      page = authority.page;
      await open(page, '/qualification/packs');
      await page.getByRole('link', { name: title }).click();
      await page.waitForURL(`${WEB}/qualification/packs/${packId}`);
      assert.equal(await page.locator('[data-requirement-item]').count(), 2);
      assert.deepEqual(await houseRuleProblems(page), [], 'the review page, for its approver');
      await page.getByRole('button', { name: 'Approve this pack' }).click();
      assert.match(await done(page, `/qualification/packs/${packId}`), /^Approved/);
      assert.match(
        await page.locator('[data-approved]').innerText(),
        /Approved by Farida Benziane/,
      );
      const assign = page.locator('[data-assign]');
      await pick(assign.locator('[data-assign-person]'), 'Find the person', 'Pauline', JOINER.name);
      await pick(
        assign.locator('[data-assign-contact]'),
        'Find their contact',
        'Lescure',
        CONTACT.name,
      );
      await assign.getByRole('button', { name: 'Assign this pack' }).click();
      await page.waitForURL((url) => /[?&]done=Assigned|[?&]refused=/.test(url.search));
      assert.match(await done(page, `/qualification/packs/${packId}`), /^Assigned/);
      assert.deepEqual(await houseRuleProblems(page), [], 'the approved pack');
      await authority.context.close();

      // 4. The engineer, on her phone: Start Here, what it requires, acknowledged and offered.
      const engineer = await signIn(
        browser,
        JOINER.username,
        password(all, JOINER.username),
        PHONE,
      );
      page = engineer.page;
      await open(page, '/start-here');
      const record = page.locator('article[data-record]', { hasText: title });
      await record.waitFor();
      const recordId = await record.getAttribute('data-record');
      assert.match(await record.innerText(), /Has read specification SP-AV3000 Rev F/);
      assert.match(await record.innerText(), /Knows where the lot 2024-0312 test reports/);
      assert.deepEqual(await houseRuleProblems(page), [], 'Start Here, assigned');
      const acknowledge = record.locator('[data-requirement$=".1"]');
      await acknowledge.getByRole('button', { name: 'I have received and reviewed it' }).click();
      assert.match(await done(page, '/start-here'), /^Acknowledged/);
      const locate = page
        .locator('article[data-record]', { hasText: title })
        .locator('[data-requirement$=".2"]');
      await locate.getByLabel('Find the record that shows it').fill('brouillard salin');
      await locate.getByRole('button', { name: 'Find' }).click();
      const offered = page
        .locator('article[data-record]', { hasText: title })
        .locator('[data-requirement$=".2"] form[data-found]');
      await offered.waitFor();
      await offered
        .locator('label', { hasText: /brouillard salin/ })
        .filter({ hasNotText: /texte extrait/ })
        .first()
        .locator('input[type="radio"]')
        .check();
      await offered.getByRole('button', { name: 'Submit as evidence' }).click();
      assert.match(await done(page, '/start-here'), /^Submitted/);
      assert.deepEqual(await houseRuleProblems(page), [], 'Start Here, evidence offered');
      await engineer.context.close();

      // 5. The contact credits it from Needs you; the record closes.
      const contact = await signIn(browser, CONTACT.username, password(all, CONTACT.username));
      page = contact.page;
      await open(page, '/needs-you');
      const submission = page.locator('[data-submission]', { hasText: title }).first();
      await submission.waitFor();
      assert.match(await submission.innerText(), /Pauline Besson/);
      assert.deepEqual(await houseRuleProblems(page), [], 'Needs you, with the evidence');
      await submission.getByRole('button', { name: 'Accept the work and credit it' }).click();
      assert.match(await done(page, '/needs-you'), /^Credited/);
      await open(page, `/qualification/${recordId}`);
      await page.locator('[data-currency="qualified"]').first().waitFor();
      await contact.context.close();

      const after = await signIn(browser, JOINER.username, password(all, JOINER.username), PHONE);
      await open(after.page, '/start-here');
      const closed = after.page.locator('article[data-record]', { hasText: title });
      assert.equal(await closed.getAttribute('data-currency'), 'qualified');
      assert.deepEqual(await houseRuleProblems(after.page), [], 'Start Here, qualified');
      await after.context.close();
    } finally {
      await browser.close();
    }
  },
);
