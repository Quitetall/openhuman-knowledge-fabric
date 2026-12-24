/**
 * Where the hosted MCP server keeps connections and the delegations behind them
 * (KF-ADR-0047 decisions 1 and 3; migration 20261224100000).
 *
 *   org.agent_delegation   one per person and agent client while it lives: the offline grant's
 *                          refresh token, SEALED (`sealing.ts`), its provider session and expiry
 *   org.agent_connection   one per thing a person connected: its name, the context it acts in
 *                          (organization, assignment, ceiling), the hash of its token, and when it
 *                          was made, last used and revoked
 *
 * Why one delegation per person and not one per connection: Keycloak keeps one offline session per
 * person, browser session and client, and rotates its refresh token on every use, so two grants
 * made from one browser session share one session and one live refresh token
 * (docs/deployment/identity-and-login.md, "A connection's delegation — measured"). Each connection
 * holding its own copy would see the other's rotation as a reused token. So the person's
 * connections share their delegation, and refreshing it is serialized by a row lock.
 *
 * Only kf-mcp's own login (`kf_mcp`) reads or writes these tables, and kf_backup reads them for
 * the operational backup; the API's login has no grant on either.
 */

import { withTransaction, type Pool, type Tx } from '@kf/database';

export type Classification = 'public' | 'internal' | 'confidential' | 'restricted';

export interface ConnectionContext {
  readonly organizationId: string;
  readonly actingRoleId: string;
  readonly classification: Classification;
}

export interface Connection extends ConnectionContext {
  readonly id: string;
  readonly subject: string;
  readonly name: string;
  readonly secretHash: Buffer;
  readonly delegationId: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date | undefined;
  readonly revokedAt: Date | undefined;
}

export interface Delegation {
  readonly id: string;
  readonly subject: string;
  readonly agentClientId: string;
  readonly sealed: string;
  readonly sessionId: string | undefined;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly endedAt: Date | undefined;
  readonly endReason: 'revoked' | 'expired' | 'replaced' | undefined;
}

export interface DelegationUpdate {
  readonly sealed?: string;
  readonly sessionId?: string | undefined;
  readonly expiresAt?: Date;
  readonly ended?: Delegation['endReason'];
}

export interface NewDelegation {
  readonly id: string;
  readonly subject: string;
  readonly agentClientId: string;
  readonly sealed: string;
  readonly sessionId: string | undefined;
  readonly expiresAt: Date;
}

export interface NewConnection extends ConnectionContext {
  readonly id: string;
  readonly name: string;
  readonly secretHash: Buffer;
}

export interface ConnectionStore {
  /** A connection and its delegation, by the connection's id. */
  find(id: string): Promise<{ connection: Connection; delegation: Delegation } | undefined>;
  /** Record a use; at most once a minute per connection, so a busy agent writes little. */
  touch(id: string, at: Date): Promise<void>;
  /** Run `work` holding the delegation's row lock, so one refresh runs at a time. */
  withDelegation<T>(
    id: string,
    work: (
      delegation: Delegation,
      update: (patch: DelegationUpdate) => Promise<void>,
    ) => Promise<T>,
  ): Promise<T>;
  /** Every connection a person made, newest first, with its delegation. */
  listFor(subject: string): Promise<{ connection: Connection; delegation: Delegation }[]>;
  /**
   * Under the person's lock: their live delegation for `agentClientId`, which `work` may
   * `replace` with a new one or `update`, and to which it may `add` a connection.
   */
  forPerson<T>(
    subject: string,
    agentClientId: string,
    work: (live: Delegation | undefined, ops: PersonOps) => Promise<T>,
  ): Promise<T>;
}

/**
 * The text the person's advisory lock is taken on. A JSON array, so no subject and client id pair
 * can collide with another; and never a NUL separator, which PostgreSQL refuses in any text
 * parameter ("invalid byte sequence for encoding UTF8: 0x00"): the first connection made on a
 * live stack failed on it.
 */
export function personLockKey(subject: string, agentClientId: string): string {
  return JSON.stringify(['kf-mcp-person', subject, agentClientId]);
}

export interface PersonOps {
  /**
   * End `previous` (if any) as replaced, make `next` the person's live delegation, and move every
   * connection of theirs that is not revoked onto it.
   */
  replace(previous: Delegation | undefined, next: NewDelegation): Promise<void>;
  update(id: string, patch: DelegationUpdate): Promise<void>;
  add(delegationId: string, subject: string, connection: NewConnection): Promise<void>;
  /** Mark a connection of this person revoked; false when it is not theirs or already revoked. */
  revoke(id: string, at: Date): Promise<boolean>;
  /** How many of a delegation's connections are not revoked. */
  liveConnections(delegationId: string): Promise<number>;
  /**
   * How many of the person's connections are not revoked, whatever their delegation. On the
   * transaction `forPerson` holds: a second pool connection taken under the person's lock
   * deadlocks once the pool is exhausted.
   */
  unrevokedConnections(): Promise<number>;
}

interface ConnectionRowDb extends Record<string, unknown> {
  id: string;
  subject: string;
  name: string;
  organization_id: string;
  acting_role_id: string;
  classification: Classification;
  secret_hash: Buffer;
  delegation_id: string;
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

interface DelegationRowDb extends Record<string, unknown> {
  d_id: string;
  d_subject: string;
  d_agent_client_id: string;
  d_sealed: string;
  d_session_id: string | null;
  d_expires_at: Date;
  d_created_at: Date;
  d_ended_at: Date | null;
  d_end_reason: Delegation['endReason'] | null;
}

const CONNECTION_COLUMNS = `c.id, c.subject, c.name, c.organization_id, c.acting_role_id,
  c.classification, c.secret_hash, c.delegation_id, c.created_at, c.last_used_at, c.revoked_at`;
const DELEGATION_COLUMNS = `d.id as d_id, d.subject as d_subject,
  d.agent_client_id as d_agent_client_id, d.sealed as d_sealed, d.session_id as d_session_id,
  d.expires_at as d_expires_at, d.created_at as d_created_at,
  d.ended_at as d_ended_at, d.end_reason as d_end_reason`;

function connectionOf(row: ConnectionRowDb): Connection {
  return {
    id: row.id,
    subject: row.subject,
    name: row.name,
    organizationId: row.organization_id,
    actingRoleId: row.acting_role_id,
    classification: row.classification,
    secretHash: row.secret_hash,
    delegationId: row.delegation_id,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? undefined,
    revokedAt: row.revoked_at ?? undefined,
  };
}

function delegationOf(row: DelegationRowDb): Delegation {
  return {
    id: row.d_id,
    subject: row.d_subject,
    agentClientId: row.d_agent_client_id,
    sealed: row.d_sealed,
    sessionId: row.d_session_id ?? undefined,
    expiresAt: row.d_expires_at,
    createdAt: row.d_created_at,
    endedAt: row.d_ended_at ?? undefined,
    endReason: row.d_end_reason ?? undefined,
  };
}

async function updateDelegation(tx: Tx, id: string, patch: DelegationUpdate): Promise<void> {
  await tx.query(
    `update org.agent_delegation
        set sealed = coalesce($2, sealed),
            session_id = case when $3::boolean then $4 else session_id end,
            expires_at = coalesce($5, expires_at),
            ended_at = case when $6::text is not null then now() else ended_at end,
            end_reason = coalesce($6, end_reason)
      where id = $1`,
    [
      id,
      patch.sealed ?? null,
      'sessionId' in patch,
      patch.sessionId ?? null,
      patch.expiresAt ?? null,
      patch.ended ?? null,
    ],
  );
}

export function pgConnectionStore(pool: Pool): ConnectionStore {
  return {
    async find(id) {
      return withTransaction(pool, async (tx) => {
        const row = await tx.maybeOne<ConnectionRowDb & DelegationRowDb>(
          `select ${CONNECTION_COLUMNS}, ${DELEGATION_COLUMNS}
             from org.agent_connection c join org.agent_delegation d on d.id = c.delegation_id
            where c.id = $1`,
          [id],
        );
        return row === undefined
          ? undefined
          : { connection: connectionOf(row), delegation: delegationOf(row) };
      });
    },

    async touch(id, at) {
      await withTransaction(pool, (tx) =>
        tx.query(
          // `$2::timestamptz` in both places: left to inference, `$2 - interval` made $2 an
          // interval, and every touch failed (quietly: the broker does not wait on it).
          `update org.agent_connection set last_used_at = $2::timestamptz
            where id = $1 and revoked_at is null
              and (last_used_at is null or last_used_at < $2::timestamptz - interval '1 minute')`,
          [id, at],
        ),
      );
    },

    async withDelegation(id, work) {
      return withTransaction(pool, async (tx) => {
        const row = await tx.one<DelegationRowDb>(
          `select ${DELEGATION_COLUMNS} from org.agent_delegation d where d.id = $1 for update`,
          [id],
        );
        return work(delegationOf(row), (patch) => updateDelegation(tx, id, patch));
      });
    },

    async listFor(subject) {
      return withTransaction(pool, async (tx) => {
        const rows = await tx.query<ConnectionRowDb & DelegationRowDb>(
          `select ${CONNECTION_COLUMNS}, ${DELEGATION_COLUMNS}
             from org.agent_connection c join org.agent_delegation d on d.id = c.delegation_id
            where c.subject = $1
            order by c.created_at desc, c.id`,
          [subject],
        );
        return rows.map((row) => ({
          connection: connectionOf(row),
          delegation: delegationOf(row),
        }));
      });
    },

    async forPerson(subject, agentClientId, work) {
      return withTransaction(pool, async (tx) => {
        // One person's connections change one at a time: a transaction-scoped advisory lock on
        // the subject, taken before the live row is read, so two tabs cannot both find no live
        // delegation and both make one. The key is `personLockKey`: PostgreSQL text holds no NUL.
        await tx.query(`select pg_advisory_xact_lock(hashtextextended($1, 47))`, [
          personLockKey(subject, agentClientId),
        ]);
        const row = await tx.maybeOne<DelegationRowDb>(
          `select ${DELEGATION_COLUMNS} from org.agent_delegation d
            where d.subject = $1 and d.agent_client_id = $2 and d.ended_at is null
            for update`,
          [subject, agentClientId],
        );
        const ops: PersonOps = {
          async replace(previous, next) {
            if (previous !== undefined) {
              await updateDelegation(tx, previous.id, { ended: 'replaced' });
            }
            await tx.query(
              `insert into org.agent_delegation
                 (id, subject, agent_client_id, sealed, session_id, expires_at)
               values ($1, $2, $3, $4, $5, $6)`,
              [
                next.id,
                next.subject,
                next.agentClientId,
                next.sealed,
                next.sessionId ?? null,
                next.expiresAt,
              ],
            );
            // Every connection of the person's that is not revoked follows the new delegation,
            // one whose delegation had expired included: renewing keeps every token working.
            await tx.query(
              `update org.agent_connection set delegation_id = $2
                where subject = $1 and revoked_at is null`,
              [subject, next.id],
            );
          },
          update: (id, patch) => updateDelegation(tx, id, patch),
          async add(delegationId, owner, connection) {
            await tx.query(
              `insert into org.agent_connection
                 (id, subject, name, organization_id, acting_role_id, classification, secret_hash,
                  delegation_id)
               values ($1, $2, $3, $4, $5, $6, $7, $8)`,
              [
                connection.id,
                owner,
                connection.name,
                connection.organizationId,
                connection.actingRoleId,
                connection.classification,
                connection.secretHash,
                delegationId,
              ],
            );
          },
          async revoke(id, at) {
            const done = await tx.query(
              `update org.agent_connection set revoked_at = $3
                where id = $1 and subject = $2 and revoked_at is null
              returning id`,
              [id, subject, at],
            );
            return done.length === 1;
          },
          async liveConnections(delegationId) {
            const row = await tx.one<{ n: number }>(
              `select count(*)::int as n from org.agent_connection
                where delegation_id = $1 and revoked_at is null`,
              [delegationId],
            );
            return row.n;
          },
          async unrevokedConnections() {
            const row = await tx.one<{ n: number }>(
              `select count(*)::int as n from org.agent_connection
                where subject = $1 and revoked_at is null`,
              [subject],
            );
            return row.n;
          },
        };
        return work(row === undefined ? undefined : delegationOf(row), ops);
      });
    },
  };
}
