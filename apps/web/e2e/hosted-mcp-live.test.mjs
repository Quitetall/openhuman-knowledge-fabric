/**
 * An assistant connected from the app, walked end to end against a real stack (KF-ADR-0047): a
 * Véracier persona signs in through Keycloak's own form, makes a connection on "Connect an
 * assistant", and the official MCP client (`@modelcontextprotocol/client`, Streamable HTTP) uses
 * the token the page showed once. Its search and read_record answers are the person's own: the
 * same exact-match total and the same withheld count the search page states for them, whatever
 * context headers the client adds. Then the person revokes the connection in the app, and the
 * next call is refused 401 with `connection_revoked`.
 *
 * Opt-in only (`KF_HOSTED_MCP_LIVE=1`). It needs a fixture stack started with KF_STACK_MCP=1
 * (fixtures/veracier/stack/stack.sh: the hosted MCP server, the realm's knowledge-fabric-mcp
 * client and its declaration) and loaded, and the persona passwords on this machine:
 *
 *   KF_STACK_MCP=1 fixtures/veracier/stack/stack.sh up && KF_STACK_MCP=1 fixtures/veracier/stack/stack.sh load --sample
 *   KF_HOSTED_MCP_LIVE=1 node --test apps/web/e2e/hosted-mcp-live.test.mjs
 *
 * KF_VERACIER_WEB names the web application (default http://localhost:3100); KF_HOSTED_MCP_URL,
 * when set, is the MCP address the page must give. The password is read from the personas file
 * and typed into Keycloak's form, and the connection token is read from the page; neither is
 * logged or put in an assertion message.
 */

/* global fetch */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const LIVE = process.env.KF_HOSTED_MCP_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/, '');
const EXPECTED_URL = process.env.KF_HOSTED_MCP_URL;
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
const PERSONA = process.env.KF_HOSTED_MCP_PERSONA ?? 'youssef.amrani';
const QUERY = process.env.KF_VERACIER_QUERY ?? 'qualite';
const STEP_TIMEOUT = 30_000;

function password(username) {
  for (const line of readFileSync(PERSONAS, 'utf8').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [name, secret] = line.split('\t');
    if (name === username && secret !== undefined && secret !== '') return secret;
  }
  throw new Error(`no password for ${username} in the personas file`);
}

/** Sign in in a fresh context and take the context the picker offers, as veracier-live does. */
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
    await picker.waitFor();
    const radios = picker.locator('input[type="radio"][name="actingRoleId"]');
    const checked = picker.locator('input[type="radio"][name="actingRoleId"]:checked');
    if ((await checked.count()) === 0) await radios.first().check();
    await picker.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForURL(`${WEB}/search**`);
  }
  return { context, page };
}

/** What the search page states for this person: the exact-match total and the withheld count. */
async function pageCounts(page) {
  await page.goto(`${WEB}/search?q=${encodeURIComponent(QUERY)}`);
  const lexical = page.locator('section[data-list="lexical"]');
  await lexical.waitFor({ state: 'attached' });
  const total = Number(await lexical.getAttribute('data-total'));
  const note = page.locator('[data-withheld-count]');
  const withheld =
    (await note.count()) === 0 ? 0 : Number(await note.first().getAttribute('data-withheld-count'));
  return { total, withheld };
}

/**
 * Wait for `wanted` after a round trip through the sign-in service, and when it does not come, say
 * where the browser stopped and what the page said: a refusal the app states, or the heading of
 * whatever page it is on. Never the address's query, which carries the sign-in state.
 */
async function arrived(page, wanted, what) {
  // The page's own refusal, inside <main>: Next.js's route announcer is an empty role="alert"
  // outside it.
  const refusal = page.locator('main [role="alert"]');
  try {
    await wanted.or(refusal).first().waitFor({ timeout: 45_000 });
  } catch (error) {
    const at = new URL(page.url());
    const heading = await page
      .locator('h1, #kc-page-title')
      .first()
      .textContent({ timeout: 1_000 })
      .catch(() => null);
    throw new Error(
      `${what}: stopped at ${at.origin}${at.pathname} (${heading?.trim() ?? 'no heading'})`,
      { cause: error },
    );
  }
  if ((await wanted.count()) === 0) {
    const said = (await refusal.allTextContents()).map((text) => text.trim()).join(' / ');
    assert.fail(`${what}: the app refused it: ${said}`);
  }
}

const CLAUDE_CODE =
  /^claude mcp add --transport http --scope user knowledge-fabric (\S+) --header "Authorization: Bearer (kfc_[A-Za-z0-9_-]+)"$/;

test(
  'an assistant connected in the app reads as its person, and stops when revoked',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_HOSTED_MCP_LIVE=1 with a stack started with KF_STACK_MCP=1',
    timeout: 240_000,
  },
  async () => {
    const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
    const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
    const launchOptions = { headless: true };
    if (process.env.KF_BROWSER_EXECUTABLE)
      launchOptions.executablePath = process.env.KF_BROWSER_EXECUTABLE;
    let client;
    const browser = await playwright.chromium.launch(launchOptions);
    try {
      const { page } = await signIn(browser, PERSONA, password(PERSONA));
      const person = await pageCounts(page);
      assert.ok(Number.isSafeInteger(person.total), 'the search page states its total');
      assert.ok(person.withheld > 0, `${PERSONA} is a person some matches are withheld from`);

      // Make a connection. The sign-in step behind it passes silently: the person is signed in.
      const name = `Live test ${randomUUID().slice(0, 8)}`;
      await page.goto(`${WEB}/assistants`);
      const form = page.locator('form[data-connect-form]');
      await form.waitFor();
      await form.locator('input[name="name"]').fill(name);
      // What rides to the identity provider: cookies are scoped by host, not port, so every
      // cookie on `/` goes to a Keycloak on the same host too, and kf-vps-1's answered 431 when the
      // grant's own cookie took the headers past its 8 KiB (2026-12-25). That cookie is scoped
      // to its callback and never makes the trip.
      const toProvider = [];
      const onRequest = (request) => {
        if (request.isNavigationRequest() && new URL(request.url()).pathname.includes('/realms/')) {
          toProvider.push(request.allHeaders().then((headers) => headers['cookie'] ?? ''));
        }
      };
      page.on('request', onRequest);
      await form.getByRole('button', { name: 'Make connection token' }).click();
      const fresh = page.locator('[data-new-connection]');
      await arrived(page, fresh, 'making a connection');
      page.off('request', onRequest);
      const sent = await Promise.all(toProvider);
      assert.ok(sent.length > 0, 'the grant went through the identity provider');
      for (const cookie of sent) {
        assert.ok(
          !cookie.includes('kf_assistant_transaction'),
          'the grant’s own cookie stays on this host’s callback',
        );
      }
      // The page clears the cookie that carried the token, and the token stays on screen for the
      // person to copy: clearing it with a server action re-rendered the page without it.
      await page.locator('[data-new-connection][data-forgotten]').waitFor();
      // What the person copies: the text the page shows.
      const shown = async (selector) =>
        ((await fresh.locator(selector).textContent()) ?? '').trim();
      const token = await shown('[data-connection-token]');
      const command = await shown('[data-claude-code-command]');
      const desktop = JSON.parse((await shown('[data-claude-desktop-config]')) || '{}');
      assert.ok(token?.startsWith('kfc_'), 'the page shows a connection token');
      const parsed = CLAUDE_CODE.exec(command ?? '');
      assert.ok(parsed !== null, 'the Claude Code command has the documented shape');
      const [, url, commandToken] = parsed;
      assert.ok(commandToken === token, 'the command carries the token shown');
      if (EXPECTED_URL !== undefined) assert.equal(url, EXPECTED_URL);
      const bridge = desktop.mcpServers?.['knowledge-fabric'];
      assert.ok(bridge?.args?.includes(url), 'the Claude Desktop setup names the same address');
      assert.ok(bridge?.env?.KF_AUTH_HEADER === `Bearer ${token}`, 'and carries the token in env');

      // Shown once: the cookie cleared, a reload lists the connection and no longer holds the token.
      await page.reload();
      const row = page.locator('tr[data-connection]', { hasText: name });
      await row.waitFor();
      assert.equal(await row.getAttribute('data-connection-status'), 'live');
      assert.equal(await page.locator('[data-new-connection]').count(), 0);
      assert.ok(!(await page.content()).includes(token), 'the token is not on the page again');

      // The official client over Streamable HTTP. The context headers are an attempt to widen
      // the person's reach; the server acts in the connection's own context whatever they say.
      client = new Client({ name: 'kf-hosted-mcp-live', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: {
            headers: {
              authorization: `Bearer ${token}`,
              'x-kf-organization': randomUUID(),
              'x-kf-classification': 'restricted',
              'x-kf-acting-role': randomUUID(),
            },
          },
        }),
      );
      const tools = (await client.listTools()).tools.map((tool) => tool.name);
      assert.ok(
        tools.includes('search') && tools.includes('read_record'),
        'search and read_record are offered',
      );

      const search = await client.callTool({
        name: 'search',
        arguments: { query: QUERY, limit: 20 },
      });
      assert.notEqual(search.isError, true, 'search answers');
      const found = search.structuredContent;
      assert.equal(found.lexical.total, person.total, 'the assistant finds what its person finds');
      assert.equal(found.withheldCount, person.withheld, 'and is withheld what its person is');

      const first = found.lexical.hits[0];
      assert.ok(first !== undefined, 'the query has a hit to read');
      const record = await client.callTool({
        name: 'read_record',
        arguments: { id: first.objectId },
      });
      assert.notEqual(record.isError, true, 'a record its person may read opens');
      assert.ok(JSON.stringify(record.structuredContent).includes(first.objectId));
      const missing = await client.callTool({
        name: 'read_record',
        arguments: { id: randomUUID() },
      });
      assert.equal(missing.isError, true, 'a record nobody gave it is not found');

      // The page says when it was last used: the server recorded the calls just made.
      await page.reload();
      const lastUsed = await page
        .locator('tr[data-connection]', { hasText: name })
        .locator('td[data-last-used]')
        .getAttribute('data-last-used');
      assert.ok(lastUsed, 'the connection shows when it was last used');

      // Revoke in the app; the very next call is refused.
      await page
        .locator('tr[data-connection]', { hasText: name })
        .locator('button[data-revoke]')
        .click();
      await page
        .locator('tr[data-connection][data-connection-status="revoked"]', { hasText: name })
        .waitFor();
      const after = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(after.status, 401);
      assert.match(
        after.headers.get('www-authenticate') ?? '',
        /^Bearer realm="knowledge-fabric", error="invalid_token"/,
      );
      assert.equal((await after.json()).error, 'connection_revoked');
      await assert.rejects(client.callTool({ name: 'search', arguments: { query: QUERY } }));
    } finally {
      // Closed whatever failed: an open client keeps the test process alive until its timeout.
      await client?.close().catch(() => undefined);
      await browser.close();
    }
  },
);
