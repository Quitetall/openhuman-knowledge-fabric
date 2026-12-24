#!/usr/bin/env node
/**
 * Receipts from a deployed Knowledge Fabric host: a real browser drives the real host as the
 * host's own receipts member, one step per feature, and keeps what each step showed (a screenshot
 * and a line in receipt.json) as evidence that the feature works there, not only in CI.
 *
 *   secrets run --only KF_RECEIPTS_USERNAME,KF_RECEIPTS_PASSWORD,KF_RECEIPTS_TOTP_SECRET -- \
 *     node apps/web/e2e/host/receipts.mjs --web https://kf-vps-1.taildf1017.ts.net \
 *       --out <dir> --release <release id> [--only step,step] [--list]
 *
 * The receipts member is an ordinary invited member (`kf invite`), signing in the way a person
 * does: password, one-time code, Remember me. It works only on real content (KF's own documents),
 * so a run adds nothing a person would call test data. Its secrets come from the environment,
 * which the secrets store fills, and are never printed, written or put in a receipt; no screenshot
 * is taken while a sign-in page is open. `--enrol` is the first sign-in: it sets up the one-time
 * code Keycloak asks for and hands the new secret to `secrets set KF_RECEIPTS_TOTP_SECRET` on
 * stdin.
 *
 * Exit 0 when every selected step passed, 1 when any failed (each failure is in the receipt), 2
 * when the run could not start.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { STEPS } from './steps.mjs';
import { freshCode } from './totp.mjs';

const STEP_TIMEOUT = 45_000;
const PHONE = { width: 390, height: 844 };

/** Any message this run writes passes through here: a secret never reaches a log or a receipt. */
function scrub(text) {
  let out = String(text).split('\n')[0];
  for (const secret of [process.env.KF_RECEIPTS_PASSWORD, process.env.KF_RECEIPTS_TOTP_SECRET]) {
    if (secret !== undefined && secret !== '') out = out.split(secret).join('[secret]');
  }
  return out;
}

function refuse(message) {
  process.stderr.write(`receipts: ${scrub(message)}\n`);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    web: { type: 'string' },
    out: { type: 'string' },
    release: { type: 'string' },
    only: { type: 'string' },
    list: { type: 'boolean', default: false },
    enrol: { type: 'boolean', default: false },
  },
});

if (values.list) {
  for (const step of STEPS) process.stdout.write(`${step.id}\t${step.feature}\t${step.title}\n`);
  process.exit(0);
}

const WEB = (values.web ?? '').replace(/\/$/, '');
if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(WEB)) refuse('--web must be the host https origin');
if (values.out === undefined) refuse('--out names the receipts directory');
if (values.release === undefined) refuse('--release names the release the host runs');
const USERNAME = process.env.KF_RECEIPTS_USERNAME ?? '';
const PASSWORD = process.env.KF_RECEIPTS_PASSWORD ?? '';
const TOTP_SECRET = process.env.KF_RECEIPTS_TOTP_SECRET ?? '';
if (USERNAME === '' || PASSWORD === '')
  refuse('KF_RECEIPTS_USERNAME and _PASSWORD come from the store');
if (TOTP_SECRET === '' && !values.enrol)
  refuse('KF_RECEIPTS_TOTP_SECRET is missing (first run: --enrol)');

const only = values.only === undefined ? undefined : new Set(values.only.split(','));
if (only !== undefined) {
  const unknown = [...only].filter((id) => !STEPS.some((step) => step.id === id));
  if (unknown.length > 0) refuse(`unknown step: ${unknown.join(', ')}`);
}
const selected = STEPS.filter((step) => only === undefined || only.has(step.id));
const OUT = resolve(values.out);
mkdirSync(OUT, { recursive: true });

const lastCode = { step: -1 };

/** Keycloak's TOTP setup, on the first sign-in: read the key it shows, keep it, answer with it. */
async function enrol(page) {
  await page.locator('#mode-manual, a:has-text("Unable to scan")').first().click();
  const shown = (await page.locator('#kc-totp-secret-key').innerText()).trim();
  const kept = spawnSync('secrets', ['set', 'KF_RECEIPTS_TOTP_SECRET'], {
    input: `${shown.replace(/\s/g, '')}\n`,
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: 60_000,
  });
  if (kept.status !== 0)
    throw new Error('the secrets store did not keep the new one-time code key');
  await page.locator('#totp').fill(await freshCode(shown, lastCode));
  if ((await page.locator('#userLabel').count()) > 0) {
    await page.locator('#userLabel').fill('receipts runner');
  }
  await page.locator('#saveTOTPBtn, input[type="submit"], button[type="submit"]').first().click();
}

/** Sign in the way a person does: password, Remember me, then the code; take the first context. */
async function signIn(browser) {
  const context = await browser.newContext();
  context.setDefaultTimeout(STEP_TIMEOUT);
  context.setDefaultNavigationTimeout(STEP_TIMEOUT);
  const page = await context.newPage();
  await page.goto(`${WEB}/`);
  if (!page.url().startsWith(WEB) || new URL(page.url()).pathname.startsWith('/auth/')) {
    await page.locator('#username').fill(USERNAME);
    await page.locator('#password').fill(PASSWORD);
    const remember = page.locator('#rememberMe');
    if ((await remember.count()) > 0) await remember.check();
    await page.locator('#kc-login').click();
    await page.waitForLoadState('domcontentloaded');
    if ((await page.locator('#kc-totp-secret-key').count()) > 0) {
      if (!values.enrol)
        throw new Error('Keycloak asks to set up a one-time code: run with --enrol');
      await enrol(page);
    } else if ((await page.locator('#otp').count()) > 0) {
      if (TOTP_SECRET === '')
        throw new Error('Keycloak asks for a code and no key is in the store');
      await page.locator('#otp').fill(await freshCode(TOTP_SECRET, lastCode));
      await page.locator('#kc-login').click();
    }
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

/** No step may show a sign-in page in a screenshot: it is the one place a secret is on screen. */
async function shot(page, name) {
  const url = page.url();
  if (!url.startsWith(WEB) || new URL(url).pathname.startsWith('/auth/')) {
    throw new Error('refused to photograph a page outside the application');
  }
  const file = `${name}.png`;
  await page.screenshot({ path: join(OUT, file), fullPage: true });
  return file;
}

async function main() {
  const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
  const launchOptions = { headless: true };
  if (process.env.KF_BROWSER_EXECUTABLE)
    launchOptions.executablePath = process.env.KF_BROWSER_EXECUTABLE;
  const browser = await playwright.chromium.launch(launchOptions);
  const started = new Date().toISOString();
  const results = [];
  try {
    const { context, page } = await signIn(browser);
    const state = await context.storageState();
    const phones = [];
    const phone = async () => {
      const phoneContext = await browser.newContext({
        viewport: PHONE,
        isMobile: true,
        hasTouch: true,
        storageState: state,
      });
      phoneContext.setDefaultTimeout(STEP_TIMEOUT);
      phones.push(phoneContext);
      return phoneContext.newPage();
    };
    for (const step of selected) {
      const notes = [];
      const shots = [];
      const begun = Date.now();
      let outcome = 'passed';
      let problem;
      try {
        await step.run({
          web: WEB,
          page,
          phone,
          note: (text) => notes.push(scrub(text)),
          shot: async (target, name = step.id) => shots.push(await shot(target, name)),
        });
        if (shots.length === 0) shots.push(await shot(page, step.id));
      } catch (error) {
        outcome = 'failed';
        problem = scrub(error instanceof Error ? error.message : error);
        try {
          shots.push(await shot(page, `${step.id}-failed`));
        } catch {
          // a failure outside the application leaves no picture, by design
        }
      }
      results.push({
        step: step.id,
        feature: step.feature,
        title: step.title,
        outcome,
        ...(problem === undefined ? {} : { problem }),
        notes,
        screenshots: shots,
        url: page.url(),
        durationMs: Date.now() - begun,
      });
      process.stdout.write(`${outcome === 'passed' ? 'ok  ' : 'FAIL'} ${step.id}\n`);
    }
    for (const phoneContext of phones) await phoneContext.close();
    await context.close();
  } finally {
    await browser.close();
  }
  const receipt = {
    kind: 'kf-host-receipts-v1',
    host: WEB,
    release: values.release,
    started,
    finished: new Date().toISOString(),
    browser: `chromium ${browser.version()}`,
    passed: results.filter((r) => r.outcome === 'passed').length,
    failed: results.filter((r) => r.outcome === 'failed').length,
    steps: results,
  };
  writeFileSync(join(OUT, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  const rows = results.map(
    (r) =>
      `| ${r.feature} | ${r.title} | ${r.outcome} | ${[...r.notes, r.problem ?? ''].filter(Boolean).join('; ')} | ${r.screenshots.map((s) => `[${s}](${s})`).join(' ')} |`,
  );
  writeFileSync(
    join(OUT, 'README.md'),
    [
      `# Receipts: ${WEB}, release ${values.release}`,
      '',
      `Run ${started} → ${receipt.finished}, ${receipt.browser}: ${receipt.passed} passed, ${receipt.failed} failed.`,
      '',
      '| Feature | Step | Outcome | Notes | Screenshots |',
      '|---|---|---|---|---|',
      ...rows,
      '',
    ].join('\n'),
  );
  process.exit(receipt.failed === 0 ? 0 : 1);
}

main().catch((error) => {
  refuse(error instanceof Error ? error.message : error);
});
