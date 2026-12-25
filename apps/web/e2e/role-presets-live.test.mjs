/**
 * Changing what a role grants on /people/roles, against a real stack: Keycloak's login form, the
 * page's offer from `GET /roles/changes` (the dispatcher's own preflight), the web's server action,
 * `grant_role_scope` and `revoke_role_scope` through `POST /actions/:actionType`, and the
 * database's preset tables read back through `GET /roles` (ADR 0040 decision 4; KF-SAS-RQ-269).
 *
 * As the chief executive, who made the Véracier presets with these same acts when the sample was
 * loaded, at phone width (390 × 844):
 *
 *   - every role in the vocabulary is listed, one the organization gave no preset among them, and
 *     each offers its changes; the page keeps the house rule with a role's changes open;
 *   - a record is found by searching and picked by its title, and given to that role to read, up to
 *     Company, with a reason; the page then lists it, by its title, and says it was given;
 *   - the grant is removed again, and the role grants nothing of its own, as before.
 *
 * Opt-in only (`KF_ROLE_PRESETS_LIVE=1`), like veracier-live.test.mjs: it needs a stack with the
 * Véracier sample loaded and the persona passwords on this machine. It writes (one template, made
 * and retired), so it runs in CI after the suites that read, beside master-document-live.
 * Passwords are read from the personas file and typed into Keycloak's form; they are never logged
 * or put in an assertion message.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { houseRuleProblems } from './house-rule.mjs';

const LIVE = process.env.KF_ROLE_PRESETS_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/, '');
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
const CEO = process.env.KF_ROLE_PRESETS_PERSONA ?? 'helene.daubrac';
/** Words from records the chief executive reads: the AV-3000 programme's. */
const QUERY = process.env.KF_ROLE_PRESETS_QUERY ?? 'AV-3000';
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
  await page.goto(`${WEB}/people/roles`);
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

test(
  'Véracier: the chief executive gives a role one record and takes it away again, in words',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_ROLE_PRESETS_LIVE=1 with the Véracier fixture stack running',
    timeout: 300_000,
  },
  async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch();
    try {
      const { context, page } = await signIn(browser, CEO);
      await page.goto(`${WEB}/people/roles`);
      await page.locator('[data-role-changes]').waitFor();
      assert.equal(
        await page.locator('[data-role-changes]').getAttribute('data-role-changes'),
        'offered',
        'the chief executive, who made the presets with these acts, is offered them',
      );
      // A role the organization gave no preset, so the change is the only one it carries.
      const empty = page
        .locator('[data-role-preset]')
        .filter({ hasText: 'Grants nothing of its own.' })
        .filter({ hasNot: page.locator('p.kf-footnote', { hasText: /^Includes / }) })
        .first();
      assert.equal(await empty.count(), 1, 'a role with no preset is listed');
      const id = await empty.getAttribute('id');
      const role = page.locator(`[id="${id}"]`);
      const change = role.locator('[data-role-change]');
      await change.locator('summary').click();
      assert.deepEqual(await houseRuleProblems(page), [], '/people/roles, a role’s changes open');

      // One record, found by searching and picked by its title.
      await change.getByLabel('To give it one record, find the record').fill(QUERY);
      await change.getByRole('button', { name: 'Find' }).click();
      await page.waitForURL(/find=/);
      const choice = role.locator('[data-record-choice]').first();
      await choice.waitFor();
      const title = (await choice.locator('.kf-record-title').innerText()).trim();
      assert.ok(title.length > 0, 'the record is offered by its title');
      assert.deepEqual(await houseRuleProblems(page), [], '/people/roles, records found');
      await choice.locator('input[type="radio"]').check();
      await role
        .locator('select[name="ceiling"]')
        .selectOption({ label: 'Company: everyone in the company' });
      await role
        .locator('[data-gesture="grant"]')
        .getByLabel('Why (recorded with the change)')
        .fill('Live suite: given to see the change land, and taken away again');
      await role.getByRole('button', { name: 'Give this role access' }).click();
      await page.waitForURL(/done=granted/);
      const sentence = `Reads ${title}, up to Company.`;
      const after = page.locator(`[id="${id}"]`);
      // Under the title the record was picked by: the Roles page names a scope as search does.
      const listed = await after.innerText();
      assert.ok(
        listed.includes(sentence),
        `the page lists the grant by title: ${sentence}\n${listed}`,
      );
      assert.match(await after.locator('[data-role-outcome="done"]').innerText(), /^Given\./);
      assert.deepEqual(await houseRuleProblems(page), [], '/people/roles, after a grant');

      // Taken away again: the role grants nothing of its own, as it did.
      const revoke = after.locator('[data-gesture="revoke"]');
      await revoke.getByLabel(sentence).check();
      await revoke.getByLabel('Why it is removed').fill('Live suite: the change is taken away');
      await revoke.getByRole('button', { name: 'Remove this grant' }).click();
      await page.waitForURL(/done=removed/);
      const again = page.locator(`[id="${id}"]`);
      assert.match(await again.innerText(), /Grants nothing of its own\./);
      assert.ok(!(await again.innerText()).includes(sentence), 'the grant is gone');
      assert.deepEqual(await houseRuleProblems(page), [], '/people/roles, after removing');
      await context.close();
    } finally {
      await browser.close();
    }
  },
);
