/**
 * Notifications, in a browser (ADR 0040 decision 9, KF-SAS-RQ-274; SAS §100.57).
 *
 *   /settings/notifications  the person's own: a phone connected through ntfy only after a test
 *                            push is accepted, the daily email and the urgent push on or off, and
 *                            plainly what this server cannot do yet (no notifier key; no email)
 *
 * The API is a fixture that keeps what it was asked: the assertions are that the test is sent
 * before the address is saved, never instead of it; that a refused address is said in words and
 * saved nowhere; and that the address itself, the capability to read the person's notifications,
 * is never in the page's address or text once submitted. Every state is held to the house rule
 * (house-rule.mjs) at 390 px and at desktop width.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after, before } from 'node:test';
import { startWeb } from './harness.mjs';
import { houseRuleProblems } from './house-rule.mjs';

const TOPIC = `kf-${randomUUID().replaceAll('-', '')}`;
const ADDRESS = `https://ntfy.sh/${TOPIC}`;

const settings = {
  digest: 'daily',
  push: 'urgent',
  revision: null,
  pushDestination: false,
  pushAvailable: true,
  pushServers: ['https://ntfy.sh'],
  email: 'not_connected',
};
/** What the fixture API was asked, in order. */
const asked = [];

const outcome = () => ({
  actionId: randomUUID(),
  status: 'applied',
  replayed: false,
  objectIds: [],
  auditDigest: '0'.repeat(64),
});

let h;

before(
  async () => {
    h = await startWeb({
      api: async (request, url, raw) => {
        const body = raw === undefined || raw === '' ? undefined : JSON.parse(raw);
        // Sign-in confirms the one live assignment by reading the documents (lib/session.ts).
        if (url.pathname === '/api/documents') return { body: { documents: [] } };
        if (url.pathname === '/api/notification-preference' && request.method === 'GET') {
          return { body: settings };
        }
        if (url.pathname === '/api/notification-destination/test' && request.method === 'POST') {
          asked.push(['test', body.destination]);
          if (!/\/[A-Za-z0-9_-]{24,64}$/u.test(body.destination)) {
            return {
              status: 400,
              body: {
                error: 'invalid_destination',
                message:
                  'a push destination is one topic of 24 to 64 letters, digits, - or _ (a short topic is guessable)',
              },
            };
          }
          return { body: { sent: true } };
        }
        if (url.pathname === '/api/notification-destination' && request.method === 'PUT') {
          asked.push(['set', body.destination]);
          settings.pushDestination = body.destination !== null;
          return { body: { destinationSet: settings.pushDestination, actionId: randomUUID() } };
        }
        if (url.pathname === '/api/actions/set_notification_preference') {
          asked.push(['choose', body.payload]);
          settings.digest = body.payload.digest;
          settings.push = body.payload.push;
          return { status: 201, body: outcome() };
        }
        return undefined;
      },
    });
  },
  { timeout: 900_000 },
);

after(async () => {
  await h?.close();
});

/** The page's address and its visible text: neither may carry the topic once it is submitted. */
async function leaks(page) {
  const text = await page.locator('body').innerText();
  return [page.url(), text].filter((where) => where.includes(TOPIC));
}

test(
  'Notifications: a phone is connected only after its test arrives, and email says it is not connected yet',
  { timeout: 900_000 },
  async () => {
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1280, height: 900 },
    ]) {
      const at = `${viewport.width} px`;
      Object.assign(settings, { digest: 'daily', push: 'urgent', pushDestination: false });
      asked.length = 0;
      const page = await h.page(viewport);
      try {
        await page.goto(`${h.webOrigin}/settings/notifications`);
        await page.getByRole('heading', { name: 'Notifications', level: 1 }).waitFor();
        assert.equal(await page.locator('[data-phone]').getAttribute('data-phone'), 'none');
        assert.match(
          await page.locator('[data-email]').innerText(),
          /Email is not connected on this server yet/,
        );
        assert.deepEqual(await houseRuleProblems(page), [], `/settings/notifications at ${at}`);

        // A short topic is refused in words, and nothing is saved.
        await page.getByLabel('Your ntfy address').fill('https://ntfy.sh/kf-tiny');
        await page.getByRole('button', { name: 'Send a test and connect' }).click();
        await page.waitForURL(/refused=/);
        assert.match(
          await page.locator('p.kf-outcome[role="alert"]').innerText(),
          /24 to 64 letters/,
        );
        assert.deepEqual(asked, [['test', 'https://ntfy.sh/kf-tiny']]);
        // The refusal is said in the address (it mentions a "short name"); the topic is not.
        assert.ok(
          !decodeURIComponent(page.url()).includes('kf-tiny'),
          'the refused address is not in the page address',
        );
        assert.deepEqual(await houseRuleProblems(page), [], `refused address at ${at}`);

        // A good one: the test first, then the address, and the address shown nowhere after.
        await page.getByLabel('Your ntfy address').fill(ADDRESS);
        await page.getByRole('button', { name: 'Send a test and connect' }).click();
        await page.waitForURL(/done=/);
        assert.deepEqual(asked.slice(1), [
          ['test', ADDRESS],
          ['set', ADDRESS],
        ]);
        assert.match(
          await page.locator('p.kf-outcome[role="status"]').innerText(),
          /test notification/,
        );
        assert.equal(await page.locator('[data-phone]').getAttribute('data-phone'), 'connected');
        assert.deepEqual(await leaks(page), [], 'the address is never shown back');
        assert.deepEqual(await houseRuleProblems(page), [], `phone connected at ${at}`);

        // The choices: the daily email off, the push kept; the page shows what was saved.
        await page.getByLabel('Do not email me').check();
        await page.getByRole('button', { name: 'Save my choices' }).click();
        await page.waitForURL(/done=Saved/);
        assert.deepEqual(asked.at(-1), ['choose', { digest: 'off', push: 'urgent' }]);
        assert.equal(await page.getByLabel('Do not email me').isChecked(), true);
        assert.equal(await page.getByLabel('Send them right away').isChecked(), true);

        // Disconnecting clears the address.
        await page.getByRole('button', { name: 'Disconnect my phone' }).click();
        await page.waitForURL(/disconnected/);
        assert.deepEqual(asked.at(-1), ['set', null]);
        assert.equal(await page.locator('[data-phone]').getAttribute('data-phone'), 'none');
        assert.deepEqual(await houseRuleProblems(page), [], `phone disconnected at ${at}`);
      } catch (error) {
        error.message = `${error.message}\n--- next logs ---\n${h.logs().slice(-3000)}`;
        throw error;
      } finally {
        await page.context().close();
      }
    }

    // A server without the notifier's key offers no phone, and email connected says when.
    Object.assign(settings, { pushAvailable: false, pushServers: [], email: 'connected' });
    const page = await h.page({ width: 390, height: 844 });
    try {
      await page.goto(`${h.webOrigin}/settings/notifications`);
      assert.equal(await page.locator('[data-phone]').getAttribute('data-phone'), 'unavailable');
      assert.equal(await page.getByLabel('Your ntfy address').count(), 0);
      assert.match(await page.locator('[data-email]').innerText(), /Each morning at 7:00/);
      assert.deepEqual(await houseRuleProblems(page), [], 'no phone, email connected');
    } finally {
      await page.context().close();
    }
  },
);
