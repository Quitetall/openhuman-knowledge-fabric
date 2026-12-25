/**
 * A PDF added through /add is found by a word inside it, walked through a real browser against
 * the running Véracier stack (SAS §52.5): Keycloak's login form, the context picker, the add page,
 * POST /ingest reading the PDF's text layer with pdftotext, the worker indexing it, and /search.
 *
 * Opt-in only (`KF_CAPTURE_PDF_LIVE=1`): it needs the fixture stack running, with poppler-utils on
 * the API's host, and the persona passwords on this machine. The PDF is built here, with a word
 * made up for this run, so a hit can only come from this upload's text and never from the title,
 * the corpus or an earlier run.
 *
 *   KF_VERACIER_WEB              the web origin (default http://localhost:3100)
 *   KF_VERACIER_PERSONAS         the personas file (default ~/.config/kf/veracier-personas.txt)
 *   KF_CAPTURE_PDF_PERSONA       who adds the file (default helene.daubrac)
 *   KF_PLAYWRIGHT_CORE_PATH      where playwright-core is, when it is not resolvable from here
 *   KF_BROWSER_EXECUTABLE        a Chromium to drive, when playwright's own is not installed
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

const LIVE = process.env.KF_CAPTURE_PDF_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/, '');
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
const PERSONA = process.env.KF_CAPTURE_PDF_PERSONA ?? 'helene.daubrac';
const STEP_TIMEOUT = 30_000;
/** The worker indexes what an act touched shortly after it commits; allow it a minute. */
const INDEX_WAIT = 60_000;

/** username → password, from the tab-separated personas file. */
function password(username) {
  for (const line of readFileSync(PERSONAS, 'utf8').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [name, secret] = line.split('\t');
    if (name === username && secret !== undefined && secret !== '') return secret;
  }
  throw new Error(`no password for ${username} in the personas file`);
}

/** A word nobody has written: letters only, so every text-search configuration keeps it whole. */
function inventedWord() {
  const letters = [...randomBytes(10)].map((byte) => String.fromCharCode(97 + (byte % 26)));
  return `quokka${letters.join('')}`;
}

/**
 * A minimal, valid PDF: one Helvetica text object per page, every cross-reference offset
 * computed, so poppler reads it without reconstructing anything. ASCII text only.
 */
function minimalPdf(pages) {
  const objects = [];
  const add = (body) => objects.push(body);
  const catalog = add('');
  const pagesObject = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids = [];
  for (const lines of pages) {
    const ops = ['BT', '/F1 12 Tf', '14 TL', '72 720 Td'];
    for (const line of lines) {
      ops.push(line === '' ? 'T* T* T*' : `(${line.replace(/[\\()]/g, (c) => `\\${c}`)}) Tj T*`);
    }
    ops.push('ET');
    const stream = ops.join('\n');
    const content = add(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    );
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesObject} 0 R /MediaBox [0 0 612 792] ` +
          `/Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObject} 0 R >>`;
  objects[pagesObject - 1] =
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\n`;
  out += `startxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/**
 * Sign in as `username` in a fresh browser context and choose the context the picker offers:
 * the preselected (or first) assignment, at the ceiling it defaults to.
 */
async function signIn(browser, username, secret) {
  const context = await browser.newContext();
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
    const failure = page.locator('[data-assignments]');
    await Promise.race([picker.waitFor(), failure.waitFor()]);
    if ((await failure.count()) > 0) {
      throw new Error(
        `context picker did not list assignments for ${username}: ${await failure.innerText()}`,
      );
    }
    const radios = picker.locator('input[type="radio"][name="actingRoleId"]');
    assert.ok((await radios.count()) >= 1, `${username} must be offered at least one role`);
    const checked = picker.locator('input[type="radio"][name="actingRoleId"]:checked');
    if ((await checked.count()) === 0) await radios.first().check();
    await picker.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForURL(`${WEB}/search**`);
  }
  return { context, page };
}

test(
  'a PDF added through /add is found on /search by a word from its text layer',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_CAPTURE_PDF_LIVE=1 with the Véracier fixture stack running',
    timeout: 240_000,
  },
  async () => {
    const word = inventedWord();
    const title = `capture-pdf-live-${Date.now()}.pdf`;
    const pdf = minimalPdf([
      ['Bench inspection note', '', 'Torque checked on the AV-3000 housing.'],
      ['Findings', '', `Hairline crack near the ${word} bracket.`],
    ]);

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
      await page
        .getByLabel('Choose files')
        .setInputFiles([{ name: title, mimeType: 'application/pdf', buffer: pdf }]);
      await page.getByRole('button', { name: 'Add 1 file', exact: true }).click();
      // /add shows each file as waiting, then adding, then its outcome (the folder import's
      // per-file progress); the outcome is the first status that is none of the first two.
      const outcome = page
        .locator(
          '[data-add-status]:not([data-add-status="waiting"]):not([data-add-status="adding"])',
        )
        .first();
      await outcome.waitFor({ timeout: 120_000 });
      assert.equal(
        await outcome.getAttribute('data-add-status'),
        'added',
        `${PERSONA} could not add the PDF: ${await outcome.innerText()}`,
      );
      const recordHref = await outcome.getByRole('link', { name: 'Open it' }).getAttribute('href');
      assert.match(recordHref ?? '', /^\/objects\//, 'the added file links to its record');

      // Found by a word that exists only inside the PDF's second page, once the worker indexed it.
      const deadline = Date.now() + INDEX_WAIT;
      let hrefs = [];
      for (;;) {
        await page.goto(`${WEB}/search?q=${encodeURIComponent(word)}`);
        await page.locator('main').waitFor();
        hrefs = await page
          .locator('article a[href^="/objects/"]')
          .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
        if (hrefs.includes(recordHref) || Date.now() > deadline) break;
        await page.waitForTimeout(3_000);
      }
      assert.ok(
        hrefs.includes(recordHref),
        `searching for the invented word did not find the PDF within ${INDEX_WAIT / 1000} s ` +
          `(${hrefs.length} other result(s))`,
      );

      await context.close();
    } finally {
      await browser.close();
    }
  },
);
