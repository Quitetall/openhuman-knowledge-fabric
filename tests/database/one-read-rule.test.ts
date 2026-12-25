import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { findRecords, readHistory, readRecord, type AgentScope } from '@kf/agent-tools';
import { explainAccess, readCoverage, reaches } from '@kf/authorization';
import { withTransaction } from '@kf/database';
import { enumeratePermittedSet } from '@kf/documents';
import { createFabricDispatcher } from '@kf/orchestrator';
import { loadProjectionDefinitions } from '@kf/projections';
import { indexObject } from '@kf/search';
import { registerReadRoutes } from '../../apps/api/src/routes/actions/read-routes.js';
import type { Caller } from '../../apps/api/src/routes/actions/contracts.js';
import { registerExperienceRoutes } from '../../apps/api/src/routes/experience.js';
import { registerSearchRoutes } from '../../apps/api/src/routes/search.js';
import { registerWorkItemRoutes } from '../../apps/api/src/routes/work-items.js';
import {
  bindContext,
  bindReader,
  createObject,
  seedFixtures,
  startHarness,
  type Fixtures,
  type Harness,
} from './harness.js';

/**
 * One read rule, on every read surface (SAS §18–§19; KF-SAS-RQ-039, RQ-042).
 *
 * A record is readable when row security shows it, a live grant covers it, and it is not
 * subtracted: no unreleased entitlement exclusion of the reader names it, and no unreleased
 * retention hold is on it. The explainer (`explainAccess`) and the permitted set
 * (`enumeratePermittedSet`) applied all of that; the read gate every other surface asks
 * (`readCoverage`/`reaches`/`readGranted`) and the dashboard's in-query filter applied the first
 * two only. So the reader here — the fixture performer, whose role assignment is an
 * organization-wide grant with no ceiling — kept reading what they were excluded from, and what
 * was held, by title, id and count.
 *
 * Every surface below is read before and after one exclusion of the reader and one hold, each on
 * a decision and on a work item, and must, after: not name a subtracted record (no title, no id),
 * not count it, and say "withheld" only as a count where it already counts what it withholds.
 *
 *   1. The three answers agree: the read gate, the permitted set and the explainer.
 *   2. The dashboard: Recent and Work in flight, their titles and their totals.
 *   3. A record's history and available actions (`readGranted`).
 *   4. Search by words: hits, totals, and the withheld count.
 *   5. Work lists: the list's counts, its items, an item by reference and the report.
 *   6. The in-app agent's tools: find, read, history.
 *
 * Needs you and the notification digest are held in agent-at-home.test.ts, the retrieval mask in
 * band-bitmaps.test.ts, and the identifier receipt in identifier-allocation.test.ts.
 */

const ROOT = join(import.meta.dirname, '..', '..');
const ARTIFACT = join(ROOT, 'generated', 'projections', 'knowledge-fabric.projections.json');
const WORD = 'Quillwort';
const SUBTRACTION_REASON = 'one read rule suite';

let h: Harness;
let f: Fixtures;

/** The reader: an organization-wide grant through their role, cleared to restricted. */
const reader = (): Caller =>
  ({
    actorId: f.performerId,
    actingRoleId: f.performerRoleId,
    organizationId: f.organizationId,
    maxClassification: 'restricted',
    authentication: { authenticatedAt: undefined, assuranceLevel: undefined, methods: [] },
  }) as Caller;

const scope = (): AgentScope => ({
  organizationId: f.organizationId,
  maxClassification: 'restricted',
  actorId: f.performerId,
  actingRoleId: f.performerRoleId,
});

const ids = {
  excludedDecision: '',
  heldDecision: '',
  controlDecision: '',
  list: '',
  excludedItem: '',
  heldItem: '',
  controlItem: '',
};
const TITLES = {
  excludedDecision: `${WORD} decision the reader is excluded from`,
  heldDecision: `${WORD} decision under a retention hold`,
  controlDecision: `${WORD} decision anyone granted reads`,
  excludedItem: `${WORD} item the reader is excluded from`,
  heldItem: `${WORD} item under a retention hold`,
  controlItem: `${WORD} item anyone granted reads`,
};
const subtractedIds = () => [
  ids.excludedDecision,
  ids.heldDecision,
  ids.excludedItem,
  ids.heldItem,
];
const subtractedTitles = () => [
  TITLES.excludedDecision,
  TITLES.heldDecision,
  TITLES.excludedItem,
  TITLES.heldItem,
];

/** Neither a subtracted record's id nor its title appears anywhere in `raw`. */
function namesNothingSubtracted(raw: string): void {
  for (const unseen of [...subtractedIds(), ...subtractedTitles()]) {
    expect(raw, `the answer names ${unseen}`).not.toContain(unseen);
  }
  // Nor why: the exclusion's and the hold's reason are said nowhere.
  expect(raw).not.toContain(SUBTRACTION_REASON);
}

async function server(register: (app: FastifyInstance) => void | Promise<void>) {
  const app = Fastify({ logger: false });
  await register(app);
  await app.ready();
  return app;
}

async function get(app: FastifyInstance, url: string) {
  const response = await app.inject({ method: 'GET', url });
  return { status: response.statusCode, raw: response.body, body: response.json() as unknown };
}

const identify = async () => reader();

interface ListPanel {
  id: string;
  total: number;
  records: { id: string; title: string }[];
}
interface Dashboard {
  panels: ListPanel[];
}
interface SearchBody {
  lexical: { total: number; hits: { objectId: string }[] };
  ranked: { hits: { objectId: string }[] };
  withheldCount: number;
}
interface WorkLists {
  lists: { key: string; open: number; closed: number }[];
}

let dashboardApp: FastifyInstance;
let readApp: FastifyInstance;
let searchApp: FastifyInstance;
let workApp: FastifyInstance;

const before: {
  dashboard?: Dashboard;
  search?: SearchBody;
  lists?: WorkLists;
} = {};

const panel = (dashboard: Dashboard, id: string): ListPanel =>
  dashboard.panels.find((p) => p.id === id)!;

beforeAll(async () => {
  h = await startHarness();
  f = await seedFixtures(h.adminPool);
  const execute = createFabricDispatcher(h.pool);

  const decision = (title: string) =>
    createObject(h.adminPool, f, {
      type: 'decision_record',
      domain: 'engineering',
      // `proposed` has a declared way onward: the decision is work in flight.
      state: 'proposed',
      title,
      createdBy: f.reviewerId,
    });
  ids.excludedDecision = await decision(TITLES.excludedDecision);
  ids.heldDecision = await decision(TITLES.heldDecision);
  ids.controlDecision = await decision(TITLES.controlDecision);

  // A work list, made and filled by the reviewer; the reader reads it through their grant.
  const act = (actionType: string, targetIds: readonly string[], payload: object) =>
    execute({
      actionType,
      actorId: f.reviewerId,
      actingRoleId: f.reviewerRoleId,
      organizationId: f.organizationId,
      maxClassification: 'restricted',
      targetIds,
      payload: payload as never,
      idempotencyKey: `one-read-rule-${randomUUID()}`,
    });
  ids.list = (
    await act('create_work_list', [], { key: 'QWT', title: 'QWT findings' })
  ).objectIds[0]!;
  const open = async (title: string) =>
    (await act('open_work_item', [ids.list], { title })).objectIds.find((id) => id !== ids.list)!;
  ids.excludedItem = await open(TITLES.excludedItem); // QWT-1
  ids.heldItem = await open(TITLES.heldItem); // QWT-2
  ids.controlItem = await open(TITLES.controlItem); // QWT-3

  await withTransaction(h.adminPool, async (tx) => {
    await bindContext(tx, f, f.reviewerId);
    for (const id of [
      ids.excludedDecision,
      ids.heldDecision,
      ids.controlDecision,
      ids.excludedItem,
      ids.heldItem,
      ids.controlItem,
    ]) {
      await indexObject(tx, id);
    }
  });

  const projections = loadProjectionDefinitions(ARTIFACT);
  dashboardApp = await server((app) =>
    registerExperienceRoutes(app, { pool: h.pool, projections, identify }),
  );
  readApp = await server((app) => registerReadRoutes(app, { pool: h.pool, identify }));
  searchApp = await server((app) => registerSearchRoutes(app, { pool: h.pool, identify }));
  workApp = await server((app) =>
    registerWorkItemRoutes(app, {
      pool: h.pool,
      identify,
      executeInTransaction: (() => {
        throw new Error('this suite only reads');
      }) as never,
    }),
  );

  // Every surface, before anything is subtracted: the reader reads all six records.
  before.dashboard = (await get(dashboardApp, '/dashboard')).body as Dashboard;
  before.search = (await get(searchApp, `/search?q=${WORD}&limit=50`)).body as SearchBody;
  before.lists = (await get(workApp, '/work-lists')).body as WorkLists;

  // Then the reviewer excludes the reader from one decision and one item, and holds the others.
  await withTransaction(h.adminPool, async (tx) => {
    await bindContext(tx, f, f.reviewerId);
    for (const id of [ids.excludedDecision, ids.excludedItem]) {
      await tx.query(
        `insert into content.person_entitlement_exclusion
           (subject_id, organization_id, object_id, reason_class, reason, authorizer,
            created_by_action)
         values ($1, $2, $3, 'exclusion', $4, $5, $6)`,
        [
          f.performerId,
          f.organizationId,
          id,
          SUBTRACTION_REASON,
          f.reviewerId,
          f.clearanceActionId,
        ],
      );
    }
    for (const id of [ids.heldDecision, ids.heldItem]) {
      await tx.query(
        `insert into core.retention_hold (object_id, reason, placed_by) values ($1, $2, $3)`,
        [id, SUBTRACTION_REASON, f.reviewerId],
      );
    }
  });
}, 240_000);

afterAll(async () => {
  for (const app of [dashboardApp, readApp, searchApp, workApp]) await app?.close();
  await h?.stop();
});

describe('the read gate, the permitted set and the explainer give one answer', () => {
  it('for every record in the organization, before and after the subtractions', async () => {
    const answers = await withTransaction(h.pool, async (tx) => {
      await bindReader(tx, f, f.performerId);
      const objects = await tx.query<{ id: string; classification: string }>(
        'select id, classification from core.object where organization_id = $1 order by id',
        [f.organizationId],
      );
      const coverage = await readCoverage(tx, {
        actorId: f.performerId,
        organizationId: f.organizationId,
      });
      const permitted = new Set(
        (await enumeratePermittedSet(tx, f.performerId, f.organizationId)).map((m) => m.objectId),
      );
      const rows: { id: string; gate: boolean; permitted: boolean; explained: boolean }[] = [];
      for (const object of objects) {
        const explained = await explainAccess(tx, {
          personId: f.performerId,
          organizationId: f.organizationId,
          objectId: object.id,
        });
        rows.push({
          id: object.id,
          gate: reaches(coverage, object),
          permitted: permitted.has(object.id),
          explained: explained.decision === 'visible',
        });
      }
      return rows;
    });
    expect(answers.length).toBeGreaterThan(6);
    for (const answer of answers) {
      expect(answer.gate, `read gate vs permitted set for ${answer.id}`).toBe(answer.permitted);
      expect(answer.explained, `explainer vs permitted set for ${answer.id}`).toBe(
        answer.permitted,
      );
    }
    const denied = answers.filter((a) => !a.permitted).map((a) => a.id);
    expect(denied).toEqual(expect.arrayContaining(subtractedIds()));
    for (const id of [ids.controlDecision, ids.controlItem, ids.list]) {
      expect(denied).not.toContain(id);
    }
  });
});

describe('the dashboard lists and counts only what the reader may read', () => {
  it.each(['recent_record', 'work_in_flight'])('%s', async (id) => {
    const earlier = panel(before.dashboard!, id);
    // Before: the reader read all four, by title.
    expect(earlier.records.map((r) => r.id)).toEqual(expect.arrayContaining(subtractedIds()));
    const now = await get(dashboardApp, '/dashboard');
    expect(now.status).toBe(200);
    const later = panel(now.body as Dashboard, id);
    expect(later.records.map((r) => r.id)).toEqual(
      expect.arrayContaining([ids.controlDecision, ids.controlItem]),
    );
    expect(later.total, 'the total counts only what the reader may read').toBe(earlier.total - 4);
    namesNothingSubtracted(now.raw);
  });
});

describe('a record read by id answers not found once it is subtracted', () => {
  it.each(['history', 'available-actions'])('GET /objects/:id/%s', async (facet) => {
    for (const id of subtractedIds()) {
      const answer = await get(readApp, `/objects/${id}/${facet}`);
      expect(answer.status, `${facet} of ${id}`).toBe(404);
      namesNothingSubtracted(answer.raw);
    }
    expect((await get(readApp, `/objects/${ids.controlDecision}/${facet}`)).status).toBe(200);
  });
});

describe('search by words finds only what the reader may read, and counts the rest as withheld', () => {
  it('GET /search', async () => {
    const earlier = before.search!;
    expect(earlier.lexical.hits.map((h) => h.objectId)).toEqual(
      expect.arrayContaining(subtractedIds()),
    );
    const now = await get(searchApp, `/search?q=${WORD}&limit=50`);
    expect(now.status).toBe(200);
    const body = now.body as SearchBody;
    expect(body.lexical.hits.map((h) => h.objectId).sort()).toEqual(
      [ids.controlDecision, ids.controlItem].sort(),
    );
    expect(body.lexical.total).toBe(earlier.lexical.total - 4);
    // "Withheld" is said as one count (ADR 0037), never by name.
    expect(body.withheldCount).toBe(earlier.withheldCount + 4);
    namesNothingSubtracted(now.raw);
  });
});

describe('a work list neither shows nor counts an item the reader may not read', () => {
  it('GET /work-lists', async () => {
    const earlier = before.lists!.lists.find((l) => l.key === 'QWT')!;
    expect(earlier.open).toBe(3);
    const now = await get(workApp, '/work-lists');
    const list = (now.body as WorkLists).lists.find((l) => l.key === 'QWT')!;
    expect(list.open, 'the open count counts only what the reader may read').toBe(1);
  });

  it('GET /work-lists/:key/items and the report', async () => {
    const items = await get(workApp, '/work-lists/QWT/items?state=all');
    expect(items.status).toBe(200);
    expect((items.body as { items: { ref: string }[] }).items.map((i) => i.ref)).toEqual(['QWT-3']);
    namesNothingSubtracted(items.raw);
    const report = await get(workApp, '/work-lists/QWT/report?format=json');
    expect(report.status).toBe(200);
    expect(report.raw).toContain(TITLES.controlItem);
    namesNothingSubtracted(report.raw);
  });

  it('GET /work-items/:ref', async () => {
    for (const ref of ['QWT-1', 'QWT-2', ids.excludedItem, ids.heldItem]) {
      const answer = await get(workApp, `/work-items/${ref}`);
      expect(answer.status, ref).toBe(404);
      namesNothingSubtracted(answer.raw);
    }
    expect((await get(workApp, '/work-items/QWT-3')).status).toBe(200);
  });
});

describe('the in-app agent reads by the same rule', () => {
  it('find_records, read_record and read_history', async () => {
    const hits = await findRecords(h.pool, scope(), { text: WORD, limit: 50 });
    expect(hits.map((hit) => hit.objectId).sort()).toEqual(
      [ids.controlDecision, ids.controlItem].sort(),
    );
    namesNothingSubtracted(JSON.stringify(hits));
    for (const id of subtractedIds()) {
      expect(await readRecord(h.pool, scope(), id), `read_record ${id}`).toBeUndefined();
      expect(await readHistory(h.pool, scope(), id), `read_history ${id}`).toEqual([]);
    }
    expect(await readRecord(h.pool, scope(), ids.controlDecision)).toMatchObject({
      title: TITLES.controlDecision,
    });
  });
});
