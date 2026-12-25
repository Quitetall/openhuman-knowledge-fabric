/**
 * Reviewing and approving qualification packs, as the API offers them and the database decides
 * them (ADR 0038 decisions 3, 6 and 13; SAS §24A, §23; KF-SAS-RQ-047).
 *
 *   - `GET /qualification/packs` lists every pack the reader may read, with who drafted and who
 *     approved its newest revision; `GET /qualification/packs/:id` shows one, what it requires —
 *     resources and scope by title — and whether the reader may approve it, or assign it, now; a
 *     reader who may not read the pack gets a 404 and does not find it in the list;
 *   - the person who drafted a revision is not offered its approval and is refused it, by the
 *     dispatcher (`separation_of_duty`) and, beneath it, by the database (`KF-QUAL-005`); another
 *     person holding the authority is offered it and approves it;
 *   - `GET /qualification/packs/references` gives each record the reader may read at the revision
 *     the pack validator accepts, so a document drafted from it is drafted;
 *   - an assigner need not read the record they open: the act's receipt still names it, and the
 *     record stays unread by them (decision 12);
 *   - a pack that closes on acceptance offers Accept to its acceptor once nothing is missing,
 *     never to the person, and accepting closes the record.
 *
 * FALSIFIED in-file: the database check is reached with the dispatcher's separation-of-duty map
 * and the act's precondition both removed, so `KF-QUAL-005` is asserted on its own, not through
 * the checks above it.
 */

import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDispatcher } from '@kf/actions';
import type { JsonValue } from '@kf/canonicalization';
import { withTransaction } from '@kf/database';
import { createFabricDispatcher, fabricDispatcherOptions } from '@kf/orchestrator';
import { validatePackDocument, type PackDocument } from '@kf/qualification';
import type { Caller } from '../../apps/api/src/routes/actions/contracts.js';
import { registerActionPostRoute } from '../../apps/api/src/routes/actions/write-route.js';
import { DEFAULT_EFFECTIVE_AT_BOUNDS } from '../../apps/api/src/routes/actions/effective-at.js';
import { registerQualificationRoutes } from '../../apps/api/src/routes/qualification.js';
import {
  createObject,
  seedFixtures,
  startHarness,
  type Fixtures,
  type Harness,
} from './harness.js';
import { enrolPerson, fixtureProject } from './people.js';

let h: Harness;
let f: Fixtures;
let execute: ReturnType<typeof createFabricDispatcher>;

interface Who {
  readonly id: string;
  readonly role: string;
  /** The organization they act in; this test's organization unless named. */
  readonly organizationId?: string;
}
let drafter: Who;
let approver: Who;
let person: Who;
let contact: Who;
let outsider: Who;
let resource: string;
let scope: string;
let resourceRevision: string;

const caller = (who: Who): Caller => ({
  actorId: who.id,
  actingRoleId: who.role,
  organizationId: who.organizationId ?? f.organizationId,
  maxClassification: 'restricted',
  authentication: { authenticatedAt: undefined, assuranceLevel: undefined, methods: [] },
});

async function api(
  who: Who,
  method: 'GET' | 'POST',
  url: string,
  payload?: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const server = Fastify({ logger: false });
  const identify = async () => caller(who);
  registerQualificationRoutes(server, { pool: h.pool, execute, identify });
  registerActionPostRoute(server, {
    execute,
    identify,
    stepUp: {},
    verifier: undefined,
    effectiveAtBounds: DEFAULT_EFFECTIVE_AT_BOUNDS,
  });
  await server.ready();
  try {
    const response = await server.inject({
      method,
      url,
      ...(payload === undefined ? {} : { payload }),
    });
    return { status: response.statusCode, body: response.json() as Record<string, unknown> };
  } finally {
    await server.close();
  }
}

const act = (
  who: Who,
  actionType: string,
  targetIds: string[],
  payload: Record<string, JsonValue>,
  dispatcher = execute,
) =>
  dispatcher({
    actionType,
    actorId: who.id,
    actingRoleId: who.role,
    organizationId: f.organizationId,
    maxClassification: 'restricted',
    targetIds,
    payload,
    idempotencyKey: `packs-${randomUUID()}`,
  });

function pack(key: string, overrides: Partial<PackDocument> = {}, scoped = false): PackDocument {
  return {
    format: 'kf-qualification-pack-v1',
    key,
    revision: 1,
    title: `Pack ${key}`,
    owner: 'role:technical_authority',
    closing: 'on_evidence',
    requirements: [
      {
        key: `${key}.read`,
        revision: 1,
        part: 'role',
        stage: 'read_in',
        outcome: 'Has read the procedures index',
        evidence_mode: 'acknowledge',
        accepted_by: 'self',
        mandatory: true,
        consequence: { kind: 'unreliable', statement: 'Work would not follow the procedures' },
        ...(scoped ? { scope: { object: scope } } : {}),
        resources: [{ id: resource, revision: resourceRevision, authority_class: 'normative' }],
      },
    ],
    ...overrides,
  };
}

async function draft(who: Who, document: PackDocument): Promise<string> {
  const drafted = await act(who, 'draft_qualification_pack', [], {
    document: document as unknown as JsonValue,
  });
  return String(drafted.receipt?.['packId']);
}

beforeAll(async () => {
  h = await startHarness();
  f = await seedFixtures(h.adminPool);
  execute = createFabricDispatcher(h.pool);
  const project = await fixtureProject(h.adminPool, f, 'Bench rail programme');
  const enrol = async (name: string, role: string): Promise<Who> => {
    const enrolled = await enrolPerson(h.adminPool, f, {
      name,
      assignments: [{ role }],
    });
    return { id: enrolled.personId, role: enrolled.assignmentIds[0]! };
  };
  drafter = { id: f.reviewerId, role: f.reviewerRoleId };
  approver = await enrol('Ada Approver', 'technical_authority');
  person = await enrol('Pia Person', 'performer');
  contact = await enrol('Cora Contact', 'performer');
  // Every member of this organization reads its packs, one scoped to a project or cleared for
  // public records only included, so the reader who may not is another organization's member.
  const elsewhere = await seedFixtures(h.adminPool);
  outsider = {
    id: elsewhere.performerId,
    role: elsewhere.performerRoleId,
    organizationId: elsewhere.organizationId,
  };
  scope = project;
  resource = await createObject(h.adminPool, f, {
    type: 'controlled_document',
    domain: 'qms',
    state: 'draft',
    title: 'Procedures index',
    createdBy: f.reviewerId,
  });
  resourceRevision = (
    await withTransaction(h.adminPool, (tx) =>
      tx.one<{ v: string }>('select row_version::text as v from core.object where id = $1', [
        resource,
      ]),
    )
  ).v;
}, 900_000);

afterAll(async () => {
  await h?.stop();
});

describe('the pack list and a pack review', () => {
  let packId: string;

  beforeAll(async () => {
    packId = await draft(drafter, pack('review.base', {}, true));
  });

  it('lists the pack for a reader who may read it, newest revision and who drafted it', async () => {
    const { status, body } = await api(approver, 'GET', '/qualification/packs');
    expect(status).toBe(200);
    expect(body['format']).toBe('kf-qualification-pack-list-v1');
    const listed = (body['packs'] as Record<string, unknown>[]).find((p) => p['packId'] === packId);
    expect(listed).toMatchObject({
      key: 'review.base',
      title: 'Pack review.base',
      state: 'draft',
      revision: 1,
      requirements: 1,
      ownerRole: 'technical_authority',
      closing: 'on_evidence',
      draftedBy: { personId: drafter.id, name: 'Reviewer' },
      draftedByReader: false,
      approvedBy: null,
      approvedAt: null,
    });
    const mine = await api(drafter, 'GET', '/qualification/packs');
    expect(
      (mine.body['packs'] as Record<string, unknown>[]).find((p) => p['packId'] === packId),
    ).toMatchObject({ draftedByReader: true });
  });

  it('shows what the pack requires, resources and scope by title', async () => {
    const { status, body } = await api(approver, 'GET', `/qualification/packs/${packId}`);
    expect(status).toBe(200);
    expect(body['format']).toBe('kf-qualification-pack-review-v1');
    expect(body['revisions']).toHaveLength(1);
    expect(body['requirements']).toEqual([
      expect.objectContaining({
        key: 'review.base.read',
        mode: 'acknowledge',
        acceptedBy: 'self',
        mandatory: true,
        scope: { objectId: scope, title: 'Bench rail programme' },
        resources: [
          {
            id: resource,
            revision: resourceRevision,
            authorityClass: 'normative',
            label: null,
            title: 'Procedures index',
          },
        ],
        via: null,
      }),
    ]);
  });

  it('hides the pack from a reader who may not read it, in the list and by id', async () => {
    expect((await api(outsider, 'GET', `/qualification/packs/${packId}`)).status).toBe(404);
    const { body } = await api(outsider, 'GET', '/qualification/packs');
    expect((body['packs'] as { packId: string }[]).map((p) => p.packId)).not.toContain(packId);
  });

  it('offers approval to another person with the authority, never to its drafter', async () => {
    expect((await api(approver, 'GET', `/qualification/packs/${packId}`)).body['approve']).toEqual({
      available: true,
      reason: null,
    });
    expect((await api(drafter, 'GET', `/qualification/packs/${packId}`)).body['approve']).toEqual({
      available: false,
      reason: 'drafted_by_reader',
    });
  });

  it('refuses the drafter, approves for the other person, and says who did', async () => {
    const refused = await api(drafter, 'POST', '/actions/approve_qualification_pack', {
      targetIds: [packId],
      idempotencyKey: `packs-${randomUUID()}`,
    });
    // The dispatcher's declared map answers first, before the act's own precondition.
    expect(refused.status).toBe(403);
    expect(refused.body['error']).toBe('separation_of_duty');

    const approved = await api(approver, 'POST', '/actions/approve_qualification_pack', {
      targetIds: [packId],
      idempotencyKey: `packs-${randomUUID()}`,
    });
    expect(approved.status).toBe(201);
    const { body } = await api(approver, 'GET', `/qualification/packs/${packId}`);
    expect(body['state']).toBe('approved');
    expect((body['revisions'] as Record<string, unknown>[])[0]).toMatchObject({
      draftedBy: { personId: drafter.id },
      approvedBy: { personId: approver.id, name: 'Ada Approver' },
      approvedByItsDrafter: false,
    });
    expect(body['approve']).toEqual({ available: false, reason: 'not_a_draft' });
    expect(body['assign']).toEqual({ available: true });
  });
});

describe('the database refuses a drafter approving their own revision (KF-QUAL-005)', () => {
  it('with the dispatcher’s separation-of-duty map and the precondition both removed', async () => {
    const packId = await draft(drafter, pack('review.db'));
    const options = fabricDispatcherOptions();
    const unguarded = createDispatcher(h.pool, {
      ...options,
      preconditions: { ...options.preconditions, approve_qualification_pack: async () => {} },
      separationOfDuty: {},
    });
    await expect(
      act(drafter, 'approve_qualification_pack', [packId], {}, unguarded),
    ).rejects.toThrow(/KF-QUAL-005/);
    // The same unguarded dispatcher approves for another person: the check is the drafter's.
    const done = await act(approver, 'approve_qualification_pack', [packId], {}, unguarded);
    expect(done.status).toBe('applied');
  });
});

describe('references a drafting surface reads', () => {
  it('gives each readable record at the revision the validator accepts', async () => {
    const { status, body } = await api(
      drafter,
      'GET',
      `/qualification/packs/references?id=${scope}&id=${resource}&id=not-an-id`,
    );
    expect(status).toBe(200);
    expect(body['format']).toBe('kf-qualification-pack-references-v1');
    const records = body['records'] as { id: string; revision: string }[];
    expect(records).toHaveLength(2);
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: scope,
          title: 'Bench rail programme',
          kind: 'initiative_project',
        }),
        expect.objectContaining({
          id: resource,
          title: 'Procedures index',
          kind: 'controlled_document',
          revision: resourceRevision,
        }),
      ]),
    );
    // What the reader may not read is not named, not even as missing.
    const outside = await api(
      outsider,
      'GET',
      `/qualification/packs/references?id=${scope}&id=${resource}`,
    );
    expect(outside.body['records']).toEqual([]);
    // Drafted at the revision given, it validates and is drafted.
    const document = pack('review.references');
    expect(validatePackDocument(document).problems).toEqual([]);
    expect(await draft(drafter, document)).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('an assigner who does not read the record they open', () => {
  it('gets the receipt naming it, and still cannot read it', async () => {
    const packId = await draft(drafter, pack('review.assign'));
    await act(approver, 'approve_qualification_pack', [packId], {});
    // The approver is not the person, the contact or a reviewer of this pack (self-accepted).
    const assigned = await act(approver, 'assign_qualification', [], {
      pack_id: packId,
      person_id: person.id,
      contact_person_id: contact.id,
    });
    const recordId = String(assigned.receipt?.['recordId']);
    expect(recordId).toMatch(/^[0-9a-f-]{36}$/);
    expect(assigned.receipt?.['packRevision']).toBe(1);
    expect((await api(approver, 'GET', `/qualification/records/${recordId}`)).status).toBe(404);
    expect((await api(person, 'GET', `/qualification/records/${recordId}`)).status).toBe(200);
  });
});

describe('accepting a record whose pack closes on acceptance', () => {
  it('is offered to its acceptor once nothing is missing, never to the person', async () => {
    const packId = await draft(
      drafter,
      pack('review.accept', { closing: 'on_acceptance', acceptor: 'role:technical_authority' }),
    );
    await act(approver, 'approve_qualification_pack', [packId], {});
    const recordId = String(
      (
        await act(drafter, 'assign_qualification', [], {
          pack_id: packId,
          person_id: person.id,
          contact_person_id: contact.id,
        })
      ).receipt?.['recordId'],
    );
    const offered = async (who: Who) =>
      (await api(who, 'GET', `/qualification/records/${recordId}/gestures`)).body['accept'];
    // Something is missing: nobody is offered it.
    expect(await offered(approver)).toEqual({ available: false });
    const acknowledged = await api(person, 'POST', `/qualification/records/${recordId}/credit`, {
      idempotencyKey: `packs-${randomUUID()}`,
      credits: [{ requirementKey: 'review.accept.read', evidenceObjectId: resource }],
    });
    expect(acknowledged.status).toBe(201);
    expect(await offered(approver)).toEqual({ available: true });
    expect(await offered(contact)).toEqual({ available: false });
    const accepted = await api(approver, 'POST', '/actions/accept_qualification', {
      targetIds: [recordId],
      idempotencyKey: `packs-${randomUUID()}`,
    });
    expect(accepted.status).toBe(201);
    const { body } = await api(person, 'GET', `/qualification/records/${recordId}`);
    expect(body['state']).toBe('qualified');
  });
});
