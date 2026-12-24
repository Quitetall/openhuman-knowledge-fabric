/**
 * The hosted MCP server's own store, on a real database (KF-ADR-0047, 20261224100000).
 *
 * kf-mcp keeps a person's connections and their sealed offline grant in two tables that only its
 * login (`kf_mcp`) reads and writes. What these pin:
 *
 *   - the store round-trips through that login, and a revocation is what the next read sees;
 *   - the database holds the line where the code might not: no plaintext refresh token, a revoked
 *     connection stays revoked, a connection never changes context or token, one live delegation
 *     per person and client, a connection only follows its own person's delegation;
 *   - kf_mcp reaches nothing else: no record, no act, no other table. The API's login has no grant
 *     here, and the backup login only reads;
 *   - kf-mcp refuses to start on a login that holds more than kf_mcp;
 *   - a refresh is serialized by the delegation's row lock, so a rotating refresh token is never
 *     used twice (Keycloak ends the session when it is).
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, withTransaction, type Pool } from '@kf/database';
import { connectionBroker, type ConnectionRefused } from '../../apps/mcp/src/hosted/broker.js';
import { newConnectionToken } from '../../apps/mcp/src/hosted/connection-token.js';
import { GrantRefused, type IdentityProvider } from '../../apps/mcp/src/hosted/identity.js';
import { sealerFromKey } from '../../apps/mcp/src/hosted/sealing.js';
import { loginRoles } from '../../apps/mcp/src/hosted/start.js';
import { pgConnectionStore, type ConnectionStore } from '../../apps/mcp/src/hosted/store.js';
import { seedFixtures, startHarness, type Harness } from './harness.js';

const AGENT = 'knowledge-fabric-mcp';
const ORG = '0d4b7b8e-1c2f-4e0a-9d61-5f0a2b9c7e11';
const ROLE = '6a1f2e3d-4c5b-4a69-8778-9f8e7d6c5b4a';
const sealer = sealerFromKey(Buffer.alloc(32, 7));

describe('the hosted MCP server’s connection store', () => {
  let h: Harness;
  let mcp: Pool;
  let wide: Pool;
  let store: ConnectionStore;

  const login = (name: string) => {
    const uri = new URL(h.connectionString);
    uri.username = name;
    uri.password = 'test-only-not-a-secret';
    return createPool({ connectionString: uri.toString(), maxConnections: 4 });
  };

  beforeAll(async () => {
    h = await startHarness();
    await seedFixtures(h.adminPool);
    await withTransaction(h.adminPool, async (tx) => {
      await tx.query(
        `create role kf_mcp_test login password 'test-only-not-a-secret' in role kf_mcp`,
      );
      // The wrong credential: kf_mcp and the API's role too.
      await tx.query(
        `create role kf_mcp_wide login password 'test-only-not-a-secret' in role kf_mcp, kf_app`,
      );
    });
    mcp = login('kf_mcp_test');
    wide = login('kf_mcp_wide');
    store = pgConnectionStore(mcp);
  }, 240_000);

  afterAll(async () => {
    await mcp?.end();
    await wide?.end();
    await h?.stop();
  });

  async function connect(subject: string, name = 'Claude on my laptop') {
    const token = newConnectionToken();
    const delegationId = randomUUID();
    await store.forPerson(subject, AGENT, async (live, ops) => {
      await ops.replace(live, {
        id: delegationId,
        subject,
        agentClientId: AGENT,
        sealed: sealer.seal(`refresh-${randomUUID()}`, { delegationId, subject }),
        sessionId: 'session-1',
        expiresAt: new Date(Date.now() + 86_400_000),
      });
      await ops.add(delegationId, subject, {
        id: token.id,
        name,
        organizationId: ORG,
        actingRoleId: ROLE,
        classification: 'internal',
        secretHash: token.secretHash,
      });
    });
    return { token, delegationId };
  }

  it('round-trips a connection, and a revocation is what the next read sees', async () => {
    const subject = `person-${randomUUID()}`;
    const { token, delegationId } = await connect(subject);
    const found = (await store.find(token.id))!;
    expect(found.connection.subject).toBe(subject);
    expect(found.connection.secretHash.equals(token.secretHash)).toBe(true);
    expect(found.connection.organizationId).toBe(ORG);
    expect(found.delegation.id).toBe(delegationId);
    expect(sealer.open(found.delegation.sealed, { delegationId, subject })).toMatch(/^refresh-/);

    await store.touch(token.id, new Date());
    expect((await store.find(token.id))!.connection.lastUsedAt).toBeInstanceOf(Date);

    await store.forPerson(subject, AGENT, (_live, ops) => ops.revoke(token.id, new Date()));
    expect((await store.find(token.id))!.connection.revokedAt).toBeInstanceOf(Date);
    // Another person cannot revoke it (nor see it): the store narrows by the verified subject.
    const other = await connect(`person-${randomUUID()}`);
    expect(
      await store.forPerson(subject, AGENT, (_l, ops) => ops.revoke(other.token.id, new Date())),
    ).toBe(false);
    expect((await store.listFor(subject)).map((r) => r.connection.id)).toEqual([token.id]);
  });

  it('moves a person’s connections onto a new delegation, ending the old one', async () => {
    const subject = `person-${randomUUID()}`;
    const first = await connect(subject, 'laptop');
    const second = await connect(subject, 'desktop');
    const rows = await store.listFor(subject);
    expect(rows.map((r) => r.connection.delegationId)).toEqual([
      second.delegationId,
      second.delegationId,
    ]);
    const old = await withTransaction(h.adminPool, (tx) =>
      tx.one<{ end_reason: string }>(`select end_reason from org.agent_delegation where id = $1`, [
        first.delegationId,
      ]),
    );
    expect(old.end_reason).toBe('replaced');
  });

  it('refuses what the code must never write', async () => {
    const subject = `person-${randomUUID()}`;
    const { token, delegationId } = await connect(subject);
    const refused = (sql: string, params: unknown[]) =>
      withTransaction(mcp, (tx) => tx.query(sql, params)).then(
        () => 'accepted',
        (e: unknown) => String((e as Error).message),
      );
    // A plaintext refresh token is not an envelope.
    expect(
      await refused(
        `insert into org.agent_delegation (id, subject, agent_client_id, sealed, expires_at)
         values ($1, $2, $3, 'eyJhbGciOiJIUzI1NiJ9.plain.token', now() + interval '1 day')`,
        [randomUUID(), `person-${randomUUID()}`, AGENT],
      ),
    ).toMatch(/check constraint/);
    // A second live delegation for the same person and client.
    expect(
      await refused(
        `insert into org.agent_delegation (id, subject, agent_client_id, sealed, expires_at)
         values ($1, $2, $3, $4, now() + interval '1 day')`,
        [randomUUID(), subject, AGENT, sealer.seal('x', { delegationId: 'x', subject })],
      ),
    ).toMatch(/agent_delegation_one_live/);
    // A connection's context and token never change; make another.
    expect(
      await refused(`update org.agent_connection set classification = 'restricted' where id = $1`, [
        token.id,
      ]),
    ).toMatch(/never change/);
    expect(
      await refused(`update org.agent_connection set secret_hash = $2 where id = $1`, [
        token.id,
        Buffer.alloc(32),
      ]),
    ).toMatch(/never change/);
    // A connection follows only its own person's delegation.
    const stranger = await connect(`person-${randomUUID()}`);
    expect(
      await refused(`update org.agent_connection set delegation_id = $2 where id = $1`, [
        token.id,
        stranger.delegationId,
      ]),
    ).toMatch(/its own person/);
    // Revoked stays revoked.
    await store.forPerson(subject, AGENT, (_l, ops) => ops.revoke(token.id, new Date()));
    expect(
      await refused(`update org.agent_connection set revoked_at = null where id = $1`, [token.id]),
    ).toMatch(/stays revoked/);
    // An ended delegation stays ended.
    await store.withDelegation(delegationId, (_d, update) => update({ ended: 'revoked' }));
    expect(
      await refused(
        `update org.agent_delegation set ended_at = null, end_reason = null where id = $1`,
        [delegationId],
      ),
    ).toMatch(/stays ended/);
    // Nothing is deleted.
    expect(await refused(`delete from org.agent_connection where id = $1`, [token.id])).toMatch(
      /permission denied/,
    );
  });

  it('gives kf_mcp these two tables and nothing else, and the API none of them', async () => {
    const grants = await withTransaction(h.adminPool, (tx) =>
      tx.query<{ role: string; tbl: string; privileges: string }>(
        `select r.role, format('%I.%I', n.nspname, c.relname) as tbl,
                string_agg(p.name, ',' order by p.name) as privileges
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          cross join (values ('kf_mcp'), ('kf_app'), ('kf_worker'), ('kf_backup')) as r(role)
          cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) as p(name)
          where c.relkind in ('r', 'p', 'v', 'm')
            and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_'
            and has_table_privilege(r.role, c.oid, p.name)
            and (r.role = 'kf_mcp' or c.relname in ('agent_connection', 'agent_delegation'))
          group by 1, 2 order by 1, 2`,
      ),
    );
    expect(grants).toEqual([
      { role: 'kf_backup', tbl: 'org.agent_connection', privileges: 'SELECT' },
      { role: 'kf_backup', tbl: 'org.agent_delegation', privileges: 'SELECT' },
      { role: 'kf_mcp', tbl: 'org.agent_connection', privileges: 'INSERT,SELECT,UPDATE' },
      { role: 'kf_mcp', tbl: 'org.agent_delegation', privileges: 'INSERT,SELECT,UPDATE' },
    ]);
    // And it reads no record: not the objects, not the people, not the acts.
    for (const table of ['core.object', 'org.person', 'core.action']) {
      const answer = await withTransaction(mcp, (tx) =>
        tx.query(`select 1 from ${table} limit 1`),
      ).then(
        () => 'read',
        (e: unknown) => String((e as Error).message),
      );
      expect(answer, table).toMatch(/permission denied/);
    }
  });

  it('lets kf-mcp start only on a login that holds kf_mcp and nothing more', async () => {
    expect(await loginRoles(mcp)).toEqual(['kf_mcp']);
    expect(await loginRoles(wide)).toEqual(expect.arrayContaining(['kf_app', 'kf_mcp']));
  });

  it('serializes refreshes of one delegation on its row lock', async () => {
    const subject = `person-${randomUUID()}`;
    const { delegationId } = await connect(subject);
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = store.withDelegation(delegationId, async () => {
      order.push('first in');
      await held;
      order.push('first out');
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const second = store.withDelegation(delegationId, () => {
      order.push('second in');
      return Promise.resolve();
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(order).toEqual(['first in']);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['first in', 'first out', 'second in']);
  });

  // The review of 2026-12-24: the broker recorded a delegation's end and then threw inside the
  // locked transaction, which rolled the end back. On PostgreSQL it must persist.
  it('keeps a delegation ended when the provider refuses its refresh, or answers for another', async () => {
    const ended = (delegationId: string) =>
      withTransaction(h.adminPool, async (tx) => {
        const row = await tx.one<{ end_reason: string | null }>(
          'select end_reason from org.agent_delegation where id = $1',
          [delegationId],
        );
        return row.end_reason;
      });
    const refusing = (answer: 'invalid_grant' | 'another'): IdentityProvider => ({
      redeem: () => Promise.reject(new Error('not used')),
      refresh: () =>
        answer === 'invalid_grant'
          ? Promise.reject(new GrantRefused('invalid_grant', 'session gone'))
          : Promise.resolve({
              accessToken: 'access-other',
              accessExpiresIn: 300,
              refreshToken: 'refresh-other',
              refreshExpiresIn: 259_200,
              subject: 'somebody-else',
              authorizedParty: AGENT,
              sessionId: 'session-2',
              offline: true,
            }),
      end: () => Promise.resolve(),
    });
    for (const answer of ['invalid_grant', 'another'] as const) {
      const subject = `refused-${answer}-${randomUUID()}`;
      const { token, delegationId } = await connect(subject);
      const broker = connectionBroker({
        store,
        sealer,
        identity: refusing(answer),
        manageUrl: 'https://kf.example.test/assistants',
      });
      const refusal = await broker.resolve(`Bearer ${token.token}`).catch((e: unknown) => e);
      expect((refusal as ConnectionRefused).code, answer).toBe('connection_expired');
      expect(await ended(delegationId), answer).toBe('expired');
    }
  });

  it('lets the backup login read both tables, and write neither', async () => {
    const answer = await withTransaction(h.adminPool, async (tx) => {
      await tx.query('set local role kf_backup');
      const rows = await tx.one<{ n: number }>(
        `select (select count(*) from org.agent_connection)::int
              + (select count(*) from org.agent_delegation)::int as n`,
      );
      const write = await tx
        .query(`savepoint s; update org.agent_connection set last_used_at = now()`)
        .then(
          () => 'written',
          () => 'refused',
        );
      return { n: rows.n, write };
    }).catch((e: unknown) => ({ n: -1, write: String(e) }));
    expect(answer.n).toBeGreaterThan(0);
    expect(answer.write).toBe('refused');
  });
});
