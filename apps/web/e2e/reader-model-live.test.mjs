/**
 * Ask answered by a model on the reader's own computer, against a real stack (KF-ADR-0046;
 * REQ-277 to REQ-279): Keycloak's login form, the API's context source over the Véracier
 * sample, and a browser that reaches a model on 127.0.0.1 itself.
 *
 * Opt-in only (`KF_READER_MODEL_LIVE=1`). It needs a stack with the Véracier sample loaded
 * (`fixtures/veracier/stack/stack.sh up` then `load --sample`, or `fixtures/multi/stack.sh`, as CI
 * runs it) whose web application is at `KF_VERACIER_WEB` (default http://localhost:3100), as the
 * other Véracier suites read it. The web application needs no model and no setting for this.
 * The test serves the reader's model itself: an OpenAI-compatible STAND-IN on 127.0.0.1 that
 * allows only the web's origin, streams its answer and keeps every request. So what the model
 * received is read from the model, and nothing is installed. Passwords are read from the personas
 * file (`KF_VERACIER_PERSONAS`) and typed into Keycloak's form only.
 *
 * With semantic ranking off (`KF_VERACIER_SEMANTIC=0`, as in CI) the context source refuses to
 * retrieve (KF-CTX-006), so a first question finds nothing and asks no model. The follow-up then
 * carries the conversation and is answered by the model. With ranking on, the first question is
 * answered and cited.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const LIVE = process.env.KF_READER_MODEL_LIVE === '1';
const WEB = (process.env.KF_VERACIER_WEB ?? 'http://localhost:3100').replace(/\/$/u, '');
const PERSONAS =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
const USERNAME = process.env.KF_READER_MODEL_LIVE_USER ?? 'helene.daubrac';
const QUESTION = process.env.KF_READER_MODEL_LIVE_QUESTION ?? 'qualite fournisseur';
const MODEL = 'stand-in:3b';
const STEP_TIMEOUT = 90_000;

function password(username) {
  for (const line of readFileSync(PERSONAS, 'utf8').split('\n')) {
    const [name, secret] = line.split('\t');
    if (name === username && secret !== undefined && secret !== '') return secret;
  }
  throw new Error(`${username} is not in the personas file`);
}

async function body(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** The reader's model: CORS for the web's origin only, streamed, citing the first source if any. */
function startModel(received) {
  const allowed = new URL(WEB).origin;
  const server = createServer(async (request, response) => {
    const cors =
      request.headers.origin === allowed
        ? { 'access-control-allow-origin': allowed, vary: 'Origin' }
        : {};
    if (request.method === 'OPTIONS') {
      response.writeHead(cors['access-control-allow-origin'] === undefined ? 403 : 204, {
        ...cors,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
      });
      return response.end();
    }
    if (request.url === '/v1/models') {
      response.writeHead(200, { ...cors, 'content-type': 'application/json' });
      return response.end(JSON.stringify({ data: [{ id: MODEL }] }));
    }
    const value = await body(request);
    received.push({ body: value, headers: request.headers });
    const sources = JSON.stringify(value.messages).includes('<source n=\\"1\\"');
    const text = sources
      ? 'Answered on your computer from the first source [1].'
      : 'Answered on your computer from the conversation so far.';
    response.writeHead(200, { ...cors, 'content-type': 'text/event-stream' });
    for (const piece of text.match(/.{1,8}/gsu)) {
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
    }
    response.write('data: [DONE]\n\n');
    return response.end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function signIn(browser) {
  const context = await browser.newContext();
  context.setDefaultTimeout(STEP_TIMEOUT);
  context.setDefaultNavigationTimeout(STEP_TIMEOUT);
  const page = await context.newPage();
  await page.goto(`${WEB}/your-model`);
  if (!page.url().startsWith(WEB)) {
    await page.locator('#username').fill(USERNAME);
    await page.locator('#password').fill(password(USERNAME));
    await page.locator('#kc-login').click();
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
    await page.waitForURL(`${WEB}/your-model**`);
  }
  return { context, page };
}

test(
  'Ask on the reader’s own model against a live stack: the browser reaches 127.0.0.1, the server checks',
  {
    skip: LIVE ? false : 'live stack walk; set KF_READER_MODEL_LIVE=1 with a stack as above',
    timeout: 600_000,
  },
  async () => {
    const received = [];
    const model = await startModel(received);
    const modelOrigin = `http://127.0.0.1:${model.address().port}`;
    const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
    const launch = { headless: true };
    if (process.env.KF_BROWSER_EXECUTABLE)
      launch.executablePath = process.env.KF_BROWSER_EXECUTABLE;
    const browser = await playwright.chromium.launch(launch);
    try {
      const { page } = await signIn(browser);
      // Saved and tested from the settings page, as a person would.
      await page.getByText('Another address').click();
      await page.getByLabel('Address').fill(modelOrigin);
      await page.getByLabel('Model name (leave empty to list them)').fill(MODEL);
      await page.getByRole('button', { name: 'Save' }).click();
      await page.locator('[data-reader-test="ok"]').waitFor();
      assert.equal(received.length, 1, 'the test reached the model from the browser');

      await page.goto(`${WEB}/agent`);
      await page.getByTestId('reader-model-in-use').waitFor();
      const answers = page.locator('article.kf-agent-answer:not([data-reader-phase])');
      const askChat = async (question) => {
        const before = await answers.count();
        await page.getByLabel(/Ask, or say/u).fill(question);
        await page.getByRole('button', { name: 'Ask', exact: true }).click();
        await answers.nth(before).waitFor();
        return answers.nth(before);
      };
      const first = await askChat(QUESTION);
      const firstBackend = await first.locator('[data-backend]').getAttribute('data-backend');
      if (received.length > 1) {
        // Retrieval is on: the model was given the records, and its answer is cited.
        assert.equal(firstBackend, 'reader_device');
        assert.ok((await first.locator('a[href^="/objects/"]').count()) >= 1);
      } else {
        // Retrieval is off: nothing was found, so no model was asked.
        assert.equal(firstBackend, 'none');
      }
      const second = await askChat('and what should I check first?');
      assert.equal(
        await second.locator('[data-backend]').getAttribute('data-backend'),
        'reader_device',
      );
      assert.match(await second.innerText(), /Answered on your computer \(stand-in:3b\)/u);
      const last = received.at(-1);
      assert.equal(last.body.model, MODEL);
      assert.equal(last.headers.origin, new URL(WEB).origin);
      assert.equal(last.headers.cookie, undefined);
      assert.ok(
        JSON.stringify(last.body.messages).includes(QUESTION),
        'the follow-up carried the conversation to the model',
      );
    } finally {
      await browser.close();
      model.close();
    }
  },
);
