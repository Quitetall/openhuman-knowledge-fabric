/* global document, window */
/**
 * The receipts runner's steps, one per v1.0 feature it shows on a deployed host (receipts.mjs).
 * Each step works only on real content and asserts what a person would check by eye; a step that
 * cannot find what it expects throws, and the receipt records the failure with a screenshot.
 *
 * A step is { id, feature, title, run({ web, page, phone, note, shot }) }: `page` is the signed-in
 * desktop page, `phone()` opens a 390 px page in the same session, `note()` adds a line to the
 * receipt, `shot(page, name)` keeps a screenshot (one of `page` is kept when a step takes none).
 */

import assert from 'node:assert/strict';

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

async function noSidewaysScroll(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}

export const STEPS = [
  {
    id: 'sign-in',
    feature: 'Sign-in',
    title: 'Password, one-time code and Remember me open the home page',
    async run({ web, page, note }) {
      await page.goto(`${web}/`);
      await page.locator('main').first().waitFor();
      const cookies = await page.context().cookies();
      const remembered = cookies.some((c) => /KEYCLOAK_REMEMBER_ME/.test(c.name));
      note(remembered ? 'Keycloak set its Remember me cookie' : 'no Remember me cookie was set');
      assert.ok(remembered, 'Remember me was not kept');
      assert.deepEqual(offenders(await page.locator('main').first().innerText()), []);
    },
  },
  {
    id: 'home-phone',
    feature: 'Installs as an app on Windows and iPhone',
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
];
