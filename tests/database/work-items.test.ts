/**
 * KF-ADR-0044: work items, against a real database, through the fabric dispatcher every surface
 * uses.
 *
 *   1. The lifecycle: open → close → reopen → close, each one act, with the close whole while the
 *      item is closed and cleared when it is reopened; the receipt names the item as `KEY-N`.
 *   2. Every refusal the acts make is a 422 with a sentence naming what is missing, never a 500:
 *      evidence for fixed and wont_fix, a duplicate's target (and its list), a withdrawal's and a
 *      reopening's reason, and the independent close of a category A item by its own filer.
 *   3. Numbers stay unique when many items are opened on one list at once.
 *   4. Visibility: a public list's items are read by every member with no grant; a restricted
 *      list's are not, until one grant on the list covers them; its creator reads it from the act
 *      that made it; another organization reads none of it. A grant on a list names its items for
 *      the master-record currency.
 *   5. An agent acting for a person opens and closes in one call each, and cannot create a list —
 *      refused by the act, and by the database when the act forgets (KF-WORK-001). An item
 *      classified below its list is refused by the database (KF-WORK-002).
 *   6. A duplicate never leaves a defect with no open item: a duplicate of a duplicate is recorded
 *      against the chain's root; closing an item as a duplicate of its own duplicate is refused,
 *      also when two people do it to each other at the same moment; a loop already on record is
 *      refused by name; a duplicate of an item closed as fixed is allowed, and its receipt says so.
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ActionRejected,
  createDispatcher,
  type ActionMaterializer,
  type ActionRequest,
} from '@kf/actions';
import { readGranted } from '@kf/authorization';
import { attestationFor, issueAttestation, withTransaction, type Tx } from '@kf/database';
import { createFabricDispatcher, fabricDispatcherOptions } from '@kf/orchestrator';
import { createControlledObject } from '@kf/record-atoms';
import { actionRejectionBody } from '../../apps/api/src/routes/actions/errors.js';
import { reportRows } from '../../apps/api/src/routes/work-items/queries.js';
import { buildReport } from '../../apps/api/src/routes/work-items/report.js';
import { runDeclareAgent } from '../../apps/api/src/admin/declare-agent.js';
import { bindReader, seedFixtures, startHarness, type Fixtures, type Harness } from './harness.js';
import { enrolPerson } from './people.js';

const AGENT = 'work-items-agent';

let h: Harness;
let f: Fixtures;
let elsewhere: Fixtures;
let execute: ReturnType<typeof createFabricDispatcher>;

interface Person {
  readonly personId: string;
  readonly roleId: string;
}
/** Org-wide members whose role reads only what is `public`; cleared to restricted. */
let creator: Person;
let member: Person;
let filer: Person;

let soma: string; // a public list, created by the reviewer
let sec: string; // a restricted list, created by `creator`
let secItem: string;

const reviewer = (): Person => ({ personId: f.reviewerId, roleId: f.reviewerRoleId });

function request(
  who: Person,
  actionType: string,
  targetIds: readonly string[],
  payload: Record<string, unknown> = {},
  reason?: string,
): ActionRequest {
  return {
    actionType,
    actorId: who.personId,
    actingRoleId: who.roleId,
    organizationId: f.organizationId,
    maxClassification: 'restricted',
    targetIds,
    payload: payload as NonNullable<ActionRequest['payload']>,
    idempotencyKey: `work-items-${randomUUID()}`,
    ...(reason === undefined ? {} : { reason }),
  };
}

const act = (
  who: Person,
  actionType: string,
  targetIds: readonly string[],
  payload: Record<string, unknown> = {},
  reason?: string,
) => execute(request(who, actionType, targetIds, payload, reason));

/** What every surface receives for a refused act: the refusal, and the HTTP status it maps to. */
async function refusal(
  promise: Promise<unknown>,
): Promise<{ status: number; failure: string; message: string }> {
  try {
    await promise;
  } catch (error: unknown) {
    if (!(error instanceof ActionRejected)) throw error;
    const body = actionRejectionBody(error);
    return { status: body!.status, failure: error.failure, message: error.message };
  }
  throw new Error('expected a refusal; the act was applied');
}

async function createList(who: Person, key: string, extra: Record<string, unknown> = {}) {
  const result = await act(who, 'create_work_list', [], {
    key,
    title: `${key} findings`,
    ...extra,
  });
  return result.objectIds[0]!;
}

async function openItem(who: Person, list: string, payload: Record<string, unknown>) {
  const result = await act(who, 'open_work_item', [list], payload);
  return { id: result.objectIds.find((id) => id !== list)!, receipt: result.receipt };
}

const itemRow = (id: string) =>
  withTransaction(h.adminPool, (tx) =>
    tx.one<{
      number: number;
      state: string;
      classification: string;
      resolution: string | null;
      closing_evidence: string | null;
      closing_reason: string | null;
      duplicate_of: string | null;
      closed_by: string | null;
      category: string;
      title: string;
    }>(
      `select i.number, o.lifecycle_state as state, o.classification, i.resolution,
              i.closing_evidence, i.closing_reason, i.duplicate_of, i.closed_by, i.category,
              o.title
         from work.work_item i join core.object o on o.id = i.id where i.id = $1`,
      [id],
    ),
  );

/** Bind `who` as the application would for a read, and ask the API's read gate. */
async function reads(who: Person, objectId: string, org: Fixtures = f): Promise<boolean> {
  return withTransaction(h.pool, async (tx: Tx) => {
    await tx.query('select core.bind_principal($1, $2, $3, $4, $5)', [
      who.personId,
      who.roleId,
      org.organizationId,
      'restricted',
      (await attestationFor(tx, {
        actorId: who.personId,
        actingRoleId: who.roleId,
        organizationId: org.organizationId,
        maxClassification: 'restricted',
      })) ?? null,
    ]);
    return readGranted(tx, { actorId: who.personId, organizationId: org.organizationId }, objectId);
  });
}

async function enrol(name: string): Promise<Person> {
  const person = await enrolPerson(h.adminPool, f, {
    name,
    assignments: [{ role: 'performer', classificationCeiling: 'public' }],
  });
  return { personId: person.personId, roleId: person.assignmentIds[0]! };
}

beforeAll(async () => {
  h = await startHarness();
  f = await seedFixtures(h.adminPool);
  elsewhere = await seedFixtures(h.adminPool);
  execute = createFabricDispatcher(h.pool);
  await runDeclareAgent(h.adminPool, {
    clientId: AGENT,
    declaredBy: f.reviewerId,
    reason: 'an agent that files and closes work items under test',
    withdraw: false,
  });
  creator = await enrol('Ines Creator');
  member = await enrol('Marc Member');
  filer = await enrol('Fatou Filer');
  soma = await createList(reviewer(), 'SOMA');
  sec = await createList(creator, 'SEC', { classification: 'restricted' });
  secItem = (await openItem(creator, sec, { title: 'Isolation barrier creepage' })).id;
}, 240_000);

afterAll(async () => {
  await h?.stop();
});

describe('a work item moves open ⇄ closed, one act per move', () => {
  it('opens, closes, reopens and closes again', async () => {
    const opened = await openItem(member, soma, {
      title: 'Ch 3 noise above floor',
      category: 'B',
      location: 'AFE board rev B, U4',
      evidence: 'MEASURED: 2.9 µV RMS',
    });
    expect(opened.receipt).toMatchObject({ key: 'SOMA', state: 'open' });
    const ref = opened.receipt!['ref'] as string;
    expect(ref).toMatch(/^SOMA-\d+$/);
    expect(await itemRow(opened.id)).toMatchObject({
      state: 'open',
      classification: 'public',
      resolution: null,
      category: 'B',
    });

    const closed = await act(member, 'close_work_item', [opened.id], {
      evidence: 'MEASURED: 1.8 µV RMS after the ground-pour fix',
    });
    expect(closed.receipt).toMatchObject({ ref, state: 'closed' });
    expect(await itemRow(opened.id)).toMatchObject({
      state: 'closed',
      resolution: 'fixed',
      closing_evidence: 'MEASURED: 1.8 µV RMS after the ground-pour fix',
      closed_by: member.personId,
    });

    await act(reviewer(), 'reopen_work_item', [opened.id], {}, 'noise is back on board 2');
    expect(await itemRow(opened.id)).toMatchObject({
      state: 'open',
      resolution: null,
      closing_evidence: null,
      closed_by: null,
    });

    await act(reviewer(), 'close_work_item', [opened.id], {
      resolution: 'wont_fix',
      evidence: 'DESIGN: board 2 is retired at rev C',
    });
    expect(await itemRow(opened.id)).toMatchObject({
      state: 'closed',
      resolution: 'wont_fix',
      closed_by: f.reviewerId,
    });
  });

  it('updates fields and takes a note-only update as a comment', async () => {
    const { id } = await openItem(member, soma, { title: 'Connector pinout unclear' });
    await act(member, 'update_work_item', [id], { title: 'J2 pinout unclear', category: 'c' });
    expect(await itemRow(id)).toMatchObject({ title: 'J2 pinout unclear', category: 'C' });
    const noted = await act(member, 'update_work_item', [id], { note: 'Asked the vendor.' });
    const recorded = await withTransaction(h.adminPool, (tx) =>
      tx.one<{ note: string }>(
        `select parameters->>'note' as note from core.action where id = $1`,
        [noted.actionId],
      ),
    );
    expect(recorded.note).toBe('Asked the vendor.');
  });
});

describe('the report’s Latest is the newest act that carries text', () => {
  it('shows a reopened item its reason, and a later note replaces it', async () => {
    const { id } = await openItem(member, soma, { title: 'Latest line probe' });
    const latest = async () => {
      const rows = await withTransaction(h.adminPool, (tx) => reportRows(tx, soma));
      const report = buildReport({ key: 'SOMA', title: 'T' }, rows, new Date());
      return report.openItems.find(
        (i) => i.ref === `SOMA-${String(rows.find((r) => r.id === id)!.number)}`,
      )!.latest;
    };
    expect(await latest()).toBeNull();
    await act(member, 'update_work_item', [id], { note: 'first look' });
    expect((await latest())!.text).toBe('noted: first look');
    await act(member, 'close_work_item', [id], { evidence: 'MEASURED: fixed' });
    await act(reviewer(), 'reopen_work_item', [id], {}, 'wrong pin');
    expect((await latest())!.text).toBe('reopened it: wrong pin');
    await act(member, 'update_work_item', [id], { category: 'a' });
    expect((await latest())!.text).toBe('reopened it: wrong pin');
    await act(member, 'update_work_item', [id], { note: 'pin 3 rechecked' });
    expect((await latest())!.text).toBe('noted: pin 3 rechecked');
  });
});

describe('every refusal is a 422 that says what is missing', () => {
  let item: string;
  let ref: string;

  beforeAll(async () => {
    const opened = await openItem(member, soma, { title: 'Refusal subject', category: 'B' });
    item = opened.id;
    ref = opened.receipt!['ref'] as string;
  });

  it('refuses fixed and wont_fix without evidence', async () => {
    for (const resolution of ['fixed', 'wont_fix']) {
      const refused = await refusal(act(member, 'close_work_item', [item], { resolution }));
      expect(refused).toMatchObject({ status: 422, failure: 'precondition_failed' });
      expect(refused.message).toContain(`Closing ${ref} as`);
      expect(refused.message).toContain('needs evidence');
    }
    expect((await itemRow(item)).state).toBe('open');
  });

  it('refuses a duplicate with no target, or one in another list', async () => {
    const none = await refusal(act(member, 'close_work_item', [item], { resolution: 'duplicate' }));
    expect(none).toMatchObject({ status: 422 });
    expect(none.message).toContain('needs duplicate_of');

    const other = await openItem(reviewer(), await createList(reviewer(), 'OTHER'), {
      title: 'In another list',
    });
    for (const target of [other.receipt!['ref'], other.id]) {
      const across = await refusal(
        act(member, 'close_work_item', [item], { resolution: 'duplicate', duplicate_of: target }),
      );
      expect(across).toMatchObject({ status: 422 });
      expect(across.message).toContain(`${ref} can only duplicate an item in SOMA`);
    }
    expect((await itemRow(item)).state).toBe('open');
  });

  it('closes as a duplicate of an item in the same list, named by its number', async () => {
    const original = await openItem(member, soma, { title: 'The original finding' });
    const copy = await openItem(member, soma, { title: 'The same finding again' });
    await act(member, 'close_work_item', [copy.id], {
      resolution: 'duplicate',
      duplicate_of: String((await itemRow(original.id)).number),
    });
    expect(await itemRow(copy.id)).toMatchObject({
      resolution: 'duplicate',
      duplicate_of: original.id,
    });
  });

  it('refuses a withdrawal without a reason', async () => {
    const refused = await refusal(
      act(member, 'close_work_item', [item], { resolution: 'withdrawn' }),
    );
    expect(refused).toMatchObject({ status: 422 });
    expect(refused.message).toContain(`Withdrawing ${ref} needs a reason`);
  });

  it('refuses a reopening without a reason', async () => {
    const { id } = await openItem(member, soma, { title: 'Closed, then reopened bare' });
    await act(member, 'close_work_item', [id], { evidence: 'MEASURED: fixed on bench 3' });
    const refused = await refusal(act(member, 'reopen_work_item', [id]));
    expect(refused).toMatchObject({ status: 422 });
    expect(refused.message).toMatch(/^Reopening SOMA-\d+ needs a reason/);
    expect((await itemRow(id)).state).toBe('closed');
  });

  it('refuses the filer closing their own category A item as fixed, and lets another', async () => {
    const { id } = await openItem(filer, soma, {
      title: 'Defib protection missing',
      category: 'A',
    });
    const refused = await refusal(
      act(filer, 'close_work_item', [id], { evidence: 'DESIGN: TVS added on sheet 4' }),
    );
    expect(refused).toMatchObject({ status: 422 });
    expect(refused.message).toBe(
      'Category A needs someone other than Fatou Filer to close it as fixed.',
    );
    expect((await itemRow(id)).state).toBe('open');
    await act(member, 'close_work_item', [id], { evidence: 'DESIGN: TVS added on sheet 4' });
    expect(await itemRow(id)).toMatchObject({ state: 'closed', closed_by: member.personId });
  });

  it('answers not found for a list the actor cannot read', async () => {
    const refused = await refusal(act(member, 'open_work_item', [sec], { title: 'Peek' }));
    expect(refused).toMatchObject({ status: 404, failure: 'object_not_visible' });
  });
});

describe('a duplicate never leaves its defect with no open item', () => {
  const refOf = (opened: { receipt?: Readonly<Record<string, unknown>> | undefined }) =>
    opened.receipt!['ref'] as string;
  const dup = (who: Person, id: string, of: string) =>
    act(who, 'close_work_item', [id], { resolution: 'duplicate', duplicate_of: of });

  it('records a duplicate of a duplicate against the root, and the receipt names it', async () => {
    const root = await openItem(member, soma, { title: 'Chain root' });
    const middle = await openItem(member, soma, { title: 'Chain middle' });
    const last = await openItem(member, soma, { title: 'Chain last' });
    await dup(member, middle.id, refOf(root));
    const closed = await dup(member, last.id, refOf(middle));
    expect((await itemRow(last.id)).duplicate_of).toBe(root.id);
    expect(closed.receipt).toMatchObject({
      ref: refOf(last),
      state: 'closed',
      duplicateOf: refOf(root),
      duplicateOfState: 'open',
      duplicateOfResolution: null,
    });
  });

  it('refuses closing an item as a duplicate of its own duplicate: one must stay open', async () => {
    const a = await openItem(member, soma, { title: 'Cycle A' });
    const b = await openItem(member, soma, { title: 'Cycle B' });
    await dup(member, a.id, refOf(b));
    const refused = await refusal(dup(member, b.id, refOf(a)));
    expect(refused).toMatchObject({ status: 422, failure: 'precondition_failed' });
    expect(refused.message).toBe(
      `${refOf(a)} is already closed as a duplicate of ${refOf(b)}; one of them must stay open.`,
    );
    expect((await itemRow(b.id)).state).toBe('open');
  });

  it('refuses the cycle through a longer chain too, naming the items between', async () => {
    // x repeats y while y is open; then y is closed as a duplicate of z: x → y → z.
    const x = await openItem(member, soma, { title: 'Long cycle X' });
    const y = await openItem(member, soma, { title: 'Long cycle Y' });
    const z = await openItem(member, soma, { title: 'Long cycle Z' });
    await dup(member, x.id, refOf(y));
    await dup(member, y.id, refOf(z));
    const refused = await refusal(dup(member, z.id, refOf(x)));
    expect(refused.message).toBe(
      `${refOf(x)} is already closed as a duplicate of ${refOf(z)} (through ${refOf(y)}); ` +
        'one of them must stay open.',
    );
    expect((await itemRow(z.id)).state).toBe('open');
  });

  it('refuses one of two people closing each item as a duplicate of the other at once', async () => {
    for (let round = 0; round < 4; round += 1) {
      const a = await openItem(member, soma, { title: `Race pair ${String(round)} A` });
      const b = await openItem(member, soma, { title: `Race pair ${String(round)} B` });
      const settled = await Promise.allSettled([
        dup(member, a.id, refOf(b)),
        dup(reviewer(), b.id, refOf(a)),
      ]);
      expect(settled.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = settled.find((s) => s.status === 'rejected')!;
      expect((failed.reason as Error).message).toMatch(/one of them must stay open\.$/);
      const states = [(await itemRow(a.id)).state, (await itemRow(b.id)).state].sort();
      expect(states).toEqual(['closed', 'open']);
    }
  });

  it('refuses a duplicate of items already closed as duplicates of one another', async () => {
    // A loop from before the rule, planted as it was recorded: two items closed as each other's
    // duplicate.
    const p = await openItem(member, soma, { title: 'Old loop P' });
    const q = await openItem(member, soma, { title: 'Old loop Q' });
    await act(member, 'close_work_item', [p.id], { evidence: 'MEASURED: planted for the loop' });
    await act(member, 'close_work_item', [q.id], { evidence: 'MEASURED: planted for the loop' });
    await withTransaction(h.adminPool, async (tx) => {
      await tx.query("set local session_replication_role = 'replica'");
      await tx.query(
        `update work.work_item set resolution = 'duplicate',
                duplicate_of = case id when $1::uuid then $2::uuid else $1::uuid end
          where id in ($1, $2)`,
        [p.id, q.id],
      );
    });
    const newer = await openItem(member, soma, { title: 'Joins the old loop' });
    const refused = await refusal(dup(member, newer.id, refOf(p)));
    expect(refused).toMatchObject({ status: 422 });
    expect(refused.message).toBe(
      `${refOf(p)} and ${refOf(q)} are closed as duplicates of one another, so none of them is ` +
        'open; reopen one of them first.',
    );
  });

  it('allows a duplicate of an item closed as fixed, and the receipt says it is closed', async () => {
    const fixed = await openItem(member, soma, { title: 'Fixed before its copy came' });
    await act(member, 'close_work_item', [fixed.id], { evidence: 'MEASURED: fixed on bench 2' });
    const copy = await openItem(member, soma, { title: 'The copy' });
    const closed = await dup(member, copy.id, refOf(fixed));
    expect((await itemRow(copy.id)).duplicate_of).toBe(fixed.id);
    expect(closed.receipt).toMatchObject({
      duplicateOf: refOf(fixed),
      duplicateOfState: 'closed',
      duplicateOfResolution: 'fixed',
    });
  });
});

describe('numbers are per list and unique under concurrent opens', () => {
  it('draws a distinct number for each of many simultaneous opens', async () => {
    const list = await createList(reviewer(), 'RACE');
    const opened = await Promise.all(
      Array.from({ length: 12 }, (_, i) => openItem(member, list, { title: `Race ${String(i)}` })),
    );
    const numbers = await Promise.all(opened.map(async (o) => (await itemRow(o.id)).number));
    expect([...numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    const next = await withTransaction(h.adminPool, (tx) =>
      tx.one<{ next_number: number }>('select next_number from work.work_list where id = $1', [
        list,
      ]),
    );
    expect(next.next_number).toBe(13);
  });
});

describe('visibility: items take their list’s classification, and a grant on a list covers them', () => {
  it('lets a member read a public list’s items with no grant', async () => {
    const { id } = await openItem(reviewer(), soma, { title: 'Visible to all members' });
    expect(await reads(member, soma)).toBe(true);
    expect(await reads(member, id)).toBe(true);
  });

  it('keeps a restricted list’s item from a member without a grant', async () => {
    expect((await itemRow(secItem)).classification).toBe('restricted');
    expect(await reads(member, sec)).toBe(false);
    expect(await reads(member, secItem)).toBe(false);
  });

  it('does not make an internal list invite-only: a role covering internal reads it with no grant', async () => {
    // Pins KF-ADR-0044's real behaviour. Organization-wide reading comes from role assignments,
    // capped by their ceiling; a list's classification is not a membership list.
    const internalList = await createList(creator, 'INT', { classification: 'internal' });
    const internalItem = (await openItem(creator, internalList, { title: 'Sensitive-looking' })).id;
    expect((await itemRow(internalItem)).classification).toBe('internal');

    const capped = await enrolPerson(h.adminPool, f, {
      name: 'Ida Internal',
      assignments: [{ role: 'performer', classificationCeiling: 'internal' }],
    });
    const uncapped = await enrolPerson(h.adminPool, f, {
      name: 'Nils Nolimit',
      assignments: [{ role: 'performer' }], // a null ceiling caps nothing
    });
    for (const p of [capped, uncapped]) {
      const who = { personId: p.personId, roleId: p.assignmentIds[0]! };
      expect(await reads(who, internalList), p.personId).toBe(true);
      expect(await reads(who, internalItem), p.personId).toBe(true);
    }
    // The public-ceiling member, with no grant on the list, still cannot.
    expect(await reads(member, internalList)).toBe(false);
    expect(await reads(member, internalItem)).toBe(false);
    // A ceiling of internal does not reach a restricted list.
    const cappedWho = { personId: capped.personId, roleId: capped.assignmentIds[0]! };
    expect(await reads(cappedWho, sec)).toBe(false);
    expect(await reads(cappedWho, secItem)).toBe(false);
  });

  it('lets the list’s creator read it and its items, from the act that made it', async () => {
    expect(await reads(creator, sec)).toBe(true);
    expect(await reads(creator, secItem)).toBe(true);
  });

  it('lets one grant on the restricted list cover its items, then and later', async () => {
    const before = await namingWrites(secItem);
    await act(
      creator,
      'grant_access',
      [sec],
      { principal_kind: 'person', principal_id: member.personId, capability: 'read' },
      'Marc joins the isolation review',
    );
    // The grant names the list's items for every compiled reading (work_list_grant_names_items).
    expect(await namingWrites(secItem)).toBe(before + 1);
    expect(await reads(member, sec)).toBe(true);
    expect(await reads(member, secItem)).toBe(true);
    const later = await openItem(creator, sec, { title: 'Filed after the grant' });
    expect(await reads(member, later.id)).toBe(true);
    // And the member, now able to read it, can work it.
    await act(member, 'update_work_item', [later.id], { note: 'Checked against IEC 60601-1.' });
  });

  it('shows another organization none of it', async () => {
    const outsider = { personId: elsewhere.performerId, roleId: elsewhere.performerRoleId };
    const { id } = await openItem(reviewer(), soma, { title: 'Not for the neighbours' });
    for (const object of [soma, id, sec, secItem]) {
      expect(await reads(outsider, object, elsewhere), object).toBe(false);
    }
    const refused = await refusal(
      execute({
        ...request(outsider, 'open_work_item', [soma], { title: 'From outside' }),
        organizationId: elsewhere.organizationId,
      }),
    );
    expect(refused).toMatchObject({ status: 404, failure: 'object_not_visible' });
  });
});

/** Master-record input writes that name `objectId`: one per transaction that named it. */
const namingWrites = (objectId: string) =>
  withTransaction(h.adminPool, async (tx) =>
    Number(
      (
        await tx.one<{ n: string }>(
          'select count(*)::text as n from content.master_record_input_write where object_id = $1',
          [objectId],
        )
      ).n,
    ),
  );

describe('an agent acting for a person', () => {
  const asAgent = async (who: Person, req: ActionRequest) =>
    execute({
      ...req,
      attestation: await withTransaction(h.attestorPool, (tx) =>
        issueAttestation(
          tx,
          {
            actorId: who.personId,
            actingRoleId: who.roleId,
            organizationId: f.organizationId,
            maxClassification: 'restricted',
          },
          undefined,
          { agentClientId: AGENT, authorizedParty: AGENT },
        ),
      ),
    });

  it('opens and closes in one call each, recorded with its participation', async () => {
    const opened = await asAgent(
      member,
      request(member, 'open_work_item', [soma], { title: 'Filed by the agent' }),
    );
    const id = opened.objectIds.find((o) => o !== soma)!;
    const closed = await asAgent(
      member,
      request(member, 'close_work_item', [id], { evidence: 'MEASURED: rail at 3.30 V' }),
    );
    expect((await itemRow(id)).state).toBe('closed');
    const participation = await withTransaction(h.adminPool, (tx) =>
      tx.query<{ agent_participation: string | null }>(
        'select agent_participation from core.action where id = any($1::uuid[]) order by id',
        [[opened.actionId, closed.actionId]],
      ),
    );
    expect(participation.map((row) => row.agent_participation)).toEqual([AGENT, AGENT]);
  });

  it('cannot create a list: refused by the act', async () => {
    const refused = await refusal(
      asAgent(member, request(member, 'create_work_list', [], { key: 'AGENT', title: 'Mine' })),
    );
    expect(refused).toMatchObject({ status: 422, failure: 'precondition_failed' });
    expect(refused.message).toContain('Creating a work list is a person’s own act');
  });

  it('cannot create a list even through an act that forgot to ask: the database refuses', async () => {
    // A create_work_list materializer with the agent check left out.
    const forgetful: ActionMaterializer = async (tx, req) => {
      const id = await createControlledObject(tx, {
        objectType: 'work_list',
        authorityDomain: 'project',
        lifecycleState: 'active',
        title: 'Agent list',
        organizationId: req.organizationId,
        createdBy: req.actorId,
        classification: 'public',
      });
      await tx.query('insert into work.work_list (id, organization_id, key) values ($1, $2, $3)', [
        id,
        req.organizationId,
        'AGENTX',
      ]);
      return [id];
    };
    const options = fabricDispatcherOptions();
    const planted = createDispatcher(h.pool, {
      ...options,
      materializers: { ...options.materializers, create_work_list: forgetful },
    });
    const req = request(member, 'create_work_list', [], {});
    const refused = await refusal(
      (async () =>
        planted({
          ...req,
          attestation: await withTransaction(h.attestorPool, (tx) =>
            issueAttestation(
              tx,
              {
                actorId: member.personId,
                actingRoleId: member.roleId,
                organizationId: f.organizationId,
                maxClassification: 'restricted',
              },
              undefined,
              { agentClientId: AGENT, authorizedParty: AGENT },
            ),
          ),
        }))(),
    );
    expect(refused.status).toBe(422);
    expect(refused.message).toMatch(/^KF-WORK-001:/);
  });
});

describe('an item takes its list’s classification (KF-WORK-002)', () => {
  it('is refused by the database when an act classifies it below its list', async () => {
    const leaky: ActionMaterializer = async (tx, req) => {
      const id = await createControlledObject(tx, {
        objectType: 'work_item',
        authorityDomain: 'project',
        lifecycleState: 'open',
        title: 'Classified below its list',
        organizationId: req.organizationId,
        createdBy: req.actorId,
        classification: 'public',
      });
      await tx.query(`insert into work.work_item (id, list_id, number) values ($1, $2, 9999)`, [
        id,
        req.targetIds[0],
      ]);
      return [id];
    };
    const options = fabricDispatcherOptions();
    const planted = createDispatcher(h.pool, {
      ...options,
      materializers: { ...options.materializers, open_work_item: leaky },
    });
    const refused = await refusal(planted(request(creator, 'open_work_item', [sec], {})));
    expect(refused.status).toBe(422);
    expect(refused.message).toMatch(/^KF-WORK-002:/);
  });
});

describe('row security scopes work lists to the bound organization', () => {
  it('shows a reader in another organization no list at all, below the read gate', async () => {
    const seen = await withTransaction(h.pool, async (tx) => {
      await bindReader(tx, elsewhere, elsewhere.performerId);
      return tx.query('select id from work.work_list');
    });
    expect(seen).toEqual([]);
  });
});
