import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { InMemoryObjectStore } from '@kf/artifacts';
import { withTransaction } from '@kf/database';
import {
  createDocumentActionAtoms,
  enumeratePermittedSet,
  MASTER_DOCUMENT_SUBJECTS,
} from '@kf/documents';
import { createFabricDispatcher } from '@kf/orchestrator';
import { loadProjectionDefinitions, type ProjectionDefinitionSet } from '@kf/projections';
import { registerExperienceRoutes } from '../../apps/api/src/routes/experience.js';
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
 * The master document as a document, against a real database (KF-ADR-0045; KF-SAS-RQ-267).
 *
 *   1. Placement: records go under the product or project their typed fields and relations lead
 *      to, several hops up; a record no parent leads from is the company's.
 *   2. Scope: a reader who cannot read a product finds that product's records under the company,
 *      and the product named nowhere; withheld is one count, computed here independently, and no
 *      unseen title appears.
 *   3. Live: a record whose grant is revoked after compiling is not shown and is counted.
 *   4. The declaration names real storage: every link's table and columns exist and hold a uuid.
 *   5. Above its member budget the outline is refused and the catalogue by kind is read instead.
 *   6. The permitted set's subtractions hold live: a record excluded from the reader, or under a
 *      retention hold, after compiling is not shown and is counted.
 *   7. Since a cursor, a record created after it reads as new, one written after it as changed,
 *      one granted after it as added, and one no longer readable only counts as left.
 *   8. The whole document exports as Markdown and as PDF, the same reading as the page; above the
 *      budget the export is refused (413), never cut short.
 */

const ROOT = join(import.meta.dirname, '..', '..');
const ARTIFACT = join(ROOT, 'generated', 'projections', 'knowledge-fabric.projections.json');

let h: Harness;
let f: Fixtures;

interface Person {
  readonly id: string;
  readonly assignment: string;
  readonly ceiling: string;
}
let wide: Person;
let narrow: Person;
const ids: Record<string, string> = {};

interface Citation {
  objectId: string;
  kind: string;
  title: string;
  state: string;
  open: boolean;
  revision: number;
  updatedAt: string;
  checked: { verified: boolean };
  text: { label: string; value: string }[];
  change: 'new' | 'changed' | 'added' | null;
}
interface Body {
  format: string;
  reader: { name: string | null; organization: string | null };
  claim: { status: string };
  scope: { covers: number; readable: number; noLongerInScope: number; withheld: number };
  open: number;
  since: { cursor: string; changed: number; added: number; left: number } | null;
  outline:
    | {
        status: 'ready';
        subjects: {
          key: string;
          kind: string;
          title: string;
          parts: { id: string; count: number; items: Citation[]; next: string | null }[];
        }[];
      }
    | { status: 'over_budget'; budget: number; members: number };
  catalogue: { objectType: string; items: Citation[] }[];
}

const dispatcher = () =>
  createFabricDispatcher(
    h.pool,
    createDocumentActionAtoms({
      store: new InMemoryObjectStore(),
      parser: {
        async parse() {
          return undefined;
        },
      },
    }),
  );

async function act(
  actionType: string,
  targetIds: readonly string[],
  payload: Readonly<Record<string, unknown>> = {},
  as: Person | undefined = undefined,
) {
  const result = await dispatcher()({
    actionType,
    actorId: as?.id ?? f.reviewerId,
    actingRoleId: as?.assignment ?? f.reviewerRoleId,
    targetIds,
    organizationId: f.organizationId,
    maxClassification: as?.ceiling ?? 'restricted',
    idempotencyKey: `${actionType}-${randomUUID()}`,
    reason: `master document suite: ${actionType}`,
    payload: payload as never,
  });
  expect(result.status, `${actionType}: ${JSON.stringify(result)}`).toBe('applied');
  return result;
}

/** One create act; the record of `objectType` it made. */
async function create(
  objectType: string,
  actionType: string,
  payload: Readonly<Record<string, unknown>>,
): Promise<string> {
  const result = await act(actionType, [], payload);
  const row = await withTransaction(h.adminPool, (tx) =>
    tx.one<{ id: string }>(
      'select id from core.object where id = any($1::uuid[]) and object_type = $2',
      [[...result.objectIds], objectType],
    ),
  );
  return row.id;
}

async function person(
  name: string,
  clearance: string,
  role: string,
  ceiling: string | null,
): Promise<Person> {
  const id = await createObject(h.adminPool, f, {
    type: 'person',
    domain: 'organization',
    state: 'active',
    title: name,
    createdBy: f.reviewerId,
  });
  const assignment = await createObject(h.adminPool, f, {
    type: 'role_assignment',
    domain: 'organization',
    state: 'active',
    title: `${role} assignment of ${name}`,
    createdBy: f.reviewerId,
  });
  await withTransaction(h.adminPool, async (tx) => {
    await bindContext(tx, f, f.reviewerId);
    await tx.query(
      'update core.object set classification = $2, row_version = row_version + 1 where id = $1',
      [id, 'public'],
    );
    await tx.query('insert into org.person (id, display_name, organization) values ($1, $2, $3)', [
      id,
      name,
      f.organizationId,
    ]);
    await tx.query(
      `insert into org.person_clearance
         (subject_id, organization_id, max_classification, granted_by, granted_by_action, reason)
       values ($1, $2, $3, $4, $5, 'master document fixture')`,
      [id, f.organizationId, clearance, f.reviewerId, f.clearanceActionId],
    );
    await tx.query(
      `insert into org.role_assignment
         (id, subject_id, role_id, scope_id, valid_to, classification_ceiling)
       values ($1, $2, $3, $4, now() + interval '300 days', $5)`,
      [assignment, id, role, f.organizationId, ceiling],
    );
  });
  return { id, assignment, ceiling: clearance };
}

async function app(as: Person, projections: ProjectionDefinitionSet): Promise<FastifyInstance> {
  const server = Fastify({ logger: false });
  registerExperienceRoutes(server, {
    pool: h.pool,
    projections,
    identify: async () => ({
      actorId: as.id,
      actingRoleId: as.assignment,
      organizationId: f.organizationId,
      maxClassification: as.ceiling,
      authentication: { authenticatedAt: undefined, assuranceLevel: undefined, methods: [] },
    }),
  });
  await server.ready();
  return server;
}

async function read(
  as: Person,
  url = '/master-document',
  projections: ProjectionDefinitionSet = loadProjectionDefinitions(ARTIFACT),
): Promise<{ status: number; body: Body; raw: string }> {
  const server = await app(as, projections);
  try {
    const response = await server.inject({ method: 'GET', url });
    return { status: response.statusCode, body: response.json() as Body, raw: response.body };
  } finally {
    await server.close();
  }
}

function outlineOf(body: Body) {
  if (body.outline.status !== 'ready') throw new Error(`outline ${body.outline.status}`);
  return body.outline.subjects;
}

/** Where a record reads: [subject key, part id], or undefined when it is not shown. */
function placeOf(body: Body, id: string): [string, string] | undefined {
  for (const subject of outlineOf(body)) {
    for (const part of subject.parts) {
      if (part.items.some((item) => item.objectId === id)) return [subject.key, part.id];
    }
  }
  return undefined;
}

const COMPANY = 'organization';

beforeAll(async () => {
  h = await startHarness({ realisticOwner: true });
  f = await seedFixtures(h.adminPool);
  await withTransaction(h.adminPool, async (tx) => {
    for (const role of ['x_md_all', 'x_md_narrow']) {
      await tx.query('insert into org.role (id, description) values ($1, $2)', [
        role,
        `fixture role ${role} for the master document suite`,
      ]);
    }
  });

  ids['product'] = await create('product_system', 'register_product_system', {
    title: 'Servo valve SV-9',
    product_kind: 'product',
    responsible_owner: f.reviewerId,
  });
  ids['item'] = await create('configuration_item', 'promote_configuration_item', {
    title: 'Valve body',
    item_kind: 'hardware',
    part_number: 'SV9-0001',
    revision_label: 'A',
    parent_system: ids['product'],
  });
  ids['ncr'] = await create('nonconformity', 'raise_nonconformity', {
    title: 'Porosity in the valve body',
    severity: 'minor',
    description: 'Porosity found at the second bore during inspection.',
    subject_id: ids['item'],
  });
  ids['capa'] = await create('capa', 'open_capa', {
    title: 'Casting supplier corrective action',
    capa_kind: 'corrective',
    problem_statement: 'Porosity recurs in castings from one foundry.',
    effectiveness_criterion: 'No porosity in three consecutive lots.',
    nonconformities: [ids['ncr']],
  });
  ids['project'] = await create('initiative_project', 'create_initiative', {
    title: 'Rate increase for SV-9',
    objective: 'Thirty per cent more valves a month by spring.',
    sponsor_id: f.reviewerId,
  });
  ids['package'] = await create('work_package', 'create_work_package', {
    title: 'Second machining line',
    project_id: ids['project'],
    scope_statement: 'Install and qualify a second line.',
    acceptance_criterion: 'First article passes.',
  });
  ids['requirement'] = await create('requirement', 'define_requirement', {
    title: 'Leak rate',
    statement: 'The valve SHALL leak less than one drop a minute at rated pressure.',
    requirement_kind: 'system',
  });
  ids['risk'] = await create('risk', 'identify_risk', {
    title: 'Foundry insolvency',
    risk_kind: 'business',
    description: 'The single foundry could fail.',
  });
  // A file under the project by a drawn edge, not a typed field.
  ids['drawing'] = await createObject(h.adminPool, f, {
    type: 'artifact',
    domain: 'artifact',
    state: 'draft',
    title: 'Line layout drawing',
    createdBy: f.reviewerId,
  });
  await withTransaction(h.pool, async (tx) => {
    await bindContext(tx, f, f.reviewerId);
    await tx.query(
      `insert into core.relation (relation_type, source_id, target_id, created_by)
       values ('contains', $1, $2, $3)`,
      [ids['project'], ids['drawing'], f.reviewerId],
    );
  });

  wide = await person('Wide Reader', 'restricted', 'x_md_all', null);
  narrow = await person('Narrow Reader', 'internal', 'x_md_narrow', 'public');
  // The narrow reader is granted everything but the product and the risk.
  for (const key of ['item', 'ncr', 'capa', 'project', 'package', 'requirement', 'drawing']) {
    await act('grant_role_scope', [f.organizationId, ids[key]!], {
      role_id: 'x_md_narrow',
      capability: 'read',
    });
  }
  await act('compile_master_record', [wide.id], {}, wide);
  await act('compile_master_record', [narrow.id], {}, narrow);
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

describe('the master document outline', () => {
  it('places records under their product or project, several hops up, the rest under the company', async () => {
    const { status, body, raw } = await read(wide);
    expect(status).toBe(200);
    expect(body.format).toBe('kf-master-document-v2');
    const subjects = outlineOf(body);
    // The company first, then products, then projects.
    expect(subjects.map((s) => s.key)).toEqual([COMPANY, ids['product'], ids['project']]);
    expect(subjects.map((s) => s.kind)).toEqual(['company', 'subject', 'subject']);
    expect(placeOf(body, ids['product']!)).toEqual([ids['product'], 'purpose']);
    expect(placeOf(body, ids['item']!)).toEqual([ids['product'], 'design']);
    expect(placeOf(body, ids['ncr']!)).toEqual([ids['product'], 'open_issues']);
    expect(placeOf(body, ids['capa']!)).toEqual([ids['product'], 'open_issues']);
    expect(placeOf(body, ids['package']!)).toEqual([ids['project'], 'current_state']);
    expect(placeOf(body, ids['drawing']!)).toEqual([ids['project'], 'documents']);
    expect(placeOf(body, ids['requirement']!)).toEqual([COMPANY, 'requirements']);
    expect(placeOf(body, ids['risk']!)).toEqual([COMPANY, 'risks']);
    // Every readable member once.
    const shown = subjects.flatMap((s) => s.parts.flatMap((p) => p.items.map((i) => i.objectId)));
    expect(new Set(shown).size).toBe(shown.length);
    expect(body.scope.readable).toBe(body.scope.covers);
    // A citation reads in words: kind and state, revision and date, what its author wrote.
    const ncr = subjects[1]!.parts
      .find((p) => p.id === 'open_issues')!
      .items.find((i) => i.objectId === ids['ncr'])!;
    expect(ncr.kind).toBe('Nonconformity');
    expect(ncr.open).toBe(true);
    expect(ncr.revision).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(ncr.updatedAt))).toBe(false);
    expect(ncr.text.map((t) => t.value)).toContain(
      'Porosity found at the second bore during inspection.',
    );
    expect(body.open).toBeGreaterThanOrEqual(2);
    // Open items first in their part.
    for (const part of subjects.flatMap((s) => s.parts)) {
      const flags = part.items.map((i) => i.open);
      expect(flags).toEqual([...flags].sort((a, b) => Number(b) - Number(a)));
    }
    // No snake-case kind or state in what the page reads.
    expect(raw).not.toMatch(/"kind":"[a-z]+_[a-z_]+"/);
    expect(raw).not.toMatch(/"state":"[a-z]+_[a-z_]+"/);
  });

  it('never places a record by a product its reader cannot read, nor names it', async () => {
    const { body, raw } = await read(narrow);
    const subjects = outlineOf(body);
    expect(subjects.map((s) => s.key)).toEqual([COMPANY, ids['project']]);
    expect(placeOf(body, ids['item']!)).toEqual([COMPANY, 'design']);
    expect(placeOf(body, ids['ncr']!)).toEqual([COMPANY, 'open_issues']);
    expect(placeOf(body, ids['capa']!)).toEqual([COMPANY, 'open_issues']);
    expect(placeOf(body, ids['package']!)).toEqual([ids['project'], 'current_state']);
    expect(raw).not.toContain(ids['product']);
    expect(raw).not.toContain('Servo valve SV-9');
    expect(raw).not.toContain(ids['risk']);
    expect(raw).not.toContain('Foundry insolvency');
  });

  it('counts what is withheld as one number, computed here independently', async () => {
    const { body, raw } = await read(narrow);
    // Records at or below the narrow reader's internal ceiling, less the reader's corpus.
    const visible = await withTransaction(h.adminPool, (tx) =>
      tx.query<{ id: string }>(
        `select o.id from core.object o join registry.classification c on c.id = o.classification
          where o.organization_id = $1 and c.rank <= 1`,
        [f.organizationId],
      ),
    );
    const corpus = await withTransaction(h.pool, async (tx) => {
      await bindReader(tx, f, f.reviewerId);
      return new Set(
        (await enumeratePermittedSet(tx, narrow.id, f.organizationId)).map((m) => m.objectId),
      );
    });
    const expected = visible.filter((row) => !corpus.has(row.id)).length;
    expect(body.scope.withheld).toBe(expected);
    expect(body.scope.withheld).toBeGreaterThanOrEqual(2); // the product and the risk at least
    // One number: no per-kind or per-level count, and no withheld list anywhere.
    expect(Object.keys(body.scope).sort()).toEqual([
      'covers',
      'noLongerInScope',
      'readable',
      'withheld',
    ]);
    expect(raw).not.toMatch(/withheld[A-Za-z]*":\s*[[{]/);
  });

  it('pages one part of one subject', async () => {
    const { body } = await read(
      wide,
      `/master-document?subject=${ids['product']!}&part=open_issues&limit=1`,
    );
    const subjects = outlineOf(body);
    expect(subjects.map((s) => s.key)).toEqual([ids['product']]);
    expect(subjects[0]!.parts.map((p) => p.id)).toEqual(['open_issues']);
    const part = subjects[0]!.parts[0]!;
    expect(part.count).toBe(2);
    expect(part.items).toHaveLength(1);
    expect(part.next).toBe(part.items[0]!.objectId);
    const rest = await read(
      wide,
      `/master-document?subject=${ids['product']!}&part=open_issues&after=${part.next!}&limit=1`,
    );
    const second = outlineOf(rest.body)[0]!.parts[0]!;
    expect(second.items).toHaveLength(1);
    expect(second.items[0]!.objectId).not.toBe(part.items[0]!.objectId);
    expect(second.next).toBeNull();
  });

  it('refuses parameters that do not page one part', async () => {
    expect((await read(wide, '/master-document?subject=organization')).status).toBe(400);
    expect((await read(wide, `/master-document?part=risks&after=${ids['risk']!}`)).status).toBe(
      400,
    );
    expect(
      (await read(wide, '/master-document?subject=organization&part=risks&type=risk')).status,
    ).toBe(400);
  });

  it('is read live: a record revoked after compiling is not shown, only counted', async () => {
    const before = await read(narrow);
    expect(placeOf(before.body, ids['capa']!)).toBeDefined();
    const templates = await withTransaction(h.adminPool, (tx) =>
      tx.query<{ id: string }>(
        `select id from org.role_preset_grant where scope_object_id = $1 and retired_at is null`,
        [ids['capa']],
      ),
    );
    await act('revoke_role_scope', [f.organizationId], { preset_grant_id: templates[0]!.id });
    const after = await read(narrow);
    expect(placeOf(after.body, ids['capa']!)).toBeUndefined();
    expect(after.raw).not.toContain(ids['capa']);
    expect(after.raw).not.toContain('Casting supplier corrective action');
    expect(after.body.scope.noLongerInScope).toBe(before.body.scope.noLongerInScope + 1);
    expect(after.body.scope.readable).toBe(before.body.scope.readable - 1);
  });

  it('reads a claim above the outline budget as the catalogue by kind, refused not truncated', async () => {
    const set = loadProjectionDefinitions(ARTIFACT);
    const small: ProjectionDefinitionSet = {
      ...set,
      byId: (id) => {
        const d = set.byId(id);
        return id === 'master_document' && d !== undefined
          ? { ...d, budgets: { ...d.budgets, maxMembers: 2 } }
          : d;
      },
    };
    const { body } = await read(wide, '/master-document', small);
    expect(body.outline).toMatchObject({ status: 'over_budget', budget: 2 });
    expect(body.catalogue.length).toBeGreaterThan(0);
    expect(body.catalogue.map((s) => s.objectType)).toContain('nonconformity');
  });
});

describe('the permitted set’s subtractions, after compiling', () => {
  it('drops a record excluded from the reader, and one under a hold, and only counts them', async () => {
    const before = await read(narrow);
    expect(placeOf(before.body, ids['requirement']!)).toBeDefined();
    expect(placeOf(before.body, ids['drawing']!)).toBeDefined();
    // An exclusion of the requirement from this reader, and a hold on the drawing: both written
    // after the claim was compiled, so only the live re-read can leave them out.
    await withTransaction(h.adminPool, async (tx) => {
      await bindContext(tx, f, f.reviewerId);
      await tx.query(
        `insert into content.person_entitlement_exclusion
           (subject_id, organization_id, object_id, reason_class, reason, authorizer,
            created_by_action)
         values ($1, $2, $3, 'exclusion', 'master document suite', $4, $5)`,
        [narrow.id, f.organizationId, ids['requirement'], f.reviewerId, f.clearanceActionId],
      );
      await tx.query(
        `insert into core.retention_hold (object_id, reason, placed_by)
         values ($1, 'master document suite', $2)`,
        [ids['drawing'], f.reviewerId],
      );
    });
    const after = await read(narrow);
    expect(placeOf(after.body, ids['requirement']!)).toBeUndefined();
    expect(placeOf(after.body, ids['drawing']!)).toBeUndefined();
    for (const unseen of [
      ids['requirement']!,
      'Leak rate',
      ids['drawing']!,
      'Line layout drawing',
    ]) {
      expect(after.raw).not.toContain(unseen);
    }
    expect(after.body.scope.noLongerInScope).toBe(before.body.scope.noLongerInScope + 2);
    expect(after.body.scope.readable).toBe(before.body.scope.readable - 2);
    // The reason is never said: no exclusion or hold is described anywhere in the answer.
    expect(after.raw).not.toContain('master document suite');
    // The catalogue the over-budget reading falls back to applies the same rule.
    const set = loadProjectionDefinitions(ARTIFACT);
    const small: ProjectionDefinitionSet = {
      ...set,
      byId: (id) => {
        const d = set.byId(id);
        return id === 'master_document' && d !== undefined
          ? { ...d, budgets: { ...d.budgets, maxMembers: 2 } }
          : d;
      },
    };
    const catalogue = await read(narrow, '/master-document', small);
    expect(catalogue.body.outline).toMatchObject({ status: 'over_budget' });
    expect(catalogue.raw).not.toContain(ids['requirement']);
    expect(catalogue.raw).not.toContain(ids['drawing']);
  });
});

/** The database's own clock: the instants `created_at` and `updated_at` are written in. */
async function now(): Promise<string> {
  const row = await withTransaction(h.adminPool, (tx) =>
    tx.one<{ at: Date }>('select clock_timestamp() as at'),
  );
  return new Date(row.at).toISOString();
}

function shown(body: Body): Citation[] {
  return outlineOf(body).flatMap((s) => s.parts.flatMap((p) => p.items));
}

describe('since the reader last read', () => {
  it('marks new, changed and added in place, and counts what left as one number', async () => {
    await act('compile_master_record', [narrow.id], {}, narrow);
    const cursor = await now();
    const quiet = await read(narrow, `/master-document?since=${encodeURIComponent(cursor)}`);
    expect(quiet.status).toBe(200);
    expect(quiet.body.since).toEqual({ cursor, changed: 0, added: 0, left: 0 });
    expect(shown(quiet.body).every((c) => c.change === null)).toBe(true);
    expect(placeOf(quiet.body, ids['ncr']!)).toBeDefined();

    // Written after the cursor: the work package's own row moves.
    await withTransaction(h.adminPool, async (tx) => {
      await bindContext(tx, f, f.reviewerId);
      await tx.query(
        `update core.object set title = title || ' (revised)', row_version = row_version + 1,
                updated_at = clock_timestamp() where id = $1`,
        [ids['package']],
      );
    });
    // Granted after the cursor: a record older than it, new to this reader.
    await act('grant_role_scope', [f.organizationId, ids['risk']!], {
      role_id: 'x_md_narrow',
      capability: 'read',
    });
    // Created after the cursor, and granted.
    const fresh = await create('requirement', 'define_requirement', {
      title: 'Seat hardness',
      statement: 'The seat SHALL measure at least 40 HRC.',
      requirement_kind: 'system',
    });
    await act('grant_role_scope', [f.organizationId, fresh], {
      role_id: 'x_md_narrow',
      capability: 'read',
    });
    // No longer readable: the nonconformity's grant is revoked.
    const grants = await withTransaction(h.adminPool, (tx) =>
      tx.query<{ id: string }>(
        `select id from org.role_preset_grant where scope_object_id = $1 and retired_at is null`,
        [ids['ncr']],
      ),
    );
    await act('revoke_role_scope', [f.organizationId], { preset_grant_id: grants[0]!.id });
    await act('compile_master_record', [narrow.id], {}, narrow);

    const after = await read(narrow, `/master-document?since=${encodeURIComponent(cursor)}`);
    expect(after.status).toBe(200);
    const change = (id: string) => shown(after.body).find((c) => c.objectId === id)?.change;
    expect(change(fresh)).toBe('new');
    expect(change(ids['package']!)).toBe('changed');
    expect(change(ids['risk']!)).toBe('added');
    expect(change(ids['project']!)).toBeNull();
    expect(after.body.since).toEqual({ cursor, changed: 2, added: 1, left: 1 });
    expect(placeOf(after.body, ids['ncr']!)).toBeUndefined();
    expect(after.raw).not.toContain(ids['ncr']);
    // Without a cursor nothing is marked, and the same records are shown.
    const plain = await read(narrow);
    expect(plain.body.since).toBeNull();
    expect(shown(plain.body).every((c) => c.change === null)).toBe(true);
    expect(
      shown(plain.body)
        .map((c) => c.objectId)
        .sort(),
    ).toEqual(
      shown(after.body)
        .map((c) => c.objectId)
        .sort(),
    );
  });

  it('refuses a cursor that is not an instant, or is in the future', async () => {
    const ahead = new Date(Date.now() + 60 * 60_000).toISOString();
    for (const since of ['yesterday', '2026-12-20', '1999-01-01T00:00:00Z', ahead]) {
      const response = await read(narrow, `/master-document?since=${encodeURIComponent(since)}`);
      expect(response.status, since).toBe(400);
    }
  });
});

describe('the export', () => {
  async function download(as: Person, url: string, projections?: ProjectionDefinitionSet) {
    const server = await app(as, projections ?? loadProjectionDefinitions(ARTIFACT));
    try {
      const response = await server.inject({ method: 'GET', url });
      return {
        status: response.statusCode,
        type: String(response.headers['content-type']),
        disposition: String(response.headers['content-disposition']),
        bytes: response.rawPayload,
      };
    } finally {
      await server.close();
    }
  }

  it('is the whole document as Markdown, every citation an absolute link, nothing unseen', async () => {
    const page = await read(narrow);
    const md = await download(
      narrow,
      '/master-document/export?format=markdown&base=https://kf.example',
    );
    expect(md.status).toBe(200);
    expect(md.type).toBe('text/markdown; charset=utf-8');
    expect(md.disposition).toMatch(
      /^attachment; filename="master-document-\d{4}-\d{2}-\d{2}\.md"$/,
    );
    const text = md.bytes.toString('utf8');
    expect(text.startsWith('# Master document — ')).toBe(true);
    for (const citation of shown(page.body)) {
      expect(text).toContain(`(https://kf.example/objects/${citation.objectId})`);
    }
    // The product this reader cannot read is named nowhere, nor the record no longer theirs.
    expect(text).not.toContain('Servo valve SV-9');
    expect(text).not.toContain(ids['product']);
    expect(text).not.toContain(ids['ncr']);
    // No id outside a link target. The harness names each fixture organization with its own id,
    // to keep them apart (harness.ts), so that one name is the fixture's and is taken out first.
    const words = text
      .replace(/\]\([^)]*\)/g, ']')
      .replaceAll(/OpenHuman Technologies LLC \([0-9a-f-]{36}\)/g, 'OpenHuman Technologies LLC');
    expect(words).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  });

  it('is the same document as PDF', async () => {
    const pdf = await download(
      narrow,
      '/master-document/export?format=pdf&base=https://kf.example',
    );
    expect(pdf.status).toBe(200);
    expect(pdf.type).toBe('application/pdf');
    expect(pdf.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  }, 120_000);

  it('refuses a claim above the budget, a link base that is not an origin, and other formats', async () => {
    const set = loadProjectionDefinitions(ARTIFACT);
    const small: ProjectionDefinitionSet = {
      ...set,
      byId: (id) => {
        const d = set.byId(id);
        return id === 'master_document' && d !== undefined
          ? { ...d, budgets: { ...d.budgets, maxMembers: 2 } }
          : d;
      },
    };
    const base = 'base=https://kf.example';
    expect(
      (await download(wide, `/master-document/export?format=markdown&${base}`, small)).status,
    ).toBe(413);
    expect((await download(wide, `/master-document/export?format=pdf&${base}`, small)).status).toBe(
      413,
    );
    for (const url of [
      '/master-document/export?format=docx&base=https://kf.example',
      '/master-document/export?format=markdown',
      '/master-document/export?format=markdown&base=javascript:alert(1)',
      '/master-document/export?format=markdown&base=https://kf.example/objects',
    ]) {
      expect((await download(wide, url)).status, url).toBe(400);
    }
  });
});

describe('the subject declaration', () => {
  it('names a uuid column that exists for every field link and assignee', async () => {
    const links = [
      ...MASTER_DOCUMENT_SUBJECTS.links.filter((l) => l.kind === 'field'),
      ...MASTER_DOCUMENT_SUBJECTS.assignees,
    ];
    expect(links.length).toBeGreaterThan(10);
    const columns = await withTransaction(h.adminPool, (tx) =>
      tx.query<{ table_schema: string; table_name: string; column_name: string; udt: string }>(
        `select table_schema, table_name, column_name, udt_name as udt
           from information_schema.columns
          where table_schema in ('work', 'product', 'quality', 'engineering', 'org')`,
      ),
    );
    const typeOf = new Map(
      columns.map((c) => [`${c.table_schema}.${c.table_name}.${c.column_name}`, c.udt]),
    );
    for (const link of links) {
      if (link.kind !== 'field') continue;
      expect(typeOf.get(`${link.table}.${link.key}`), `${link.table}.${link.key}`).toBe('uuid');
      expect(typeOf.get(`${link.table}.${link.column}`), `${link.table}.${link.column}`).toBe(
        'uuid',
      );
    }
  });

  it('names relation types the registry holds', async () => {
    const relations = await withTransaction(h.adminPool, (tx) =>
      tx.query<{ id: string }>('select id from registry.relation_type'),
    );
    const known = new Set(relations.map((r) => r.id));
    for (const link of MASTER_DOCUMENT_SUBJECTS.links) {
      if (link.kind === 'relation') expect(known.has(link.relation), link.relation).toBe(true);
    }
  });
});
