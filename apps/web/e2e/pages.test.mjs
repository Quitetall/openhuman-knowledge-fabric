/* global document */
// The pages that failed the owner's done-when rule, in a real browser against a production build
// (harness.mjs): Service status, Search, Model training runs, a project and Install the app. Each
// is held to the house rule (house-rule.mjs) at 390 px and at desktop width, and each is checked
// for what it now says or offers in its place.
//
//   /status      four answers in plain words (working, last backup, activity log, search); the
//                check list folded, and what each check found only on request
//   /search      kinds and states picked from lists, never typed as codes
//   /ml/runs     the runs, each a link to its page; nothing to type unless there are none
//   /projects/…  who did each change by name, what they did in words; ids and digests on request
//   /help/install  how to install on Windows (Edge) and an iPhone (Safari), open to anyone, and
//                the Home Screen metadata Safari reads
//
// One production build serves every test here (before/after); a page's fixture answers are its
// entries in `routes`.
//
// Run with the other browser tests: `pnpm --filter @kf/web test:browser`.

import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { startWeb } from './harness.mjs';
import { houseRuleProblems } from './house-rule.mjs';

const ORG = '01900000-0000-7000-8000-0000000000d2';
const PROJECT_ID = '01900000-0000-7000-8000-0000000000a1';
const ACTOR_ID = '01900000-0000-7000-8000-0000000000a2';
const HIDDEN_ACTOR_ID = '01900000-0000-7000-8000-0000000000a3';
const DIGEST = 'c0ffee'.repeat(10) + 'beef';
const NOW = Date.now();

function readiness() {
  const service = [
    {
      id: 'database',
      scope: 'service',
      status: 'ok',
      detail: 'the database answered',
    },
    {
      id: 'search_index',
      scope: 'service',
      status: 'ok',
      detail: `every visible object in ${ORG} is indexed`,
      measured: { organizations: 1, objects: 12, indexed: 12, behind: 0 },
    },
  ];
  const institutional = [
    {
      id: 'backup_freshness',
      scope: 'institutional',
      status: 'ok',
      detail: `pgBackRest stanza kf: last full backup restored by the drill (${DIGEST})`,
      measured: { age_seconds: 37 * 60, recovery_point_basis: 'backup' },
    },
    {
      id: 'checkpoint_coverage',
      scope: 'institutional',
      status: 'ok',
      detail: `every audit event in ${ORG} is under a signed checkpoint`,
      measured: {
        uncovered: 0,
        checkpoints: 3,
        lastSignedAt: new Date(NOW - 2 * 3600_000).toISOString(),
      },
    },
  ];
  return {
    ready: true,
    checks: service,
    service: { ready: true, checks: service },
    institutional: { ready: true, checks: institutional },
  };
}

const project = {
  id: PROJECT_ID,
  enterprise_id: null,
  title: 'AV-3000 bracket qualification',
  lifecycle_state: 'in_progress',
  row_version: '3',
  project_code: 'VP-200',
  objective: 'Qualify the forged bracket for the AV-3000 programme.',
  sponsor_id: ACTOR_ID,
  started_on: '2026-10-01',
  target_completion: null,
  packages: [
    {
      id: '01900000-0000-7000-8000-0000000000a4',
      title: 'Fatigue test campaign',
      lifecycle_state: 'awaiting_acceptance',
      sequence_no: 1,
      acceptance_criterion: 'Ten million cycles at nominal load without a crack.',
    },
  ],
  progress: { totalPackages: 1, disposedPackages: 0, fraction: 0 },
};

const event = (seq, action, actor, name, reason) => ({
  seq: String(seq),
  action_type: action,
  actor_id: actor,
  actor_name: name,
  acting_role_id: '01900000-0000-7000-8000-0000000000a5',
  recorded_at: new Date(NOW - (10 - seq) * 86400_000).toISOString(),
  effective_at: new Date(NOW - (10 - seq) * 86400_000).toISOString(),
  reason,
  digest: `${String(seq).repeat(8)}${DIGEST.slice(8)}`,
});

const RUNS = [
  {
    authorityId: 'training-run:encoder-2026-08',
    revisionId: 'r02',
    recordedAt: new Date(NOW - 86400_000).toISOString(),
  },
];

const fixture = { runs: RUNS, searches: [] };

/**
 * The fixture API, by path. One production build serves every test in this file (a build is the
 * slow part), so each page's answers are registered here, beside the others.
 */
const routes = new Map([
  ['/api/readiness', () => ({ status: 200, body: readiness() })],
  ['/api/documents', () => ({ body: { documents: [] } })],
  [
    '/api/ml/runs',
    () => ({ body: { format: 'kf-ml-run-list-v1', runs: fixture.runs, more: false } }),
  ],
  [`/api/projects/${PROJECT_ID}`, () => ({ body: project })],
  [
    `/api/objects/${PROJECT_ID}/history`,
    () => ({
      body: {
        objectId: PROJECT_ID,
        events: [
          event(1, 'create_project', ACTOR_ID, 'Hélène Daubrac', null),
          event(2, 'start_project', HIDDEN_ACTOR_ID, null, 'Kick-off held on site.'),
        ],
      },
    }),
  ],
  [
    `/api/objects/${PROJECT_ID}/available-actions`,
    () => ({
      body: { objectId: PROJECT_ID, objectType: 'project', state: 'in_progress', actions: [] },
    }),
  ],
  [
    '/api/search',
    (_request, url) => {
      fixture.searches.push(Object.fromEntries(url.searchParams));
      return {
        body: {
          ranked: { ranking: 'kf.fused.rrf.v2(k=60)', hits: [] },
          lexical: { ranking: 'kf.lexical', exhaustive: true, total: 0, complete: true, hits: [] },
          withheld: [],
          withheldCount: 0,
          hits: [],
        },
      };
    },
  ],
]);

let h;

before(
  async () => {
    h = await startWeb({
      api: async (request, url, body) => routes.get(url.pathname)?.(request, url, body),
    });
  },
  { timeout: 900_000 },
);

after(async () => {
  await h?.close();
});

/** Run `check` at 390 px and at desktop width, each on a fresh signed-in page. */
async function atEveryWidth(check) {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    const page = await h.page(viewport);
    try {
      await check(page, `${viewport.width} px`);
    } catch (error) {
      error.message = `${error.message}\n--- next logs ---\n${h.logs().slice(-3000)}`;
      throw error;
    } finally {
      await page.context().close();
    }
  }
}

test('Service status answers in words, and lists its checks only on request', async () => {
  await atEveryWidth(async (page, at) => {
    await page.goto(`${h.webOrigin}/status`);
    const facts = await page
      .locator('[data-host-facts] [data-fact]')
      .evaluateAll((nodes) => nodes.map((n) => [n.dataset.fact, n.dataset.verdict, n.innerText]));
    assert.deepEqual(
      facts.map(([fact, verdict]) => [fact, verdict]),
      [
        ['working', 'good'],
        ['backup', 'good'],
        ['checkpoint', 'good'],
        ['search', 'good'],
      ],
    );
    assert.match(facts[1][2], /Finished 37 minutes ago/);
    assert.match(facts[2][2], /2 hours ago/);
    assert.match(facts[3][2], /every record can be found/);
    assert.equal(await page.locator('[data-every-check]').getAttribute('open'), null);
    assert.deepEqual(await houseRuleProblems(page), [], `/status at ${at}`);
    // Asked for, the checks are listed by name; what each found is one more request away.
    await page.locator('[data-every-check] > summary').click();
    assert.equal(await page.locator('[data-check="backup_freshness"]').count(), 1);
    assert.deepEqual(await houseRuleProblems(page), [], `/status, checks open, at ${at}`);
  });
});

test('Search picks its kind and state from lists, never typed codes', async () => {
  await atEveryWidth(async (page, at) => {
    await page.goto(`${h.webOrigin}/search`);
    const kind = page.locator('select[data-filter="kind"]');
    const state = page.locator('select[data-filter="state"]');
    assert.equal(await kind.count(), 1);
    assert.equal(await page.locator('input[name="objectType"]').count(), 0);
    assert.ok((await kind.locator('option').allTextContents()).includes('Controlled Document'));
    assert.deepEqual(await houseRuleProblems(page), [], `/search at ${at}`);
    await page.goto(`${h.webOrigin}/search?q=torque&objectType=capa`);
    assert.deepEqual(await state.locator('option').allTextContents(), [
      'Any state',
      'Cancelled',
      'Closed',
      'Effectiveness check',
      'Implementing',
      'Open',
      'Plan approved',
    ]);
    await state.selectOption({ label: 'Plan approved' });
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.waitForURL(/lifecycleState=plan_approved/);
    assert.equal(fixture.searches.at(-1)?.q, 'torque');
    assert.deepEqual(await houseRuleProblems(page), [], `/search with results at ${at}`);
  });
});

test('Model training runs lists the runs as links, not a form to fill from memory', async () => {
  await atEveryWidth(async (page, at) => {
    fixture.runs = RUNS;
    await page.goto(`${h.webOrigin}/ml/runs`);
    const link = page.getByRole('link', { name: 'training-run:encoder-2026-08' });
    assert.equal(
      await link.getAttribute('href'),
      '/ml/runs/training-run%3Aencoder-2026-08/revisions/r02',
    );
    assert.equal(await page.getByLabel('Run authority').isVisible(), false);
    assert.deepEqual(await houseRuleProblems(page), [], `/ml/runs at ${at}`);
    fixture.runs = [];
    await page.goto(`${h.webOrigin}/ml/runs`);
    await page.locator('[data-ml-runs="none"]').waitFor();
    assert.equal(await page.getByLabel('Run authority').isVisible(), true);
    assert.deepEqual(await houseRuleProblems(page), [], `/ml/runs, none, at ${at}`);
    fixture.runs = RUNS;
  });
});

test('A project names who did what, in words; its id and digests wait under Technical details', async () => {
  await atEveryWidth(async (page, at) => {
    await page.goto(`${h.webOrigin}/projects/${PROJECT_ID}`);
    const rows = await page
      .locator('table[aria-label="Project history"] tbody tr')
      .evaluateAll((trs) => trs.map((tr) => [...tr.cells].slice(1).map((c) => c.innerText)));
    assert.deepEqual(rows, [
      ['Create project', 'Hélène Daubrac'],
      ['Start project\nKick-off held on site.', 'Someone whose name you cannot see'],
    ]);
    assert.deepEqual(await houseRuleProblems(page), [], `/projects/… at ${at}`);
    await page.getByText('Technical details', { exact: true }).click();
    assert.match(await page.locator('details.kf-technical').innerText(), new RegExp(PROJECT_ID));
  });
});

test('The app installs on an iPhone and a PC, and Install the app says how to anyone', async () => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    const at = `${viewport.width} px`;
    const page = await h.signedOut(viewport);
    try {
      const response = await page.goto(`${h.webOrigin}/help/install`);
      assert.equal(response?.status(), 200, 'Install the app needs no sign-in');
      // What Safari reads when the page is added to the Home Screen (layout.tsx, appleWebApp).
      const head = await page.evaluate(() => ({
        touchIcon: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'),
        capable: [
          ...document.querySelectorAll(
            'meta[name="mobile-web-app-capable"], meta[name="apple-mobile-web-app-capable"]',
          ),
        ].map((meta) => meta.getAttribute('content')),
        title: document
          .querySelector('meta[name="apple-mobile-web-app-title"]')
          ?.getAttribute('content'),
        statusBar: document
          .querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
          ?.getAttribute('content'),
        manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
      }));
      assert.equal(head.touchIcon, '/icons/apple-touch-icon.png');
      assert.ok(head.capable.length > 0 && head.capable.every((c) => c === 'yes'), head.capable);
      assert.equal(head.title, 'Knowledge Fabric');
      assert.equal(head.statusBar, 'default');
      assert.equal(head.manifest, '/manifest.webmanifest');
      const icon = await page.request.get(`${h.webOrigin}${head.touchIcon}`);
      assert.equal(icon.status(), 200);
      assert.equal(icon.headers()['content-type'], 'image/png');

      assert.deepEqual(
        await page
          .locator('[data-install]')
          .evaluateAll((nodes) => nodes.map((n) => n.dataset.install)),
        ['windows', 'iphone'],
      );
      assert.match(await page.locator('[data-install="iphone"]').innerText(), /Add to Home Screen/);
      assert.match(await page.locator('[data-install="windows"]').innerText(), /Microsoft Edge/);
      assert.deepEqual(await houseRuleProblems(page), [], `/help/install at ${at}`);
    } finally {
      await page.context().close();
    }
  }
});
