/* global document */
/**
 * The master document against a live Véracier fixture stack (KF-ADR-0045; KF-SAS-RQ-267).
 *
 * Opt-in only (`KF_MASTER_DOCUMENT_LIVE=1`): it needs the fixture stack running with the sample
 * loaded, and the persona passwords file. It signs in through the real realm as the CEO, who
 * reads the whole organization, and as an AV-3000 engineer, who reads his programme, and checks
 * in a real browser what the mocked suite (master-document.test.mjs) checks against fixtures:
 *
 *   - the outline: contents by subject, the company first, and the two readers' documents cover
 *     different numbers of records;
 *   - a citation links to its record, and the record opens;
 *   - an open item is marked where it stands;
 *   - "since you last read": the first visit starts the reader's cursor; after a change (the CEO
 *     files a new work item, and refreshes the document) the new item is marked as new, in the
 *     page where it shows and in the exported file, and Mark as read moves the cursor;
 *   - both downloads arrive: a PDF, and a Markdown file whose citations link back to this
 *     deployment; the CEO's file cites records the engineer's does not, and the engineer's
 *     states its withheld records as a count;
 *   - at 390 px the document does not scroll sideways.
 *
 * It writes to the stack (one work list and one item, as the CEO), so run it on a throw-away
 * stack. Passwords are read from the personas file and never printed or put in a message.
 *
 *   KF_MASTER_DOCUMENT_LIVE=1 KF_VERACIER_WEB=http://localhost:3400 \
 *     KF_VERACIER_PERSONAS=<file> node --test e2e/master-document-live.test.mjs
 */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const LIVE = process.env.KF_MASTER_DOCUMENT_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/, '');
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
const STEP_TIMEOUT = 30_000;
/** Compiling a whole organization's master record, and a PDF of it, take longer than a step. */
const SLOW = 180_000;
const CEO = process.env.KF_MASTER_DOCUMENT_CEO ?? 'helene.daubrac';
const ENGINEER = process.env.KF_MASTER_DOCUMENT_ENGINEER ?? 'mathieu.roux';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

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

/** Sign in and take the context the picker preselects (or the first), at the person's clearance. */
async function signIn(browser, username, secret, viewport) {
  assert.ok(secret, `the personas file has a password for ${username}`);
  const context = await browser.newContext({
    acceptDownloads: true,
    ...(viewport === undefined ? {} : { viewport }),
  });
  context.setDefaultTimeout(STEP_TIMEOUT);
  context.setDefaultNavigationTimeout(STEP_TIMEOUT);
  const page = await context.newPage();
  await page.goto(`${WEB}/`);
  if (!page.url().startsWith(WEB)) {
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(secret);
    await page.locator('#kc-login').click();
  } else if ((await page.locator('[data-layout]').count()) === 0) {
    await page.goto(`${WEB}/search`);
    if (!page.url().startsWith(WEB)) {
      await page.locator('#username').fill(username);
      await page.locator('#password').fill(secret);
      await page.locator('#kc-login').click();
    }
  }
  await page.waitForURL((url) => url.href.startsWith(WEB) && !url.pathname.startsWith('/auth/'));
  if (new URL(page.url()).pathname === '/session/select') {
    const picker = page.locator('form[action="/auth/context"]:has(input[type="radio"])');
    await picker.waitFor();
    const radios = picker.locator('input[type="radio"][name="actingRoleId"]');
    const checked = picker.locator('input[type="radio"][name="actingRoleId"]:checked');
    if ((await checked.count()) === 0) await radios.first().check();
    await picker.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/session/'));
  }
  return { context, page };
}

/** The whole document, compiled first if this is the person's first visit. */
async function openDocument(page) {
  await page.goto(`${WEB}/master-document`);
  await page.locator('main .kf-md-titleblock').waitFor({ timeout: SLOW });
  return page.locator('main');
}

// The cursor is scoped to the page's path, so asking at the origin's root would not find it.
async function cursorCookie(context) {
  return (await context.cookies(`${WEB}/master-document`)).find((c) =>
    c.name.startsWith('kf-md-read-'),
  );
}

async function waitForCursor(context) {
  for (let i = 0; i < 150; i += 1) {
    const cookie = await cursorCookie(context);
    if (cookie !== undefined) return cookie;
    await delay(100);
  }
  assert.fail('the first visit starts the read cursor');
}

async function download(page, format) {
  const link = page.locator(`main a[data-download="${format}"]`);
  const [file] = await Promise.all([
    page.waitForEvent('download', { timeout: SLOW }),
    link.click(),
  ]);
  return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) };
}

test(
  'Véracier: the master document by subject, cited, marked since last read, downloaded',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_MASTER_DOCUMENT_LIVE=1 with the Véracier fixture stack running',
    timeout: 900_000,
  },
  async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch();
    const all = passwords();
    try {
      // The outline, for both readers.
      const ceo = await signIn(browser, CEO, all.get(CEO));
      const ceoMain = await openDocument(ceo.page);
      const engineer = await signIn(browser, ENGINEER, all.get(ENGINEER));
      const engineerMain = await openDocument(engineer.page);
      const covers = async (main) =>
        Number(await main.locator('.kf-md-titleblock [data-covers]').getAttribute('data-covers'));
      const ceoCovers = await covers(ceoMain);
      const engineerCovers = await covers(engineerMain);
      assert.ok(engineerCovers > 0, 'the engineer reads something');
      assert.ok(ceoCovers > engineerCovers, 'the CEO reads more of the organization');
      for (const main of [ceoMain, engineerMain]) {
        await main.locator('nav.kf-md-contents').waitFor();
        const subjects = await main
          .locator('section.kf-md-subject')
          .evaluateAll((nodes) => nodes.map((n) => n.dataset.subject));
        assert.ok(subjects.length > 0, 'the document reads by subject');
        assert.equal(subjects[0], 'organization', 'the company comes first');
        const text = await main.innerText();
        assert.doesNotMatch(text, UUID, 'no id on the page');
      }

      // An open item, in place, for the CEO.
      await ceoMain.locator('[data-mark="open"]').first().waitFor();

      // A citation opens its record.
      const cite = engineerMain.locator('section.kf-md-subject a[href^="/objects/"]').first();
      const title = (await cite.innerText()).trim();
      const href = await cite.getAttribute('href');
      await cite.click();
      await engineer.page.waitForURL((url) => url.pathname === href);
      await engineer.page.getByRole('heading', { level: 1 }).first().waitFor();
      assert.ok(title.length > 0);
      await engineer.page.goBack();

      // Since last read: the first visit started the CEO's cursor at that reading.
      const started = await waitForCursor(ceo.context);
      const startedAt = decodeURIComponent(started.value);
      assert.match(startedAt, /^\d{4}-\d{2}-\d{2}T/);
      assert.equal(started.httpOnly, true);

      // A change: the CEO files a new work item, then refreshes the document.
      const key = `MD${randomBytes(3).toString('hex').toUpperCase()}`;
      // The post grammar's new-item line: a category letter, then the title.
      const item = `Master document live check ${key}`;
      await ceo.page.goto(`${WEB}/work`);
      await ceo.page.getByLabel('Key').fill(key);
      await ceo.page.getByLabel('Title').fill(`Master document live check ${key}`);
      await ceo.page.getByRole('button', { name: 'Create list' }).click();
      await ceo.page.waitForURL((url) => url.pathname === `/work/${key}`);
      await ceo.page.getByLabel('File or update items, one per line').fill(`B ${item}`);
      await ceo.page.getByRole('button', { name: 'Post', exact: true }).click();
      await ceo.page.getByText(`${key}-1`).first().waitFor();

      const refreshed = await openDocument(ceo.page);
      await refreshed.getByRole('button', { name: 'Refresh' }).click();
      await ceo.page.waitForURL(/compiled=/, { timeout: SLOW });
      const since = refreshed.locator('.kf-md-titleblock [data-since-changed]');
      await since.waitFor();
      assert.equal(await since.getAttribute('data-since'), startedAt);
      assert.ok(Number(await since.getAttribute('data-since-changed')) >= 1, 'a change is counted');
      const shown = refreshed.locator('[data-record]', { hasText: item }).first();
      if ((await shown.count()) > 0) {
        assert.equal(await shown.getAttribute('data-change'), 'new');
        await shown.locator('[data-mark="change"]').getByText('New since you last read').waitFor();
      }

      // Both downloads, for the CEO, with the mark in the file.
      const md = await download(ceo.page, 'markdown');
      assert.match(md.name, /^master-document-\d{4}-\d{2}-\d{2}\.md$/);
      const text = md.bytes.toString('utf8');
      assert.ok(text.startsWith('# Master document — '), 'a Markdown document');
      // Below the deployment's configured origin, which on a stack is the address it is reached at.
      assert.match(
        text,
        /\]\(https?:\/\/[^)\s/]+\/objects\/[0-9a-f-]{36}\)/,
        'citations link back',
      );
      const line = text.split('\n').find((l) => l.includes(item));
      assert.ok(line !== undefined, 'the new item is in the file');
      assert.match(line, /New since you last read/);
      const pdf = await download(ceo.page, 'pdf');
      assert.match(pdf.name, /^master-document-\d{4}-\d{2}-\d{2}\.pdf$/);
      assert.equal(pdf.bytes.subarray(0, 5).toString('latin1'), '%PDF-');

      // Mark as read moves the cursor past the change.
      await refreshed.getByRole('button', { name: 'Mark as read' }).click();
      await ceo.page.waitForURL(/read=1/);
      const moved = decodeURIComponent((await cursorCookie(ceo.context)).value);
      assert.ok(Date.parse(moved) > Date.parse(startedAt), 'the cursor moved forward');

      // Reach, in the files. The CEO's new list is public, so the engineer may read it too once
      // their claim is compiled again; what tells the readers apart is the records each may read.
      // Some the CEO's file cites are absent from the engineer's, which states how many it
      // withholds, as a number, and names none of them.
      await openDocument(engineer.page);
      const theirs = (await download(engineer.page, 'markdown')).bytes.toString('utf8');
      assert.ok(theirs.startsWith('# Master document — '));
      const cited = (markdown) =>
        new Set(
          [...markdown.matchAll(/\]\((https?:\/\/[^)\s]+\/objects\/[0-9a-f-]{36})\)/g)].map(
            (m) => m[1],
          ),
        );
      const engineerCites = cited(theirs);
      assert.ok(
        [...cited(text)].some((href) => !engineerCites.has(href)),
        "the CEO's file cites records the engineer's does not",
      );
      assert.match(theirs, /^\| Withheld \| \d+ records? /m, "the engineer's withheld is a count");

      // Phone width.
      const phone = await engineer.context.newPage();
      await phone.setViewportSize({ width: 390, height: 844 });
      await phone.goto(`${WEB}/master-document`);
      await phone.locator('main .kf-md-titleblock').waitFor();
      assert.equal(
        await phone.evaluate(
          () => document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth,
        ),
        false,
        'the master document does not scroll sideways at 390 px',
      );
    } finally {
      await browser.close();
    }
  },
);
