/* global document */
/**
 * Passkeys in a real browser: Chromium's virtual authenticator, and Keycloak 26.4's own pages for
 * adding a passkey, signing in with it and removing it. Shared by passkey-sign-in-live.test.mjs
 * (a fixture stack) and the receipts runner's `sign-in-passkey` step (a deployed host,
 * host/steps.mjs), so both drive the same pages the same way.
 *
 * THE AUTHENTICATOR stands in for the one built into a phone or a laptop, through the Chrome
 * DevTools Protocol's WebAuthn domain: CTAP 2 on the internal transport, holding resident keys (the
 * passkey lives on the authenticator, so nobody types a username), with user verification that
 * passes (the face, fingerprint or PIN check). Presence is simulated: each request is answered as
 * if the person touched it. The realm's passwordless policy requires a resident key and user
 * verification (deploy/keycloak/knowledge-fabric-realm.json), which is what lets a passkey stand
 * for both the password and the one-time code.
 *
 * KEYCLOAK'S PAGES, as docs/deployment/identity-and-login.md ("Remember me and passkeys") tells a
 * person to use them:
 *   add      the account console (`<realm>/account/account-security/signing-in`): Passkey →
 *            "Set up Passkey" → Keycloak's "Passkey Registration" page (the realm's
 *            `webauthn-register-passwordless` action) → Register → the label it prompts for
 *   sign in  the sign-in page's "Sign in with Passkey" (`#authenticateWebAuthnButton`), or the
 *            username field's own offer of a saved passkey (conditional mediation). Chromium
 *            answers the field's offer from a virtual authenticator as soon as the page loads, so
 *            the button is walked with that offer turned off (withoutFieldOffer), as in a browser
 *            that has none
 *   remove   the account console's Delete on that passkey → Keycloak's "Delete <label>" page (the
 *            realm's `delete_credential` action) → "Confirm deletion"
 * Any of the account console's actions may first ask the person to sign in again (Keycloak's
 * re-authentication for a credential change); `signInAgain(page)` answers it as that person.
 *
 * What it cannot see: a real authenticator's own prompt, or a browser other than Chromium.
 */

/** The virtual authenticator's options: a platform passkey with user verification. */
export const PASSKEY_AUTHENTICATOR = Object.freeze({
  protocol: 'ctap2',
  transport: 'internal',
  hasResidentKey: true,
  hasUserVerification: true,
  isUserVerified: true,
  automaticPresenceSimulation: true,
});

/**
 * Attaches a virtual authenticator to `page` (CDP's WebAuthn domain is per page). Returns what a
 * test reads from it, and `detach()`, which removes it.
 */
export async function attachAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: PASSKEY_AUTHENTICATOR,
  });
  const credentials = async () =>
    (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials;
  return {
    /** The passkeys it holds (each with its private key: never logged). */
    credentials,
    /** The passkeys of `rpId`, by credential id, with the count of signatures each has made. */
    async passkeys(rpId) {
      return (await credentials())
        .filter((credential) => credential.isResidentCredential && credential.rpId === rpId)
        .map(({ credentialId, signCount }) => ({ credentialId, signCount }));
    },
    /** Copies `credential` (as `credentials()` gave it) in: the same passkey, on this page. */
    async add(credential) {
      await cdp.send('WebAuthn.addCredential', { authenticatorId, credential });
    },
    async detach() {
      await cdp
        .send('WebAuthn.removeVirtualAuthenticator', { authenticatorId })
        .catch(() => undefined);
      await cdp.send('WebAuthn.disable').catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    },
  };
}

/** The realm's own address (`<origin>/realms/<realm>`) from any address under it. */
export function realmBase(url) {
  const parsed = new URL(url);
  const realm = /^\/realms\/([^/]+)\//.exec(parsed.pathname);
  if (realm === null) throw new Error(`not a Keycloak realm's page: ${parsed.origin}`);
  return `${parsed.origin}/realms/${realm[1]}`;
}

/** The account console's Signing in page for the realm at `realm` (realmBase). */
export function signingInPage(realm) {
  return `${realm}/account/account-security/signing-in`;
}

const LIST = '[data-testid="webauthn-passwordless/credential-list"]';

/** The rows of the Passkey list on the Signing in page that carry `label`. */
function passkeyRows(page, label) {
  return page
    .locator(`${LIST} [id^="cred-"]`)
    .filter({ has: page.locator('[data-testrole="label"]', { hasText: label }) });
}

/**
 * Opens the Signing in page and waits for its Passkey list. When Keycloak asks for the sign-in
 * first, `signInAgain` answers it. A realm that does not offer passkeys lists no Passkey there.
 */
export async function openSigningIn(page, realm, signInAgain) {
  await page.goto(signingInPage(realm));
  // The page lists every kind of credential at once (password, code, passkey), or not at all.
  const lists = page.locator('[data-testid$="/credential-list"]');
  await lists.or(page.locator('#kc-form-login')).first().waitFor({ timeout: 45_000 });
  if ((await lists.count()) === 0) {
    await signInAgain(page);
    await lists.first().waitFor({ timeout: 45_000 });
  }
  const list = page.locator(LIST);
  if ((await list.count()) === 0) {
    throw new Error(
      'the account console’s Signing in page offers no Passkey: the realm does not offer passkeys',
    );
  }
  return list;
}

/**
 * On a Keycloak page after an account console action: when it asks for the sign-in again, answer
 * it; then wait for `wanted`. The re-authentication page may be answered by the passkey itself
 * (the username field's offer), so it is waited out, not assumed.
 */
async function afterAction(page, wanted, signInAgain) {
  const login = page.locator('#kc-form-login');
  await wanted.or(login).first().waitFor({ timeout: 45_000 });
  if ((await wanted.count()) > 0) return;
  // Re-authentication: the passkey's offer may already be signing in.
  const settled = await wanted
    .first()
    .waitFor({ timeout: 5_000 })
    .then(
      () => true,
      () => false,
    );
  if (!settled) {
    await signInAgain(page);
    await wanted.first().waitFor({ timeout: 45_000 });
  }
}

/**
 * Adds a passkey labelled `label` from the account console, as a person does, on a page with an
 * authenticator attached. Ends on the Signing in page with the passkey listed.
 */
export async function addPasskey(page, { realm, label, signInAgain }) {
  await openSigningIn(page, realm, signInAgain);
  await page.locator('[data-testid="webauthn-passwordless/create"]').click();
  const register = page.locator('#registerWebAuthn');
  await afterAction(page, register, signInAgain);
  // "Sign out from other devices" stays unticked: the person's other sessions are theirs.
  const others = page.locator('#logout-sessions');
  if ((await others.count()) > 0 && (await others.isChecked())) await others.uncheck();
  // After the authenticator answers, the page prompts for the passkey's label.
  page.once('dialog', (dialog) => {
    dialog.accept(label).catch(() => undefined);
  });
  await register.click();
  const listed = passkeyRows(page, label);
  const failed = page.locator('#kc-error-message, .kc-feedback-text, #input-error');
  await listed.or(failed).first().waitFor({ timeout: 45_000 });
  if ((await listed.count()) === 0) {
    const said = (await failed.allTextContents()).map((text) => text.trim()).join(' / ');
    throw new Error(`Keycloak did not register the passkey: ${said}`);
  }
}

/** How many passkeys labelled `label` the Signing in page lists (it must be open). */
export async function listedPasskeys(page, label) {
  await page.locator(LIST).waitFor();
  return passkeyRows(page, label).count();
}

/**
 * Removes every passkey labelled `label` from the account console, each through Keycloak's own
 * confirmation. Ends on the Signing in page; returns how many it removed.
 */
export async function removePasskeys(page, { realm, label, signInAgain }) {
  let removed = 0;
  await openSigningIn(page, realm, signInAgain);
  while ((await passkeyRows(page, label).count()) > 0) {
    await passkeyRows(page, label).first().locator('[data-testrole="remove"]').click();
    const confirm = page.locator('#kc-accept');
    await afterAction(page, confirm, signInAgain);
    const asked = (await page.locator('#kc-delete-text').innerText()).trim();
    if (!asked.includes(label)) throw new Error(`Keycloak asked to delete another credential`);
    await confirm.click();
    await page.locator(LIST).waitFor({ timeout: 45_000 });
    removed += 1;
    if (removed > 5) throw new Error('the passkey is still listed after five removals');
  }
  return removed;
}

/**
 * Turns off the username field's offer of saved passkeys on `page` from its next page on, as in a
 * browser that has none (`PublicKeyCredential.isConditionalMediationAvailable()` answers false):
 * Keycloak then leaves the passkey to its "Sign in with Passkey" button. Without this, Chromium
 * answers the field's offer from a virtual authenticator as soon as the sign-in page loads, and the
 * button is never needed.
 */
export async function withoutFieldOffer(page) {
  await page.addInitScript(() => {
    if (typeof globalThis.PublicKeyCredential === 'function') {
      Object.defineProperty(globalThis.PublicKeyCredential, 'isConditionalMediationAvailable', {
        configurable: true,
        value: async () => false,
      });
    }
  });
}

/**
 * Signs in on Keycloak's sign-in page (already open) with the passkey on this page's
 * authenticator, typing nothing. `by: 'button'` presses "Sign in with Passkey" (the field's offer
 * turned off, withoutFieldOffer); `by: 'field'` presses nothing and waits for the username field's
 * offer to answer. Resolves once the browser has left the sign-in page for `arrived(url)`.
 */
export async function signInWithPasskey(page, arrived, { by }) {
  const gone = page.waitForURL(arrived, { timeout: 45_000 }).then(
    () => 'gone',
    (error) => error,
  );
  if (by === 'button') {
    const button = page.locator('#authenticateWebAuthnButton');
    const shown = await Promise.race([
      gone,
      button.waitFor({ timeout: 45_000 }).then(
        () => 'shown',
        () => 'not shown',
      ),
    ]);
    if (shown === 'gone') throw new Error('the sign-in page went on before its button was pressed');
    if (shown !== 'shown') {
      throw new Error('Keycloak’s sign-in page offers no “Sign in with Passkey”');
    }
    await button.click();
  }
  const result = await gone;
  if (result !== 'gone') {
    const asked = await asksFor(page).catch(() => []);
    const message = await page
      .locator('#kc-error-message, .kc-feedback-text, #input-error')
      .allTextContents()
      .catch(() => []);
    const said = message.map((text) => text.trim()).join(' / ');
    const at = new URL(page.url());
    throw new Error(
      (by === 'button'
        ? 'the passkey did not sign in'
        : 'the username field’s offer of the passkey did not sign in') +
        (asked.length === 0 ? '' : `: Keycloak asked for ${asked.join(' and ')}`) +
        (said === '' ? '' : `; Keycloak says “${said}”`) +
        ` (stopped at ${at.origin}${at.pathname})`,
      { cause: result },
    );
  }
}

/** What Keycloak's page (open on `page`) asks a person to type: a password, a one-time code. */
export async function asksFor(page) {
  return page.evaluate(() =>
    [
      ['a password', '#password:not([type="hidden"])'],
      ['a one-time code', '#otp'],
      ['a one-time code’s setup', '#kc-totp-secret-key, #mode-manual'],
    ]
      .filter(([, selector]) => document.querySelector(selector) !== null)
      .map(([what]) => what),
  );
}
