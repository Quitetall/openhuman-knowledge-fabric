/**
 * Sign in with Google, walked through a real browser against a real stack: Keycloak 26.4's own
 * pages, the realm's first-login flow (deploy/keycloak/knowledge-fabric-realm.json), the web's
 * sign-in button and the API's answer for the account that signed in.
 *
 * Google itself cannot be driven by a test, so a second realm in the stack's Keycloak stands in
 * for it: an OpenID provider registered in the Fabric's realm under the alias `google`, with the
 * same first-login flow and flags the host's provider gets, applied by the same code the host's
 * script runs (scripts/deploy/internal/google-sign-in.mjs). On a stack whose realm predates the
 * flow, that code creates it, exactly as it will on the host.
 *
 * What it proves:
 *   - an account with no one-time code is not linked on its password alone;
 *   - an existing person links Google at first sign-in only after their password and code, and
 *     is then the same person in the Fabric (the API answers for them);
 *   - after that, signing in with Google asks nothing more of the Fabric's realm;
 *   - an unknown Google account is told there is no account, and no Keycloak account is created.
 *
 * Opt-in only (`KF_GOOGLE_LIVE=1`): it needs a fixture stack with its sample loaded
 * (`fixtures/veracier/stack/stack.sh up` then `load --sample`, or the multi stack), the stack's
 * state directory (KF_STACK_STATE, for the Keycloak admin password) and the personas file. Bring
 * the stack up with `KF_WEB_IDP_HINTS=google` set, and keep it set here, to walk the Fabric's own
 * "Sign in with Google" button too, which is then required; without it the walk uses Keycloak's
 * button and says so. Only a loopback Keycloak is touched.
 *
 * It changes one persona (KF_GOOGLE_LIVE_PERSONA) while it runs: a one-time code and a Google
 * link, both removed at the end, with the stand-in realm and the stand-in provider. The
 * first-login flow and the realm's binding of it are left, since they are what the committed
 * realm says. Passwords and secrets are never logged or put in an assertion message.
 */

import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { assertLoopback } from '../../../fixtures/lib/keycloak.mjs';
import { personasFile, stackSettings } from '../../../fixtures/lib/stack.mjs';
import {
  adminSession,
  applyGoogleSignIn,
  committedSignIn,
  GOOGLE_ALIAS,
  identityProvider,
  REALM,
} from '../../../scripts/deploy/internal/google-sign-in.mjs';

const LIVE = process.env.KF_GOOGLE_LIVE === '1';
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SETTINGS = stackSettings();
const WEB = SETTINGS.web;
const KEYCLOAK = SETTINGS.keycloak;
/** The same Keycloak as its own container reaches it: the broker's back channel. */
const KEYCLOAK_INSIDE = (
  process.env.KF_GOOGLE_LIVE_KEYCLOAK_INSIDE ?? 'http://localhost:8080'
).replace(/\/$/, '');
const PERSONA = process.env.KF_GOOGLE_LIVE_PERSONA ?? 'claire.fontaine';
/**
 * Whether the web was started listing the provider. The stack's web inherits the environment it
 * was brought up with, so in CI (and in the README's commands) the variable this process sees is
 * the one the web read: the Fabric's button must then be there, not just Keycloak's.
 */
const WEB_LISTS_GOOGLE = (process.env.KF_WEB_IDP_HINTS ?? '')
  .split(',')
  .map((hint) => hint.trim())
  .includes('google');
const STAND_IN = 'kf-google-stand-in';
const STAND_IN_CLIENT = 'kf-google-broker';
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

// ── one-time codes (RFC 6238, the realm's policy: HMAC-SHA1, 6 digits, 30 s) ──────────────────

function base32(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const character of text.replace(/[\s=]/g, '').toUpperCase()) {
    const value = alphabet.indexOf(character);
    if (value < 0) throw new Error('the one-time-code secret is not base32');
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let at = 0; at + 8 <= bits.length; at += 8) bytes.push(parseInt(bits.slice(at, at + 8), 2));
  return Buffer.from(bytes);
}

/** A code for a counter the realm has not seen used, waiting out the window if needed. */
async function freshCode(secret, used) {
  let counter = Math.floor(Date.now() / 30_000);
  while (used.has(counter)) {
    await delay(30_000 - (Date.now() % 30_000) + 500);
    counter = Math.floor(Date.now() / 30_000);
  }
  used.add(counter);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', base32(secret)).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// ── the admin API ──────────────────────────────────────────────────────────────────────────

const r = (realm) => `/realms/${encodeURIComponent(realm)}`;

async function userNamed(admin, username) {
  const found = await admin.get(
    `${r(REALM)}/users?exact=true&briefRepresentation=false&username=${encodeURIComponent(username)}`,
  );
  assert.equal(found.length, 1, `exactly one Keycloak account named ${username}`);
  return found[0];
}

/** The persona as the fixture leaves it: no code, no Google link, no required action. */
async function restorePersona(admin, user) {
  await admin.delete(`${r(REALM)}/users/${user.id}/federated-identity/${GOOGLE_ALIAS}`);
  for (const credential of await admin.get(`${r(REALM)}/users/${user.id}/credentials`)) {
    if (credential.type === 'otp') {
      await admin.delete(`${r(REALM)}/users/${user.id}/credentials/${credential.id}`);
    }
  }
  const current = await admin.get(`${r(REALM)}/users/${user.id}`);
  await admin.put(`${r(REALM)}/users/${user.id}`, { ...current, requiredActions: [] });
}

async function removeStandIn(admin) {
  const provider = await admin.find(`${r(REALM)}/identity-provider/instances/${GOOGLE_ALIAS}`);
  if (provider !== undefined) {
    // Only ever the stand-in: a real Google provider is refused before anything is changed.
    assert.equal(provider.providerId, 'oidc', 'only the stand-in provider is removed');
    await admin.delete(`${r(REALM)}/identity-provider/instances/${GOOGLE_ALIAS}`);
  }
  await admin.delete(r(STAND_IN));
}

/** The stand-in: a realm of its own with one confidential client and two external accounts. */
async function createStandIn(admin, accounts, clientSecret) {
  await admin.post('/realms', {
    realm: STAND_IN,
    displayName: 'Google stand-in (test)',
    enabled: true,
    registrationAllowed: false,
  });
  await admin.post(`${r(STAND_IN)}/clients`, {
    clientId: STAND_IN_CLIENT,
    protocol: 'openid-connect',
    publicClient: false,
    secret: clientSecret,
    standardFlowEnabled: true,
    directAccessGrantsEnabled: false,
    redirectUris: [`${KEYCLOAK}${r(REALM)}/broker/${GOOGLE_ALIAS}/endpoint`],
  });
  for (const account of accounts) {
    // Google sends no preferred_username, so the broker names the identity by its email; the
    // stand-in's username is the email for the same result.
    await admin.post(`${r(STAND_IN)}/users`, {
      username: account.email,
      email: account.email,
      emailVerified: true,
      enabled: true,
      firstName: account.firstName,
      lastName: account.lastName,
      requiredActions: [],
      credentials: [{ type: 'password', value: account.password, temporary: false }],
    });
  }
}

function standInProvider(flowAlias, clientSecret) {
  const inside = `${KEYCLOAK_INSIDE}${r(STAND_IN)}/protocol/openid-connect`;
  return identityProvider({
    providerId: 'oidc',
    clientId: STAND_IN_CLIENT,
    clientSecret,
    flowAlias,
    config: {
      // The browser goes to the published port; Keycloak's own calls stay inside its container.
      // The stand-in names itself by the address the browser used, so that is the issuer, and
      // its userinfo endpoint, reached from inside, would refuse that issuer's token: the ID
      // token carries the email and names already, as Google's does.
      authorizationUrl: `${KEYCLOAK}${r(STAND_IN)}/protocol/openid-connect/auth`,
      tokenUrl: `${inside}/token`,
      jwksUrl: `${inside}/certs`,
      issuer: `${KEYCLOAK}${r(STAND_IN)}`,
      disableUserInfo: 'true',
      useJwksUrl: 'true',
      validateSignature: 'true',
      clientAuthMethod: 'client_secret_post',
      pkceEnabled: 'false',
    },
  });
}

// ── the browser ────────────────────────────────────────────────────────────────────────────

async function freshPage(browser) {
  const context = await browser.newContext();
  context.setDefaultTimeout(STEP_TIMEOUT);
  context.setDefaultNavigationTimeout(STEP_TIMEOUT);
  const page = await context.newPage();
  const visited = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) visited.push(frame.url());
  });
  return { context, page, visited };
}

const onRealm = (realm) => (url) => url.href.startsWith(`${KEYCLOAK}${r(realm)}/`);

/**
 * Start "Sign in with Google": the Fabric's own button when the web lists the provider
 * (KF_WEB_IDP_HINTS), else Keycloak's button on its sign-in page. Ends on the stand-in's page.
 */
async function startGoogle(page, { viaKeycloakPage = false } = {}) {
  await page.goto(`${WEB}/`);
  const button = page.locator(`a[data-identity-provider="${GOOGLE_ALIAS}"]`);
  let used = 'keycloak';
  if (!viaKeycloakPage && WEB_LISTS_GOOGLE) {
    await button.waitFor();
  }
  if (!viaKeycloakPage && (await button.count()) > 0) {
    assert.equal((await button.innerText()).trim(), 'Sign in with Google');
    await button.click();
    used = 'fabric';
  } else {
    await page.goto(`${WEB}/auth/login?next=/`);
    await page.waitForURL(onRealm(REALM));
    await page.locator(`#social-${GOOGLE_ALIAS}`).click();
  }
  await page.waitForURL(onRealm(STAND_IN));
  return used;
}

async function standInSignIn(page, account) {
  await page.locator('#username').fill(account.email);
  await page.locator('#password').fill(account.password);
  await page.locator('#kc-login').click();
}

async function bodyText(page) {
  return (await page.locator('body').innerText()).replace(/\s+/g, ' ');
}

/** Through the context picker, if the Fabric shows it, to a page the person can use. */
async function arriveInFabric(page) {
  await page.waitForURL((url) => url.href.startsWith(WEB) && !url.pathname.startsWith('/auth/'));
  if (new URL(page.url()).pathname === '/session/select') {
    const picker = page.locator('form[action="/auth/context"]:has(input[type="radio"])');
    const failure = page.locator('[data-assignments]');
    await Promise.race([picker.waitFor(), failure.waitFor()]);
    if ((await failure.count()) > 0) {
      throw new Error(`the context picker listed nothing: ${await failure.innerText()}`);
    }
    const radios = picker.locator('input[type="radio"][name="actingRoleId"]');
    if ((await picker.locator('input[type="radio"]:checked').count()) === 0) {
      await radios.first().check();
    }
    await picker.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForURL((url) => url.href.startsWith(WEB) && url.pathname !== '/session/select');
  }
}

test(
  'Sign in with Google: links an existing person after password and code, refuses the rest',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_GOOGLE_LIVE=1 with a fixture stack running and its sample loaded',
    timeout: 480_000,
  },
  async (t) => {
    assertLoopback(KEYCLOAK);
    const admin = await adminSession({
      origin: KEYCLOAK,
      username: 'admin',
      password: readFileSync(join(SETTINGS.state, 'keycloak-admin-password'), 'utf8').trim(),
    });
    const committed = committedSignIn(
      JSON.parse(readFileSync(join(ROOT, 'deploy/keycloak/knowledge-fabric-realm.json'), 'utf8')),
    );
    const existing = await admin.find(`${r(REALM)}/identity-provider/instances/${GOOGLE_ALIAS}`);
    assert.ok(
      existing === undefined || existing.providerId === 'oidc',
      'this realm has a real Google provider; run the walk on a fixture stack',
    );

    const persona = await userNamed(admin, PERSONA);
    const password = personaPassword(PERSONA);
    assert.ok(persona.email, `${PERSONA} has an email for Google to match`);
    const unknownEmail = `nobody-${randomBytes(4).toString('hex')}@stand-in.example`;
    const google = {
      email: persona.email,
      firstName: persona.firstName,
      lastName: persona.lastName,
      password: randomBytes(18).toString('base64url'),
    };
    const unknown = {
      email: unknownEmail,
      firstName: 'Nobody',
      lastName: 'Known',
      password: randomBytes(18).toString('base64url'),
    };
    const clientSecret = randomBytes(24).toString('base64url');
    const usedCodes = new Set();
    let totpSecret;

    const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
    const launchOptions = { headless: true };
    if (process.env.KF_BROWSER_EXECUTABLE) {
      launchOptions.executablePath = process.env.KF_BROWSER_EXECUTABLE;
    }
    const browser = await playwright.chromium.launch(launchOptions);
    try {
      await removeStandIn(admin);
      await restorePersona(admin, persona);
      await createStandIn(admin, [google, unknown], clientSecret);
      const changes = await applyGoogleSignIn({
        admin,
        committed,
        provider: standInProvider(committed.flowAlias, clientSecret),
      });
      t.diagnostic(`realm: ${changes.length === 0 ? 'already matched' : changes.join('; ')}`);
      const accountsBefore = await admin.get(`${r(REALM)}/users/count`);

      await t.test('an account with no one-time code is not linked on its password', async () => {
        const { context, page } = await freshPage(browser);
        const entry = await startGoogle(page);
        assert.ok(entry === 'fabric' || !WEB_LISTS_GOOGLE, 'the Fabric’s button was used');
        if (entry === 'keycloak') {
          t.diagnostic('the web lists no Google button (KF_WEB_IDP_HINTS unset): used Keycloak’s');
        }
        await standInSignIn(page, google);
        // Back in the Fabric's realm: the account found by the email, to be signed in as.
        await page.waitForURL(onRealm(REALM));
        await page.getByText('Authenticate to link your account with Google').waitFor();
        await page.locator('#password').fill(password);
        await page.locator('#kc-login').click();
        await page.getByText('no one-time code yet, so Google was not linked').waitFor();
        assert.ok(onRealm(REALM)(new URL(page.url())), 'the refusal is Keycloak’s page');
        const links = await admin.get(`${r(REALM)}/users/${persona.id}/federated-identity`);
        assert.deepEqual(links, [], 'nothing was linked');
        await context.close();
      });

      await t.test(
        'the person sets up a one-time code by signing in with the password',
        async () => {
          const current = await admin.get(`${r(REALM)}/users/${persona.id}`);
          await admin.put(`${r(REALM)}/users/${persona.id}`, {
            ...current,
            requiredActions: ['CONFIGURE_TOTP'],
          });
          const { context, page } = await freshPage(browser);
          await page.goto(`${WEB}/auth/login?next=/`);
          await page.waitForURL(onRealm(REALM));
          await page.locator('#username').fill(PERSONA);
          await page.locator('#password').fill(password);
          await page.locator('#kc-login').click();
          const manual = page.locator('#mode-manual');
          await manual.waitFor();
          await manual.click();
          totpSecret = (await page.locator('#kc-totp-secret-key').innerText()).trim();
          await page.locator('#totp').fill(await freshCode(totpSecret, usedCodes));
          await page.locator('#userLabel').fill('google-sign-in-live');
          await page.locator('#saveTOTPBtn').click();
          await arriveInFabric(page);
          const credentials = await admin.get(`${r(REALM)}/users/${persona.id}/credentials`);
          assert.equal(credentials.filter((c) => c.type === 'otp').length, 1);
          await context.close();
        },
      );

      await t.test(
        'links at first Google sign-in after password and code, as the same person',
        async () => {
          const { context, page } = await freshPage(browser);
          await startGoogle(page);
          await standInSignIn(page, google);
          await page.waitForURL(onRealm(REALM));
          await page.getByText('Authenticate to link your account with Google').waitFor();
          await page.locator('#password').fill(password);
          await page.locator('#kc-login').click();
          await page.locator('#otp').fill(await freshCode(totpSecret, usedCodes));
          await page.locator('#kc-login').click();
          await arriveInFabric(page);
          const links = await admin.get(`${r(REALM)}/users/${persona.id}/federated-identity`);
          assert.equal(links.length, 1);
          assert.equal(links[0].identityProvider, GOOGLE_ALIAS);
          assert.equal(links[0].userName, google.email);
          // The same Keycloak account, so the same (issuer, subject), so the same person: the API
          // answers a search for them rather than `unknown_subject`.
          await page.goto(`${WEB}/search?q=qualite`);
          await page.locator('section[data-list="lexical"]').waitFor({ state: 'attached' });
          await context.close();
        },
      );

      await t.test('later Google sign-ins ask nothing more of the Fabric’s realm', async () => {
        const { context, page, visited } = await freshPage(browser);
        await startGoogle(page, { viaKeycloakPage: true });
        const before = visited.length;
        await standInSignIn(page, google);
        await arriveInFabric(page);
        const asked = visited
          .slice(before)
          .filter((url) => url.startsWith(`${KEYCLOAK}${r(REALM)}/login-actions/`));
        assert.deepEqual(asked, [], 'no password, code or link page on the way back');
        await page.goto(`${WEB}/search?q=qualite`);
        await page.locator('section[data-list="lexical"]').waitFor({ state: 'attached' });
        await context.close();
      });

      await t.test(
        'an unknown Google account is told there is no account, and none is made',
        async () => {
          const { context, page } = await freshPage(browser);
          await startGoogle(page);
          await standInSignIn(page, unknown);
          await page.waitForURL(onRealm(REALM));
          await page
            .getByText(
              `There is no Knowledge Fabric account for the Google address ${unknownEmail}`,
            )
            .waitFor();
          const text = await bodyText(page);
          assert.match(text, /nothing was created/);
          assert.match(text, /Ask whoever invited you to Knowledge Fabric/);
          assert.equal(
            await admin.get(`${r(REALM)}/users/count`),
            accountsBefore,
            'no account made',
          );
          for (const field of ['email', 'username']) {
            const found = await admin.get(
              `${r(REALM)}/users?exact=true&${field}=${encodeURIComponent(unknownEmail)}`,
            );
            assert.deepEqual(found, [], `no account with that ${field}`);
          }
          await context.close();
        },
      );
    } finally {
      await browser.close();
      await restorePersona(admin, persona).catch(() => undefined);
      await removeStandIn(admin).catch(() => undefined);
    }
  },
);
