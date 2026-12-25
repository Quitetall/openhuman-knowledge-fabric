/**
 * Sign in with a passkey, walked through a real browser against a real stack: Keycloak 26.4's own
 * pages (the account console's Signing in page, its Passkey Registration, the sign-in page's
 * "Sign in with Passkey" and the Delete confirmation), the committed realm's passwordless policy
 * and browser flow (deploy/keycloak/knowledge-fabric-realm.json), and the Fabric the person lands
 * in. The passkey is held by Chromium's virtual authenticator (e2e/passkey.mjs): CTAP 2, internal
 * transport, resident keys, user verification that passes — a phone's or a laptop's own.
 *
 * What it proves, as one persona:
 *   - a person who signed in with password and one-time code adds a passkey from the account
 *     console, as docs/deployment/identity-and-login.md ("Remember me and passkeys") tells them to;
 *   - once signed out (no Keycloak session left), the passkey signs them in to the Fabric with
 *     nothing typed (no username, no password, no code), twice: by the username field's offer of
 *     it, and by "Sign in with Passkey" with that offer turned off. Each time the authenticator
 *     signed, and Keycloak showed no page after its sign-in page: the realm's
 *     `Condition - credential` let the passkey stand for both factors;
 *   - they remove the passkey from the account console, and it is gone from the console and from
 *     their account.
 * Every page of the Fabric it lands on keeps the house rule (e2e/house-rule.mjs). Keycloak's own
 * pages are not the Fabric's and are not held to it.
 *
 * Opt-in only (`KF_PASSKEY_LIVE=1`): it needs a fixture stack with its sample loaded
 * (`fixtures/veracier/stack/stack.sh up` then `load --sample`, or the multi stack), the stack's
 * state directory (KF_STACK_STATE, for the Keycloak admin password) and the personas file. Only a
 * loopback Keycloak is touched. The realm must be the committed one: a realm imported before the
 * passkey settings (2026-12-24) has no "Sign in with Passkey", and the walk fails there, saying so.
 *
 * It changes one persona (KF_PASSKEY_LIVE_PERSONA, default nadia.tazi, whom no other suite signs in
 * as) while it runs: a one-time code (the realm's setup at first sign-in, as every invited person
 * gets) and a passkey. The passkey is removed through the account console, as a person removes
 * it; then, whatever happened, everything the walk added is removed through the admin API and the
 * persona's required actions are put back, so the stack is left as found. Passwords, the code's
 * key and the passkey's private key are never logged or put in an assertion message.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { assertLoopback } from '../../../fixtures/lib/keycloak.mjs';
import { personasFile, stackSettings } from '../../../fixtures/lib/stack.mjs';
import { adminSession, REALM } from '../../../scripts/deploy/internal/google-sign-in.mjs';
import { freshCode } from './host/totp.mjs';
import { houseRuleProblems } from './house-rule.mjs';
import {
  addPasskey,
  attachAuthenticator,
  listedPasskeys,
  openSigningIn,
  removePasskeys,
  signInWithPasskey,
  withoutFieldOffer,
} from './passkey.mjs';

const LIVE = process.env.KF_PASSKEY_LIVE === '1';
const SETTINGS = stackSettings();
const WEB = (process.env.KF_VERACIER_WEB ?? SETTINGS.web).replace(/\/$/, '');
const KEYCLOAK = SETTINGS.keycloak;
const REALM_URL = `${KEYCLOAK}/realms/${REALM}`;
const PERSONA = process.env.KF_PASSKEY_LIVE_PERSONA ?? 'nadia.tazi';
/** What the walk names what it adds: found again, and only it removed, after a run that died. */
const LABEL = 'passkey-sign-in-live';
const KINDS = new Set(['otp', 'webauthn-passwordless']);
const STEP_TIMEOUT = 30_000;

/** username → password, from the tab-separated personas file. */
function personaPassword(username) {
  for (const line of readFileSync(personasFile('veracier'), 'utf8').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [name, secret] = line.split('\t');
    if (name === username && secret) return secret;
  }
  throw new Error(`no password for ${username} in the personas file`);
}

const users = `/realms/${encodeURIComponent(REALM)}/users`;

async function userNamed(admin, username) {
  const found = await admin.get(
    `${users}?exact=true&briefRepresentation=false&username=${encodeURIComponent(username)}`,
  );
  assert.equal(found.length, 1, `exactly one Keycloak account named ${username}`);
  return found[0];
}

/** The persona's codes and passkeys, by kind and label: never a secret. */
async function secondFactors(admin, id) {
  return (await admin.get(`${users}/${id}/credentials`))
    .filter((credential) => KINDS.has(credential.type))
    .map(({ id: credentialId, type, userLabel }) => ({ id: credentialId, type, userLabel }));
}

const onRealm = (url) => url.href.startsWith(`${REALM_URL}/`);
const inFabric = (url) => url.href.startsWith(`${WEB}/`) && !url.pathname.startsWith('/auth/');

test(
  'a passkey added in the account console signs the person in with nothing typed, and is removed',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_PASSKEY_LIVE=1 with a fixture stack running and its sample loaded',
    timeout: 360_000,
  },
  async (t) => {
    assertLoopback(KEYCLOAK);
    const adminPassword = readFileSync(join(SETTINGS.state, 'keycloak-admin-password'), 'utf8');
    // A token per call: the master realm's last a minute, and the walk takes longer.
    const session = () =>
      adminSession({ origin: KEYCLOAK, username: 'admin', password: adminPassword.trim() });
    const admin = {
      get: async (path) => (await session()).get(path),
      put: async (path, body) => (await session()).put(path, body),
      delete: async (path) => (await session()).delete(path),
    };
    const persona = await userNamed(admin, PERSONA);
    const password = personaPassword(PERSONA);
    const before = await secondFactors(admin, persona.id);
    // A run that died before its cleanup left its own; anything else is somebody's.
    const foreign = before.filter((credential) => credential.userLabel !== LABEL);
    assert.deepEqual(
      foreign.map((credential) => credential.type),
      [],
      `${PERSONA} already has a code or a passkey; name another persona (KF_PASSKEY_LIVE_PERSONA)`,
    );
    for (const left of before) await admin.delete(`${users}/${persona.id}/credentials/${left.id}`);
    const requiredActions = persona.requiredActions ?? [];
    // Keycloak sessions this walk's browser opened: another browser's (an earlier run's) cannot
    // sign this one in, and is left alone.
    const sessionIds = async () =>
      (await admin.get(`${users}/${persona.id}/sessions`)).map((session) => session.id);
    const earlier = new Set(await sessionIds());
    const ours = async () => (await sessionIds()).filter((id) => !earlier.has(id));
    const usedCodes = { step: -1 };
    const houseRule = [];

    /** The house rule on the Fabric page `page` is on (once it has its main content). */
    const keepsHouseRule = async (page) => {
      await page.locator('main').first().waitFor();
      const at = new URL(page.url()).pathname;
      for (const problem of await houseRuleProblems(page)) houseRule.push(`${at}: ${problem}`);
    };

    /** Through the context picker, if the Fabric shows it, to a page the person can use. */
    const arriveInFabric = async (page) => {
      await page.waitForURL(inFabric);
      if (new URL(page.url()).pathname === '/session/select') {
        const picker = page.locator('form[action="/auth/context"]:has(input[type="radio"])');
        const failure = page.locator('[data-assignments]');
        // The roles come from the API, which answers 503 while the attestor is briefly away; the
        // page then says it could not list them, and a person reloads (as the receipts runner).
        for (let attempt = 1; ; attempt += 1) {
          await picker.or(failure).first().waitFor();
          const unavailable = await page.locator('[data-assignments="unavailable"]').count();
          if (unavailable === 0 || attempt === 6) break;
          await page.waitForTimeout(5_000);
          await page.reload();
        }
        if ((await failure.count()) > 0) {
          throw new Error(`the context picker listed nothing: ${await failure.innerText()}`);
        }
        await keepsHouseRule(page);
        if ((await picker.locator('input[type="radio"]:checked').count()) === 0) {
          await picker.locator('input[type="radio"][name="actingRoleId"]').first().check();
        }
        await picker.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.waitForURL((url) => inFabric(url) && url.pathname !== '/session/select');
      }
      // A page only a signed-in person sees: the API answers a search for them.
      await page.goto(`${WEB}/search?q=qualite`);
      await page.locator('section[data-list="lexical"]').waitFor({ state: 'attached' });
      await keepsHouseRule(page);
      const name = (await page.locator('.kf-identity-person').first().innerText()).trim();
      assert.ok(name !== '', 'the Fabric names the person signed in');
      return name;
    };

    /** Keycloak's sign-in again, as the person: password, then the code. */
    const signInAgain = async (page) => {
      assert.ok(onRealm(new URL(page.url())), 'only the stack’s own realm is answered');
      if ((await page.locator('#username').count()) > 0) {
        await page.locator('#username').fill(PERSONA);
      }
      await page.locator('#password').fill(password);
      await page.locator('#kc-login').click();
      const code = page.locator('#otp');
      await code.waitFor();
      await code.fill(await freshCode(totpSecret, usedCodes));
      await page.locator('#kc-login').click();
    };

    let totpSecret;
    const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
    const launchOptions = { headless: true };
    if (process.env.KF_BROWSER_EXECUTABLE) {
      launchOptions.executablePath = process.env.KF_BROWSER_EXECUTABLE;
    }
    const browser = await playwright.chromium.launch(launchOptions);
    let removedInConsole = false;
    try {
      // Every new account sets up a one-time code at its first sign-in (CONFIGURE_TOTP is the
      // realm's default action); the loader clears it for fixture personas, so it is put back.
      await admin.put(`${users}/${persona.id}`, {
        ...(await admin.get(`${users}/${persona.id}`)),
        requiredActions: ['CONFIGURE_TOTP'],
      });
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      context.setDefaultTimeout(STEP_TIMEOUT);
      context.setDefaultNavigationTimeout(STEP_TIMEOUT);
      const page = await context.newPage();
      const authenticator = await attachAuthenticator(page);

      // 1. Password and code, the way every person first signs in.
      await page.goto(`${WEB}/auth/login?next=/search`);
      await page.waitForURL(onRealm);
      await page.locator('#username').fill(PERSONA);
      await page.locator('#password').fill(password);
      await page.locator('#kc-login').click();
      const manual = page.locator('#mode-manual');
      await manual.waitFor();
      await manual.click();
      totpSecret = (await page.locator('#kc-totp-secret-key').innerText()).replace(/\s/g, '');
      await page.locator('#totp').fill(await freshCode(totpSecret, usedCodes));
      await page.locator('#userLabel').fill(LABEL);
      await page.locator('#saveTOTPBtn').click();
      const name = await arriveInFabric(page);
      t.diagnostic(`signed in with password and code as ${PERSONA}`);

      // 2. A passkey, from the account console's Signing in page.
      await addPasskey(page, { realm: REALM_URL, label: LABEL, signInAgain });
      const rpId = new URL(KEYCLOAK).hostname;
      const held = await authenticator.passkeys(rpId);
      assert.equal(held.length, 1, 'the authenticator holds one passkey for the realm');
      const added = (await secondFactors(admin, persona.id)).filter(
        (credential) => credential.type === 'webauthn-passwordless',
      );
      assert.deepEqual(
        added.map((credential) => credential.userLabel),
        [LABEL],
        'the account has the passkey, under the label the person gave it',
      );
      t.diagnostic('a passkey was added in the account console');

      // 3 and 4, twice: sign out of the Fabric (Keycloak's session ends with it), then sign in
      // with the passkey, typing nothing. First by the username field's offer of it, which
      // Chromium answers as the page loads; then, with that offer turned off as in a browser that
      // has none, by "Sign in with Passkey".
      let signatures = held[0].signCount;
      for (const by of ['field', 'button']) {
        if (by === 'button') await withoutFieldOffer(page);
        await page.goto(`${WEB}/search`);
        await page.getByRole('button', { name: 'Sign out' }).click();
        await page.waitForURL((url) => url.href === `${WEB}/`);
        const signIn = page.locator('[data-sign-in-choices] a', { hasText: /^Sign in$/ });
        await signIn.waitFor();
        await keepsHouseRule(page);
        assert.deepEqual(await ours(), [], 'no Keycloak session is left to sign them back in');
        const shown = [];
        const record = (frame) => {
          if (frame === page.mainFrame()) shown.push(frame.url());
        };
        page.on('framenavigated', record);
        const atSignIn = page.waitForURL(onRealm);
        await signIn.click();
        await atSignIn;
        await signInWithPasskey(page, (url) => !onRealm(url), { by });
        page.off('framenavigated', record);
        // A page Keycloak shows after its sign-in page (a password, a code) is a login action;
        // the passkey's answer is a redirect, which shows nothing.
        assert.deepEqual(
          shown.filter((url) => url.startsWith(`${REALM_URL}/login-actions/`)),
          [],
          'Keycloak showed no page after the passkey: no password, no code',
        );
        assert.equal(await arriveInFabric(page), name, 'the same person is signed in');
        const [after] = await authenticator.passkeys(rpId);
        assert.ok(after.signCount > signatures, 'the passkey signed for the sign-in');
        signatures = after.signCount;
        assert.equal((await ours()).length, 1, 'Keycloak holds the one session the passkey opened');
        t.diagnostic(
          by === 'field'
            ? 'signed in again by the username field’s offer of the passkey, typing nothing'
            : 'signed in again with “Sign in with Passkey”, typing nothing',
        );
      }

      // 5. Remove it, from the account console, and it is gone.
      assert.equal(await removePasskeys(page, { realm: REALM_URL, label: LABEL, signInAgain }), 1);
      removedInConsole = true;
      await openSigningIn(page, REALM_URL, signInAgain);
      assert.equal(await listedPasskeys(page, LABEL), 0, 'the console lists the passkey no more');
      await page.locator('[data-testid="webauthn-passwordless/not-set-up"]').waitFor();
      assert.deepEqual(
        (await secondFactors(admin, persona.id)).filter(
          (credential) => credential.type === 'webauthn-passwordless',
        ),
        [],
        'the account has no passkey',
      );
      t.diagnostic('the passkey was removed in the account console');

      assert.deepEqual(houseRule, [], `Fabric pages that break the house rule: ${houseRule}`);
      await authenticator.detach();
      await context.close();
    } finally {
      await browser.close();
      // Whatever failed: what the walk added goes, and the persona's actions are put back.
      for (const left of await secondFactors(admin, persona.id).catch(() => [])) {
        await admin.delete(`${users}/${persona.id}/credentials/${left.id}`).catch(() => undefined);
      }
      for (const id of await ours().catch(() => [])) {
        await admin.delete(`/realms/${REALM}/sessions/${id}`).catch(() => undefined);
      }
      const current = await admin.get(`${users}/${persona.id}`).catch(() => undefined);
      if (current !== undefined) {
        await admin.put(`${users}/${persona.id}`, { ...current, requiredActions }).catch(() => {});
      }
      if (!removedInConsole) t.diagnostic('cleaned up through the admin API');
    }
  },
);
