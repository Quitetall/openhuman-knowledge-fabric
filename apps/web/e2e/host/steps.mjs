/* global document, window, setTimeout, clearTimeout, fetch, AbortSignal */
/**
 * The receipts runner's steps, one per v1.0 feature it shows on a deployed host (receipts.mjs).
 * Each step works only on real content (content.mjs: KF's own documents) and asserts what a person
 * would check by eye; a step that cannot find what it expects throws, and the receipt records the
 * failure with a screenshot. A step that cannot run on this host calls `skip(reason)`: the receipt
 * says `skipped` and why, and a skip is never counted as a pass (rules.mjs).
 *
 * A step is { id, feature, title, creates?, run(ctx) }. `ctx` holds:
 *   web, release, repo      the host's origin, the release id, this checkout (for KF's documents)
 *   page                    the receipts member's signed-in desktop page
 *   phone({ microphone })   a 390 × 844 page in the same session; the fake microphone plays the
 *                           spoken note (ctx.voice) when one was made
 *   reviewer()              the reviewer member's own signed-in page; skips without its secrets
 *   note(text)              a fact the step asserted, a line in the receipt
 *   shot(page, name)        a screenshot kept as evidence (one of `page` when a step takes none)
 *   skip(reason)            end the step as `skipped`
 *   state                   what earlier steps of this run found (the PDF's record, say)
 *   voice, env, tmp         the spoken note, the optional settings, a scratch directory
 *   signInAgain(page)       answer Keycloak's sign-in on `page` as the member: password, Remember
 *                           me, then the code
 *   signInRefusal(url)      why a password or code may not be typed on `url`, or null
 *   freshPage()             a desktop page in a browser context of its own, nobody signed in
 *   arriveSignedIn(page)    after a sign-in made another way (a passkey): through the context
 *                           picker to the home page, which must name the member
 *
 * RERUNS. Nothing piles up on a host when the runner runs again; how, per step, is its `creates`:
 *   - the runbook PDF has the same bytes for the same release, so /add answers "already here";
 *   - the runbook folder has the same bytes as long as the runbooks are unchanged, likewise;
 *   - the phone capture is looked up by its photo's title (it names the release) and reused;
 *   - the checklist list and items are looked up by key and title and only what is missing filed;
 *   - verify checks this release's PDF, which an earlier run of the release may have verified;
 *   - the passkey is removed by the run that added it, and any of its name an earlier run left.
 *
 * PENDING lists the v1.0 features with no step: not in this release, or not something a robot
 * member can show. A feature's step replaces its PENDING entry when it lands.
 *
 * What the steps cannot see: whether a sentence on a page is true, or whether the content they
 * find from an earlier run is unchanged since; they check what the page shows now.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHECKLIST,
  diagramSvg,
  phoneCapture,
  RUNBOOK,
  RUNBOOK_FOLDER,
  runbookFolderFiles,
  runbookPdf,
} from './content.mjs';
import { houseRuleProblems, navigationPaths } from '../house-rule.mjs';
import {
  addPasskey,
  attachAuthenticator,
  listedPasskeys,
  realmBase,
  removePasskeys,
  signInWithPasskey,
  withoutFieldOffer,
} from '../passkey.mjs';
import {
  askVerdict,
  meaningVerdict,
  pdfPages,
  RECEIPT_TITLE_RELEASE,
  receiptTitle,
  tokenDestinationRefusal,
} from './rules.mjs';

/** What no page may show a person: the owner's done-when rule 2, checked on every page visited. */
export function offenders(text) {
  const found = [];
  if (/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(text))
    found.push('a raw id');
  if (/\b[0-9a-f]{64}\b/i.test(text)) found.push('a digest');
  if (/^\s*(Error|TypeError|ReferenceError):/m.test(text)) found.push('a raw error');
  if (/^\s*[{[]\s*"/m.test(text)) found.push('a data dump');
  return found;
}

/** `text` as a literal inside a regular expression. */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The worker indexes and embeds what an act touched shortly after it commits. */
const INDEX_WAIT = 120_000;
const DESKTOP = { width: 1280, height: 900 };

async function noSidewaysScroll(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}

/** Open a path on the host and wait until its main region is there. */
/**
 * The words of a title as a page shows them: a record keeps a file's name, and the page shows it
 * as words ("private-host runbook.pdf" as "private host runbook"). Compared this way, so a rerun
 * finds what an earlier run added under the same name.
 */
export function titleWords(title) {
  return String(title)
    .replace(/\.(pdf|png|md|webm|txt)$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** What had to be tried again during a step (a page the host could not load at first), in words. */
const retried = [];

/** Takes the retries recorded since the last call; the runner notes them in each step's receipt. */
export function takeRetries() {
  return retried.splice(0, retried.length);
}

/**
 * Opens `path` and waits for its main content. A page the host could not load just then (the
 * app's own "Something went wrong" page) is loaded again with its Try again button, as a person
 * would, up to three times; each retry is recorded, so the receipt says it happened.
 */
async function open(page, web, path) {
  let response = await page.goto(`${web}${path}`);
  await page.locator('main').first().waitFor();
  const broken = page.locator('main h1', { hasText: 'Something went wrong' });
  for (let attempt = 1; attempt <= 3 && (await broken.count()) > 0; attempt += 1) {
    retried.push(`${path.split('?')[0]} could not be loaded at first and was tried again`);
    await page.waitForTimeout(5_000 * attempt);
    response = await page.goto(`${web}${path}`);
    await page.locator('main').first().waitFor();
  }
  return response;
}

/** Wait for what a page should show; when it doesn't, say what the page showed instead. */
async function shows(page, locator, what, timeout = 60_000) {
  try {
    await locator.first().waitFor({ timeout });
  } catch (error) {
    const path = new URL(page.url()).pathname;
    // A sign-in page has no main: what Keycloak says is in its title, its feedback and its form.
    const text = (
      await page
        .locator('main, #kc-page-title, .kc-feedback-text, #kc-error-message, #kc-content')
        .allInnerTexts()
        .catch(() => [])
    )
      .join(' / ')
      .replace(/\s+/g, ' ');
    const said =
      text.trim() !== ''
        ? text
        : `(nothing it names; its title “${await page.title().catch(() => '')}”, its text “${(
            await page
              .locator('body')
              .innerText({ timeout: 5_000 })
              .catch(() => '')
          )
            .replace(/\s+/g, ' ')
            .slice(0, 200)}”)`;
    throw new Error(`${what} did not appear on ${path}; the page said: ${said.slice(0, 300)}`, {
      cause: error,
    });
  }
}

/**
 * What a person reads on the page (main, as rendered: a closed disclosure's contents are not),
 * without a file's own text: a record's text is what its author wrote, not the page speaking.
 */
async function pageText(page) {
  return page.evaluate(() => {
    const main = document.querySelector('main');
    if (main === null) return '';
    const kept = [];
    for (const box of main.querySelectorAll('[data-artifact-text] pre')) {
      kept.push([box, box.style.display]);
      box.style.display = 'none';
    }
    const text = main.innerText;
    for (const [box, display] of kept) box.style.display = display;
    return text;
  });
}

/** The signed-in person's name, as the masthead shows it. */
async function personName(page) {
  return (await page.locator('.kf-identity-person').first().innerText()).trim();
}

/** Poll `check` until it answers something other than undefined, reloading `path` between tries. */
async function until(page, web, path, check, timeout = INDEX_WAIT) {
  const deadline = Date.now() + timeout;
  for (;;) {
    await open(page, web, path);
    const answer = await check();
    if (answer !== undefined || Date.now() > deadline) return answer;
    await page.waitForTimeout(4_000);
  }
}

/** The /add rows once every one has its outcome. */
async function settledRows(page, count) {
  const settled = () =>
    page.waitForFunction(
      (expected) =>
        document.querySelectorAll('[data-add-path]').length === expected &&
        [...document.querySelectorAll('[data-add-path]')].every((row) =>
          ['added', 'existing', 'refused'].includes(row.getAttribute('data-add-status')),
        ) &&
        !document.querySelector('[aria-busy="true"]'),
      count,
      { timeout: 180_000 },
    );
  await settled();
  // A file the server could not take just then is offered again ("Try that file again"); a
  // person presses it, and so does the step, twice at most, and says so.
  const again = page.locator('[data-add-retry]');
  for (let attempt = 1; attempt <= 2 && (await again.count()) > 0; attempt += 1) {
    retried.push(`${(await again.innerText()).trim()}: the host did not take it at first`);
    await page.waitForTimeout(5_000);
    await again.click();
    await settled();
  }
  return page.locator('[data-add-path]').evaluateAll((rows) =>
    rows.map((row) => ({
      path: row.getAttribute('data-add-path'),
      status: row.getAttribute('data-add-status'),
      href: row.querySelector('a[href^="/objects/"]')?.getAttribute('href') ?? null,
      text: row.innerText.replace(/\s+/g, ' ').trim(),
    })),
  );
}

/**
 * This release's runbook PDF on the host: added through /add, or answered "already here" when an
 * earlier run added it (same bytes). Public: the runbook is published with KF's source, and the
 * reviewer must be able to read what it verifies. Found once per run.
 */
async function ensurePdf(ctx) {
  if (ctx.state.pdf !== undefined) return ctx.state.pdf;
  const { page, web } = ctx;
  const pdf = runbookPdf(ctx.repo, ctx.release);
  await open(page, web, '/add');
  await page.getByRole('heading', { name: 'Add files' }).waitFor();
  await page.locator('select[name="classification"]').selectOption('public');
  await page
    .getByLabel('Choose files')
    .setInputFiles([{ name: pdf.name, mimeType: 'application/pdf', buffer: pdf.buffer }]);
  await page.getByRole('button', { name: 'Add 1 file', exact: true }).click();
  const [row] = await settledRows(page, 1);
  assert.notEqual(row.status, 'refused', `the PDF was not added: ${row.text}`);
  assert.match(row.href ?? '', /^\/objects\//, 'the added PDF links to its record');
  ctx.state.pdf = {
    href: row.href,
    title: pdf.title,
    status: row.status,
    bytes: pdf.buffer.length,
  };
  return ctx.state.pdf;
}

/** Where one record stands on a search page: in which lists, and what the page said. */
async function placesOf(page, href) {
  return page.evaluate((target) => {
    const inList = (name) =>
      document.querySelectorAll(`[data-list="${name}"] a[href="${target}"]`).length > 0;
    const semantic = [...document.querySelectorAll('[data-list="semantic"] article')];
    const index = semantic.findIndex((a) => a.querySelector(`a[href="${target}"]`) !== null);
    return {
      lexical: inList('lexical'),
      ranked: inList('ranked'),
      semantic: index >= 0,
      rank: index >= 0 ? index + 1 : undefined,
      unavailable:
        document.querySelectorAll('[data-withholding="semantic_ranking_unavailable"]').length > 0,
      lexicalTotal: document.querySelector('[data-list="lexical"]')?.getAttribute('data-total'),
    };
  }, href);
}

/** A record page's relationship links: title and href. */
async function relationships(page) {
  return page
    .locator('section[aria-labelledby="record-relationships"] a[href^="/objects/"]')
    .evaluateAll((links) =>
      links.map((link) => ({ title: link.textContent.trim(), href: link.getAttribute('href') })),
    );
}

/**
 * The phone capture this release made on an earlier run: its photo is found by words of its title
 * (without the release, which a search parser may split) and picked by its whole title, which names
 * the release; its observation and voice note are reached through the records' relationships.
 */
async function earlierCapture(page, web, capture) {
  const words = 'Knowledge Fabric layers diagram';
  await open(page, web, `/search?q=${encodeURIComponent(words)}&meaning=off&limit=200`);
  const photo = await page
    .locator('[data-list="lexical"] article a[href^="/objects/"]')
    .evaluateAll((links) =>
      links.map((link) => ({ title: link.textContent.trim(), href: link.getAttribute('href') })),
    )
    .then(
      (links) =>
        links.find((link) => titleWords(link.title) === titleWords(`Photo: ${capture.photoName}`))
          ?.href ?? null,
    );
  if (photo === null) return undefined;
  await open(page, web, photo);
  for (const link of await relationships(page)) {
    await open(page, web, link.href);
    const voice = (await relationships(page)).find((l) => l.title.startsWith('Voice note:'));
    if (voice !== undefined) return { photoHref: photo, voiceHref: voice.href };
  }
  return undefined;
}

/** The phone capture's photo, KF's layers diagram, drawn by the browser as a PNG. */
async function diagramPng(page, repo) {
  const svg = diagramSvg(repo);
  const scratch = await page.context().newPage();
  try {
    await scratch.setViewportSize({ width: 1120, height: 640 });
    await scratch.setContent(`<!doctype html><body style="margin:0">${svg}</body>`);
    return await scratch.screenshot({
      type: 'png',
      clip: { x: 0, y: 0, width: 1120, height: 640 },
    });
  } finally {
    await scratch.close();
  }
}

/** Whether `<audio>` plays: its clock moves. */
async function plays(audio) {
  return audio.evaluate(
    (element) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`the voice note did not play (readyState ${element.readyState})`)),
          20_000,
        );
        element.addEventListener('timeupdate', () => {
          if (element.currentTime > 0) {
            clearTimeout(timer);
            resolve({ at: element.currentTime, duration: element.duration });
          }
        });
        element.play().catch(reject);
      }),
  );
}

/** A page this release does not have is a skip ("not in this release"); any other failure fails. */
function inRelease(ctx, path, response) {
  if (response !== null && response.status() === 404) {
    ctx.skip(`not in this release: this host has no ${path}`);
  }
  assert.equal(response?.status(), 200, `${path} answered ${response?.status()}`);
}

/**
 * Revokes, on /assistants, every live assistant connection named `name`, and says so when one is
 * still live after (null when none is). Run whatever a step did before it, so no run leaves a
 * token that reads as the member. Exported for its test (tests/deployment/host-receipts.test.ts).
 */
export async function revokeLive(page, web, name) {
  const live = page.locator('tr[data-connection][data-connection-status="live"]', {
    hasText: name,
  });
  let left;
  try {
    await open(page, web, '/assistants');
    for (let tries = 0; tries < 5 && (await live.count()) > 0; tries += 1) {
      const before = await live.count();
      await live.first().locator('button[data-revoke]').click();
      // Revoke is a form the page answers in place: wait for the row to leave the live ones.
      for (let waited = 0; waited < 30_000 && (await live.count()) >= before; waited += 500) {
        await page.waitForTimeout(500);
      }
    }
    left = await live.count();
  } catch (error) {
    left = `unknown (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`;
  }
  return left === 0
    ? null
    : `THE CONNECTION IS STILL LIVE (${left}): revoke “${name}” by hand on /assistants`;
}

/**
 * A test push to `address` (a ntfy topic, a secret), then the phone disconnected again, whatever
 * happened. The address is typed, sent and cleared from its field before anything can photograph
 * the page; everything after the submission is followed by a disconnect from a fresh load of the
 * settings, and a disconnect that does not take fails the step loudly, so no run leaves a push
 * destination connected on the host. Exported for its test (tests/deployment/host-receipts.test.ts).
 */
export async function testPush(page, { web, address, note, shot }) {
  let failure;
  try {
    const steps = page.locator('details.kf-notify-steps');
    if ((await steps.getAttribute('open')) === null) await steps.locator('summary').click();
    const field = page.getByLabel('Your ntfy address');
    try {
      await field.fill(address);
      await page.getByRole('button', { name: 'Send a test and connect' }).click();
      await page.waitForURL(
        (url) =>
          url.searchParams.has('refused') ||
          (url.searchParams.get('done') ?? '').startsWith('Your phone is connected'),
      );
    } finally {
      if ((await field.count()) > 0 && (await field.inputValue()) !== '') await field.fill('');
    }
    const refused = new URL(page.url()).searchParams.get('refused');
    assert.equal(refused, null, `the test push was refused: ${refused}`);
    assert.equal(
      await page.locator('[data-phone]').getAttribute('data-phone'),
      'connected',
      'the phone is connected after the test push',
    );
    const shown = await page.locator('body').innerText();
    assert.ok(!shown.includes(address), 'the page shows the ntfy address back');
    note('test push: sent to the given ntfy topic, and the server accepted it');
    await shot(page, 'notifications-sent');
  } catch (error) {
    failure = error;
  }
  let left;
  try {
    await page.goto(`${web}/settings/notifications`);
    left = await page.locator('[data-phone]').getAttribute('data-phone');
    if (left !== 'none') {
      await page.getByRole('button', { name: 'Disconnect my phone' }).click();
      await page.waitForURL(/disconnected/);
      left = await page.locator('[data-phone]').getAttribute('data-phone');
    }
  } catch (error) {
    left = `unknown (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`;
  }
  if (left !== 'none') {
    throw new Error(
      `THE PHONE IS STILL CONNECTED (${left}): the test push address could not be ` +
        'disconnected; disconnect it by hand on /settings/notifications' +
        (failure === undefined ? '' : `. Before that: ${failure.message ?? failure}`),
    );
  }
  if (failure !== undefined) throw failure;
  note('the topic was disconnected again, leaving the member’s settings as they were');
}

export const STEPS = [
  {
    id: 'sign-in',
    feature: 'Sign-in',
    title: 'Password, one-time code and Remember me open the home page',
    async run({ web, page, note }) {
      await page.goto(`${web}/`);
      await page.locator('main').first().waitFor();
      // Remember me: Keycloak's session outlives the browser (a session cookie with an expiry),
      // where unticked it would end with the browser. Names and lifetimes only; never values.
      const cookies = await page.context().cookies();
      const session = cookies.find((c) => c.name === 'KEYCLOAK_SESSION');
      const days =
        session === undefined || session.expires <= 0
          ? 0
          : Math.round((session.expires - Date.now() / 1000) / 86_400);
      note(
        days > 0
          ? `Remember me: Keycloak keeps the session for ${days} days`
          : 'Remember me: Keycloak’s session ends with the browser',
      );
      assert.ok(days >= 1, 'Remember me was not kept');
      await page.locator('.kf-identity-person').first().waitFor();
      note(
        `signed in as “${(await page.locator('.kf-identity-person').first().innerText()).trim()}”`,
      );
      assert.deepEqual(offenders(await page.locator('main').first().innerText()), []);
    },
  },
  {
    id: 'sign-in-passkey',
    feature: 'Sign-in',
    title:
      'A passkey added in Keycloak’s account console signs the member in on a fresh browser with ' +
      'nothing typed, and is removed again',
    creates:
      'one passkey "Receipt <release>: receipts passkey" on the member’s account, removed in the ' +
      'account console by the same run whatever happens (a finally); a rerun adds its own and ' +
      'removes it, with any of that name an earlier run left',
    async run(ctx) {
      const { page, web, release, note, shot } = ctx;
      const label = receiptTitle(release, 'receipts passkey');
      const onHost = (url) => new URL(url).origin === new URL(web).origin;
      // Where the host signs in, as a browser nobody is signed in on meets it.
      const fresh = await ctx.freshPage();
      await fresh.goto(`${web}/auth/login?next=/`);
      await fresh.waitForURL((url) => !onHost(url));
      const refusal = ctx.signInRefusal(fresh.url());
      if (refusal !== null) throw new Error(refusal);
      const realm = realmBase(fresh.url());
      const rpId = new URL(realm).hostname;
      // Keycloak asks the member to sign in again when its session has lapsed, or before a
      // credential changes when the last sign-in is older than the realm allows; the member
      // answers as a person, and the receipt says so.
      const signInAgain = async (target) => {
        note('Keycloak asked the member to sign in again, and it did');
        await ctx.signInAgain(target);
      };
      // The member's own session, in a tab of its own: the authenticator is that tab's.
      const tab = await page.context().newPage();
      const mine = await attachAuthenticator(tab);
      let theirs;
      let failure;
      let problem = null;
      try {
        await addPasskey(tab, { realm, label, signInAgain });
        const [passkey] = (await mine.credentials()).filter(
          (credential) => credential.isResidentCredential && credential.rpId === rpId,
        );
        assert.ok(passkey !== undefined, 'the authenticator holds the passkey it made');
        note(
          `a passkey “${label}” was added in Keycloak’s account console (Signing in → Set up ` +
            'Passkey → Register), user verification required',
        );
        // A fresh browser context, nobody signed in, sharing the authenticator: CDP's virtual
        // authenticators are per page, so the same passkey (its private key and counter) is
        // copied onto the new page's, as a phone's passkey serves each of its browsers.
        theirs = await attachAuthenticator(fresh);
        await theirs.add(passkey);
        // The button the sign-in page shows, pressed: the username field's offer, which Chromium
        // would answer by itself as the page loads, is turned off.
        await withoutFieldOffer(fresh);
        const atSignIn = fresh.waitForURL((url) => !onHost(url));
        await fresh.goto(`${web}/search`);
        await atSignIn;
        await signInWithPasskey(fresh, (url) => onHost(url), { by: 'button' });
        await ctx.arriveSignedIn(fresh);
        const [after] = await theirs.passkeys(rpId);
        assert.ok(after.signCount > passkey.signCount, 'the passkey signed for the sign-in');
        const name = await personName(fresh);
        await open(page, web, '/');
        assert.equal(name, await personName(page), 'the passkey signed in the same member');
        note(
          'a fresh browser signed in with “Sign in with Passkey” on Keycloak’s sign-in page: no ' +
            `username, password or code was typed, and the host names the member “${name}”`,
        );
        assert.deepEqual(offenders(await fresh.locator('main').first().innerText()), []);
        await shot(fresh, 'sign-in-passkey');
      } catch (error) {
        failure = error;
      } finally {
        // Removed whatever happened, even when adding it failed half way: by its label.
        try {
          const removed = await removePasskeys(tab, { realm, label, signInAgain });
          if ((await listedPasskeys(tab, label)) > 0) {
            problem = `the passkey “${label}” is still listed on the member’s account`;
          } else if (removed > 0) {
            note(
              `the passkey was removed in the account console (${removed} removed, through ` +
                'Keycloak’s own confirmation), and the console lists it no more',
            );
          } else {
            note('no passkey of that name was on the member’s account to remove');
          }
        } catch (error) {
          problem =
            `the passkey “${label}” may still be on the member’s account (remove it in Keycloak’s ` +
            `account console, Signing in): ${error instanceof Error ? error.message : error}`;
        }
        await theirs?.detach();
        await mine.detach();
        await tab.close().catch(() => undefined);
        await fresh.context().close();
      }
      if (problem !== null) {
        throw new Error(
          problem + (failure === undefined ? '' : `. Before that: ${failure.message ?? failure}`),
        );
      }
      if (failure !== undefined) throw failure;
    },
  },
  {
    id: 'home-phone',
    feature: 'Install on Windows and iPhone',
    title: 'Home at phone width scrolls no sideways and offers the manifest',
    async run({ web, phone, note, shot }) {
      const page = await phone();
      await page.goto(`${web}/`);
      await page.locator('main').first().waitFor();
      assert.ok(await noSidewaysScroll(page), 'home scrolls sideways at 390 px');
      const manifest = await page.locator('link[rel="manifest"]').getAttribute('href');
      assert.ok(manifest, 'no web app manifest is linked');
      const response = await page.request.get(new URL(manifest, web).href);
      assert.equal(response.status(), 200);
      const body = await response.json();
      note(`manifest "${body.name}", display ${body.display}, ${body.icons?.length ?? 0} icons`);
      await shot(page, 'home-phone');
    },
  },
  {
    id: 'capture-upload',
    feature: 'Capture',
    title: 'A PDF of the private-host runbook is added on /add and its record shows its text',
    creates:
      '"Receipt <release>: private-host runbook.pdf", public; the same bytes for the same ' +
      'release, so a rerun is answered "already here" and adds nothing',
    async run(ctx) {
      const { page, web, note, shot } = ctx;
      const pdf = await ensurePdf(ctx);
      note(
        pdf.status === 'added'
          ? `added "${pdf.title}" (${pdf.bytes} bytes)`
          : `"${pdf.title}" was already here from an earlier run of this release; nothing was added`,
      );
      await shot(page, 'capture-upload-added');
      await open(page, web, pdf.href);
      const shownTitle = (await page.locator('h1').first().innerText()).trim();
      assert.equal(
        titleWords(shownTitle),
        titleWords(pdf.title),
        `the record is titled as the file (it shows “${shownTitle}”)`,
      );
      note(`the record is titled “${shownTitle}”, as the file is named`);
      const text = page.locator('[data-artifact-text] pre');
      await shows(page, text, 'the text read from the PDF');
      assert.ok(
        (await text.first().innerText()).replace(/\s+/g, ' ').includes(RUNBOOK.phrase),
        'the record shows the runbook’s own text',
      );
      note(`the record shows the runbook’s text: “${RUNBOOK.phrase}”`);
      await shot(page, 'capture-upload-record');
    },
  },
  {
    id: 'capture-folder',
    feature: 'Capture',
    title: 'A folder of KF runbooks is imported once on /add; choosing it again adds nothing',
    creates:
      `"${RUNBOOK_FOLDER.name}": ${RUNBOOK_FOLDER.files.length} runbooks as they are in this ` +
      'checkout, public; unchanged files are answered "already here" on every later run',
    async run({ page, web, note, shot, tmp, repo }) {
      const folder = join(tmp, RUNBOOK_FOLDER.name);
      mkdirSync(folder, { recursive: true });
      const files = runbookFolderFiles(repo);
      for (const file of files) writeFileSync(join(folder, file.name), file.bytes);
      const button = `Add ${files.length} files`;

      await open(page, web, '/add');
      await page.getByRole('heading', { name: 'Add files' }).waitFor();
      await page.locator('select[name="classification"]').selectOption('public');
      await page.locator('input[name="folder"]').setInputFiles(folder);
      await page.getByRole('button', { name: button, exact: true }).click();
      const first = await settledRows(page, files.length);
      const refused = first.filter((row) => row.status === 'refused');
      assert.deepEqual(
        refused.map((row) => row.text),
        [],
        `nothing refused (refused: ${refused.map((row) => row.text).join('; ')})`,
      );
      const added = first.filter((row) => row.status === 'added').length;
      note(
        `${files.length} runbooks chosen as a folder: ${added} added, ` +
          `${files.length - added} already here from an earlier run`,
      );
      await shot(page, 'capture-folder-first');

      await page.getByRole('button', { name: 'Clear the list' }).click();
      await page.locator('input[name="folder"]').setInputFiles(folder);
      await page.getByRole('button', { name: button, exact: true }).click();
      const again = await settledRows(page, files.length);
      assert.deepEqual(
        again.map((row) => row.status),
        files.map(() => 'existing'),
        'choosing the folder again adds nothing',
      );
      note(`chosen again: all ${files.length} already here, nothing added`);
      await shot(page, 'capture-folder-again');

      const href = again[0].href;
      assert.match(href ?? '', /^\/objects\//);
      await open(page, web, href);
      const title = (await page.locator('h1').first().innerText()).trim();
      note(`each file opens as its record, e.g. “${title}”`);
    },
  },
  {
    id: 'capture-phone',
    feature: 'Capture',
    title:
      'At phone size, a photo and a spoken voice note from /capture show and play on their records',
    creates:
      'one observation "Receipt <release>: a phone capture of the Knowledge Fabric layers ' +
      'diagram…" with its photo and voice note, public; a rerun of the release finds it by the ' +
      'photo’s title and reuses it',
    async run(ctx) {
      const { web, release, note, shot, voice } = ctx;
      if (voice === undefined) ctx.skip('no voice note could be made on this workstation');
      const capture = phoneCapture(release);
      const page = await ctx.phone({ microphone: true });
      let found = await earlierCapture(page, web, capture);
      if (found !== undefined) {
        note('this release’s phone capture was made on an earlier run; it is reused, not repeated');
      } else {
        await open(page, web, '/capture');
        await page.getByRole('heading', { name: 'Quick note' }).waitFor();
        await page.getByLabel('What happened').fill(capture.body);
        await page.getByLabel('Photo', { exact: true }).setInputFiles({
          name: capture.photoName,
          mimeType: 'image/png',
          buffer: await diagramPng(ctx.page, ctx.repo),
        });
        await page.locator('select[name="classification"]').selectOption('public');
        await page.getByRole('button', { name: 'Record a voice note' }).click();
        // Record the whole spoken note once: its length, and a second more.
        const seconds = Math.ceil(voice.seconds) + 1;
        await page.waitForFunction(
          (enough) =>
            [...document.querySelectorAll('[role="status"]')].some((status) => {
              const clock = /Recording (\d+):(\d\d)/.exec(status.textContent ?? '');
              return clock !== null && Number(clock[1]) * 60 + Number(clock[2]) >= enough;
            }),
          seconds,
          { timeout: (seconds + 30) * 1000 },
        );
        await page.getByRole('button', { name: 'Stop recording' }).click();
        await page.locator('audio').first().waitFor();
        await shot(page, 'capture-phone-form');
        await page.getByRole('button', { name: 'Record observation' }).click();
        await shows(page, page.locator('[data-observation]'), 'the recorded observation', 120_000);
        found = {
          photoHref: await page.locator('[data-attached="photo"] a').getAttribute('href'),
          voiceHref: await page.locator('[data-attached="voice"] a').getAttribute('href'),
        };
        note(
          `recorded at 390 px: the layers diagram as a photo, and a voice note of ${voice.what}`,
        );
        await shot(page, 'capture-phone-recorded');
      }
      assert.match(found.photoHref ?? '', /^\/objects\//);
      assert.match(found.voiceHref ?? '', /^\/objects\//);

      await open(page, web, found.photoHref);
      const img = page.locator('[data-media-preview="photo"] img');
      await shows(page, img, 'the photo');
      await page.waitForFunction(
        () => document.querySelector('[data-media-preview="photo"] img')?.complete === true,
      );
      const shown = await img.evaluate((element) => ({
        natural: element.naturalWidth,
        width: element.getBoundingClientRect().width,
        viewport: document.documentElement.clientWidth,
      }));
      assert.ok(shown.natural > 0, 'the stored photo decodes');
      assert.ok(shown.width > 0 && shown.width <= shown.viewport, 'the photo fits a phone screen');
      assert.ok(await noSidewaysScroll(page), 'the photo record scrolls sideways at 390 px');
      note(
        `the photo shows on its record (${shown.natural} px wide, ` +
          `fitted to ${Math.round(shown.width)} px)`,
      );
      await shot(page, 'capture-phone-photo');

      await open(page, web, found.voiceHref);
      const audio = page.locator('[data-media-preview="voice"] audio');
      await shows(page, audio, 'the voice note’s player');
      const played = await plays(audio);
      assert.ok(played.at > 0, 'the voice note plays on its record');
      assert.ok(await noSidewaysScroll(page), 'the voice record scrolls sideways at 390 px');
      note(
        'the voice note plays on its record' +
          (Number.isFinite(played.duration) ? ` (${played.duration.toFixed(1)} s)` : ''),
      );
      await shot(page, 'capture-phone-voice');
    },
  },
  {
    id: 'read-record',
    feature: 'Read',
    title: 'The PDF’s record names who added it in words, shows its verification, and no raw ids',
    async run(ctx) {
      const { page, web, note, shot } = ctx;
      const pdf = await ensurePdf(ctx);
      await open(page, web, pdf.href);
      const who = await personName(page);
      const history = page.locator('[data-history] li');
      await shows(page, history, 'the record’s history');
      const lines = await history.evaluateAll((items) => items.map((li) => li.innerText.trim()));
      const named = lines.find((line) => line.includes(who));
      assert.ok(named, `the history names ${who}: ${lines.join(' | ')}`);
      note(`history: “${named}”`);
      const state = await page
        .locator('[data-record-header] [data-state]')
        .first()
        .getAttribute('data-state');
      assert.ok(['verified', 'unverified'].includes(state ?? ''), 'the verification state shows');
      const verification = (await page.locator('[data-record-verify]').innerText())
        .replace(/\s+/g, ' ')
        .replace(/^Verification /, '');
      note(`verification: ${state}; the page says “${verification.slice(0, 160)}”`);
      const found = offenders(await pageText(page));
      assert.deepEqual(found, [], `the record page shows ${found.join(', ')}`);
      note('no raw id, digest, raw error or data dump on the page');
      await shot(page, 'read-record');
    },
  },
  {
    id: 'search-words',
    feature: 'Search by words and by meaning',
    title: 'Search with "by meaning" off finds the PDF by a word from inside it',
    async run(ctx) {
      const { page, web, note, shot } = ctx;
      const pdf = await ensurePdf(ctx);
      const path = `/search?q=${encodeURIComponent(RUNBOOK.word)}&meaning=off`;
      const places = await until(page, web, path, async () => {
        const at = await placesOf(page, pdf.href);
        return at.lexical ? at : undefined;
      });
      assert.ok(
        places?.lexical,
        `“${RUNBOOK.word}” did not find the PDF in ${INDEX_WAIT / 1000} s`,
      );
      note(
        `“${RUNBOOK.word}”, a word only the runbook uses, finds the PDF among ` +
          `${places.lexicalTotal ?? 'its'} word match(es)`,
      );
      await shot(page, 'search-words');
    },
  },
  {
    id: 'search-meaning',
    feature: 'Search by words and by meaning',
    title: 'Search by meaning finds the PDF from a paraphrase; a words-only host is not a pass',
    async run(ctx) {
      const { page, web, note, shot } = ctx;
      const pdf = await ensurePdf(ctx);
      const path = `/search?q=${encodeURIComponent(RUNBOOK.paraphrase)}`;
      // Embedding follows indexing: wait for the answer to settle one way or the other.
      const places =
        (await until(page, web, path, async () => {
          const at = await placesOf(page, pdf.href);
          return at.semantic || at.unavailable ? at : undefined;
        })) ?? (await placesOf(page, pdf.href));
      assert.equal(
        await page.locator('.kf-results').first().getAttribute('data-meaning'),
        'on',
        'search by meaning was on',
      );
      const verdict = meaningVerdict({
        unavailable: places.unavailable,
        inMeaningList: places.semantic,
        inWordList: places.lexical,
        rank: places.rank,
      });
      note(`asked “${RUNBOOK.paraphrase}” with search by meaning on`);
      await shot(page, 'search-meaning');
      if (verdict.outcome === 'skipped') ctx.skip(verdict.note);
      assert.equal(verdict.outcome, 'passed', verdict.note);
      note(verdict.note);
    },
  },
  {
    id: 'ask-reader-model',
    feature: 'Ask with citations on an allowed model',
    title: 'Ask is answered by a model on this computer (127.0.0.1) and cites a record',
    async run(ctx) {
      const { page, web, note, shot, env } = ctx;
      if (env.readerModelPort === undefined) {
        ctx.skip('no reader model port given (KF_RECEIPTS_READER_MODEL_PORT)');
      }
      const origin = `http://127.0.0.1:${env.readerModelPort}`;
      let listed = [];
      try {
        const response = await fetch(`${origin}/v1/models`, {
          signal: AbortSignal.timeout(5_000),
        });
        listed = ((await response.json())?.data ?? []).map((m) => m.id);
      } catch {
        ctx.skip(`no model server answers on ${origin}`);
      }
      const model =
        env.readerModel ?? listed.find((id) => typeof id === 'string' && !/embed/i.test(id));
      if (model === undefined) ctx.skip(`the model server on ${origin} lists no chat model`);
      note(`the reader's model: ${model} on ${origin}`);
      await ensurePdf(ctx);

      // As a person would: the browser is allowed to reach apps on this computer, the model is
      // saved and tested from Your model, then Ask is asked.
      await page
        .context()
        .grantPermissions(['local-network-access'], { origin: web })
        .catch(() => undefined);
      await open(page, web, '/your-model');
      await page.getByText('Another address').click();
      await page.getByLabel('Address').fill(origin);
      await page.getByLabel('Model name (leave empty to list them)').fill(model);
      await page.getByRole('button', { name: 'Save' }).click();
      const tested = page.locator('[data-reader-test]');
      await tested.waitFor({ timeout: 300_000 });
      if ((await tested.getAttribute('data-reader-test')) !== 'ok') {
        throw new Error(`Your model: ${(await tested.innerText()).replace(/\s+/g, ' ')}`);
      }
      note((await tested.innerText()).trim());
      await shot(page, 'ask-reader-model-settings');

      await open(page, web, '/agent');
      await page.getByTestId('reader-model-in-use').waitFor();
      const answers = page.locator('article.kf-agent-answer:not([data-reader-phase])');
      const before = await answers.count();
      await page.getByLabel(/Ask, or say/u).fill(RUNBOOK.question);
      await page.getByRole('button', { name: 'Ask', exact: true }).click();
      const answer = answers.nth(before);
      await answer.waitFor({ timeout: 600_000 });
      const backend =
        (await answer.locator('[data-backend]').getAttribute('data-backend')) ?? 'none';
      const cited = await answer
        .locator('ul[aria-label="Sources"] a[href^="/objects/"]')
        .evaluateAll((links) => links.map((link) => link.textContent.trim()));
      const wordsOnly = /Search by meaning wasn’t available/.test(
        (await answer.textContent()) ?? '',
      );
      note(`asked “${RUNBOOK.question}”`);
      await shot(page, 'ask-reader-model');
      const verdict = askVerdict({ backend, citations: cited.length, wordsOnly });
      if (verdict.outcome === 'skipped') ctx.skip(verdict.note);
      assert.equal(verdict.outcome, 'passed', verdict.note);
      note(`${verdict.note}: ${cited.join('; ')}`);
    },
  },
  {
    id: 'work-items',
    feature: 'Work items, Needs you, one-click verify',
    title: 'The v1.0 checklist is a work list, its items are listed, and they wait in Needs you',
    creates:
      `the work list ${CHECKLIST.key} "${CHECKLIST.title}" and its ${CHECKLIST.items.length} ` +
      'items, assigned to the receipts member; looked up by key and title, so a rerun files only ' +
      'what is missing',
    async run({ page, web, note, shot }) {
      const { key, title, items } = CHECKLIST;
      await open(page, web, '/work');
      if ((await page.locator(`[data-list="${key}"]`).count()) === 0) {
        await page.getByLabel('Key', { exact: true }).fill(key);
        await page.getByLabel('Title', { exact: true }).fill(title);
        await page.getByRole('button', { name: 'Create list' }).click();
        await page.waitForURL(`${web}/work/${key}**`);
        note(`created the work list ${key}, “${title}”`);
      } else {
        note(`the work list ${key} is here from an earlier run`);
      }
      await open(page, web, `/work/${key}`);
      const listed = async () =>
        new Set(
          await page
            .locator('[data-work-rows] .kf-work-title')
            .evaluateAll((links) => links.map((link) => link.textContent.trim())),
        );
      const present = await listed();
      const toFile = items.filter((item) => !present.has(item));
      if (toFile.length > 0) {
        await page
          .getByLabel('File or update items, one per line')
          .fill(toFile.map((item) => `${item} @me`).join('\n'));
        await page.getByRole('button', { name: 'Post', exact: true }).click();
        const results = page.locator('[data-post-results]');
        await shows(page, results, 'the post’s results');
        const refused = await results
          .locator('li[data-ok="false"]')
          .evaluateAll((lines) => lines.map((line) => line.innerText.trim()));
        assert.deepEqual(refused, [], 'every checklist line was filed');
        await open(page, web, `/work/${key}`);
      }
      note(`filed ${toFile.length} item(s); ${items.length - toFile.length} were here already`);
      const after = await listed();
      const absent = items.filter((item) => !after.has(item));
      assert.deepEqual(absent, [], 'every checklist item is listed');
      note(`all ${items.length} checklist items are listed on ${key}`);
      await shot(page, 'work-items-list');

      await open(page, web, '/needs-you');
      const assigned = page.locator('[data-work-waiting="assigned"]');
      await shows(page, assigned, 'Assigned to you on Needs you');
      const waiting = await assigned
        .locator('.kf-work-title')
        .evaluateAll((links) => links.map((link) => link.textContent.trim()));
      const ours = waiting.filter((item) => items.includes(item));
      assert.ok(ours.length > 0, 'the checklist’s open items wait in Needs you');
      note(
        `Needs you: “${(await assigned.locator('h2, h3').first().innerText()).trim()}”, ` +
          `${ours.length} of them from the checklist`,
      );
      await shot(page, 'work-items-needs-you');
    },
  },
  {
    id: 'verify',
    feature: 'Work items, Needs you, one-click verify',
    title:
      'A technical authority verifies the receipts member’s PDF with one click; its author cannot',
    async run(ctx) {
      const { page, web, note, shot } = ctx;
      const reviewer = await ctx.reviewer();
      const pdf = await ensurePdf(ctx);

      await open(page, web, pdf.href);
      await shows(page, page.locator('[data-record-verify]'), 'the Verification section');
      if ((await page.locator('[data-verify="verified"]').count()) === 0) {
        assert.equal(
          await page.getByRole('button', { name: 'Verify', exact: true }).count(),
          0,
          'the author is offered no Verify button on their own record',
        );
        const why = (await page.locator('[data-record-verify] [data-verify]').innerText()).trim();
        note(`the author sees no Verify button: “${why}”`);
      }

      const other = reviewer.page;
      await open(other, web, pdf.href);
      await shows(other, other.locator('[data-record-verify]'), 'the Verification section');
      const done = other.locator('[data-verify="verified"]');
      if ((await done.count()) > 0) {
        note(
          `verified on an earlier run of this release: “${(await done.innerText()).trim()}”; ` +
            'the click is not repeated',
        );
      } else {
        const offered = other.getByRole('button', { name: 'Verify', exact: true });
        if ((await offered.count()) === 0) {
          const why = await other.locator('[data-record-verify]').innerText();
          throw new Error(`the reviewer is offered no Verify button: ${why.replace(/\s+/g, ' ')}`);
        }
        await shot(other, 'verify-offered');
        await offered.click();
        await other.waitForURL(/[?&]verify=/, { timeout: 60_000 });
        assert.equal(
          new URL(other.url()).searchParams.get('verify'),
          'done',
          'the verification was accepted',
        );
        await shows(other, done, 'who checked it');
        note(`one click by the reviewer: “${(await done.innerText()).trim()}”`);
      }
      assert.match((await done.innerText()).trim(), /^Checked by .+ on /);
      assert.equal(
        await other.locator('[data-record-header] [data-state]').first().getAttribute('data-state'),
        'verified',
      );
      await shot(other, 'verify-done');
    },
  },
  {
    id: 'notifications',
    feature: 'Notifications (push, email digest)',
    title: 'Notification settings say plainly what reaches the member; a test push given a topic',
    async run(ctx) {
      const { page, web, note, shot, env } = ctx;
      const response = await page.goto(`${web}/settings/notifications`);
      inRelease(ctx, '/settings/notifications', response);
      await page.locator('main').first().waitFor();
      const email = page.locator('[data-email]');
      await shows(page, email, 'the email state');
      note(
        `email: ${await email.getAttribute('data-email')}, “${(await email.innerText()).trim()}”`,
      );
      const phone = page.locator('[data-phone]');
      const phoneState = await phone.getAttribute('data-phone');
      note(`phone: ${phoneState}, “${(await phone.innerText()).trim()}”`);
      assert.deepEqual(offenders(await pageText(page)), []);
      await shot(page, 'notifications');
      if (env.ntfyUrl === undefined) {
        note('test push: not sent, no ntfy topic was given (KF_RECEIPTS_NTFY_URL)');
        return;
      }
      if (phoneState !== 'none') {
        note(`test push: not sent, the phone is ${phoneState} and is left as it is`);
        return;
      }
      await testPush(page, { web, address: env.ntfyUrl, note, shot });
    },
  },
  {
    id: 'install-windows',
    feature: 'Install on Windows and iPhone',
    title: 'At desktop size: the manifest, its icons and the Windows steps on /help/install',
    async run(ctx) {
      const { page, web, note, shot } = ctx;
      await page.setViewportSize(DESKTOP);
      await open(page, web, '/');
      const href = await page.locator('link[rel="manifest"]').getAttribute('href');
      assert.ok(href, 'no web app manifest is linked');
      const manifest = await (await page.request.get(new URL(href, web).href)).json();
      assert.ok(manifest.name && manifest.start_url, 'the manifest names the app and its start');
      assert.ok(['standalone', 'minimal-ui', 'fullscreen'].includes(manifest.display));
      const sizes = [];
      for (const icon of manifest.icons ?? []) {
        const got = await page.request.get(new URL(icon.src, web).href);
        assert.equal(got.status(), 200, `icon ${icon.src} answered ${got.status()}`);
        assert.match(got.headers()['content-type'] ?? '', /^image\//);
        sizes.push(icon.sizes);
      }
      assert.ok(sizes.includes('192x192') && sizes.includes('512x512'), 'icons of 192 and 512 px');
      note(`manifest “${manifest.name}”, ${manifest.display}, icons ${sizes.join(', ')}, served`);
      const response = await page.goto(`${web}/help/install`);
      inRelease(ctx, '/help/install', response);
      const windows = page.locator('[data-install="windows"]');
      await shows(page, windows, 'the Windows install steps');
      note(`/help/install: “${(await windows.locator('h2').innerText()).trim()}”`);
      assert.deepEqual(offenders(await pageText(page)), []);
      await shot(page, 'install-windows');
    },
  },
  {
    id: 'install-iphone',
    feature: 'Install on Windows and iPhone',
    title: 'At phone size: the Home Screen icon, the web-app tags and the iPhone install steps',
    async run(ctx) {
      const { web, note, shot } = ctx;
      const page = await ctx.phone();
      await open(page, web, '/');
      const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
      assert.ok(touch, 'no apple-touch-icon is linked');
      const icon = await page.request.get(new URL(touch, web).href);
      assert.equal(icon.status(), 200);
      assert.equal(icon.headers()['content-type'], 'image/png');
      note(`apple-touch-icon ${touch} is served as a PNG`);
      const meta = await page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll('meta[name]')]
            .filter((m) => /web-app/.test(m.getAttribute('name')))
            .map((m) => [m.getAttribute('name'), m.getAttribute('content')]),
        ),
      );
      const response = await page.goto(`${web}/help/install`);
      inRelease(ctx, '/help/install', response);
      const capable = meta['apple-mobile-web-app-capable'] ?? meta['mobile-web-app-capable'];
      assert.equal(capable, 'yes', 'the page says it opens as a web app');
      assert.ok(meta['apple-mobile-web-app-title'], 'the Home Screen title is set');
      note(
        `web-app tags: capable ${capable}, title “${meta['apple-mobile-web-app-title']}”, ` +
          `status bar ${meta['apple-mobile-web-app-status-bar-style'] ?? 'default'}`,
      );
      const iphone = page.locator('[data-install="iphone"]');
      await shows(page, iphone, 'the iPhone install steps');
      assert.ok(await noSidewaysScroll(page), '/help/install scrolls sideways at 390 px');
      note(`/help/install at 390 px: “${(await iphone.locator('h2').innerText()).trim()}”`);
      await shot(page, 'install-iphone');
    },
  },
  {
    id: 'master-document',
    feature: 'Master document',
    title:
      'The master document reads by subject, cites records that open, and exports a PDF and ' +
      'Markdown (both kept in the receipt)',
    creates:
      'the receipts member’s own master document, put together by its first visit as for any ' +
      'reader; a later run reads it as it stands and does not press Refresh',
    async run(ctx) {
      const { page, web, note, shot } = ctx;
      await page.setViewportSize(DESKTOP);
      const response = await page.goto(`${web}/master-document`);
      inRelease(ctx, '/master-document', response);
      await shows(page, page.locator('main .kf-md-titleblock'), 'the master document', 180_000);
      const covers = await page
        .locator('.kf-md-titleblock [data-covers]')
        .getAttribute('data-covers');
      const subjects = page.locator('main section.kf-md-subject');
      assert.ok((await subjects.count()) >= 1, 'the document has at least one subject');
      const headings = await subjects.locator('h2').allInnerTexts();
      note(
        `covers ${covers} records the member reads, by subject: ${headings
          .slice(0, 6)
          .map((h) => `“${h.trim()}”`)
          .join(', ')}${headings.length > 6 ? ', …' : ''}`,
      );
      assert.deepEqual(offenders(await pageText(page)), []);
      await shot(page, 'master-document');
      // Its own checklist, when the work-items step filed it, shows as open work in the document.
      const own = page.locator('[data-record]', { hasText: CHECKLIST.items[0] }).first();
      if ((await own.count()) > 0)
        note(`the receipts checklist shows in it: “${CHECKLIST.items[0]}”`);
      // Both exports, kept in the receipt as the member received them.
      for (const format of ['pdf', 'markdown']) {
        const link = page.locator(`main a[data-download="${format}"]`);
        await shows(page, link, `the ${format} download`);
        const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
        const failure = await download.failure();
        assert.equal(failure, null, `the ${format} download failed: ${failure}`);
        const chunks = [];
        for await (const chunk of await download.createReadStream()) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        const name = `master-document.${format === 'pdf' ? 'pdf' : 'md'}`;
        const path = ctx.keep(name, bytes);
        if (format === 'pdf') {
          assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-', 'the PDF is a PDF');
          const pages =
            pdfPages(path, spawnSync) ??
            (bytes.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
          assert.ok(pages > 0, 'the PDF has pages');
          note(`PDF export “${download.suggestedFilename()}”: ${pages} pages, kept as ${name}`);
        } else {
          const text = bytes.toString('utf8');
          assert.match(text, /^#\s/m, 'the Markdown has a heading');
          const cited = text.match(new RegExp(`${escapeRegExp(web)}/objects/`, 'g')) ?? [];
          assert.ok(cited.length > 0, 'the Markdown’s citations link back to this host');
          note(
            `Markdown export “${download.suggestedFilename()}”: ${cited.length} citations link ` +
              `back to this host, kept as ${name}`,
          );
        }
      }
      const cite = page.locator('main section.kf-md-subject a[href^="/objects/"]').first();
      await shows(page, cite, 'a citation');
      const href = await cite.getAttribute('href');
      await open(page, web, href);
      const title = (await page.getByRole('heading', { level: 1 }).first().innerText()).trim();
      note(`a citation opens its record: “${title}”`);
      const phone = await ctx.phone();
      await open(phone, web, '/master-document');
      await shows(phone, phone.locator('main .kf-md-titleblock'), 'the master document', 180_000);
      assert.ok(await noSidewaysScroll(phone), 'the master document scrolls sideways at 390 px');
      await shot(phone, 'master-document-390');
    },
  },
  {
    id: 'people',
    feature: 'People (invite, Start Here, qualification, role presets)',
    title: 'People names the member’s role in words, every role preset, and Start Here opens',
    async run(ctx) {
      const { page, web, note, shot } = ctx;
      await page.setViewportSize(DESKTOP);
      const response = await page.goto(`${web}/people`);
      inRelease(ctx, '/people', response);
      const mine = page.locator('[data-my-role]');
      await shows(page, mine.first(), 'the member’s role');
      note(
        `the member’s role, in words: “${(await mine.first().innerText()).trim().split('\n')[0]}”`,
      );
      // Invited on the server with the owner's credential, as every person is (KF-SAS-RQ-236):
      // the member sees its own invitation on People and where it stands, in words.
      const invitation = page.locator('[data-invitation]');
      await shows(page, invitation.first(), 'the member’s own invitation');
      note(
        `its own invitation, on People: “${(await invitation.first().innerText())
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 200)}”`,
      );
      assert.deepEqual(await houseRuleProblems(page), [], '/people keeps the house rule');
      await shot(page, 'people');
      await page.getByRole('link', { name: 'Every role in this organization' }).click();
      await page.waitForURL(`${web}/people/roles`);
      const presets = page.locator('[data-role-preset]');
      await shows(page, presets.first(), 'the role presets');
      note(`/people/roles lists ${await presets.count()} roles, each with what it grants`);
      assert.deepEqual(await houseRuleProblems(page), [], '/people/roles keeps the house rule');
      await shot(page, 'people-roles');
      const start = await ctx.phone();
      await open(start, web, '/start-here');
      await shows(
        start,
        start.getByRole('heading', { name: 'Start Here', level: 1 }),
        'Start Here',
      );
      const packs = await start.locator('main h2').allInnerTexts();
      note(
        packs.length === 0
          ? 'Start Here at 390 px: nothing for this member to qualify for, said so in words'
          : `Start Here at 390 px: ${packs.map((h) => `“${h.trim()}”`).join(', ')}`,
      );
      assert.deepEqual(await houseRuleProblems(start), [], '/start-here keeps the house rule');
      await shot(start, 'start-here-390');
    },
  },
  {
    id: 'mcp',
    feature: 'Agents over MCP with an in-app token',
    title:
      'An assistant connected from More → Connect an assistant reads over the host’s /mcp as ' +
      'its member, and is refused once revoked',
    creates:
      'one assistant connection "Receipt <release>: receipts run" per run, revoked by the same ' +
      'run whatever happens (it stays listed as revoked); a rerun makes its own and revokes it, ' +
      'and any live one of that name an earlier run left',
    async run(ctx) {
      const { page, web, release, note, shot, loopback } = ctx;
      const call = (url, body, token) =>
        fetch(url, {
          method: 'POST',
          headers: {
            ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });
      const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
      if (!loopback) {
        // A host without hosted MCP (an earlier release, or not set up) does not serve /mcp.
        const probe = await call(`${web}/mcp`, list);
        if (probe.status === 404) {
          ctx.skip(
            `not on this host: ${web}/mcp answers 404 (hosted MCP needs a release that has it ` +
              'and its host setup, docs/agents/mcp.md)',
          );
        }
        assert.equal(probe.status, 401, `${web}/mcp refuses a call without a token`);
        note(`${web}/mcp is served, and refuses a call without a token (401)`);
      }
      await page.setViewportSize(DESKTOP);
      await open(page, web, '/');
      const entry = page.locator('nav[aria-label="Primary"] a[href="/assistants"]');
      assert.equal(await entry.count(), 1, 'More offers “Connect an assistant”');
      const more = page.locator('nav[aria-label="Primary"] details.kf-more-menu > summary');
      if (!(await entry.isVisible())) await more.click();
      await entry.click();
      await page.waitForURL(`${web}/assistants`);
      await page.locator('main[data-assistants]').waitFor();
      if ((await page.locator('[data-assistants-off]').count()) > 0) {
        ctx.skip(
          'not on this host: Connect an assistant says assistant connections are not set up ' +
            `(“${(await page.locator('[data-assistants-off]').innerText()).trim()}”)`,
        );
      }
      const name = receiptTitle(release, 'receipts run');
      const live = page.locator('tr[data-connection][data-connection-status="live"]', {
        hasText: name,
      });
      let client;
      let failure;
      let url;
      let token;
      try {
        const form = page.locator('form[data-connect-form]');
        await form.locator('input[name="name"]').fill(name);
        await form.getByRole('button', { name: 'Make connection token' }).click();
        const fresh = page.locator('[data-new-connection]');
        // Connecting goes back to Keycloak for the assistant's grant. When Keycloak's session
        // has lapsed and KF's has not, Keycloak asks to sign in again, as it asks a person
        // (kf-vps-1, 2026-12-25: the run stopped on its form); the member answers it.
        const asked = page.locator('#kc-form-login, #otp');
        const settled = (wait) =>
          wait.then(
            () => true,
            () => false,
          );
        await Promise.race([
          settled(fresh.waitFor({ timeout: 60_000 })),
          settled(asked.first().waitFor({ timeout: 60_000 })),
        ]);
        if ((await fresh.count()) === 0 && (await asked.count()) > 0) {
          note('Keycloak asked the member to sign in again before the grant, and it did');
          await ctx.signInAgain(page);
        }
        await shows(page, fresh, 'the new connection', 60_000);
        await page.locator('[data-new-connection][data-forgotten]').waitFor();
        const shown = async (selector) =>
          ((await fresh.locator(selector).textContent()) ?? '').trim();
        token = await shown('[data-connection-token]');
        // From here on the token is a secret: scrubbed, and no page that shows it is photographed.
        ctx.secret(token);
        assert.ok(token.startsWith('kfc_'), 'the page shows a connection token');
        const command = await shown('[data-claude-code-command]');
        const parsed =
          /^claude mcp add --transport http --scope user knowledge-fabric (\S+) --header "Authorization: Bearer (\S+)"$/.exec(
            command,
          );
        assert.ok(parsed !== null, 'the Claude Code command has the documented shape');
        assert.ok(parsed[2] === token, 'the command carries the token shown');
        url = parsed[1];
        const refusal = tokenDestinationRefusal(url, { web, loopback, loopbackOnly: loopback });
        if (refusal !== null) throw new Error(refusal);
        if (!loopback) assert.equal(url, `${web}/mcp`, 'the app names this host’s /mcp');
        note(
          `a connection “${name}” was made; its token was shown once, and the page names ${url}`,
        );
        await page.reload();
        await live.first().waitFor();
        assert.equal(await page.locator('[data-new-connection]').count(), 0, 'shown once');
        assert.ok(!(await page.content()).includes(token), 'the token is not on the page again');
        await shot(page, 'mcp-connected');

        const { Client, StreamableHTTPClientTransport } =
          await import('@modelcontextprotocol/client');
        client = new Client({ name: 'kf-receipts', version: '1.0.0' });
        await client.connect(
          new StreamableHTTPClientTransport(new URL(url), {
            requestInit: { headers: { authorization: `Bearer ${token}` } },
          }),
        );
        const tools = (await client.listTools()).tools.map((tool) => tool.name);
        assert.ok(tools.includes('search') && tools.includes('read_record'), 'search and read');
        note(`initialize and tools/list: ${tools.length} tools, search and read_record among them`);
        const search = await client.callTool({
          name: 'search',
          arguments: { query: RUNBOOK.word, limit: 20 },
        });
        assert.notEqual(search.isError, true, 'search answers');
        const hits = search.structuredContent?.lexical?.hits ?? [];
        const runbook = hits.find((hit) => String(hit.title).includes('private-host runbook'));
        assert.ok(
          runbook !== undefined,
          `search for “${RUNBOOK.word}” finds the private-host runbook (capture-upload adds it)`,
        );
        const record = await client.callTool({
          name: 'read_record',
          arguments: { id: runbook.objectId },
        });
        assert.notEqual(record.isError, true, 'the runbook opens');
        assert.ok(JSON.stringify(record.structuredContent).includes(runbook.objectId));
        note(
          `search for “${RUNBOOK.word}” found “${runbook.title}” among ${hits.length} hits, and ` +
            'read_record opened it, as the member reads it',
        );
      } catch (error) {
        failure = error;
      }
      await client?.close().catch(() => undefined);
      // Revoked whatever happened: no run leaves a token that reads as the member.
      const problem = await revokeLive(page, web, name);
      if (problem !== null) {
        throw new Error(
          problem + (failure === undefined ? '' : `. Before that: ${failure.message ?? failure}`),
        );
      }
      if (failure !== undefined) throw failure;
      note(`the connection was revoked in the app`);
      await page
        .locator('tr[data-connection][data-connection-status="revoked"]', { hasText: name })
        .first()
        .waitFor();
      await shot(page, 'mcp-revoked');
      const after = await call(url, list, token);
      assert.equal(after.status, 401, 'a call with the revoked token is refused');
      const said = await after.json().catch(() => ({}));
      assert.equal(said.error, 'connection_revoked', 'refused because it was revoked');
      note('the next call with the revoked token was refused: 401, connection revoked');
    },
  },
  {
    id: 'nav-walk',
    feature: 'Read',
    title:
      'Every page in the navigation, at 1280 and 390 px, keeps the house rule (done-when-live’s walk)',
    async run(ctx) {
      const { web, note, shot } = ctx;
      const failures = [];
      const walk = async (page, width) => {
        await open(page, web, '/');
        const paths = await navigationPaths(page);
        assert.ok(paths.length >= 6, `the navigation offers its pages: ${paths.join(' ')}`);
        for (const path of paths) {
          await open(page, web, path);
          // The titles this runner gave its own records name a release (receiptTitle), this
          // run's or an earlier one's, and a page may show them with spaces for hyphens.
          const ownText = [RECEIPT_TITLE_RELEASE];
          for (const problem of await houseRuleProblems(page, { ownText })) {
            failures.push(`${path} at ${width} px: ${problem}`);
          }
          await shot(page, `nav-walk-${width}${path === '/' ? '-home' : path.replace(/\//g, '-')}`);
        }
        note(`${width} px: ${paths.join(' ')}`);
      };
      await ctx.page.setViewportSize(DESKTOP);
      await walk(ctx.page, 1280);
      await walk(await ctx.phone(), 390);
      assert.deepEqual(failures, [], `pages that break the rule: ${failures.join('; ')}`);
      note(
        'every page has its main content and no raw id, digest, code, error or data dump in ' +
          'what it shows, and none scrolls sideways (house-rule.mjs)',
      );
    },
  },
];

/**
 * v1.0 features with no step, each with why. When a feature lands in main its step is added to
 * STEPS and its entry here removed; the receipt lists these, so a gap is never silent.
 */
export const PENDING = [
  {
    id: 'qualification',
    feature: 'People (invite, Start Here, qualification, role presets)',
    outcome: 'not-receipted',
    reason:
      'a pack says what a role must know before its work, one pack per role: the first is the ' +
      'owner’s to write and approve, and one written by the receipts members would be policy ' +
      'nobody decided; drafting, approving, assigning and crediting are walked in CI ' +
      '(qualification-live)',
  },
  {
    id: 'sign-in-google',
    feature: 'Sign-in',
    outcome: 'not-receipted',
    reason:
      'Sign in with Google needs the owner’s own Google OAuth client and a Google account linked ' +
      'to a member; the receipts members have neither, and Google’s pages cannot be driven by a ' +
      'robot. The Fabric’s side is walked in CI against a stand-in for Google (google-sign-in-live)',
  },
];
