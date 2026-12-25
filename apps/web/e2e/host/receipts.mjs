#!/usr/bin/env node
/**
 * Receipts from a deployed Knowledge Fabric host: a real browser drives the real host as the
 * host's own receipts members, one step per feature, and keeps what each step showed (screenshots,
 * the pages it visited and the facts it asserted, in receipt.json) as evidence that the feature
 * works there, not only in CI.
 *
 *   secrets run --only KF_RECEIPTS_USERNAME,KF_RECEIPTS_PASSWORD,KF_RECEIPTS_TOTP_SECRET,\
 *       KF_RECEIPTS_REVIEWER_USERNAME,KF_RECEIPTS_REVIEWER_PASSWORD,KF_RECEIPTS_REVIEWER_TOTP_SECRET -- \
 *     env KF_RECEIPTS_READER_MODEL_PORT=1234 \
 *     node apps/web/e2e/host/receipts.mjs --web https://kf-vps-1.taildf1017.ts.net \
 *       --out <dir> --release <release id> [--issuer <origin or port>] [--only step,step]
 *       [--list] [--enrol]
 *
 * Two members, both ordinary invited members (`kf invite`) signing in the way a person does
 * (password, one-time code, Remember me):
 *   "KF receipts"           adds, captures, files and asks; the author of what it adds
 *   "KF receipts reviewer"  acts with technical authority and verifies what the author added
 *                           (separation of duty: nobody verifies their own record). Optional: the
 *                           steps that need it are skipped without its secrets.
 * They work only on real content (KF's own documents, content.mjs), so a run adds nothing a person
 * would call test data, and a rerun adds nothing at all (steps.mjs, RERUNS). Their secrets come
 * from the environment, which the secrets store fills, and are never printed, written or put in a
 * receipt (rules.mjs); no screenshot is taken while a sign-in page is open or a page shows a
 * secret, and what a text field holds is masked in every screenshot. `--enrol` is a first
 * sign-in: it sets up the one-time code Keycloak asks for and hands the new key to
 * `secrets set KF_RECEIPTS_TOTP_SECRET` (or `..._REVIEWER_TOTP_SECRET`) on stdin.
 *
 * Optional settings, read from the environment:
 *   KF_RECEIPTS_READER_MODEL_PORT   the port of an OpenAI-compatible model server on 127.0.0.1
 *                                   (LM Studio 1234, Ollama 11434); Ask is skipped without one
 *   KF_RECEIPTS_READER_MODEL        the model to use there (default: the first chat model listed)
 *   KF_RECEIPTS_NTFY_URL            a real ntfy topic address for a test push (secret: scrubbed)
 *
 * `--web` is the host's https origin; plain http is accepted only for a fixture stack on
 * localhost, which is also the only place the one-time code may be absent. Each option is given
 * once. KF_RECEIPTS_LOOPBACK_ONLY=1 (set by fixture.mjs) refuses any origin but localhost.
 * Before each password or code is typed, the page's own origin is checked: localhost for a
 * fixture stack; for a deployed host, the host itself or the sign-in declared with `--issuer`
 * (an https origin, or a port on the host's name). A redirect anywhere else is refused.
 *
 * Exit 0 when every selected step passed, 1 when any failed, 3 when none failed but some were
 * skipped (each skip and its reason is in the receipt), 2 when the run could not start.
 */

/* global setTimeout */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { phoneCapture, speak, toneWav } from './content.mjs';
import {
  ACCOUNTS,
  accountFromEnv,
  exitCode,
  guardedFill,
  issuerOrigin,
  onWeb,
  makeScrub,
  outcomeOf,
  parseRunnerArgs,
  photoRefusal,
  receiptDocuments,
  releaseId,
  screenshotOptions,
  secretsFromEnv,
  signInRefusal,
  skip,
  webOrigin,
} from './rules.mjs';
import { PENDING, STEPS, takeRetries } from './steps.mjs';
import { freshCode } from './totp.mjs';

const STEP_TIMEOUT = 45_000;
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

/** Every secret this run holds; a key Keycloak shows during --enrol is added as it is read. */
const SECRETS = secretsFromEnv(process.env);
/** Any message this run writes passes through here: a secret never reaches a log or a receipt. */
const scrub = makeScrub(SECRETS);

function refuse(message) {
  process.stderr.write(`receipts: ${scrub(message)}\n`);
  process.exit(2);
}

let values;
try {
  values = parseRunnerArgs(process.argv.slice(2));
} catch (error) {
  refuse(error.message);
}

if (values.list) {
  for (const step of STEPS) process.stdout.write(`${step.id}\t${step.feature}\t${step.title}\n`);
  for (const gap of PENDING) process.stdout.write(`(${gap.id})\t${gap.feature}\t${gap.reason}\n`);
  process.exit(0);
}

let WEB;
let LOOPBACK;
try {
  ({ web: WEB, loopback: LOOPBACK } = webOrigin(values.web));
} catch (error) {
  refuse(error.message);
}
// fixture.mjs hands a fixture stack's persona passwords over; they never leave this computer.
const LOOPBACK_ONLY = process.env.KF_RECEIPTS_LOOPBACK_ONLY === '1';
if (LOOPBACK_ONLY && !LOOPBACK)
  refuse('these are a fixture stack’s accounts: --web must be on localhost');
/** Where a password or code may be typed (signInRefusal): checked before every keystroke. */
let SIGN_IN;
try {
  SIGN_IN = {
    web: WEB,
    loopback: LOOPBACK,
    loopbackOnly: LOOPBACK_ONLY,
    issuer: issuerOrigin(values.issuer, WEB),
  };
} catch (error) {
  refuse(error.message);
}
if (values.out === undefined) refuse('--out names the receipts directory');
let RELEASE;
try {
  RELEASE = releaseId(values.release);
} catch (error) {
  refuse(
    values.release === undefined ? '--release names the release the host runs' : error.message,
  );
}
const AUTHOR = accountFromEnv(process.env, 'author');
const REVIEWER = accountFromEnv(process.env, 'reviewer');
if (AUTHOR.username === '' || AUTHOR.password === '')
  refuse('KF_RECEIPTS_USERNAME and _PASSWORD come from the store');
if (AUTHOR.totpSecret === '' && !values.enrol && !LOOPBACK)
  refuse('KF_RECEIPTS_TOTP_SECRET is missing (first run: --enrol)');
if ((REVIEWER.username === '') !== (REVIEWER.password === ''))
  refuse('KF_RECEIPTS_REVIEWER_USERNAME and _PASSWORD come together from the store');
if (REVIEWER.username !== '' && REVIEWER.username === AUTHOR.username)
  refuse('the reviewer must be another member than the author (separation of duty)');

const only = values.only === undefined ? undefined : new Set(values.only.split(','));
if (only !== undefined) {
  const pending = [...only].filter((id) => PENDING.some((gap) => gap.id === id));
  if (pending.length > 0) refuse(`no step for ${pending.join(', ')}: --list says why`);
  const unknown = [...only].filter((id) => !STEPS.some((step) => step.id === id));
  if (unknown.length > 0) refuse(`unknown step: ${unknown.join(', ')}`);
}
const selected = STEPS.filter((step) => only === undefined || only.has(step.id));
const OUT = resolve(values.out);
mkdirSync(OUT, { recursive: true });

const ENV = {
  readerModelPort: /^\d{2,5}$/.test(process.env.KF_RECEIPTS_READER_MODEL_PORT ?? '')
    ? process.env.KF_RECEIPTS_READER_MODEL_PORT
    : undefined,
  readerModel: process.env.KF_RECEIPTS_READER_MODEL || undefined,
  ntfyUrl: process.env.KF_RECEIPTS_NTFY_URL || undefined,
};

/** Keycloak's TOTP setup, on a first sign-in: read the key it shows, keep it, answer with it. */
async function enrol(page, which, lastCode) {
  const refusal = signInRefusal(page.url(), SIGN_IN);
  if (refusal !== null) throw new Error(refusal);
  const manual = page.locator('#mode-manual, a:has-text("Unable to scan")').first();
  if ((await page.locator('#kc-totp-secret-key').count()) === 0) await manual.click();
  const shown = (await page.locator('#kc-totp-secret-key').innerText()).trim();
  SECRETS.unshift(shown, shown.replace(/\s/g, ''));
  const kept = spawnSync('secrets', ['set', ACCOUNTS[which].totp], {
    input: `${shown.replace(/\s/g, '')}\n`,
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: 60_000,
  });
  if (kept.status !== 0)
    throw new Error('the secrets store did not keep the new one-time code key');
  await guardedFill(page, '#totp', await freshCode(shown, lastCode), SIGN_IN);
  if ((await page.locator('#userLabel').count()) > 0) {
    await guardedFill(page, '#userLabel', 'receipts runner', SIGN_IN);
  }
  await page.locator('#saveTOTPBtn, input[type="submit"], button[type="submit"]').first().click();
}

/**
 * Sign `which` member in the way a person does: password, Remember me, then the code; take the
 * context the picker preselects (or the first). Each member has its own browser context.
 */
async function signIn(browser, which, account) {
  const context = await browser.newContext({ viewport: DESKTOP });
  context.setDefaultTimeout(STEP_TIMEOUT);
  context.setDefaultNavigationTimeout(STEP_TIMEOUT);
  const page = await context.newPage();
  try {
    await signInOn(page, which, account);
  } catch (error) {
    // Where it stopped, by origin, path and heading: never the address's query, which carries
    // the sign-in state.
    const at = new URL(page.url());
    const heading = await page
      .locator('h1, #kc-page-title')
      .first()
      .textContent({ timeout: 2_000 })
      .catch(() => null);
    // What the page said about it: an app's status or a sign-in page's own message.
    const said = (
      await page
        .locator('main [role="status"], main [role="alert"], .kc-feedback-text, #input-error')
        .allTextContents()
        .catch(() => [])
    )
      .map((text) => text.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(' / ');
    throw new Error(
      `the ${which} could not sign in: ${error instanceof Error ? error.message.split('\n')[0] : error} ` +
        `(stopped at ${at.origin}${at.pathname}, “${heading?.trim() ?? 'no heading'}”` +
        `${said === '' ? '' : `, saying “${said}”`})`,
      { cause: error },
    );
  }
  return { context, page };
}

/**
 * Answer Keycloak's sign-in form on `page` as a person does: password and Remember me, then the
 * one-time code (or, on a first sign-in, its setup). The caller waits for the host's page.
 */
async function answerSignIn(page, which, account, lastCode = { step: -1 }) {
  // Keycloak names the account itself when it asks an account it knows to sign in again.
  if ((await page.locator('#username').count()) > 0) {
    await guardedFill(page, '#username', account.username, SIGN_IN);
  }
  await guardedFill(page, '#password', account.password, SIGN_IN);
  const remember = page.locator('#rememberMe');
  if ((await remember.count()) > 0) await remember.check();
  await page.locator('#kc-login').click();
  // What Keycloak answers with: the host, a one-time code, or (on a first sign-in) its
  // authenticator setup. That page opens on a QR code; its key is shown as text only after
  // "Unable to scan?" (#mode-manual), so the setup is known by either (kf-vps-1, 2026-12-25: a
  // check for the key alone missed it and waited out the timeout). Waited for, not counted at
  // once: right after the click the page may still be the sign-in form.
  const setup = page.locator('#kc-totp-secret-key, #mode-manual');
  const code = page.locator('#otp');
  const settled = (wait) =>
    wait.then(
      () => true,
      () => false,
    );
  await Promise.race([
    settled(page.waitForURL((url) => onWeb(url, WEB) && !url.pathname.startsWith('/auth/'))),
    settled(setup.first().waitFor()),
    settled(code.waitFor()),
  ]);
  if ((await setup.count()) > 0) {
    if (!values.enrol)
      throw new Error(`Keycloak asks the ${which} to set up a one-time code: run with --enrol`);
    await enrol(page, which, lastCode);
  } else if ((await page.locator('#otp').count()) > 0) {
    if (account.totpSecret === '')
      throw new Error(`Keycloak asks the ${which} for a code and no key is in the store`);
    await guardedFill(page, '#otp', await freshCode(account.totpSecret, lastCode), SIGN_IN);
    await page.locator('#kc-login').click();
  }
}

async function signInOn(page, which, account) {
  const lastCode = { step: -1 };
  // A page only a signed-in member sees: the home page shows a stranger a "Sign in" page instead
  // of sending them to sign in, so opening it would skip the sign-in this step shows.
  await page.goto(`${WEB}/search`);
  if (!onWeb(page.url(), WEB) || new URL(page.url()).pathname.startsWith('/auth/')) {
    await answerSignIn(page, which, account, lastCode);
  }
  await arriveSignedIn(page, which);
}

/**
 * After a sign-in on `page`, whichever way it was made: back on the host, through the context
 * picker (the one it preselects, or the first), to the home page with the member's name in the
 * header. Throws when the name is not there.
 */
async function arriveSignedIn(page, which) {
  await page.waitForURL((url) => onWeb(url, WEB) && !url.pathname.startsWith('/auth/'));
  if (new URL(page.url()).pathname === '/session/select') {
    const picker = page.locator('form[action="/auth/context"]:has(input[type="radio"])');
    // The roles are listed by the API, which answers 503 while the attestor is briefly away;
    // the page then says it could not list them. A person reloads, and so does the runner.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await picker.waitFor({ timeout: 20_000 });
        break;
      } catch (error) {
        if (attempt === 6 || (await page.locator('[data-assignments="unavailable"]').count()) === 0)
          throw error;
        await page.waitForTimeout(10_000);
        await page.reload();
      }
    }
    const checked = picker.locator('input[type="radio"][name="actingRoleId"]:checked');
    if ((await checked.count()) === 0) {
      await picker.locator('input[type="radio"][name="actingRoleId"]').first().check();
    }
    await picker.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/session/'));
  }
  // Signed in, or the run stops here: a stranger's pages would pass for a member's.
  await page.goto(`${WEB}/`);
  const person = page.locator('.kf-identity-person');
  try {
    await person.first().waitFor();
  } catch {
    throw new Error(`the ${which} is not signed in after the sign-in (no name in the header)`);
  }
}

/**
 * A screenshot, refused on a sign-in page (the one place a password is on screen) and on a page
 * whose text shows a secret; what any text field holds is masked (screenshotOptions).
 */
async function shot(page, name) {
  const refusal = photoRefusal({
    url: page.url(),
    web: WEB,
    // Text that cannot be read is null, and a page not known to be clean is not photographed.
    text: await page
      .locator('body')
      .innerText({ timeout: 10_000 })
      .catch(() => null),
    secrets: SECRETS,
  });
  if (refusal !== null) throw new Error(refusal);
  const file = `${name}.png`;
  await page.screenshot(screenshotOptions(page, join(OUT, file)));
  return file;
}

/** The spoken note the phone capture records, made before the browser starts (its microphone). */
function voiceNote(tmp) {
  if (!selected.some((step) => step.id === 'capture-phone')) return undefined;
  const path = join(tmp, 'voice-note.wav');
  const spoken = speak(phoneCapture(RELEASE).speech, path);
  if (spoken !== undefined) return { path, ...spoken };
  writeFileSync(path, toneWav(4));
  return { path, what: 'a 440 Hz tone, not speech (no speech synthesizer here)', seconds: 4 };
}

async function main() {
  const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
  const tmp = mkdtempSync(join(tmpdir(), 'kf-receipts-'));
  const voice = voiceNote(tmp);
  const launchOptions = {
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      ...(voice === undefined ? [] : [`--use-file-for-fake-audio-capture=${voice.path}`]),
    ],
  };
  if (process.env.KF_BROWSER_EXECUTABLE)
    launchOptions.executablePath = process.env.KF_BROWSER_EXECUTABLE;
  const browser = await playwright.chromium.launch(launchOptions);
  const started = new Date().toISOString();
  const results = [];
  /** The pages the running step visits, as paths on the host (never a sign-in page). */
  let visited = new Set();
  const track = (page) => {
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      if (!onWeb(url, WEB)) return;
      const { pathname, search } = new URL(url);
      if (pathname.startsWith('/auth/')) return;
      visited.add(scrub(`${pathname}${search}`));
    });
    return page;
  };
  try {
    const { context, page } = await signIn(browser, 'author', AUTHOR);
    track(page);

    const extra = [];
    const phone = async ({ microphone = false } = {}) => {
      const phoneContext = await browser.newContext({
        viewport: PHONE,
        isMobile: true,
        hasTouch: true,
        // The member's session as it is now: it is renewed as the run goes, and a copy taken at
        // sign-in would be a stranger's by the end.
        storageState: await context.storageState(),
      });
      phoneContext.setDefaultTimeout(STEP_TIMEOUT);
      phoneContext.setDefaultNavigationTimeout(STEP_TIMEOUT);
      if (microphone) await phoneContext.grantPermissions(['microphone'], { origin: WEB });
      extra.push(phoneContext);
      return track(await phoneContext.newPage());
    };
    let reviewerSession;
    const reviewer = async () => {
      if (REVIEWER.username === '') {
        skip('no reviewer member (KF_RECEIPTS_REVIEWER_USERNAME and _PASSWORD)');
      }
      if (reviewerSession === undefined) {
        reviewerSession = await signIn(browser, 'reviewer', REVIEWER);
        extra.push(reviewerSession.context);
        track(reviewerSession.page);
      }
      return { page: reviewerSession.page };
    };
    // A desktop page in a browser context of its own: no cookies, nobody signed in, as on
    // another computer. Closed when the run ends.
    const freshPage = async () => {
      const freshContext = await browser.newContext({ viewport: DESKTOP });
      freshContext.setDefaultTimeout(STEP_TIMEOUT);
      freshContext.setDefaultNavigationTimeout(STEP_TIMEOUT);
      extra.push(freshContext);
      return track(await freshContext.newPage());
    };
    const shared = {};
    for (const step of selected) {
      const notes = [];
      const shots = [];
      const files = [];
      visited = new Set();
      const begun = Date.now();
      let error;
      try {
        await step.run({
          web: WEB,
          release: RELEASE,
          repo: REPO,
          page,
          phone,
          reviewer,
          note: (text) => notes.push(scrub(text)),
          shot: async (target, name = step.id) => shots.push(await shot(target, name)),
          skip,
          state: shared,
          voice,
          env: ENV,
          tmp,
          loopback: SIGN_IN.loopback || SIGN_IN.loopbackOnly,
          // Keycloak's session lapses before KF's (30 minutes idle on kf-vps-1, against a
          // remembered KF session), so a step that goes back to Keycloak, connecting an
          // assistant, may be asked to sign in again: the receipts member answers as a person.
          signInAgain: (target) => answerSignIn(target, 'receipts member', AUTHOR),
          // Why a password or code may not be typed on `url` (a page off the host or its
          // declared sign-in), or null: the same check every keystroke of a sign-in passes.
          signInRefusal: (url) => signInRefusal(url, SIGN_IN),
          // After a sign-in made some other way (a passkey), the run's own arrival checks.
          arriveSignedIn: (target) => arriveSignedIn(target, 'receipts member'),
          freshPage,
          // A secret a step comes to hold (a connection token shown once) is scrubbed and never
          // photographed from then on, like the store's.
          secret: (value) => {
            if (typeof value === 'string' && value.length >= 8 && !SECRETS.includes(value)) {
              SECRETS.unshift(value);
              SECRETS.sort((a, b) => b.length - a.length);
            }
          },
          // A file the step fetched from the host, kept beside the screenshots in the receipt.
          keep: (name, bytes) => {
            if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name))
              throw new Error('a kept file needs a plain name');
            if (SECRETS.some((secret) => bytes.includes(secret))) {
              throw new Error('refused to keep a file that holds a secret');
            }
            writeFileSync(join(OUT, name), bytes);
            files.push(name);
            return join(OUT, name);
          },
        });
        if (shots.length === 0) shots.push(await shot(page, step.id));
      } catch (thrown) {
        error = thrown ?? new Error('the step failed without saying why');
        if (outcomeOf(error) === 'failed') {
          try {
            shots.push(await shot(page, `${step.id}-failed`));
          } catch {
            // a failure outside the application leaves no picture, by design
          }
        }
      }
      for (const retry of takeRetries()) notes.push(scrub(retry));
      const outcome = outcomeOf(error);
      const said =
        error === undefined ? undefined : scrub(error instanceof Error ? error.message : error);
      results.push({
        step: step.id,
        feature: step.feature,
        title: step.title,
        outcome,
        ...(outcome === 'failed' ? { problem: said } : {}),
        ...(outcome === 'skipped' ? { reason: said } : {}),
        ...(step.creates === undefined ? {} : { creates: step.creates }),
        notes,
        screenshots: shots,
        ...(files.length === 0 ? {} : { files }),
        visited: [...visited],
        durationMs: Date.now() - begun,
      });
      const mark = { passed: 'ok  ', failed: 'FAIL', skipped: 'skip' }[outcome];
      process.stdout.write(`${mark} ${step.id}${outcome === 'passed' ? '' : `: ${said}`}\n`);
    }
    for (const other of extra) await other.close();
    await context.close();
  } finally {
    await browser.close();
    rmSync(tmp, { recursive: true, force: true });
  }
  const documents = receiptDocuments(
    {
      web: WEB,
      release: RELEASE,
      started,
      finished: new Date().toISOString(),
      browser: `chromium ${browser.version()}`,
      results,
      pending: PENDING,
    },
    SECRETS,
  );
  writeFileSync(join(OUT, 'receipt.json'), documents.json);
  writeFileSync(join(OUT, 'README.md'), documents.readme);
  process.exit(exitCode(results));
}

// A run that hangs past every step's own timeouts is stopped rather than left holding a browser.
setTimeout(() => refuse('the run took longer than two hours'), 2 * 60 * 60 * 1000).unref();

main().catch((error) => {
  refuse(error instanceof Error ? error.message : error);
});
