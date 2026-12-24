// The pages that failed the owner's done-when rule, in a real browser against a production build
// (harness.mjs): Service status, Search, Model training runs and a project. Each is held to the
// house rule (house-rule.mjs) at 390 px and at desktop width, and each is checked for what it now
// says or offers in its place.
//
//   /status      four answers in plain words (working, last backup, activity log, search); the
//                check list folded, and what each check found only on request
//   /search      kinds and states picked from lists, never typed as codes
//   /ml/runs     the runs, each a link to its page; nothing to type unless there are none
//   /projects/…  who did each change by name, what they did in words; ids and digests on request
//
// Run with the other browser tests: `pnpm --filter @kf/web test:browser`.

import assert from 'node:assert/strict';
import test from 'node:test';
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

test(
  'Service status, Search, Model training runs and a project keep the house rule',
  { timeout: 900_000 },
  async () => {
    let runs = RUNS;
    const searches = [];
    const h = await startWeb({
      api: async (_request, url) => {
        if (url.pathname === '/api/readiness') return { status: 200, body: readiness() };
        if (url.pathname === '/api/documents') return { body: { documents: [] } };
        if (url.pathname === '/api/ml/runs') {
          return { body: { format: 'kf-ml-run-list-v1', runs, more: false } };
        }
        if (url.pathname === `/api/projects/${PROJECT_ID}`) return { body: project };
        if (url.pathname === `/api/objects/${PROJECT_ID}/history`) {
          return {
            body: {
              objectId: PROJECT_ID,
              events: [
                event(1, 'create_project', ACTOR_ID, 'Hélène Daubrac', null),
                event(2, 'start_project', HIDDEN_ACTOR_ID, null, 'Kick-off held on site.'),
              ],
            },
          };
        }
        if (url.pathname === `/api/objects/${PROJECT_ID}/available-actions`) {
          return {
            body: {
              objectId: PROJECT_ID,
              objectType: 'project',
              state: 'in_progress',
              actions: [],
            },
          };
        }
        if (url.pathname === '/api/search') {
          searches.push(Object.fromEntries(url.searchParams));
          return {
            body: {
              ranked: { ranking: 'kf.fused.rrf.v2(k=60)', hits: [] },
              lexical: {
                ranking: 'kf.lexical',
                exhaustive: true,
                total: 0,
                complete: true,
                hits: [],
              },
              withheld: [],
              withheldCount: 0,
              hits: [],
            },
          };
        }
        return undefined;
      },
    });
    try {
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 1280, height: 900 },
      ]) {
        const at = `${viewport.width} px`;
        const page = await h.page(viewport);

        // Service status: four answers, in words, and the check list on request.
        await page.goto(`${h.webOrigin}/status`);
        const facts = await page
          .locator('[data-host-facts] [data-fact]')
          .evaluateAll((nodes) =>
            nodes.map((n) => [n.dataset.fact, n.dataset.verdict, n.innerText]),
          );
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

        // Search: the kind and the state are picked, and the state follows the kind.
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
        assert.equal(searches.at(-1)?.q, 'torque');
        assert.deepEqual(await houseRuleProblems(page), [], `/search with results at ${at}`);

        // Model training runs: a list of links, not a form to fill from memory.
        runs = RUNS;
        await page.goto(`${h.webOrigin}/ml/runs`);
        const link = page.getByRole('link', { name: 'training-run:encoder-2026-08' });
        assert.equal(
          await link.getAttribute('href'),
          '/ml/runs/training-run%3Aencoder-2026-08/revisions/r02',
        );
        assert.equal(await page.getByLabel('Run authority').isVisible(), false);
        assert.deepEqual(await houseRuleProblems(page), [], `/ml/runs at ${at}`);
        runs = [];
        await page.goto(`${h.webOrigin}/ml/runs`);
        await page.locator('[data-ml-runs="none"]').waitFor();
        assert.equal(await page.getByLabel('Run authority').isVisible(), true);
        assert.deepEqual(await houseRuleProblems(page), [], `/ml/runs, none, at ${at}`);

        // A project: names and words in the history; the id and digests on request.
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
        assert.match(
          await page.locator('details.kf-technical').innerText(),
          new RegExp(PROJECT_ID),
        );

        await page.context().close();
      }
    } catch (error) {
      error.message = `${error.message}\n--- next logs ---\n${h.logs().slice(-3000)}`;
      throw error;
    } finally {
      await h.close();
    }
  },
);
