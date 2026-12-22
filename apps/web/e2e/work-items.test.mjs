// Work items in a real browser (KF-ADR-0044; SAS §24B, KF-SAS-RQ-262, RQ-273, RQ-276).
//
// A production build of the web application against a fixture OIDC provider and a fixture API
// that answers the work-items HTTP contract (lists, items, one item, the report, the batch post,
// and `create_work_list` through the act route). The fixture parses every post with the same
// `@kf/work-post` parser the API uses and applies a small model of the API's rules (evidence of
// at least eight characters to close, the independent close for Category A, a reason to reopen or
// withdraw), so the pages are exercised against refusals as well as successes:
//
//   (a) "Work" is in the main navigation; /work lists what the reader sees and creates a list;
//   (b) the board's quick-add posts on Enter, adds a line on Shift+Enter, shows one result per
//       line, keeps the refused lines in the box and clears the done ones;
//   (c) the filter chips are plain links that toggle one thing each;
//   (d) the item page reads as a document, and each gesture posts exactly one grammar line —
//       Close with fixed and with duplicate, Assign, Note — and keeps what was typed on refusal;
//       `canClose: false` shows the API's sentence in place of the Close form;
//   (e) Needs you shows "Assigned to you" and "Waiting for an independent close";
//   (f) without script the quick-add and the Close form still work, and Close still asks only
//       for the field its resolution needs;
//   (g) the report renders and copies as text; at phone width and compact density nothing scrolls
//       sideways; an address naming no list is a 404, and SOMA-3 typed as a list opens the item.
//
// It needs no live API: it is the same harness as experience.test.mjs. Run with the other browser
// tests: `pnpm --filter @kf/web test:browser`. Against a live stack, the API's own tests and the
// Véracier walk-throughs cover what this fixture models.

/* global document, navigator -- evaluated in the browser page, not in Node */

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { parsePost } from '@kf/work-post';

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLIENT_ID = 'knowledge-fabric-web';
const SUBJECT = 'work-items-subject';
const ROLE_ID = '01900000-0000-7000-8000-0000000000e1';
const ORGANIZATION_ID = '01900000-0000-7000-8000-0000000000e2';
const PERSON_ID = '01900000-0000-7000-8000-0000000000e4';
const ME = { id: PERSON_ID, name: 'Elena Marchetti' };
const SOPHIE = { id: '01900000-0000-7000-8000-0000000000a2', name: 'Sophie Pélissier' };
const PEOPLE = [ME, SOPHIE];

// ── The work-items model the fixture answers from ──────────────────────────────────────────────

let tick = 0;
const now = () => new Date(Date.UTC(2026, 11, 22, 13, 0, tick++)).toISOString();

function newItem(number, title, category, filedBy, assignee, location, evidence) {
  const at = now();
  return {
    number,
    title,
    body: null,
    category,
    state: 'open',
    resolution: null,
    location,
    evidence,
    closingEvidence: null,
    closingReason: null,
    duplicateOf: null,
    assignee,
    filedBy,
    closedBy: null,
    closedAt: null,
    createdAt: at,
    changedAt: at,
    history: [{ at, actor: filedBy, act: 'open_work_item', sentence: `${filedBy.name} opened it` }],
  };
}

function seed() {
  const closed = newItem(4, 'DRDY outputs tied together', 'A', SOPHIE, null, 'U35', null);
  Object.assign(closed, {
    state: 'closed',
    resolution: 'fixed',
    closingEvidence: 'Rev B U35/U36/U45 pad 47 open',
    closedBy: ME,
    closedAt: closed.createdAt,
  });
  closed.history.push({
    at: closed.createdAt,
    actor: ME,
    act: 'close_work_item',
    sentence: `${ME.name} closed it as fixed: Rev B U35/U36/U45 pad 47 open`,
  });
  return new Map([
    [
      'SOMA',
      {
        key: 'SOMA',
        title: 'Soma Rev B punch list',
        classification: 'public',
        independentClose: ['A'],
        items: [
          newItem(1, 'Wrong footprint on U12', 'A', SOPHIE, null, 'U12', 'DATASHEET: SOT-23-5'),
          newItem(2, 'Silkscreen covers test point TP4', 'B', ME, ME, 'TP4', null),
          newItem(3, 'U55 OPA376 supply reversed', 'A', ME, null, 'U55.2', 'MEASURED: pin 5'),
          closed,
        ],
      },
    ],
  ]);
}

const ref = (list, item) => `${list.key}-${item.number}`;
const RANK = { A: 0, B: 1, C: 2 };

function row(list, item) {
  return {
    ref: ref(list, item),
    number: item.number,
    title: item.title,
    category: item.category,
    state: item.state,
    resolution: item.resolution,
    location: item.location,
    assignee: item.assignee,
    filedBy: item.filedBy,
    changedAt: item.changedAt,
    lastChange: item.history.at(-1).sentence,
  };
}

function ordered(items) {
  return [...items].sort(
    (a, b) =>
      (a.state === 'open' ? 0 : 1) - (b.state === 'open' ? 0 : 1) ||
      RANK[a.category] - RANK[b.category] ||
      a.number - b.number,
  );
}

function blocked(list, item) {
  return item.state === 'open' &&
    list.independentClose.includes(item.category) &&
    item.filedBy.id === ME.id
    ? `Category ${item.category} needs someone other than ${ME.name} to close it as fixed.`
    : null;
}

function detail(list, item) {
  const reason = blocked(list, item);
  return {
    ...row(list, item),
    list: { key: list.key, title: list.title },
    body: item.body,
    evidence: item.evidence,
    closingEvidence: item.closingEvidence,
    closingReason: item.closingReason,
    duplicateOf: item.duplicateOf,
    closedBy: item.closedBy,
    closedAt: item.closedAt,
    createdAt: item.createdAt,
    history: item.history,
    canClose: item.state === 'open' && reason === null,
    closeBlockedReason: reason,
  };
}

function summary(list) {
  return {
    key: list.key,
    title: list.title,
    classification: list.classification,
    open: list.items.filter((i) => i.state === 'open').length,
    closed: list.items.filter((i) => i.state === 'closed').length,
    independentClose: list.independentClose,
    changedAt:
      list.items
        .map((i) => i.changedAt)
        .sort()
        .at(-1) ?? null,
  };
}

function report(list) {
  const open = ordered(list.items).filter((i) => i.state === 'open');
  const closed = ordered(list.items).filter((i) => i.state === 'closed');
  return [
    `# ${list.key} — ${list.title}`,
    `Status at 22 Dec 2026, 14:05 UTC · ${open.length} open · ${closed.length} closed`,
    '',
    '## Open',
    ...open.flatMap((i) => [
      `- **${ref(list, i)}** · ${i.category} · ${i.title}${i.location ? ` — at ${i.location}` : ''}`,
      ...(i.evidence ? [`  Evidence: ${i.evidence}`] : []),
    ]),
    '## Closed',
    ...closed.map((i) => `- **${ref(list, i)}** · ${i.category} · ${i.title} — ${i.resolution}`),
  ].join('\n');
}

/** The contract's `@name` rule: case, accents, spaces, dots, hyphens and underscores ignored. */
const folded = (text) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[\s._-]/g, '')
    .toLowerCase();

function person(name) {
  if (name.toLowerCase() === 'me') return ME;
  const found = PEOPLE.filter((p) => folded(p.name).startsWith(folded(name)));
  return found.length === 1 ? found[0] : undefined;
}

const longEnough = (text) => typeof text === 'string' && text.trim().length >= 8;

/** One parsed line against `list`: the API's result line, applying it when it holds. */
function apply(lists, list, parsed, counts) {
  const fail = (error) => {
    counts.failed += 1;
    return { line: parsed.line, ok: false, error };
  };
  if (parsed.kind === 'error') return fail(parsed.message);
  if (parsed.kind === 'open') {
    let assignee = null;
    if (parsed.assignee !== undefined) {
      assignee = person(parsed.assignee);
      if (assignee === undefined) return fail(`No one here is called “${parsed.assignee}”.`);
    }
    const number = Math.max(0, ...list.items.map((i) => i.number)) + 1;
    const item = newItem(
      number,
      parsed.title,
      parsed.category ?? 'B',
      ME,
      assignee,
      parsed.location ?? null,
      parsed.evidence ?? null,
    );
    list.items.push(item);
    counts.opened += 1;
    return {
      line: parsed.line,
      ok: true,
      ref: ref(list, item),
      summary: `Opened ${ref(list, item)} · ${item.category} · ${item.title}`,
    };
  }
  const target = lists.get(parsed.ref.listKey);
  const item = target?.items.find((i) => i.number === parsed.ref.number);
  const name = `${parsed.ref.listKey}-${parsed.ref.number}`;
  if (item === undefined) return fail(`There is no ${name} you can see.`);
  const said = [];
  for (const op of parsed.ops) {
    const at = now();
    const history = (act, sentence) => {
      item.history.push({ at, actor: ME, act, sentence });
      item.changedAt = at;
    };
    if (op.op === 'assign') {
      const who = person(op.person);
      if (who === undefined) return fail(`No one here is called “${op.person}”.`);
      item.assignee = who;
      history('update_work_item', `${ME.name} assigned it to ${who.name}`);
      counts.updated += 1;
      said.push(`Updated ${name} · assigned ${who.name}`);
    } else if (op.op === 'note') {
      history('update_work_item', `${ME.name} noted: ${op.text}`);
      counts.updated += 1;
      said.push(`Noted ${name}`);
    } else if (op.op === 'close' || op.op === 'fixed' || op.op === 'wontfix') {
      const resolution = op.op === 'wontfix' ? 'wont_fix' : 'fixed';
      if (item.state !== 'open') return fail(`${name} is already closed.`);
      if (!longEnough(op.evidence)) {
        return fail(`Closing ${name} as fixed needs evidence someone else can re-check.`);
      }
      if (resolution === 'fixed' && blocked(target, item) !== null) {
        return fail(blocked(target, item));
      }
      Object.assign(item, {
        state: 'closed',
        resolution,
        closingEvidence: op.evidence,
        closedBy: ME,
        closedAt: at,
      });
      history('close_work_item', `${ME.name} closed it as ${resolution}: ${op.evidence}`);
      counts.closed += 1;
      said.push(`Closed ${name} as ${resolution === 'fixed' ? 'fixed' : 'won’t fix'}`);
    } else if (op.op === 'dup') {
      const other = `${op.ref.listKey}-${op.ref.number}`;
      if (!target.items.some((i) => i.number === op.ref.number) || op.ref.listKey !== target.key) {
        return fail(`${other} is not an item of ${target.key}.`);
      }
      Object.assign(item, { state: 'closed', resolution: 'duplicate', duplicateOf: other });
      item.closedBy = ME;
      item.closedAt = at;
      history('close_work_item', `${ME.name} closed it as a duplicate of ${other}`);
      counts.closed += 1;
      said.push(`Closed ${name} as duplicate of ${other}`);
    } else if (op.op === 'withdraw') {
      if (!longEnough(op.reason)) return fail(`Withdrawing ${name} needs a reason.`);
      Object.assign(item, { state: 'closed', resolution: 'withdrawn', closingReason: op.reason });
      item.closedBy = ME;
      item.closedAt = at;
      history('close_work_item', `${ME.name} withdrew it: ${op.reason}`);
      counts.closed += 1;
      said.push(`Withdrew ${name}`);
    } else if (op.op === 'reopen') {
      if (!longEnough(op.reason)) {
        return fail(`Reopening ${name} needs a reason of at least eight characters.`);
      }
      Object.assign(item, { state: 'open', resolution: null, closedBy: null, closedAt: null });
      history('reopen_work_item', `${ME.name} reopened it: ${op.reason}`);
      counts.reopened += 1;
      said.push(`Reopened ${name}`);
    } else {
      return fail(`The fixture does not model ${op.op}.`);
    }
  }
  return { line: parsed.line, ok: true, ref: name, summary: said.join('; ') };
}

// ── The harness (as experience.test.mjs) ──────────────────────────────────────────────────────

function json(response, status, body) {
  const data = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  response.end(data);
}

function redirect(response, location) {
  response.writeHead(302, { location, 'cache-control': 'no-store' });
  response.end();
}

async function requestBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function reservePort() {
  const server = createServer();
  server.listen(0, 'localhost');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

async function waitForWeb(origin, child, logs) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Next exited with ${child.exitCode}\n${logs()}`);
    try {
      const response = await globalThis.fetch(`${origin}/status`, {
        signal: globalThis.AbortSignal.timeout(1_000),
      });
      if (response.status < 500) return;
    } catch {
      // still starting
    }
    await delay(150);
  }
  throw new Error(`Next did not become ready\n${logs()}`);
}

async function stopChild(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit'), delay(5_000, undefined, { ref: false })]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function scrollsSideways(page) {
  return page.evaluate(
    () => document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth,
  );
}

test(
  'work items: board, quick-add, item page, Needs you, report — with and without script',
  { timeout: 300_000 },
  async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = await exportJWK(publicKey);
    const codes = new Map();
    const lists = seed();
    const posts = [];
    const created = [];
    let fixtureOrigin = '';
    let webOrigin = '';
    let issuer = '';
    const fixture = createServer(async (request, response) => {
      try {
        const url = new URL(request.url ?? '/', fixtureOrigin);
        if (url.pathname === '/realms/kf/.well-known/openid-configuration') {
          return json(response, 200, {
            issuer,
            authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
            token_endpoint: `${issuer}/protocol/openid-connect/token`,
            jwks_uri: `${issuer}/protocol/openid-connect/certs`,
            end_session_endpoint: `${issuer}/protocol/openid-connect/logout`,
          });
        }
        if (url.pathname === '/realms/kf/protocol/openid-connect/auth') {
          const code = randomBytes(24).toString('base64url');
          codes.set(code, {
            challenge: url.searchParams.get('code_challenge'),
            nonce: url.searchParams.get('nonce'),
          });
          const callback = new URL('/auth/callback', webOrigin);
          callback.searchParams.set('code', code);
          callback.searchParams.set('state', url.searchParams.get('state') ?? '');
          return redirect(response, callback.toString());
        }
        if (url.pathname === '/realms/kf/protocol/openid-connect/token') {
          const form = new globalThis.URLSearchParams(await requestBody(request));
          const transaction = codes.get(form.get('code') ?? '');
          assert.ok(transaction);
          assert.equal(
            createHash('sha256')
              .update(form.get('code_verifier') ?? '')
              .digest('base64url'),
            transaction.challenge,
          );
          const idToken = await new SignJWT({ nonce: transaction.nonce, name: ME.name })
            .setProtectedHeader({ alg: 'RS256', kid: 'work-key' })
            .setIssuer(issuer)
            .setAudience(CLIENT_ID)
            .setSubject(SUBJECT)
            .setIssuedAt()
            .setExpirationTime('1h')
            .sign(privateKey);
          return json(response, 200, {
            access_token: 'work-access-token',
            token_type: 'Bearer',
            expires_in: 3600,
            id_token: idToken,
          });
        }
        if (url.pathname === '/realms/kf/protocol/openid-connect/certs') {
          return json(response, 200, {
            keys: [{ ...jwk, use: 'sig', alg: 'RS256', kid: 'work-key' }],
          });
        }
        if (!url.pathname.startsWith('/api/')) return json(response, 404, { error: 'not_found' });
        if (url.pathname === '/api/readiness') {
          const checks = [{ id: 'fixture', scope: 'service', status: 'ok', detail: 'Ready.' }];
          const institutional = [
            { id: 'fixture_cp', scope: 'institutional', status: 'ok', detail: 'Ready.' },
          ];
          return json(response, 200, {
            ready: true,
            checks,
            service: { ready: true, checks },
            institutional: { ready: true, checks: institutional },
          });
        }
        if (url.pathname === '/api/session/contexts') {
          return json(response, 200, {
            personId: PERSON_ID,
            organizations: [
              {
                organizationId: ORGANIZATION_ID,
                legalName: 'Véracier Industries S.A.',
                clearance: 'internal',
                assignments: [{ assignmentId: ROLE_ID, roleId: 'performer', validTo: null }],
                refused: null,
              },
            ],
          });
        }
        if (
          request.headers.authorization !== 'Bearer work-access-token' ||
          request.headers['x-kf-organization'] !== ORGANIZATION_ID ||
          request.headers['x-kf-acting-role'] !== ROLE_ID
        ) {
          return json(response, 401, { error: 'unidentified', message: 'context refused' });
        }
        if (url.pathname === '/api/documents') return json(response, 200, { documents: [] });
        if (url.pathname === '/api/needs-you') {
          const nothing = { items: [], total: 0 };
          return json(response, 200, {
            toVerify: nothing,
            awaitingOthers: nothing,
            proposals: nothing,
            toCredit: nothing,
          });
        }
        if (url.pathname === '/api/work-lists') {
          return json(response, 200, { lists: [...lists.values()].map(summary) });
        }
        if (url.pathname === '/api/actions/create_work_list' && request.method === 'POST') {
          const body = JSON.parse(await requestBody(request));
          created.push(body);
          const key = String(body.payload?.key ?? '');
          if (lists.has(key)) {
            return json(response, 422, {
              error: 'precondition_failed',
              message: `The key ${key} is already used by a list in this organization; choose another.`,
            });
          }
          lists.set(key, {
            key,
            title: body.payload.title,
            classification: body.payload.classification ?? 'public',
            independentClose: ['A'],
            items: [],
          });
          return json(response, 200, {
            actionId: 'action-create-list',
            replayed: false,
            objectIds: ['01900000-0000-7000-8000-0000000000f1'],
            auditDigest: 'a'.repeat(64),
          });
        }
        const listPath = /^\/api\/work-lists\/([^/]+)\/(items|report|post)$/.exec(url.pathname);
        if (listPath !== null) {
          const list = lists.get(decodeURIComponent(listPath[1]));
          if (list === undefined) {
            return json(response, 404, { error: 'not_found', message: 'No such work list.' });
          }
          if (listPath[2] === 'items') {
            const state = url.searchParams.get('state') ?? 'all';
            const category = url.searchParams.get('category');
            const assignee = url.searchParams.get('assignee');
            const items = ordered(list.items).filter(
              (i) =>
                (state === 'all' || i.state === state) &&
                (category === null || i.category === category) &&
                (assignee === null || (assignee === 'me' && i.assignee?.id === ME.id)),
            );
            return json(response, 200, {
              list: { key: list.key, title: list.title },
              cursor:
                items
                  .map((i) => i.changedAt)
                  .sort()
                  .at(-1) ?? null,
              items: items.map((i) => row(list, i)),
            });
          }
          if (listPath[2] === 'report') {
            const text = report(list);
            response.writeHead(200, {
              'content-type': 'text/markdown; charset=utf-8',
              'content-length': Buffer.byteLength(text),
            });
            return response.end(text);
          }
          const { text } = JSON.parse(await requestBody(request));
          posts.push({ key: list.key, text });
          const counts = { opened: 0, updated: 0, closed: 0, reopened: 0, failed: 0 };
          const results = parsePost(text, { defaultListKey: list.key }).map((parsed) =>
            apply(lists, list, parsed, counts),
          );
          return json(response, 200, { results, ...counts });
        }
        const itemPath = /^\/api\/work-items\/([A-Z][A-Z0-9]{1,9})-(\d+)$/.exec(url.pathname);
        if (itemPath !== null) {
          const list = lists.get(itemPath[1]);
          const item = list?.items.find((i) => i.number === Number(itemPath[2]));
          if (item === undefined) {
            return json(response, 404, { error: 'not_found', message: 'No such work item.' });
          }
          return json(response, 200, detail(list, item));
        }
        return json(response, 404, { error: 'not_found', message: url.pathname });
      } catch (error) {
        return json(response, 500, { error: 'fixture_error', message: String(error) });
      }
    });
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;
    issuer = `${fixtureOrigin}/realms/kf`;
    webOrigin = `http://localhost:${await reservePort()}`;

    const runtime = mkdtempSync(join(tmpdir(), 'kf-web-work-'));
    const declaration = join(WEB_ROOT, 'next-env.d.ts');
    const originalDeclaration = readFileSync(declaration);
    const secretPath = join(runtime, 'session-secret');
    writeFileSync(secretPath, `${Buffer.alloc(32, 7).toString('base64')}\n`, { mode: 0o600 });
    const distDir = `.next-e2e-${process.pid}`;
    const env = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      KF_NEXT_DIST_DIR: distDir,
      KF_DEPLOYMENT_PROFILE: 'dogfood',
      KF_WEB_OIDC_ISSUER: issuer,
      KF_WEB_OIDC_CLIENT_ID: CLIENT_ID,
      KF_WEB_OIDC_REDIRECT_URI: `${webOrigin}/auth/callback`,
      KF_WEB_SESSION_SECRET_FILE: secretPath,
      KF_API_URL: `${fixtureOrigin}/api`,
      KF_WEB_ORGANIZATION: ORGANIZATION_ID,
    };
    delete env.KF_WEB_SESSION_SECRET;
    let logs = '';
    const collect = (chunk) => {
      logs = `${logs}${chunk}`.slice(-64 * 1024);
    };
    let browser;
    let web;
    try {
      if (process.env.KF_E2E_REUSE_BUILD !== distDir) {
        const build = spawn(
          process.execPath,
          [`${WEB_ROOT}/node_modules/next/dist/bin/next`, 'build', '--webpack'],
          { cwd: WEB_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        build.stdout.on('data', collect);
        build.stderr.on('data', collect);
        const [code] = await once(build, 'exit');
        if (code !== 0) throw new Error(`Next build failed with ${code}\n${logs}`);
      }
      const port = new URL(webOrigin).port;
      web = spawn(
        process.execPath,
        [
          `${WEB_ROOT}/node_modules/next/dist/bin/next`,
          'start',
          '--hostname',
          'localhost',
          '--port',
          port,
        ],
        { cwd: WEB_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      web.stdout.on('data', collect);
      web.stderr.on('data', collect);
      await waitForWeb(webOrigin, web, () => logs);
      const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
      const launch = { headless: true };
      if (process.env.KF_BROWSER_EXECUTABLE) {
        launch.executablePath = process.env.KF_BROWSER_EXECUTABLE;
      }
      if (process.env.KF_BROWSER_CHANNEL) launch.channel = process.env.KF_BROWSER_CHANNEL;
      browser = await playwright.chromium.launch(launch);
      const context = await browser.newContext();
      context.setDefaultTimeout(15_000);
      const page = await context.newPage();
      const lastPost = () => posts.at(-1)?.text;

      // (a) Sign in on the way to /work; "Work" is in the main navigation for everyone.
      await page.goto(`${webOrigin}/work`);
      await page.waitForURL(`${webOrigin}/work`);
      await page.getByRole('heading', { name: 'Work', level: 1 }).waitFor();
      const nav = page.getByRole('navigation', { name: 'Primary' });
      assert.equal(
        await nav.getByRole('link', { name: 'Work', exact: true }).getAttribute('href'),
        '/work',
      );
      const somaRow = page.locator('[data-list="SOMA"]');
      assert.match(await somaRow.innerText(), /Soma Rev B punch list[\s\S]*3 open · 1 closed/);
      // A session cleared to internal is not offered a restricted list it could not make.
      assert.equal(await page.getByLabel(/Restricted/).count(), 0);

      // New list: a refusal keeps the form as typed; a created list opens on its board.
      await page.getByLabel('Key').fill('SOMA');
      await page.getByLabel('Title').fill('Again');
      await page.getByRole('button', { name: 'Create list' }).click();
      await page
        .getByRole('alert')
        .getByText(/The key SOMA is already used/)
        .waitFor();
      assert.equal(await page.getByLabel('Key').inputValue(), 'SOMA');
      assert.equal(await page.getByLabel('Title').inputValue(), 'Again');
      await page.getByLabel('Key').fill('ops');
      await page.getByLabel('Title').fill('Operations');
      await page.getByRole('button', { name: 'Create list' }).click();
      await page.waitForURL(`${webOrigin}/work/OPS?created=1`);
      await page.getByText('Work list created. File its first items below.').waitFor();
      await page.getByText('Nothing filed yet.', { exact: false }).waitFor();
      assert.deepEqual(created.at(-1).payload, { key: 'OPS', title: 'Operations' });
      assert.deepEqual(created.at(-1).targetIds, []);

      // (e) Needs you: assigned to the reader; waiting for an independent close they could give.
      await page.goto(`${webOrigin}/needs-you`);
      const assigned = page.locator('[data-work-waiting="assigned"]');
      await assigned.getByRole('heading', { name: 'Assigned to you (1)' }).waitFor();
      assert.equal(await assigned.locator('[data-ref="SOMA-2"]').count(), 1);
      const independent = page.locator('[data-work-waiting="independent"]');
      await independent
        .getByRole('heading', { name: 'Waiting for an independent close (1)' })
        .waitFor();
      assert.equal(await independent.locator('[data-ref="SOMA-1"]').count(), 1);
      assert.match(await independent.innerText(), /Filed by Sophie Pélissier/);
      assert.equal(await page.locator('[data-ref="SOMA-3"]').count(), 0, 'the reader filed SOMA-3');

      // (b) The board: rows open before closed, the serious first; closed quieter, in a word.
      await page.goto(`${webOrigin}/work/SOMA`);
      await page.getByRole('heading', { name: 'Soma Rev B punch list', level: 1 }).waitFor();
      const refs = () =>
        page.locator('[data-work-rows] > li').evaluateAll((rows) => rows.map((r) => r.dataset.ref));
      assert.deepEqual(await refs(), ['SOMA-1', 'SOMA-3', 'SOMA-2', 'SOMA-4']);
      const closedRow = page.locator('[data-ref="SOMA-4"]');
      assert.match(await closedRow.getAttribute('class'), /kf-work-row-closed/);
      assert.equal(await closedRow.locator('.kf-work-resolution').innerText(), 'Fixed');
      await page
        .getByText('Category A items need someone other than the person who filed them')
        .waitFor();
      await page.getByText('Enter posts · Shift+Enter starts a new line').waitFor();

      // Enter posts, Shift+Enter starts a line; one result per line; the refused line stays.
      const box = page.getByLabel('File or update items, one per line');
      await box.click();
      await page.keyboard.type('B Loose connector on board 2 @me at: bench 4');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('SOMA-3 close');
      await page.keyboard.press('Enter');
      const results = page.locator('[data-post-results]');
      await results.waitFor();
      assert.equal(lastPost(), 'B Loose connector on board 2 @me at: bench 4\nSOMA-3 close');
      const lines = results.locator('li');
      assert.equal(await lines.count(), 2);
      assert.equal(await lines.nth(0).getAttribute('data-ok'), 'true');
      assert.equal(
        await lines.nth(0).getByRole('link', { name: 'SOMA-5' }).getAttribute('href'),
        '/work/SOMA/5',
      );
      assert.equal(await lines.nth(1).getAttribute('data-ok'), 'false');
      assert.equal(await lines.nth(1).locator('q').innerText(), 'SOMA-3 close');
      assert.match(await lines.nth(1).innerText(), /needs evidence after it/);
      assert.equal(await box.inputValue(), 'SOMA-3 close', 'the refused line stays to be fixed');
      await page.locator('[data-ref="SOMA-5"]').waitFor();
      // Fix the line in place and post again: it clears.
      await box.fill('SOMA-3 note: Rev B unchanged; checked the changelog');
      await box.press('Enter');
      await results.locator('li[data-ok="true"]').filter({ hasText: 'Noted SOMA-3' }).waitFor();
      assert.equal(await box.inputValue(), '');
      assert.equal(lastPost(), 'SOMA-3 note: Rev B unchanged; checked the changelog');

      // (c) Filter chips: plain links, one thing toggled each.
      await page.locator('[data-chip="open"]').click();
      await page.waitForURL(`${webOrigin}/work/SOMA?state=open`);
      assert.equal(await page.locator('[data-ref="SOMA-4"]').count(), 0);
      await page.locator('[data-chip="mine"]').click();
      await page.waitForURL(`${webOrigin}/work/SOMA?state=open&mine=1`);
      assert.deepEqual(await refs(), ['SOMA-2', 'SOMA-5']);
      assert.equal(await page.locator('[data-chip="mine"]').getAttribute('aria-current'), 'true');
      await page.getByRole('link', { name: 'Show all' }).click();
      await page.waitForURL(`${webOrigin}/work/SOMA`);

      // (d) The item page: a document. For the filer of a Category A item, the API's sentence
      // stands where Fixed would be; won't fix, duplicate and withdrawn stay theirs to record.
      await page.goto(`${webOrigin}/work/SOMA/3`);
      await page.getByRole('heading', { name: 'U55 OPA376 supply reversed', level: 1 }).waitFor();
      assert.equal(
        await page.locator('[data-work-standing]').innerText(),
        'Category A · Open · at U55.2',
      );
      assert.equal(
        await page.locator('[data-close-blocked]').innerText(),
        'Category A needs someone other than Elena Marchetti to close it as fixed.',
      );
      assert.deepEqual(
        await page
          .locator('[data-work-form="close"] select[name="resolution"] option')
          .evaluateAll((options) => options.map((o) => o.value)),
        ['wont_fix', 'duplicate', 'withdrawn'],
      );
      await page
        .locator('[data-history]')
        .getByText(/noted: Rev B unchanged/)
        .waitFor();
      // Assign: what the grammar cannot carry is refused here, as typed; a full name is one
      // word joined with dots, which the API matches; "to me" is one press.
      const assign = page.locator('[data-work-form="assign"]');
      const postsBefore = posts.length;
      await assign.getByLabel('Or to').fill('sophie@example.com');
      await assign.getByRole('button', { name: 'Assign', exact: true }).click();
      await assign
        .getByRole('alert')
        .getByText(/Write their name or username/)
        .waitFor();
      assert.equal(await assign.getByLabel('Or to').inputValue(), 'sophie@example.com');
      assert.equal(posts.length, postsBefore, 'nothing was posted');
      await assign.getByLabel('Or to').fill('Sophie Pélissier');
      await assign.getByRole('button', { name: 'Assign', exact: true }).click();
      await page.waitForURL(`${webOrigin}/work/SOMA/3?done=assigned`);
      await page.getByText('Assigned to Sophie Pélissier').waitFor();
      assert.equal(lastPost(), 'SOMA-3 @Sophie.Pélissier');
      await assign.getByRole('button', { name: 'Assign to me' }).click();
      await page.waitForURL(
        (url) =>
          url.href === `${webOrigin}/work/SOMA/3?done=assigned` && posts.length > postsBefore + 1,
      );
      await page.waitForURL(`${webOrigin}/work/SOMA/3?done=assigned`);
      await page.getByText('Assigned to Elena Marchetti').waitFor();
      assert.equal(lastPost(), 'SOMA-3 @me');
      // Note.
      await page.locator('[data-work-form="note"] textarea').fill('Asked the CM for Rev C');
      await page.getByRole('button', { name: 'Add note' }).click();
      await page.waitForURL(`${webOrigin}/work/SOMA/3?done=noted`);
      await page.getByText('Note added.').waitFor();
      assert.equal(lastPost(), 'SOMA-3 note: Asked the CM for Rev C');

      // Close as fixed: the resolution decides the one field asked for.
      await page.goto(`${webOrigin}/work/SOMA/1`);
      const close = page.locator('[data-work-form="close"]');
      const evidence = close.getByLabel('Evidence someone else can check');
      const duplicate = close.getByLabel('The item it duplicates');
      // Once script runs, the field the resolution needs is marked required, and no other.
      await close.locator('input[name="evidence"][required]').waitFor();
      assert.equal(await evidence.isVisible(), true);
      assert.equal(await duplicate.isVisible(), false);
      await close.getByLabel('Closed as').selectOption('duplicate');
      await close.locator('input[name="duplicateOf"][required]').waitFor();
      assert.equal(await evidence.isVisible(), false);
      assert.equal(await duplicate.isVisible(), true);
      assert.equal(await evidence.getAttribute('required'), null);
      await close.getByLabel('Closed as').selectOption('fixed');
      await evidence.fill('Measured 5.0 V at U12 pin 3');
      await close.getByRole('button', { name: 'Close' }).click();
      await page.waitForURL(`${webOrigin}/work/SOMA/1?done=closed`);
      assert.equal(lastPost(), 'SOMA-1 fixed: Measured 5.0 V at U12 pin 3');
      await page.getByText('Closed.', { exact: true }).waitFor();
      assert.equal(
        await page.locator('[data-work-standing]').innerText(),
        'Category A · Closed · Fixed · at U12',
      );
      await page.locator('[data-work-evidence]').getByText('Measured 5.0 V at U12 pin 3').waitFor();
      // Reopen refused by the API: the sentence shows and the reason stays as typed.
      const reopen = page.locator('[data-work-form="reopen"]');
      await reopen.getByLabel('Why it needs reopening').fill('nope');
      await reopen.getByRole('button', { name: 'Reopen' }).click();
      await reopen
        .getByRole('alert')
        .getByText(/needs a reason of at least eight/)
        .waitFor();
      assert.equal(await reopen.getByLabel('Why it needs reopening').inputValue(), 'nope');
      assert.equal(lastPost(), 'SOMA-1 reopen: nope');

      // Close as a duplicate, naming the other item by its number.
      await page.goto(`${webOrigin}/work/SOMA/2`);
      await close.getByLabel('Closed as').selectOption('duplicate');
      await duplicate.fill('1');
      await close.getByRole('button', { name: 'Close' }).click();
      await page.waitForURL(`${webOrigin}/work/SOMA/2?done=closed`);
      assert.equal(lastPost(), 'SOMA-2 dup SOMA-1');
      await page.locator('[data-work-evidence]').getByRole('link', { name: 'SOMA-1' }).waitFor();

      // (f) Without script: the quick-add and the Close form are ordinary forms that still work.
      const noScript = await browser.newContext({ javaScriptEnabled: false });
      noScript.setDefaultTimeout(15_000);
      await noScript.addCookies(await context.cookies());
      const plain = await noScript.newPage();
      await plain.goto(`${webOrigin}/work/SOMA`);
      assert.equal(
        await plain.getByText('Enter posts').count(),
        0,
        'no keyboard hint without script',
      );
      await plain
        .getByLabel('File or update items, one per line')
        .fill('C Label the test points\nSOMA-99 note: nothing here');
      await plain.getByRole('button', { name: 'Post' }).click();
      await plain.locator('[data-post-results]').waitFor();
      assert.equal(lastPost(), 'C Label the test points\nSOMA-99 note: nothing here');
      assert.equal(await plain.locator('[data-post-results] li[data-ok="true"]').count(), 1);
      assert.equal(await plain.locator('[data-post-results] li[data-ok="false"]').count(), 1);
      assert.equal(
        await plain.getByLabel('File or update items, one per line').inputValue(),
        'SOMA-99 note: nothing here',
      );
      await plain.goto(`${webOrigin}/work/SOMA/5`);
      const plainClose = plain.locator('[data-work-form="close"]');
      await plainClose.getByLabel('Closed as').selectOption('withdrawn');
      assert.equal(
        await plainClose.getByLabel('Evidence someone else can check').isVisible(),
        false,
      );
      assert.equal(await plainClose.getByLabel('Why it is withdrawn').isVisible(), true);
      await plainClose.getByLabel('Why it is withdrawn').fill('Filed twice by mistake');
      await plainClose.getByRole('button', { name: 'Close' }).click();
      await plain.waitForURL(`${webOrigin}/work/SOMA/5?done=closed`);
      assert.equal(lastPost(), 'SOMA-5 withdraw: Filed twice by mistake');
      await noScript.close();

      // (g) The report: rendered as a page, and one press copies it as text.
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: webOrigin });
      await page.goto(`${webOrigin}/work/SOMA/report`);
      await page.getByRole('heading', { name: 'SOMA — Soma Rev B punch list', level: 1 }).waitFor();
      await page.locator('[data-report] strong', { hasText: 'SOMA-3' }).waitFor();
      await page.getByRole('button', { name: 'Copy as text' }).click();
      await page.getByText('Copied.').waitFor();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      assert.equal(copied, report(lists.get('SOMA')));

      // Addresses: a list typed in lower case, an item typed where a list goes, no such list.
      await page.goto(`${webOrigin}/work/soma`);
      await page.waitForURL(`${webOrigin}/work/SOMA`);
      await page.goto(`${webOrigin}/work/SOMA-3`);
      await page.waitForURL(`${webOrigin}/work/SOMA/3`);
      const missing = await page.goto(`${webOrigin}/work/NOPE`);
      assert.equal(missing.status(), 404);
      await page.getByRole('heading', { name: 'Work list not found' }).waitFor();
      const missingItem = await page.goto(`${webOrigin}/work/SOMA/404`);
      assert.equal(missingItem.status(), 404);
      await page.getByRole('heading', { name: 'Work item not found' }).waitFor();

      // Phone width, at both densities: nothing scrolls sideways, the grammar help included.
      for (const density of ['compact', 'comfortable']) {
        const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
        await phone.addCookies([
          ...(await context.cookies()),
          { name: 'kf_density', value: density, url: webOrigin },
        ]);
        const small = await phone.newPage();
        for (const path of [
          '/work',
          '/work/SOMA',
          '/work/SOMA/3',
          '/work/SOMA/1',
          '/work/SOMA/report',
          '/needs-you',
        ]) {
          await small.goto(`${webOrigin}${path}`);
          await small.locator('main').waitFor();
          if (path === '/work/SOMA') await small.getByText('How to write a line').click();
          assert.equal(
            await scrollsSideways(small),
            false,
            `${path} at 390px (${density}) scrolls sideways`,
          );
        }
        assert.equal(await small.locator('html').getAttribute('data-density'), density);
        await phone.close();
      }
    } catch (error) {
      error.message = `${error.message}\n--- next logs ---\n${logs.slice(-4000)}`;
      throw error;
    } finally {
      await browser?.close();
      if (web !== undefined) await stopChild(web);
      fixture.close();
      writeFileSync(declaration, originalDeclaration);
      rmSync(join(WEB_ROOT, distDir), { recursive: true, force: true });
      rmSync(runtime, { recursive: true, force: true });
    }
  },
);
