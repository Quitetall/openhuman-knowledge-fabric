/**
 * A person reads what they themselves added (REQ-280), and a grant is made only by an act that may
 * make it (REQ-281), against a real database, through the routes a person uses.
 *
 * The gap: a person whose grants reach only `public` records — Véracier's entity-scoped staff, or
 * any member of a host whose roles carry no preset grants — captured a note or uploaded a file,
 * the record defaulted to `internal`, and their own link to it answered 404.
 *
 *   1. An entity-scoped person (organization-wide reach capped at `public`, cleared to `internal`)
 *      captures a note through `POST /capture/observation`: they read it (its history route, the
 *      read gate), find it in search, and see it in their master document. A colleague with the
 *      same reach does none of these, and their search counts it as withheld (ADR 0037).
 *   2. The grant is the capture act's own: one row, `read`, to the author, capped at the record's
 *      classification, naming the act whose audit event is in the record's history; the access
 *      explanation names it like any direct grant.
 *   3. An upload (`attach_evidence`, the act behind `/add` and folder import) is read by its author
 *      the same way. A record the author's reach already covers gets no grant, and nor does the
 *      reviewer's, whose role reads everything they are cleared for.
 *   4. Revoking the grant with `revoke_access` takes the author's read away — the history route,
 *      the gate, search and the master document — and the revocation is an act in the record's
 *      history.
 *   5. A record above what its author may read is refused in words, and nothing is recorded.
 *   6. The database refuses a grant an act may not make (REQ-281): `act` from a capture, a grant to
 *      somebody else, a ceiling above the record, or organization-wide.
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDispatcher,
  type ActionEffect,
  type ActionMaterializer,
  type CreatedRecordsEffect,
} from '@kf/actions';
import { InMemoryObjectStore, digestOf } from '@kf/artifacts';
import { AUTHOR_READ_REASON, explainAccess, readGranted } from '@kf/authorization';
import { attestationFor, withTransaction, type Tx } from '@kf/database';
import { createDocumentActionAtoms, type MasterDocumentReading } from '@kf/documents';
import { createFabricDispatcher, fabricDispatcherOptions } from '@kf/orchestrator';
import { loadProjectionDefinitions } from '@kf/projections';
import { createControlledObject } from '@kf/record-atoms';
import { registerReadRoutes } from '../../apps/api/src/routes/actions/read-routes.js';
import type { Caller } from '../../apps/api/src/routes/actions/contracts.js';
import { registerCaptureRoutes } from '../../apps/api/src/routes/capture.js';
import { registerExperienceRoutes } from '../../apps/api/src/routes/experience.js';
import { registerSearchRoutes } from '../../apps/api/src/routes/search.js';
import {
  bindContext,
  bindReader,
  seedFixtures,
  startHarness,
  type Fixtures,
  type Harness,
} from './harness.js';
import { enrolPerson } from './people.js';

const PROJECTIONS = join(
  import.meta.dirname,
  '..',
  '..',
  'generated',
  'projections',
  'knowledge-fabric.projections.json',
);

interface Person {
  readonly personId: string;
  readonly roleId: string;
  readonly clearance: string;
}

let h: Harness;
let f: Fixtures;
const store = new InMemoryObjectStore();
const atoms = createDocumentActionAtoms({
  store,
  parser: {
    async parse() {
      return undefined;
    },
  },
});
let execute: ReturnType<typeof createFabricDispatcher>;

/** Véracier's youssef.amrani, in shape: reads `public` organization-wide, cleared to `internal`. */
let author: Person;
/** The same reach and clearance as the author. */
let colleague: Person;
/** Cleared to `public` only. */
let publicOnly: Person;
const reviewer = (): Person => ({
  personId: f.reviewerId,
  roleId: f.reviewerRoleId,
  clearance: 'restricted',
});

const servers = new Map<string, FastifyInstance>();

function callerOf(who: Person): Caller {
  return {
    actorId: who.personId,
    actingRoleId: who.roleId,
    organizationId: f.organizationId,
    maxClassification: who.clearance,
    authentication: { authenticatedAt: undefined, assuranceLevel: undefined, methods: [] },
  };
}

/** The API's own routes for capture, history, search and the master document, as `who`. */
async function serverFor(who: Person): Promise<FastifyInstance> {
  const existing = servers.get(who.personId);
  if (existing !== undefined) return existing;
  const server = Fastify({ logger: false });
  const identify = async () => callerOf(who);
  registerCaptureRoutes(server, { pool: h.pool, execute, identify });
  registerReadRoutes(server, { pool: h.pool, identify });
  await registerSearchRoutes(server, { pool: h.pool, identify });
  registerExperienceRoutes(server, {
    pool: h.pool,
    projections: loadProjectionDefinitions(PROJECTIONS),
    identify,
  });
  await server.ready();
  servers.set(who.personId, server);
  return server;
}

async function enrol(name: string, clearance: 'public' | 'internal'): Promise<Person> {
  const person = await enrolPerson(h.adminPool, f, {
    name,
    clearance,
    assignments: [{ role: 'performer', classificationCeiling: 'public' }],
  });
  return { personId: person.personId, roleId: person.assignmentIds[0]!, clearance };
}

async function capture(who: Person, body: string) {
  const response = await (
    await serverFor(who)
  ).inject({
    method: 'POST',
    url: '/capture/observation',
    payload: { body },
  });
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
}

/** `attach_evidence`, as `/add` and a folder import dispatch it, one act per file. */
async function upload(who: Person, title: string, classification?: string) {
  const bytes = Buffer.from(`${title}\n${randomUUID()}\n`);
  const sha256 = digestOf(bytes);
  const storageUri = `ingest/${f.organizationId}/${sha256}`;
  await store.put(storageUri, bytes, 'text/plain');
  return execute({
    actionType: 'attach_evidence',
    actorId: who.personId,
    actingRoleId: who.roleId,
    organizationId: f.organizationId,
    maxClassification: who.clearance,
    targetIds: [],
    idempotencyKey: `author-reads-${randomUUID()}`,
    payload: {
      title,
      artifact_kind: 'document',
      ...(classification === undefined ? {} : { classification }),
      sha256,
      size_bytes: bytes.length,
      media_type: 'text/plain',
      storage_uri: storageUri,
    },
  });
}

async function history(who: Person, objectId: string) {
  const response = await (
    await serverFor(who)
  ).inject({ method: 'GET', url: `/objects/${objectId}/history` });
  return {
    status: response.statusCode,
    events: (response.json() as { events?: { action_type: string; digest: string }[] }).events,
  };
}

async function reads(who: Person, objectId: string): Promise<boolean> {
  return withTransaction(h.pool, async (tx: Tx) => {
    await tx.query('select core.bind_principal($1, $2, $3, $4, $5)', [
      who.personId,
      who.roleId,
      f.organizationId,
      who.clearance,
      (await attestationFor(tx, {
        actorId: who.personId,
        actingRoleId: who.roleId,
        organizationId: f.organizationId,
        maxClassification: who.clearance,
      })) ?? null,
    ]);
    return readGranted(tx, { actorId: who.personId, organizationId: f.organizationId }, objectId);
  });
}

async function search(who: Person, q: string) {
  const response = await (
    await serverFor(who)
  ).inject({ method: 'GET', url: `/search?q=${encodeURIComponent(q)}` });
  expect(response.statusCode).toBe(200);
  const body = response.json() as {
    ranked: { hits: { objectId: string }[] };
    lexical: { hits: { objectId: string }[] };
    withheldCount: number;
  };
  return {
    ids: [...body.ranked.hits, ...body.lexical.hits].map((hit) => hit.objectId),
    withheldCount: body.withheldCount,
  };
}

/** Compile `who`'s master record, then read every record it shows them, as they would. */
async function masterDocumentObservations(who: Person): Promise<string[]> {
  const compiled = await execute({
    actionType: 'compile_master_record',
    actorId: who.personId,
    actingRoleId: who.roleId,
    targetIds: [who.personId],
    organizationId: f.organizationId,
    maxClassification: who.clearance,
    idempotencyKey: `compile-${randomUUID()}`,
    reason: 'author-reads suite: compile this reader’s master record',
    payload: {},
  });
  expect(compiled.status).toBe('applied');
  const server = await serverFor(who);
  const read = async (url: string): Promise<MasterDocumentReading> => {
    const response = await server.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    return response.json() as MasterDocumentReading;
  };
  // The outline places each record under a subject and a part, a page at a time; over its
  // budget the document is the catalogue by kind instead. Either way, every page is read.
  const shown: string[] = [];
  const first = await read('/master-document?limit=50');
  if (first.outline?.status === 'ready') {
    for (const subject of first.outline.subjects) {
      for (const part of subject.parts) {
        shown.push(...part.items.map((item) => item.objectId));
        for (let after = part.next; after !== null;) {
          const page = await read(
            `/master-document?subject=${subject.key}&part=${part.id}&after=${after}&limit=50`,
          );
          const more = page.outline?.status === 'ready' ? page.outline.subjects : [];
          const next = more.flatMap((s) => s.parts).find((p) => p.id === part.id);
          shown.push(...(next?.items ?? []).map((item) => item.objectId));
          after = next?.next ?? null;
        }
      }
    }
  } else {
    for (let from: string | null = '0'; from !== null;) {
      const page = await read(`/master-document?type=observation&from=${from}&limit=50`);
      const section = page.catalogue.find((c) => c.objectType === 'observation');
      shown.push(...(section?.items ?? []).map((item) => item.objectId));
      from = section?.next ?? null;
    }
  }
  return shown;
}

type GrantRow = {
  id: string;
  principal_kind: string;
  principal_id: string;
  capability: string;
  classification_ceiling: string | null;
  granted_by: string;
  granted_by_action: string;
  valid_to: Date | null;
  reason: string;
  revoked_at: Date | null;
};

const grantsOn = (objectId: string) =>
  withTransaction(h.adminPool, (tx) =>
    tx.query<GrantRow>(
      `select id, principal_kind, principal_id::text, capability, classification_ceiling,
              granted_by::text, granted_by_action::text, valid_to, reason, revoked_at
         from org.access_grant where scope_object_id = $1 order by granted_at`,
      [objectId],
    ),
  );

const auditDigestOf = (actionId: string) =>
  withTransaction(
    h.adminPool,
    async (tx) =>
      (
        await tx.one<{ digest: string; action_type: string }>(
          'select digest, action_type from core.audit_event where action_id = $1',
          [actionId],
        )
      ).digest,
  );

/** Index a record for search, as the outbox would. */
const indexed = (objectId: string) =>
  withTransaction(h.pool, async (tx) => {
    await bindReader(tx, f, f.reviewerId);
    await tx.query('select search.index_object($1)', [objectId]);
  });

const WORD = 'sertissagehorstolerance';
let note: string;
let captureAction: string;

beforeAll(async () => {
  h = await startHarness();
  f = await seedFixtures(h.adminPool);
  execute = createFabricDispatcher(h.pool, atoms);
  author = await enrol('Youssef Author', 'internal');
  colleague = await enrol('Nadia Colleague', 'internal');
  publicOnly = await enrol('Rachid Public', 'public');
  const captured = await capture(
    author,
    `Poste 3 ${WORD}: bobine 7 hors tolérance, lot mis de côté`,
  );
  expect(captured.status, JSON.stringify(captured.body)).toBe(201);
  note = captured.body['observationId'] as string;
  captureAction = captured.body['actionId'] as string;
  await indexed(note);
}, 900_000);

afterAll(async () => {
  for (const server of servers.values()) await server.close();
  await h?.stop();
});

describe('a person reads what they captured; a colleague with the same reach does not', () => {
  it('the capture is internal, and the author opens it; the colleague is told there is none', async () => {
    const classification = await withTransaction(h.adminPool, (tx) =>
      tx.one<{ classification: string }>('select classification from core.object where id = $1', [
        note,
      ]),
    );
    expect(classification.classification).toBe('internal');

    const own = await history(author, note);
    expect(own.status).toBe(200);
    expect(own.events!.map((event) => event.action_type)).toContain('record_observation');
    expect(await reads(author, note)).toBe(true);

    expect((await history(colleague, note)).status).toBe(404);
    expect(await reads(colleague, note)).toBe(false);
  });

  it('search finds it for the author, and counts it as withheld for the colleague', async () => {
    const own = await search(author, WORD);
    expect(own.ids).toContain(note);
    expect(own.withheldCount).toBe(0);

    const theirs = await search(colleague, WORD);
    expect(theirs.ids).not.toContain(note);
    expect(theirs.withheldCount).toBe(1);
  });

  it('the master document holds it for its author and not for the colleague', async () => {
    expect(await masterDocumentObservations(author)).toContain(note);
    expect(await masterDocumentObservations(colleague)).not.toContain(note);
  });
});

describe('the author’s read is a grant the capture act recorded', () => {
  it('is one read grant to the author, at the record’s classification, by the capture act', async () => {
    const grants = await grantsOn(note);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      principal_kind: 'person',
      principal_id: author.personId,
      capability: 'read',
      classification_ceiling: 'internal',
      granted_by: author.personId,
      granted_by_action: captureAction,
      valid_to: null,
      reason: AUTHOR_READ_REASON,
      revoked_at: null,
    });
  });

  it('is in the record’s history: the act that granted it is the capture, on the audit chain', async () => {
    const own = await history(author, note);
    expect(own.events!.map((event) => event.digest)).toContain(await auditDigestOf(captureAction));
  });

  it('is named by the access explanation like any direct grant', async () => {
    const explanation = await withTransaction(h.pool, async (tx) => {
      await bindReader(tx, f, f.reviewerId);
      return explainAccess(tx, {
        personId: author.personId,
        organizationId: f.organizationId,
        objectId: note,
      });
    });
    expect(explanation.decision).toBe('visible');
    const coverage = explanation.steps.find((step) => step.step === 'grant_coverage')!;
    expect(coverage.outcome).toBe('pass');
    expect(JSON.stringify(coverage.detail)).toContain(AUTHOR_READ_REASON);
  });
});

describe('every create path a person drives, and only where nothing else reaches', () => {
  it('an upload at internal is read by its author through the same grant', async () => {
    const uploaded = await upload(author, 'Fiche de contrôle bobine 7');
    const artifact = uploaded.objectIds[0]!;
    expect(await reads(author, artifact)).toBe(true);
    expect(await reads(colleague, artifact)).toBe(false);
    const grants = await grantsOn(artifact);
    expect(grants.map((g) => [g.principal_id, g.capability, g.granted_by_action])).toEqual([
      [author.personId, 'read', uploaded.actionId],
    ]);
  });

  it('records no grant for a record the author’s reach already covers', async () => {
    const uploaded = await upload(author, 'Consigne publique poste 3', 'public');
    const artifact = uploaded.objectIds[0]!;
    expect(await reads(author, artifact)).toBe(true);
    expect(await grantsOn(artifact)).toEqual([]);
  });

  it('records no grant for the reviewer, whose role reads everything they are cleared for', async () => {
    const captured = await capture(reviewer(), 'Reviewer note on the crimping station');
    expect(captured.status).toBe(201);
    expect(await grantsOn(captured.body['observationId'] as string)).toEqual([]);
  });
});

describe('the grant is revocable like any grant', () => {
  it('revoke_access takes the author’s read away everywhere, and is in the record’s history', async () => {
    const [grant] = await grantsOn(note);
    const revoked = await execute({
      actionType: 'revoke_access',
      actorId: f.reviewerId,
      actingRoleId: f.reviewerRoleId,
      targetIds: [note],
      organizationId: f.organizationId,
      maxClassification: 'restricted',
      idempotencyKey: `revoke-${randomUUID()}`,
      reason: 'the note belongs to the quality file now',
      payload: { grant_id: grant!.id },
    });
    expect((await grantsOn(note))[0]!.revoked_at).not.toBeNull();

    expect((await history(author, note)).status).toBe(404);
    expect(await reads(author, note)).toBe(false);
    const own = await search(author, WORD);
    expect(own.ids).not.toContain(note);
    expect(own.withheldCount).toBe(1);
    expect(await masterDocumentObservations(author)).not.toContain(note);

    const audited = await history(reviewer(), note);
    expect(audited.status).toBe(200);
    expect(audited.events!.map((event) => event.digest)).toContain(
      await auditDigestOf(revoked.actionId),
    );
  });
});

describe('the author’s grant is subtracted like any other grant (§18, the one read rule)', () => {
  const REASON = 'author-reads suite: a subtraction applies to the author grant too';

  /** What the author reads of `id` through each surface the gap was about. */
  async function readsThroughEverySurface(id: string, word: string) {
    return {
      gate: await reads(author, id),
      history: (await history(author, id)).status,
      search: (await search(author, word)).ids.includes(id),
      master: (await masterDocumentObservations(author)).includes(id),
    };
  }

  it('an exclusion of the author, or a hold on the record, takes their read away until released', async () => {
    const excludedWord = 'bobinehuitexclue';
    const heldWord = 'bobineneufretenue';
    const exclusionId = randomUUID();
    const excluded = (await capture(author, `Poste 4 ${excludedWord}: écart de sertissage`)).body[
      'observationId'
    ] as string;
    const held = (await capture(author, `Poste 5 ${heldWord}: écart de sertissage`)).body[
      'observationId'
    ] as string;
    for (const id of [excluded, held]) {
      await indexed(id);
      expect(await grantsOn(id)).toHaveLength(1);
    }
    const readable = { gate: true, history: 200, search: true, master: true };
    expect(await readsThroughEverySurface(excluded, excludedWord)).toEqual(readable);
    expect(await readsThroughEverySurface(held, heldWord)).toEqual(readable);

    await withTransaction(h.adminPool, async (tx) => {
      await bindContext(tx, f, f.reviewerId);
      await tx.query(
        `insert into content.person_entitlement_exclusion
           (id, subject_id, organization_id, object_id, reason_class, reason, authorizer,
            created_by_action)
         values ($1, $2, $3, $4, 'exclusion', $5, $6, $7)`,
        [
          exclusionId,
          author.personId,
          f.organizationId,
          excluded,
          REASON,
          f.reviewerId,
          f.clearanceActionId,
        ],
      );
      await tx.query(
        `insert into core.retention_hold (object_id, reason, placed_by) values ($1, $2, $3)`,
        [held, REASON, f.reviewerId],
      );
    });
    // The grant is still there and live: the one rule subtracts it, not a rule of its own.
    for (const id of [excluded, held]) {
      expect((await grantsOn(id)).map((g) => [g.valid_to, g.revoked_at])).toEqual([[null, null]]);
    }
    const unreadable = { gate: false, history: 404, search: false, master: false };
    expect(await readsThroughEverySurface(excluded, excludedWord)).toEqual(unreadable);
    expect(await readsThroughEverySurface(held, heldWord)).toEqual(unreadable);
    const explained = await withTransaction(h.pool, async (tx) => {
      await bindReader(tx, f, f.reviewerId);
      return explainAccess(tx, {
        personId: author.personId,
        organizationId: f.organizationId,
        objectId: excluded,
      });
    });
    expect(explained.decision).not.toBe('visible');

    // An exclusion is released by its act, which records who released it and when; a hold here
    // by the row, as the suites that place one do.
    const released = await createFabricDispatcher(
      h.adminPool,
      atoms,
    )({
      actionType: 'release_person_entitlement_exclusion',
      actorId: f.reviewerId,
      actingRoleId: f.reviewerRoleId,
      targetIds: [excluded],
      organizationId: f.organizationId,
      maxClassification: 'restricted',
      idempotencyKey: `release-exclusion-${exclusionId}`,
      payload: { exclusion_id: exclusionId },
      reason: REASON,
    });
    expect(released.status).toBe('applied');
    await withTransaction(h.adminPool, async (tx) => {
      await bindContext(tx, f, f.reviewerId);
      await tx.query(
        'update core.retention_hold set released_at = now() where object_id = $1 and released_at is null',
        [held],
      );
    });
    // Released, the corpus is again the one the first compile saw, and compiling it reuses that
    // earlier claim, which the master document does not read as the latest (it reads the claim
    // compiled while the two were withheld; a defect of the master document, reported, not this
    // grant's). One more note makes the corpus new, so the compile below records a new claim.
    expect((await capture(author, 'Poste 6: contrôle visuel conforme')).status).toBe(201);
    expect(await readsThroughEverySurface(excluded, excludedWord)).toEqual(readable);
    expect(await readsThroughEverySurface(held, heldWord)).toEqual(readable);
  });
});

describe('a record above what its author may read is refused in words', () => {
  it('a person cleared to public cannot capture an internal note, and is told why', async () => {
    const refused = await capture(publicOnly, 'A note from someone cleared to public');
    expect(refused.status).toBe(403);
    expect(refused.body['error']).toBe('classification_not_granted');
    expect(refused.body['message']).toMatch(
      /classified internal is above what you may read \(public\)/,
    );
  });

  it('an upload classified above the author’s clearance is refused before anything is recorded', async () => {
    const before = await withTransaction(h.adminPool, (tx) =>
      tx.one<{ n: number }>('select count(*)::int as n from core.action where actor_id = $1', [
        author.personId,
      ]),
    );
    await expect(upload(author, 'Rapport confidentiel', 'confidential')).rejects.toMatchObject({
      failure: 'classification_not_granted',
      message: expect.stringMatching(
        /classified confidential is above what you may read \(internal\)/,
      ),
    });
    const after = await withTransaction(h.adminPool, (tx) =>
      tx.one<{ n: number }>('select count(*)::int as n from core.action where actor_id = $1', [
        author.personId,
      ]),
    );
    expect(after.n).toBe(before.n);
  });
});

describe('the database refuses a grant its act may not make (REQ-281)', () => {
  /** The fabric's dispatcher with its author grant replaced by `planted`. */
  const plantedWith = (planted: CreatedRecordsEffect) =>
    createDispatcher(h.pool, { ...fabricDispatcherOptions(atoms), createdRecords: planted });

  interface PlantedGrant {
    readonly principal: string;
    readonly capability: string;
    readonly scope: string;
    readonly ceiling: string | null;
    readonly grantedBy: string;
    readonly action: string;
  }

  const insertGrant = (tx: Tx, grant: PlantedGrant) =>
    tx.query(
      `insert into org.access_grant
         (organization_id, principal_kind, principal_id, capability, scope_object_id,
          classification_ceiling, granted_by, granted_by_action, reason)
       values ($1, 'person', $2, $3, $4, $5, $6, $7, 'planted by the author-reads suite')`,
      [
        f.organizationId,
        grant.principal,
        grant.capability,
        grant.scope,
        grant.ceiling,
        grant.grantedBy,
        grant.action,
      ],
    );

  const cases: readonly [
    string,
    (record: string, actor: string, action: string) => PlantedGrant,
  ][] = [
    [
      'act on the record',
      (record, actor, action) => ({
        principal: actor,
        capability: 'act',
        scope: record,
        ceiling: 'internal',
        grantedBy: actor,
        action,
      }),
    ],
    [
      'read to somebody else',
      (record, actor, action) => ({
        principal: colleague.personId,
        capability: 'read',
        scope: record,
        ceiling: 'internal',
        grantedBy: actor,
        action,
      }),
    ],
    [
      'read with no ceiling',
      (record, actor, action) => ({
        principal: actor,
        capability: 'read',
        scope: record,
        ceiling: null,
        grantedBy: actor,
        action,
      }),
    ],
    [
      'read on the whole organization',
      (_record, actor, action) => ({
        principal: actor,
        capability: 'read',
        scope: f.organizationId,
        ceiling: 'internal',
        grantedBy: actor,
        action,
      }),
    ],
  ];

  for (const [name, shape] of cases) {
    it(`refuses ${name}, recorded by a capture`, async () => {
      const planted: CreatedRecordsEffect = async (tx, request, created, ctx) => {
        await insertGrant(tx, shape(created[0]!.id, request.actorId, ctx.actionId));
      };
      const before = (await grantsOn(f.organizationId)).length;
      const attempt = plantedWith(planted)({
        actionType: 'record_observation',
        actorId: author.personId,
        actingRoleId: author.roleId,
        organizationId: f.organizationId,
        maxClassification: 'internal',
        targetIds: [],
        idempotencyKey: `planted-${randomUUID()}`,
        payload: { body: `A planted grant: ${name}` },
      });
      await expect(attempt).rejects.toMatchObject({ code: '23514' });
      expect((await grantsOn(f.organizationId)).length).toBe(before);
    });
  }

  const authorGrantOn = (tx: Tx, scope: string, actor: string, action: string) =>
    insertGrant(tx, {
      principal: actor,
      capability: 'read',
      scope,
      ceiling: 'internal',
      grantedBy: actor,
      action,
    });

  it('refuses the author grant from a later act than the one that created the record', async () => {
    // A note whose author grant an authority revoked; its author then acts on it again, and that
    // act records the author grant's exact shape. Only grant_access may grant it back.
    const captured = await capture(author, 'A note whose author grant is revoked, then re-made');
    expect(captured.status).toBe(201);
    const later = captured.body['observationId'] as string;
    const [granted] = await grantsOn(later);
    await execute({
      actionType: 'revoke_access',
      actorId: f.reviewerId,
      actingRoleId: f.reviewerRoleId,
      targetIds: [later],
      organizationId: f.organizationId,
      maxClassification: 'restricted',
      idempotencyKey: `revoke-${randomUUID()}`,
      reason: 'the quality file holds it now',
      payload: { grant_id: granted!.id },
    });
    const regrant: ActionEffect = async (tx, request, objects, ctx) => {
      await authorGrantOn(tx, objects[0]!.id, request.actorId, ctx.actionId);
    };
    const options = fabricDispatcherOptions(atoms);
    const attempt = createDispatcher(h.pool, {
      ...options,
      effects: { ...options.effects, withdraw_observation: regrant },
    })({
      actionType: 'withdraw_observation',
      actorId: author.personId,
      actingRoleId: author.roleId,
      organizationId: f.organizationId,
      maxClassification: 'internal',
      targetIds: [later],
      idempotencyKey: `planted-${randomUUID()}`,
      reason: 'withdrawn, and an author grant planted beside it',
      payload: {},
    });
    await expect(attempt).rejects.toMatchObject({
      code: '23514',
      message: expect.stringMatching(/did not create .*, so it may not grant on it/),
    });
    expect((await grantsOn(later)).map((g) => g.revoked_at === null)).toEqual([false]);
    expect(await reads(author, later)).toBe(false);
  });

  it('refuses rewriting who created a record, so nobody claims another’s record as theirs', async () => {
    const theirs = await capture(colleague, 'The colleague’s own note, not the author’s');
    expect(theirs.status).toBe(201);
    const target = theirs.body['observationId'] as string;
    const mine = await capture(author, 'The author’s note, withdrawn by a planted act');
    expect(mine.status).toBe(201);
    const rewrite: ActionEffect = async (tx, request) => {
      await tx.query(
        `update core.object set created_by = $2, row_version = row_version + 1 where id = $1`,
        [target, request.actorId],
      );
    };
    const options = fabricDispatcherOptions(atoms);
    const attempt = createDispatcher(h.pool, {
      ...options,
      effects: { ...options.effects, withdraw_observation: rewrite },
    })({
      actionType: 'withdraw_observation',
      actorId: author.personId,
      actingRoleId: author.roleId,
      organizationId: f.organizationId,
      maxClassification: 'internal',
      targetIds: [mine.body['observationId'] as string],
      idempotencyKey: `planted-${randomUUID()}`,
      reason: 'withdrawn, and another person’s note rewritten as the author’s',
      payload: {},
    });
    await expect(attempt).rejects.toMatchObject({
      code: '23514',
      message: expect.stringMatching(/created_by may not change/),
    });
    const row = await withTransaction(h.adminPool, (tx) =>
      tx.one<{ created_by: string }>('select created_by::text from core.object where id = $1', [
        target,
      ]),
    );
    expect(row.created_by).toBe(colleague.personId);
  });

  it('refuses the author grant on a record that gathers others, such as a composition', async () => {
    // A bare composition beside the note, as add_document_composition would create one: what it
    // renders its author may not read, so the author grant is not its to have.
    const options = fabricDispatcherOptions(atoms);
    const alsoComposition: ActionMaterializer = async (tx, request, ctx) => {
      const made = await options.materializers['record_observation']!(tx, request, ctx);
      const composition = await createControlledObject(tx, {
        objectType: 'document_composition',
        authorityDomain: 'qms',
        lifecycleState: 'active',
        title: 'A composition of what its author may not read',
        organizationId: request.organizationId,
        createdBy: request.actorId,
        classification: 'internal',
        retentionClass: 'quality_record',
      });
      return [...made, composition];
    };
    const planted: CreatedRecordsEffect = async (tx, request, created, ctx) => {
      const composition = created.find((o) => o.object_type === 'document_composition')!;
      await authorGrantOn(tx, composition.id, request.actorId, ctx.actionId);
    };
    const attempt = createDispatcher(h.pool, {
      ...options,
      materializers: { ...options.materializers, record_observation: alsoComposition },
      createdRecords: planted,
    })({
      actionType: 'record_observation',
      actorId: author.personId,
      actingRoleId: author.roleId,
      organizationId: f.organizationId,
      maxClassification: 'internal',
      targetIds: [],
      idempotencyKey: `planted-${randomUUID()}`,
      payload: { body: 'A note beside a planted composition' },
    });
    await expect(attempt).rejects.toMatchObject({
      code: '23514',
      message: expect.stringMatching(/an author's grant is on an observation or artifact/),
    });
  });

  it('accepts the author grant’s own shape from the same planted seam', async () => {
    const planted: CreatedRecordsEffect = async (tx, request, created, ctx) => {
      await insertGrant(tx, {
        principal: request.actorId,
        capability: 'read',
        scope: created[0]!.id,
        ceiling: 'internal',
        grantedBy: request.actorId,
        action: ctx.actionId,
      });
    };
    const result = await plantedWith(planted)({
      actionType: 'record_observation',
      actorId: author.personId,
      actingRoleId: author.roleId,
      organizationId: f.organizationId,
      maxClassification: 'internal',
      targetIds: [],
      idempotencyKey: `planted-${randomUUID()}`,
      payload: { body: 'A planted grant in the author grant’s shape' },
    });
    expect(await reads(author, result.objectIds[0]!)).toBe(true);
  });
});
