/**
 * The work-item routes (KF-ADR-0044; the contract the CLI, the MCP tools and the web pages share),
 * against a real database through the API a surface reaches: the development profile, header
 * identity attested in-process, the acting assignment derived from the caller's only one. An
 * agent acting for a person over a delegated token is covered end to end, through the real
 * attestor, in mcp-server.test.ts.
 *
 * Covered, each with the probe that shows it can fail:
 *   - every route answers, in the contract's shape, with `KEY-N` and no uuid in a ref;
 *   - a restricted list the caller cannot read is 404 on every route, exactly as a list that
 *     does not exist, while its creator reads it;
 *   - `changedSince` returns only what changed after a cursor, and the cursor moves;
 *   - `@name`: exact username, exact display name, unique prefix, ambiguous, unknown, `@me`;
 *   - a name nobody matches never loses a finding: a new item is filed unassigned, with a warning;
 *   - closing what is already closed the same way, or reopening what is open, is ok and records
 *     nothing; closing it another way is refused with how to reopen it;
 *   - every post answers with the list's counts after it, in one line;
 *   - `full=1` reads every item with its evidence, closing evidence and latest text in one request;
 *   - a mixed post: good lines apply and bad lines fail with the act's plain sentence;
 *   - an update line that notes and closes is two acts, and a refused close rolls its update back;
 *   - reads record no act;
 *   - the report's sections;
 *   - posting first is safe: an item opened, or moved with `at:`, that shares a part.pin or a
 *     near-identical title with an open item is filed with a warning naming it and the line that
 *     merges them; two people filing one defect at once are not both left unwarned; a duplicate
 *     of a duplicate is recorded against the root and the answer says so; a cycle is refused; a
 *     duplicate of a fixed item says the target is closed, and so does the report.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { InMemoryObjectStore } from '@kf/artifacts';
import { withTransaction } from '@kf/database';
import {
  formatItemFull,
  formatPostResults,
  type WorkItemsFullResponse,
  type PostResponse,
  type WorkItemDetail,
  type WorkItemsResponse,
  type WorkListReport,
  type WorkListsResponse,
} from '@kf/work-post';
import { buildApp } from '../../apps/api/src/app.js';
import { seedFixtures, startHarness, type Fixtures, type Harness } from '../database/harness.js';
import { enrolPerson } from '../database/people.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

let h: Harness;
let f: Fixtures;
let app: FastifyInstance;

interface Person {
  readonly personId: string;
  readonly name: string;
}
let sophie: Person;
let pauline: Person;
let paul: Person;
let sebastien: Person;
let marc: Person;
let ines: Person;

const as = (who: Person) => ({
  'x-kf-actor': who.personId,
  'x-kf-organization': f.organizationId,
  'x-kf-classification': 'restricted',
});

async function get<T>(who: Person, url: string): Promise<{ status: number; body: T }> {
  const res = await app.inject({ method: 'GET', url, headers: as(who) });
  const type = String(res.headers['content-type'] ?? '');
  return {
    status: res.statusCode,
    body: (type.includes('json') ? res.json() : res.body) as T,
  };
}

async function post(who: Person, key: string, text: string) {
  const res = await app.inject({
    method: 'POST',
    url: `/work-lists/${key}/post`,
    headers: as(who),
    payload: { text },
  });
  return { status: res.statusCode, body: res.json() as PostResponse };
}

async function enrol(name: string, email?: string): Promise<Person> {
  const person = await enrolPerson(h.adminPool, f, {
    name,
    assignments: [{ role: 'performer', classificationCeiling: 'public' }],
  });
  if (email !== undefined) {
    await withTransaction(h.adminPool, async (tx) => {
      await tx.query('select core.set_access_context($1, $2)', [f.organizationId, 'restricted']);
      await tx.query('select core.set_transaction_context($1, $1, $2, $3)', [
        f.reviewerId,
        f.clearanceActionId,
        'work-items-fixture',
      ]);
      await tx.query('update org.person set email = $2 where id = $1', [person.personId, email]);
    });
  }
  return { personId: person.personId, name };
}

async function createList(who: Person, key: string, classification?: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/actions/create_work_list',
    headers: {
      ...as(who),
      'x-kf-acting-role': await soleAssignment(who),
    },
    payload: {
      targetIds: [],
      payload: {
        key,
        title: `${key} punch list`,
        ...(classification === undefined ? {} : { classification }),
      },
      idempotencyKey: `create-${key}-${who.personId}`,
    },
  });
  expect(res.statusCode, res.body).toBe(201);
}

async function soleAssignment(who: Person): Promise<string> {
  const row = await withTransaction(h.adminPool, (tx) =>
    tx.one<{ id: string }>('select id from org.role_assignment where subject_id = $1', [
      who.personId,
    ]),
  );
  return row.id;
}

const actCount = () =>
  withTransaction(h.adminPool, async (tx) =>
    Number((await tx.one<{ n: string }>('select count(*)::text as n from core.action')).n),
  );

const actsOn = (ref: string) =>
  withTransaction(h.adminPool, (tx) =>
    tx.query<{ action_type: string }>(
      `select a.action_type from core.action a
        where a.target_ids @> array[(select i.id from work.work_item i
                                       join work.work_list l on l.id = i.list_id
                                      where l.key = $1 and i.number = $2)]
        order by a.recorded_at, a.id`,
      [ref.split('-')[0], Number(ref.split('-')[1])],
    ),
  );

beforeAll(async () => {
  h = await startHarness();
  f = await seedFixtures(h.adminPool);
  app = await buildApp(
    {
      host: '127.0.0.1',
      port: 0,
      logLevel: process.env['LOG_LEVEL'] ?? 'silent',
      databaseUrl: h.developmentDatabaseUrl,
      environment: 'test',
      deploymentProfile: 'development',
      tlsTerminatedUpstream: false,
      identity: undefined,
    },
    { objectStore: new InMemoryObjectStore() },
  );
  await app.ready();
  sophie = await enrol('Sophie Pélissier');
  pauline = await enrol('Pauline Besson', 'pbesson@veracier.test');
  paul = await enrol('Paul Martin');
  sebastien = await enrol('Sébastien Bonnefoy');
  marc = await enrol('Marc Member');
  ines = await enrol('Ines Creator');
  await createList(sophie, 'SOMA');
  await createList(ines, 'SEC', 'internal');
}, 240_000);

afterAll(async () => {
  await app?.close();
  await h?.stop();
});

describe('a post files, assigns, notes and closes, a line each', () => {
  it('applies good lines and refuses bad ones with a plain sentence, in order', async () => {
    const before = await actCount();
    const { status, body } = await post(
      sophie,
      'SOMA',
      [
        'A U55 OPA376 supply reversed @pbesson at: U55.2, U55.5 ev: DATASHEET: OPA376 p3 pin 5 = V+',
        'B 4 GDTs in series with electrodes @pauline.besson',
        // An assignment alone that names nobody, or several, is refused: nothing else to apply.
        'SOMA-1 @pa',
        'SOMA-1 @zed',
        'C Rail droops under load @me',
        'B Ground stitching sparse @paul.m',
        '# a comment, not an operation',
        'SOMA-99 note: there is no such item',
        'SOMA-1 frobnicate',
        'C Ferrite bead footprint wrong @sebastien',
      ].join('\n'),
    );
    expect(status).toBe(200);
    expect(body.results.map((r) => [r.line, r.ok])).toEqual([
      [1, true],
      [2, true],
      [3, false],
      [4, false],
      [5, true],
      [6, true],
      [8, false],
      [9, false],
      [10, true],
    ]);
    expect(body).toMatchObject({ opened: 5, updated: 0, closed: 0, reopened: 0, failed: 4 });
    const ok = body.results.filter((r) => r.ok);
    expect(ok.map((r) => r.ref)).toEqual(['SOMA-1', 'SOMA-2', 'SOMA-3', 'SOMA-4', 'SOMA-5']);
    expect(ok[0]).toMatchObject({ summary: 'Opened SOMA-1 · A · U55 OPA376 supply reversed' });
    const errors = body.results.flatMap((r) => (r.ok ? [] : [r.error]));
    // Ambiguous: the candidates, by name and by what to type.
    expect(errors[0]).toBe(
      '@pa matches 2 people: Paul Martin (@paul.martin), Pauline Besson (@pbesson). ' +
        'Write more of the name.',
    );
    expect(errors[1]).toBe('Nobody called @zed is visible to you in this organization.');
    expect(errors[2]).toBe('No item SOMA-99 is visible to you.');
    expect(errors[3]).toMatch(/^"frobnicate" after SOMA-1 is not a verb I know/);
    // Five items opened, nothing else: each good line one act, each bad line none.
    expect((await actCount()) - before).toBe(5);

    const items = await get<WorkItemsResponse>(sophie, '/work-lists/SOMA/items');
    const assignee = (ref: string) => items.body.items.find((i) => i.ref === ref)?.assignee?.name;
    expect(assignee('SOMA-1')).toBe('Pauline Besson'); // exact username (email local part)
    expect(assignee('SOMA-2')).toBe('Pauline Besson'); // exact display name
    expect(assignee('SOMA-3')).toBe('Sophie Pélissier'); // @me
    expect(assignee('SOMA-4')).toBe('Paul Martin'); // unique prefix
    expect(assignee('SOMA-5')).toBe('Sébastien Bonnefoy'); // unique prefix, accent-blind
    expect(items.body.items.find((i) => i.ref === 'SOMA-5')?.assignee?.id).toBe(sebastien.personId);
  });

  it('an update line that notes and closes is one update and one close', async () => {
    const { body } = await post(sophie, 'SOMA', 'SOMA-2 dup SOMA-1 note: same fault as SOMA-1');
    expect(body.results).toEqual([
      {
        line: 1,
        ok: true,
        ref: 'SOMA-2',
        summary: 'Closed SOMA-2 as duplicate of SOMA-1 · noted',
        warnings: [],
      },
    ]);
    expect(body).toMatchObject({ updated: 1, closed: 1, failed: 0 });
    expect((await actsOn('SOMA-2')).map((a) => a.action_type)).toEqual([
      'open_work_item',
      'update_work_item',
      'close_work_item',
    ]);
    const item = await get<WorkItemDetail>(sophie, '/work-items/SOMA-2');
    expect(item.body).toMatchObject({
      state: 'closed',
      resolution: 'duplicate',
      duplicateOf: 'SOMA-1',
    });
    expect(item.body.history.map((e) => e.sentence)).toEqual([
      'Sophie Pélissier opened it',
      'Sophie Pélissier noted: same fault as SOMA-1',
      'Sophie Pélissier closed it as a duplicate of SOMA-1',
    ]);
  });

  it('a refused close takes its line’s update with it, and says why', async () => {
    // SOMA-1 is category A, filed by Sophie: her own fixed close is refused.
    const { body } = await post(sophie, 'SOMA', 'SOMA-1 @me fixed: MEASURED: U55.5 on +5V_ISO');
    expect(body.results).toEqual([
      {
        line: 1,
        ok: false,
        error: 'Category A needs someone other than Sophie Pélissier to close it as fixed.',
      },
    ]);
    const item = await get<WorkItemDetail>(sophie, '/work-items/SOMA-1');
    expect(item.body.assignee?.name).toBe('Pauline Besson');
    expect(item.body.state).toBe('open');
    expect((await actsOn('SOMA-1')).map((a) => a.action_type)).toEqual(['open_work_item']);
    // Someone else closes it, and a missing evidence is refused by name.
    const other = await post(
      pauline,
      'SOMA',
      'SOMA-1 fixed: MEASURED: Rev B U55.5 on +5V_ISO\nSOMA-3 close:\nSOMA-5 withdraw: not a defect on Rev B',
    );
    expect(other.body.results).toEqual([
      { line: 1, ok: true, ref: 'SOMA-1', summary: 'Closed SOMA-1 as fixed', warnings: [] },
      {
        line: 2,
        ok: false,
        error: 'SOMA-3 close: needs evidence after it, for example close: tested on the bench.',
      },
      { line: 3, ok: true, ref: 'SOMA-5', summary: 'Withdrew SOMA-5', warnings: [] },
    ]);
    expect(other.body).toMatchObject({ closed: 2, failed: 1 });
  });

  it('refuses an unparseable body with 400, and posts nothing', async () => {
    const before = await actCount();
    const res = await app.inject({
      method: 'POST',
      url: '/work-lists/SOMA/post',
      headers: as(sophie),
      payload: { lines: ['A thing'] },
    });
    expect(res.statusCode).toBe(400);
    expect(await actCount()).toBe(before);
  });
});

describe('the reads', () => {
  it('lists what the caller may read, with counts', async () => {
    const mine = await get<WorkListsResponse>(sophie, '/work-lists');
    expect(mine.status).toBe(200);
    expect(mine.body.lists).toEqual([
      expect.objectContaining({
        key: 'SOMA',
        title: 'SOMA punch list',
        classification: 'public',
        open: 2,
        closed: 3,
        independentClose: ['A'],
      }),
    ]);
    const creators = await get<WorkListsResponse>(ines, '/work-lists');
    expect(creators.body.lists.map((l) => l.key)).toEqual(['SEC', 'SOMA']);
  });

  it('orders open before closed, then A, B, C, then number, with no uuid in a ref', async () => {
    const { status, body } = await get<WorkItemsResponse>(sophie, '/work-lists/soma/items');
    expect(status).toBe(200);
    expect(body.list).toEqual({ key: 'SOMA', title: 'SOMA punch list' });
    expect(body.items.map((i) => [i.ref, i.category, i.state])).toEqual([
      ['SOMA-4', 'B', 'open'],
      ['SOMA-3', 'C', 'open'],
      ['SOMA-1', 'A', 'closed'],
      ['SOMA-2', 'B', 'closed'],
      ['SOMA-5', 'C', 'closed'],
    ]);
    for (const item of body.items) expect(item.ref).not.toMatch(UUID);
    const one = body.items.find((i) => i.ref === 'SOMA-1')!;
    expect(one).toMatchObject({
      resolution: 'fixed',
      location: 'U55.2, U55.5',
      filedBy: { name: 'Sophie Pélissier' },
      lastChange: 'Pauline Besson closed it as fixed: MEASURED: Rev B U55.5 on +5V_ISO',
    });
    for (const item of body.items) expect([...item.lastChange].length).toBeLessThanOrEqual(140);
  });

  it('filters by state, category and assignee, and refuses a filter it does not have', async () => {
    const open = await get<WorkItemsResponse>(sophie, '/work-lists/SOMA/items?state=open');
    expect(open.body.items.map((i) => i.ref)).toEqual(['SOMA-4', 'SOMA-3']);
    const c = await get<WorkItemsResponse>(sophie, '/work-lists/SOMA/items?category=c');
    expect(c.body.items.map((i) => i.ref)).toEqual(['SOMA-3', 'SOMA-5']);
    const mine = await get<WorkItemsResponse>(sophie, '/work-lists/SOMA/items?assignee=me');
    expect(mine.body.items.map((i) => i.ref)).toEqual(['SOMA-3']);
    const bad = await get<{ error: string }>(sophie, '/work-lists/SOMA/items?state=done');
    expect(bad).toMatchObject({ status: 400, body: { error: 'invalid_query' } });
  });

  it('changedSince answers only what changed after the cursor, and the cursor moves', async () => {
    const first = await get<WorkItemsResponse>(sophie, '/work-lists/SOMA/items');
    const cursor = first.body.cursor;
    const quiet = await get<WorkItemsResponse>(
      sophie,
      `/work-lists/SOMA/items?changedSince=${encodeURIComponent(cursor)}`,
    );
    expect(quiet.body.items).toEqual([]);
    expect(quiet.body.cursor).toBe(cursor);

    await post(paul, 'SOMA', 'SOMA-4 note: stitching vias added on Rev C');
    const fresh = await get<WorkItemsResponse>(
      sophie,
      `/work-lists/SOMA/items?changedSince=${encodeURIComponent(cursor)}`,
    );
    expect(fresh.body.items.map((i) => [i.ref, i.lastChange])).toEqual([
      ['SOMA-4', 'Paul Martin noted: stitching vias added on Rev C'],
    ]);
    expect(fresh.body.cursor > cursor).toBe(true);
    const after = await get<WorkItemsResponse>(
      sophie,
      `/work-lists/SOMA/items?changedSince=${encodeURIComponent(fresh.body.cursor)}`,
    );
    expect(after.body.items).toEqual([]);
  });

  it('reads one item by KEY-N or by id, with its history and whether this reader may close it', async () => {
    const byRef = await get<WorkItemDetail>(sophie, '/work-items/SOMA-3');
    expect(byRef.status).toBe(200);
    expect(byRef.body).toMatchObject({
      ref: 'SOMA-3',
      list: { key: 'SOMA', title: 'SOMA punch list' },
      title: 'Rail droops under load',
      category: 'C',
      state: 'open',
      canClose: true,
      closeBlockedReason: null,
    });
    const id = await withTransaction(
      h.adminPool,
      async (tx) =>
        (
          await tx.one<{ id: string }>(
            `select i.id from work.work_item i join work.work_list l on l.id = i.list_id
            where l.key = 'SOMA' and i.number = 3`,
          )
        ).id,
    );
    const byId = await get<WorkItemDetail>(sophie, `/work-items/${id}`);
    expect(byId.body.ref).toBe('SOMA-3');

    // A category A item, open, filed by Sophie: she may not close it as fixed; Paul may.
    await post(sophie, 'SOMA', 'A Isolation barrier creepage short');
    const own = await get<WorkItemDetail>(sophie, '/work-items/SOMA-6');
    expect(own.body).toMatchObject({
      canClose: false,
      closeBlockedReason:
        'Category A needs someone other than Sophie Pélissier to close it as fixed.',
    });
    expect((await get<WorkItemDetail>(paul, '/work-items/SOMA-6')).body.canClose).toBe(true);
  });

  it('writes the report a newcomer needs, as markdown or as json', async () => {
    const md = await get<string>(marc, '/work-lists/SOMA/report');
    expect(md.status).toBe(200);
    const text = md.body;
    const lines = text.split('\n');
    expect(lines[0]).toBe('# SOMA — SOMA punch list');
    expect(lines[1]).toMatch(
      /^Status at \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} UTC · 3 open \(A 1 · B 1 · C 1\) · 3 closed \(fixed 1 · duplicate 1 · withdrawn 1\)$/,
    );
    const sections = lines.filter((l) => l.startsWith('## '));
    expect(sections).toEqual(['## Open', '## Closed', '## Duplicates and withdrawn']);
    expect(text).toContain('- **SOMA-4** · B · Ground stitching sparse — @Paul Martin');
    expect(text).toMatch(/ {2}Latest: Paul Martin, .+ — noted: stitching vias added on Rev C/);
    expect(text).toContain(
      '- **SOMA-1** · A · U55 OPA376 supply reversed — fixed by Pauline Besson: MEASURED: Rev B U55.5 on +5V_ISO',
    );
    // SOMA-1 was fixed, so its duplicate says the defect is closed.
    expect(text).toContain(
      '- SOMA-2 → duplicate of SOMA-1 (closed: fixed) · SOMA-5 withdrawn: not a defect on Rev B',
    );
    expect(text.indexOf('**SOMA-6**')).toBeLessThan(text.indexOf('**SOMA-4**')); // A before B

    const json = await get<WorkListReport>(marc, '/work-lists/SOMA/report?format=json');
    expect(json.body).toMatchObject({
      list: { key: 'SOMA' },
      open: { total: 3, byCategory: { A: 1, B: 1, C: 1 } },
      closed: { total: 3, byResolution: { fixed: 1, duplicate: 1, withdrawn: 1, wont_fix: 0 } },
      duplicates: [{ ref: 'SOMA-2', duplicateOf: 'SOMA-1' }],
      withdrawn: [{ ref: 'SOMA-5', reason: 'not a defect on Rev B' }],
    });
  });

  it('records no act: the probe sees a write, and sees none for every read', async () => {
    // The probe can fail: a post is counted.
    const beforeWrite = await actCount();
    await post(marc, 'SOMA', 'SOMA-4 note: re-checked the vias');
    expect(await actCount()).toBe(beforeWrite + 1);

    const before = await actCount();
    for (const url of [
      '/work-lists',
      '/work-lists/SOMA/items',
      '/work-lists/SOMA/items?state=open&assignee=me',
      '/work-lists/SOMA/items?full=1',
      '/work-items/SOMA-1',
      '/work-lists/SOMA/report',
      '/work-lists/SOMA/report?format=json',
    ]) {
      expect((await get(marc, url)).status, url).toBe(200);
    }
    expect(await actCount()).toBe(before);
  });
});

describe('a restricted list', () => {
  it('is not found by a member it is not shared with, on every route, exactly as no list', async () => {
    const opened = await post(ines, 'SEC', 'A Isolation barrier creepage');
    expect(opened.body.results[0]).toMatchObject({ ok: true, ref: 'SEC-1' });
    // The probe can fail: its creator reads it on every route.
    for (const url of ['/work-lists/SEC/items', '/work-items/SEC-1', '/work-lists/SEC/report']) {
      expect((await get(ines, url)).status, url).toBe(200);
    }
    for (const [ours, nowhere] of [
      ['/work-lists/SEC/items', '/work-lists/NOPE/items'],
      ['/work-items/SEC-1', '/work-items/NOPE-1'],
      ['/work-lists/SEC/report', '/work-lists/NOPE/report'],
    ] as const) {
      const theirs = await get(marc, ours);
      expect(theirs.status, ours).toBe(404);
      expect(theirs.body).toEqual((await get(marc, nowhere)).body);
    }
    const before = await actCount();
    const write = await post(marc, 'SEC', 'B Marc was here');
    expect(write.status).toBe(404);
    expect(await actCount()).toBe(before);
    const lists = await get<WorkListsResponse>(marc, '/work-lists');
    expect(lists.body.lists.map((l) => l.key)).toEqual(['SOMA']);
  });
});

describe('fewer steps: what the live test of 15 agents cost', () => {
  it('never loses a finding over a name: it is filed unassigned, with a warning', async () => {
    await createList(sophie, 'FAST');
    const before = await actCount();
    const text = [
      'A Unknown owner @E1 at: U12 ev: MEASURED: 0 V on pin 3',
      'B Ambiguous owner @pa',
      'C Two-word owner @Pauline Besson at: U55',
      'FAST-1 @E1',
      'FAST-1 @E1 note: who is E1?',
    ].join('\n');
    const { status, body } = await post(sophie, 'FAST', text);
    expect(status).toBe(200);
    expect(body.results).toEqual([
      {
        line: 1,
        ok: true,
        ref: 'FAST-1',
        summary: 'Opened FAST-1 · A · Unknown owner',
        warnings: ['not assigned: nobody called @E1'],
      },
      {
        line: 2,
        ok: true,
        ref: 'FAST-2',
        summary: 'Opened FAST-2 · B · Ambiguous owner',
        warnings: [
          'not assigned: @pa matches 2 people: Paul Martin (@paul.martin), Pauline Besson (@pbesson)',
        ],
      },
      {
        line: 3,
        ok: true,
        ref: 'FAST-3',
        summary: 'Opened FAST-3 · C · Two-word owner',
        warnings: [],
      },
      // An assignment alone that cannot be made is still refused: the line would do nothing.
      { line: 4, ok: false, error: 'Nobody called @E1 is visible to you in this organization.' },
      // With something else on the line, that applies and the assignment is a warning.
      {
        line: 5,
        ok: true,
        ref: 'FAST-1',
        summary: 'Noted FAST-1',
        warnings: ['not assigned: nobody called @E1'],
      },
    ]);
    expect(body).toMatchObject({ opened: 3, updated: 1, failed: 1 });
    // The answer ends with the list as it stands after the post.
    expect(body.listStatus).toBe('FAST: 3 open (A 1 · B 1 · C 1) · 0 closed');
    expect((await actCount()) - before).toBe(4);
    expect(formatPostResults(text, body).split('\n')[0]).toBe(
      'ok    Opened FAST-1 · A · Unknown owner  (not assigned: nobody called @E1)',
    );

    const items = (await get<WorkItemsResponse>(sophie, '/work-lists/FAST/items')).body.items;
    const of = (ref: string) => items.find((i) => i.ref === ref)!;
    // Everything else on the line was filed; only the assignment was left out.
    expect(of('FAST-1')).toMatchObject({ assignee: null, location: 'U12' });
    expect(of('FAST-2').assignee).toBeNull();
    // A two-word name is the person, and what follows it is still read.
    expect(of('FAST-3')).toMatchObject({
      assignee: { id: pauline.personId, name: 'Pauline Besson' },
      location: 'U55',
    });
    const detail = await get<WorkItemDetail>(sophie, '/work-items/FAST-1');
    expect(detail.body.evidence).toBe('MEASURED: 0 V on pin 3');
  });

  it('closing what is already closed the same way is ok and records nothing; another way is refused', async () => {
    // FAST-1 is category A and Sophie filed it, so Paul closes it.
    const first = await post(
      paul,
      'FAST',
      'FAST-1 fixed: MEASURED: 3.3 V on pin 3 after rework\nFAST-3 dup FAST-2',
    );
    expect(first.body.results.map((r) => (r.ok ? r.summary : r.error))).toEqual([
      'Closed FAST-1 as fixed',
      'Closed FAST-3 as duplicate of FAST-2',
    ]);
    expect(first.body.listStatus).toBe('FAST: 1 open (B 1) · 2 closed');
    const before = await actCount();
    const { body } = await post(
      paul,
      'FAST',
      [
        'FAST-1 fixed: MEASURED: 3.3 V again',
        'FAST-1 close: re-checked on the bench',
        'FAST-3 dup FAST-2',
        'FAST-1 wontfix: not worth the rework',
        'FAST-3 dup FAST-1',
        'FAST-2 reopen: still seen on board 3',
        'FAST-2 cat C reopen: still seen on board 3',
        'FAST-1 cat B wontfix: not worth the rework',
      ].join('\n'),
    );
    expect(body.results.map((r) => (r.ok ? `ok ${r.summary}` : `FAIL ${r.error}`))).toEqual([
      'ok FAST-1 already closed (fixed)',
      'ok FAST-1 already closed (fixed)',
      'ok FAST-3 already closed (duplicate of FAST-2)',
      "FAIL FAST-1 is already closed (fixed); to close it as won't fix, reopen it first with FAST-1 reopen: <reason>.",
      'FAIL FAST-3 is already closed (duplicate of FAST-2); to close it as duplicate of FAST-1, reopen it first with FAST-3 reopen: <reason>.',
      'ok FAST-2 already open',
      'ok FAST-2 already open · category C',
      "FAIL FAST-1 is already closed (fixed); to close it as won't fix, reopen it first with FAST-1 reopen: <reason>.",
    ]);
    expect(body).toMatchObject({ updated: 1, closed: 0, reopened: 0, failed: 3 });
    expect(body.listStatus).toBe('FAST: 1 open (C 1) · 2 closed');
    // One act: FAST-2's category. A refused line takes its category change with it.
    expect((await actCount()) - before).toBe(1);
    expect((await get<WorkItemDetail>(paul, '/work-items/FAST-1')).body).toMatchObject({
      category: 'A',
      resolution: 'fixed',
      closingEvidence: 'MEASURED: 3.3 V on pin 3 after rework',
    });
  });

  it('reads every item with what a verifier needs in ONE request: full=1', async () => {
    await post(
      marc,
      'FAST',
      'FAST-2 note: seen on board 3\nFAST-1 note: verified again on board 2',
    );
    const before = await actCount();
    const { status, body } = await get<WorkItemsFullResponse>(
      sophie,
      '/work-lists/FAST/items?full=1',
    );
    expect(status).toBe(200);
    expect(await actCount()).toBe(before);
    const of = (ref: string) => body.items.find((i) => i.ref === ref)!;
    expect(body.items.map((i) => i.ref)).toEqual(['FAST-2', 'FAST-1', 'FAST-3']);
    expect(of('FAST-2')).toMatchObject({
      evidence: null,
      closingEvidence: null,
      closedBy: null,
      latest: { actor: { name: 'Marc Member' }, text: 'noted: seen on board 3' },
    });
    expect(of('FAST-1')).toMatchObject({
      evidence: 'MEASURED: 0 V on pin 3',
      closingEvidence: 'MEASURED: 3.3 V on pin 3 after rework',
      closedBy: { id: paul.personId, name: 'Paul Martin' },
      // On a closed item, latest is a note after the close; Sophie's earlier note is not it.
      latest: { actor: { name: 'Marc Member' }, text: 'noted: verified again on board 2' },
    });
    expect(of('FAST-3')).toMatchObject({ duplicateOf: 'FAST-2', latest: null });
    expect(body.items.map(formatItemFull).join('\n').split('\n')).toEqual([
      'FAST-2  C  open  Ambiguous owner',
      '  latest: Marc Member: noted: seen on board 3',
      'FAST-1  A  fixed  Unknown owner',
      '  at: U12',
      '  ev: MEASURED: 0 V on pin 3',
      '  closed: fixed by Paul Martin: MEASURED: 3.3 V on pin 3 after rework',
      '  latest: Marc Member: noted: verified again on board 2',
      'FAST-3  C  dup  Two-word owner  @Pauline Besson',
      '  at: U55',
      '  closed: duplicate of FAST-2 by Paul Martin',
    ]);

    // Without full=1 the rows stay short; a full value that is not 1 or 0 is refused.
    const short = await get<WorkItemsResponse>(sophie, '/work-lists/FAST/items');
    expect(Object.keys(short.body.items[0]!)).not.toContain('evidence');
    expect(Object.keys(short.body.items[0]!)).not.toContain('latest');
    expect(await get(sophie, '/work-lists/FAST/items?full=yes')).toMatchObject({
      status: 400,
      body: { error: 'invalid_query' },
    });
  });
});

describe('post first: duplicates are cheap and safe', () => {
  const lines = (body: PostResponse) =>
    body.results.map((r) =>
      r.ok ? [r.ref, r.summary, ...r.warnings].join(' | ') : `FAIL ${r.error}`,
    );

  it('files a likely duplicate with a warning naming it and the line that merges them', async () => {
    await createList(sophie, 'DUPS');
    const first = await post(
      sophie,
      'DUPS',
      [
        'A DRDY outputs tied together at: U35/U36/U45 pad 47',
        'B U45 DVDD on 5 V at: U45 pin 48',
        'C Ferrite bead footprint wrong at: FB2',
      ].join('\n'),
    );
    expect(first.body.results.map((r) => (r.ok ? r.warnings : r.error))).toEqual([[], [], []]);

    const before = await actCount();
    const text = [
      'B DVDD rail of U45 tied to +5V at: U16, U35, U36 and U45 pin 48',
      'B DRDY outputs shorted together',
      'C Bleed resistor missing at: R12 pin 1',
    ].join('\n');
    const { status, body } = await post(paul, 'DUPS', text);
    expect(status).toBe(200);
    expect(lines(body)).toEqual([
      'DUPS-4 | Opened DUPS-4 · B · DVDD rail of U45 tied to +5V | ' +
        'possible duplicate of DUPS-2: same U45.48 — to merge: DUPS-4 dup DUPS-2',
      'DUPS-5 | Opened DUPS-5 · B · DRDY outputs shorted together | ' +
        'possible duplicate of DUPS-1: near-identical title — to merge: DUPS-5 dup DUPS-1',
      'DUPS-6 | Opened DUPS-6 · C · Bleed resistor missing',
    ]);
    // Never refused, never merged for you: three items, three acts.
    expect(body).toMatchObject({ opened: 3, failed: 0 });
    expect((await actCount()) - before).toBe(3);
    expect(formatPostResults(text, body).split('\n')[0]).toBe(
      'ok    Opened DUPS-4 · B · DVDD rail of U45 tied to +5V  ' +
        '(possible duplicate of DUPS-2: same U45.48 — to merge: DUPS-4 dup DUPS-2)',
    );

    // The line it gave merges them; said twice, the second is already so.
    const merged = await post(
      paul,
      'DUPS',
      'DUPS-4 dup DUPS-2\nDUPS-5 dup DUPS-1\nDUPS-4 dup DUPS-2',
    );
    expect(lines(merged.body)).toEqual([
      'DUPS-4 | Closed DUPS-4 as duplicate of DUPS-2',
      'DUPS-5 | Closed DUPS-5 as duplicate of DUPS-1',
      'DUPS-4 | DUPS-4 already closed (duplicate of DUPS-2)',
    ]);
  });

  it('warns when an update moves an item onto an open item’s pin, and not for a note', async () => {
    const { body } = await post(marc, 'DUPS', 'DUPS-6 at: U36 pad 47\nDUPS-3 note: FB2 re-checked');
    expect(lines(body)).toEqual([
      'DUPS-6 | Updated DUPS-6 · location set | ' +
        'possible duplicate of DUPS-1: same U36.47 — to merge: DUPS-6 dup DUPS-1',
      'DUPS-3 | Noted DUPS-3',
    ]);
    // A closed item is no candidate: DUPS-4 shared U45.48 with DUPS-2 and is closed now.
    const again = await post(marc, 'DUPS', 'DUPS-6 at: U45.48');
    expect(lines(again.body)).toEqual([
      'DUPS-6 | Updated DUPS-6 · location set | ' +
        'possible duplicate of DUPS-2: same U45.48 — to merge: DUPS-6 dup DUPS-2',
    ]);
  });

  it('two people filing one defect at the same moment are not both left unwarned', async () => {
    const [one, two] = await Promise.all([
      post(sebastien, 'DUPS', 'B Reset line floating at: U7.3'),
      post(marc, 'DUPS', 'B Reset of U7 left open at: U7 pin 3'),
    ]);
    const results = [...one.body.results, ...two.body.results];
    const refs = results.map((r) => (r.ok ? r.ref : r.error)).sort();
    expect(refs).toEqual(['DUPS-7', 'DUPS-8']);
    const warnings = results.flatMap((r) => (r.ok ? r.warnings : []));
    expect(warnings.length).toBeGreaterThanOrEqual(1);
    // Both are told the same line: the newer is the duplicate of the older.
    for (const warning of warnings) expect(warning).toMatch(/to merge: DUPS-8 dup DUPS-7$/);
  });

  it('records a duplicate of a duplicate against the root, refuses a cycle, and says a target is closed', async () => {
    const { body } = await post(
      paul,
      'DUPS',
      [
        'C Rail droops on board 2',
        'DUPS-9 dup DUPS-5',
        'DUPS-9 dup DUPS-5',
        'DUPS-1 dup DUPS-5',
        'DUPS-3 fixed: MEASURED: FB2 footprint matches BLM18 after rework',
        'C Ferrite footprint wrong on board 2',
        'DUPS-10 dup DUPS-3',
      ].join('\n'),
    );
    expect(lines(body)).toEqual([
      'DUPS-9 | Opened DUPS-9 · C · Rail droops on board 2',
      'DUPS-9 | Closed DUPS-9 as duplicate of DUPS-1 (DUPS-5 is a duplicate of DUPS-1)',
      'DUPS-9 | DUPS-9 already closed (duplicate of DUPS-1; DUPS-5 is a duplicate of DUPS-1)',
      'FAIL DUPS-5 is already closed as a duplicate of DUPS-1; one of them must stay open.',
      'DUPS-3 | Closed DUPS-3 as fixed',
      'DUPS-10 | Opened DUPS-10 · C · Ferrite footprint wrong on board 2',
      'DUPS-10 | Closed DUPS-10 as duplicate of DUPS-3 (DUPS-3 is closed: fixed)',
    ]);
    expect((await get<WorkItemDetail>(paul, '/work-items/DUPS-1')).body.state).toBe('open');

    const report = await get<string>(marc, '/work-lists/DUPS/report');
    const section = report.body.split('## Duplicates and withdrawn\n')[1]!.trimEnd().slice(2);
    expect(section.split(' · ')).toEqual([
      'DUPS-4 → duplicate of DUPS-2',
      'DUPS-5 → duplicate of DUPS-1',
      'DUPS-9 → duplicate of DUPS-1',
      'DUPS-10 → duplicate of DUPS-3 (closed: fixed)',
    ]);
  });
});
