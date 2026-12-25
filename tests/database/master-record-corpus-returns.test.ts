/**
 * A corpus that returns to an earlier state makes that earlier claim the latest again (SAS §100.71,
 * closed by §100.98; ADR 0013; KF-SAS-RQ-111, RQ-112).
 *
 * A master record's identity is its corpus, so a compilation whose corpus is already claimed reuses
 * that claim and inserts nothing. The latest claim was chosen by `compiled_at` alone, so after a
 * reader's corpus went X → Y → X — an exclusion or a hold withheld one of their records, then was
 * released — the claim for X was reused and the claim for Y, compiled in between, stayed latest:
 *
 *   1. the database level: the latest claim after the release is still Y's
 *      (`latestMasterRecordClaim`, `content.latest_master_record`), and the context source refuses
 *      a disclosure bound to X's corpus;
 *   2. the Object View: `GET /objects/:id` answers 409 `master_record_stale`, and so does
 *      `POST /objects/:id/refresh` straight after compiling, and every GET after it.
 *
 * Written first against main at 3c745642, where both cases fail at the first assertion on the
 * latest claim. Then the shape of the fix: a reuse is recorded only when the reused claim is not
 * already the latest, the table is append-only and written under the act like the claim, and its
 * rows are read under the claim's own row security.
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryObjectStore } from '@kf/artifacts';
import { attestationFor, withTransaction, type Tx } from '@kf/database';
import {
  createDocumentActionAtoms,
  latestMasterRecord,
  latestMasterRecordClaim,
  masterRecordCurrency,
} from '@kf/documents';
import { createFabricDispatcher, createFabricTransactionalDispatcher } from '@kf/orchestrator';
import { loadProjectionDefinitions } from '@kf/projections';
import { registerObjectViewRoute } from '../../apps/api/src/routes/documents/object-view-route.js';
import type { DocumentRoutesOptions } from '../../apps/api/src/routes/documents/contracts.js';
import {
  bindContext,
  createObject,
  seedFixtures,
  startHarness,
  type Fixtures,
  type Harness,
} from './harness.js';
import { enrolPerson } from './people.js';

const DEFINITIONS = loadProjectionDefinitions(
  join(
    import.meta.dirname,
    '..',
    '..',
    'generated',
    'projections',
    'knowledge-fabric.projections.json',
  ),
);

interface Reader {
  readonly personId: string;
  readonly roleId: string;
}

let h: Harness;
let f: Fixtures;

const atoms = () =>
  createDocumentActionAtoms({
    store: new InMemoryObjectStore(),
    parser: {
      async parse() {
        return undefined;
      },
    },
  });

beforeAll(async () => {
  h = await startHarness();
  f = await seedFixtures(h.adminPool);
}, 240_000);

afterAll(async () => {
  await h?.stop();
});

async function enrol(name: string): Promise<Reader> {
  const person = await enrolPerson(h.adminPool, f, {
    name,
    assignments: [{ role: 'performer' }],
  });
  return { personId: person.personId, roleId: person.assignmentIds[0]! };
}

/** Bind `reader` as the API binds a person: their assignment, a ceiling, an attestation. */
async function bindAs(tx: Tx, reader: Reader, ceiling = 'restricted'): Promise<void> {
  const principal = {
    actorId: reader.personId,
    actingRoleId: reader.roleId,
    organizationId: f.organizationId,
    maxClassification: ceiling,
  };
  await tx.query('select core.bind_principal($1, $2, $3, $4, $5)', [
    reader.personId,
    reader.roleId,
    f.organizationId,
    ceiling,
    (await attestationFor(tx, principal)) ?? null,
  ]);
}

async function probe(title: string): Promise<string> {
  return createObject(h.adminPool, f, {
    type: 'decision_record',
    domain: 'engineering',
    state: 'draft',
    title,
    createdBy: f.performerId,
  });
}

/** The reader compiles their own record, as `POST /objects/:id/refresh` does. */
async function compile(reader: Reader): Promise<void> {
  const compiled = await createFabricDispatcher(
    h.pool,
    atoms(),
  )({
    actionType: 'compile_master_record',
    actorId: reader.personId,
    actingRoleId: reader.roleId,
    targetIds: [reader.personId],
    organizationId: f.organizationId,
    maxClassification: 'restricted',
    idempotencyKey: `corpus-returns-${randomUUID()}`,
    reason: `corpus returns suite ${randomUUID()}`,
  });
  expect(compiled.status).toBe('applied');
}

/** The reader's latest claim as every read surface selects it, read as the reader. */
async function latest(reader: Reader): Promise<{
  readonly id: string;
  readonly corpusDigest: string;
  readonly includes: (objectId: string) => boolean;
  readonly current: boolean;
}> {
  return withTransaction(h.pool, async (tx) => {
    await bindAs(tx, reader);
    const claim = await latestMasterRecordClaim(tx, reader.personId, f.organizationId);
    if (claim === undefined) throw new Error('no claim');
    const record = await latestMasterRecord(tx, reader.personId, f.organizationId);
    expect(record?.['id'], 'latestMasterRecord and latestMasterRecordClaim agree').toBe(claim.id);
    const members = await tx.query<{ object_id: string }>(
      `select object_id::text from content.master_record_item
        where master_record_id = $1 and item_state = 'included'`,
      [claim.id],
    );
    const currency = await masterRecordCurrency(
      tx,
      { personId: reader.personId, organizationId: f.organizationId },
      claim,
    );
    const ids = new Set(members.map((row) => row.object_id));
    return {
      id: claim.id,
      corpusDigest: claim.corpusDigest,
      includes: (objectId) => ids.has(objectId),
      current: currency.current,
    };
  });
}

async function claimsOf(reader: Reader): Promise<number> {
  const row = await withTransaction(h.adminPool, (tx) =>
    tx.one<{ n: number }>(
      'select count(*)::int as n from content.master_record where person_id = $1',
      [reader.personId],
    ),
  );
  return row.n;
}

async function reusesOf(reader: Reader): Promise<{ master_record_id: string }[]> {
  return withTransaction(h.adminPool, (tx) =>
    tx.query<{ master_record_id: string }>(
      `select master_record_id from content.master_record_reuse
        where person_id = $1 order by compiled_at, id`,
      [reader.personId],
    ),
  );
}

async function hold(objectId: string): Promise<void> {
  await withTransaction(h.adminPool, async (tx) => {
    await bindContext(tx, f, f.reviewerId);
    await tx.query(
      `insert into core.retention_hold (object_id, reason, placed_by) values ($1, $2, $3)`,
      [objectId, 'corpus returns suite: a hold withholds the record', f.reviewerId],
    );
  });
}

async function releaseHold(objectId: string): Promise<void> {
  await withTransaction(h.adminPool, async (tx) => {
    await bindContext(tx, f, f.reviewerId);
    await tx.query(
      'update core.retention_hold set released_at = now() where object_id = $1 and released_at is null',
      [objectId],
    );
  });
}

describe('a corpus that returns to an earlier state (database)', () => {
  it('makes the reused claim the latest, and the context source binds to it', async () => {
    const reader = await enrol('Corpus Returns Reader');
    const record = await probe('Corpus returns: a record withheld and released');

    await compile(reader);
    const first = await latest(reader);
    expect(first.includes(record)).toBe(true);

    // Withheld: the corpus moves, so the compilation records a second claim, newer.
    await hold(record);
    await compile(reader);
    const withheld = await latest(reader);
    expect(withheld.id).not.toBe(first.id);
    expect(withheld.includes(record)).toBe(false);

    // Released: the corpus is the first one again, and the compilation reuses the first claim.
    await releaseHold(record);
    await compile(reader);
    expect(await claimsOf(reader), 'one claim per corpus (ADR 0013)').toBe(2);
    const returned = await latest(reader);
    expect(returned.id, 'the latest claim is the one the last compilation reused').toBe(first.id);
    expect(returned.includes(record)).toBe(true);
    expect(returned.current).toBe(true);

    // The context source binds a disclosure to the latest claim's corpus, in the database.
    const disclosed = await withTransaction(h.pool, async (tx) => {
      await bindAs(tx, reader);
      return tx.one<{ id: string }>(
        `select search.record_context_disclosure(
                  'retrieve', null, $1, null, null, null, $2, 0, 0) as id`,
        [first.corpusDigest, 'e'.repeat(64)],
      );
    });
    expect(disclosed.id).toMatch(/^[0-9a-f-]{36}$/);
    await expect(
      withTransaction(h.pool, async (tx) => {
        await bindAs(tx, reader);
        await tx.query(
          `select search.record_context_disclosure(
                    'retrieve', null, $1, null, null, null, $2, 0, 0)`,
          [withheld.corpusDigest, 'e'.repeat(64)],
        );
      }),
    ).rejects.toThrow(/is not the bound person's current master record/);

    // One reuse, of the first claim. Compiling again over the same corpus reuses the claim that
    // is already latest, which records nothing: a refresh over an unchanged corpus adds no row.
    expect((await reusesOf(reader)).map((row) => row.master_record_id)).toEqual([first.id]);
    await compile(reader);
    expect((await latest(reader)).id).toBe(first.id);
    expect(await reusesOf(reader)).toHaveLength(1);

    // And back again: withheld once more, the second claim is reused, and it is the latest.
    await hold(record);
    await compile(reader);
    expect((await latest(reader)).id).toBe(withheld.id);
    expect((await reusesOf(reader)).map((row) => row.master_record_id)).toEqual([
      first.id,
      withheld.id,
    ]);
    await releaseHold(record);
    await compile(reader);
    expect((await latest(reader)).id).toBe(first.id);
    expect(await claimsOf(reader)).toBe(2);
  }, 300_000);

  it('answers which claim was latest at a moment, reuses included', async () => {
    const reader = await enrol('Corpus Returns Historian');
    const record = await probe('Corpus returns: the record a cursor remembers');
    const at = async () =>
      (
        await withTransaction(h.adminPool, (tx) =>
          tx.one<{ now: Date }>('select clock_timestamp() as now'),
        )
      ).now;
    const latestAt = (when: Date | null) =>
      withTransaction(h.pool, async (tx) => {
        await bindAs(tx, reader);
        return (
          await tx.one<{ id: string | null }>(
            'select content.latest_master_record($1, $2, null, $3) as id',
            [reader.personId, f.organizationId, when],
          )
        ).id;
      });

    await compile(reader);
    const first = (await latest(reader)).id;
    await hold(record);
    await compile(reader);
    const second = (await latest(reader)).id;
    const beforeReturn = await at();
    await releaseHold(record);
    await compile(reader);

    expect(await latestAt(beforeReturn)).toBe(second);
    expect(await latestAt(null)).toBe(first);
    expect(await latestAt(await at())).toBe(first);
  }, 300_000);

  it('keeps reuses append-only, written only under the compiling act, and read like the claim', async () => {
    const reader = await enrol('Corpus Returns Auditor');
    const record = await probe('Corpus returns: the record the auditor reads');
    await compile(reader);
    const first = await latest(reader);
    await hold(record);
    await compile(reader);
    await releaseHold(record);
    await compile(reader);
    const [reuse] = await withTransaction(h.adminPool, (tx) =>
      tx.query<{ id: string; recorded_by: string; recorded_by_action: string }>(
        `select id, recorded_by, recorded_by_action from content.master_record_reuse
          where person_id = $1`,
        [reader.personId],
      ),
    );
    expect(reuse?.recorded_by).toBe(reader.personId);

    // Recorded by the compiling act, which the ledger holds.
    const act = await withTransaction(h.adminPool, (tx) =>
      tx.one<{ action_type: string; actor_id: string }>(
        'select action_type, actor_id from core.action where id = $1',
        [reuse!.recorded_by_action],
      ),
    );
    expect(act).toEqual({ action_type: 'compile_master_record', actor_id: reader.personId });

    // Append-only, even for the owner.
    for (const statement of [
      'update content.master_record_reuse set compiled_at = now() where id = $1',
      'delete from content.master_record_reuse where id = $1',
    ]) {
      await expect(
        withTransaction(h.adminPool, (tx) => tx.query(statement, [reuse!.id])),
      ).rejects.toThrow(/append-only/);
    }

    // No reuse outside an act in progress: a bound reader cannot make an older claim latest.
    await expect(
      withTransaction(h.pool, async (tx) => {
        await bindAs(tx, reader);
        await tx.query(
          `insert into content.master_record_reuse
             (master_record_id, person_id, organization_id, compiled_at, recorded_by,
              recorded_by_action)
           values ($1, $2, $3, now(), $2, $4)`,
          [first.id, reader.personId, f.organizationId, reuse!.recorded_by_action],
        );
      }),
    ).rejects.toThrow(/master_record_reuse must be performed by an act/);

    // A reuse names a claim of the person and organization it says: the key refuses another's.
    await expect(
      withTransaction(h.adminPool, (tx) =>
        tx.query(
          `insert into content.master_record_reuse
             (master_record_id, person_id, organization_id, compiled_at, recorded_by,
              recorded_by_action)
           values ($1, $2, $3, now(), $2, $4)`,
          [first.id, f.performerId, f.organizationId, f.clearanceActionId],
        ),
      ),
    ).rejects.toThrow(/master_record_reuse_claim|foreign key/);

    // Read as the claim is read: by its organization at or above its ceiling, and by the backup.
    const seen = async (ceiling: string) =>
      withTransaction(h.pool, async (tx) => {
        await bindAs(tx, reader, ceiling);
        return (
          await tx.query('select 1 from content.master_record_reuse where id = $1', [reuse!.id])
        ).length;
      });
    expect(await seen('restricted')).toBe(1);
    expect(await seen('confidential')).toBe(0);
    const backup = await withTransaction(h.adminPool, async (tx) => {
      await tx.query('set local role kf_backup');
      return (
        await tx.query('select 1 from content.master_record_reuse where id = $1', [reuse!.id])
      ).length;
    });
    expect(backup).toBe(1);
  }, 300_000);
});

describe('a corpus that returns to an earlier state (Object View)', () => {
  function routeFor(reader: Reader): DocumentRoutesOptions {
    return {
      pool: h.pool,
      projections: DEFINITIONS,
      identify: async () => ({
        actorId: reader.personId,
        actingRoleId: reader.roleId,
        organizationId: f.organizationId,
        maxClassification: 'restricted',
        authentication: { authenticatedAt: undefined, assuranceLevel: undefined, methods: [] },
      }),
      store: undefined,
      preflightInTransaction: async () => undefined,
      executeInTransaction: createFabricTransactionalDispatcher(atoms()),
    };
  }

  async function view(
    reader: Reader,
    method: 'GET' | 'POST',
    id: string,
  ): Promise<{ status: number; error: unknown }> {
    const app = Fastify({ logger: false });
    registerObjectViewRoute(app, routeFor(reader));
    await app.ready();
    try {
      const response = await app.inject({
        method,
        url: method === 'GET' ? `/objects/${id}` : `/objects/${id}/refresh`,
      });
      return {
        status: response.statusCode,
        error: (response.json() as Record<string, unknown>)['error'],
      };
    } finally {
      await app.close();
    }
  }

  it('serves the view after the refresh that follows a released exclusion', async () => {
    const reader = await enrol('Corpus Returns Viewer');
    const record = await probe('Corpus returns: the record an exclusion withheld');
    const exclusionId = randomUUID();

    expect((await view(reader, 'POST', record)).status).toBe(200);
    const first = await latest(reader);

    // An exclusion withholds the record from this reader: their corpus moves, the view says so,
    // and the refresh compiles the second claim, without the record.
    await withTransaction(h.adminPool, async (tx) => {
      await bindContext(tx, f, f.reviewerId);
      await tx.query(
        `insert into content.person_entitlement_exclusion
           (id, subject_id, organization_id, object_id, reason_class, reason, authorizer,
            created_by_action)
         values ($1, $2, $3, $4, 'exclusion', $5, $6, $7)`,
        [
          exclusionId,
          reader.personId,
          f.organizationId,
          record,
          'corpus returns suite: an exclusion withholds the record',
          f.reviewerId,
          f.clearanceActionId,
        ],
      );
    });
    expect(await view(reader, 'GET', record)).toEqual({
      status: 409,
      error: 'master_record_stale',
    });
    // The refresh compiles the claim without the record, and the record is then not in the view.
    expect(await view(reader, 'POST', record)).toEqual({ status: 404, error: 'not_found' });
    const withheld = await latest(reader);
    expect(withheld.id).not.toBe(first.id);
    expect(withheld.includes(record)).toBe(false);
    expect(withheld.current).toBe(true);

    // Released by its act: the corpus is the first one again.
    const released = await createFabricDispatcher(
      h.adminPool,
      atoms(),
    )({
      actionType: 'release_person_entitlement_exclusion',
      actorId: f.reviewerId,
      actingRoleId: f.reviewerRoleId,
      targetIds: [record],
      organizationId: f.organizationId,
      maxClassification: 'restricted',
      idempotencyKey: `corpus-returns-release-${exclusionId}`,
      payload: { exclusion_id: exclusionId },
      reason: 'corpus returns suite: the exclusion is released',
    });
    expect(released.status).toBe('applied');

    // The second claim is stale now, and the view says so.
    expect(await view(reader, 'GET', record)).toEqual({
      status: 409,
      error: 'master_record_stale',
    });
    // The refresh compiles: the corpus is the first claim's, which it reuses, and the view is
    // served over it. Before the fix this answered 409 master_record_stale, as did every GET.
    expect(await view(reader, 'POST', record)).toEqual({ status: 200, error: undefined });
    expect(await view(reader, 'GET', record)).toEqual({ status: 200, error: undefined });
    const after = await latest(reader);
    expect(after.id).toBe(first.id);
    expect(after.includes(record)).toBe(true);
  }, 300_000);
});
