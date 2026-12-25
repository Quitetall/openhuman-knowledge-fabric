/**
 * `kf-mcp --hosted` without a database or a realm (KF-ADR-0047): a store in memory, an identity
 * provider that mints opaque strings, and a fake API that records what it was asked. What these
 * pin is the per-request path — the token, the compare, revocation and expiry, the context the
 * API is asked in, the log — and the management rules that keep a connection its person's.
 *
 * The real seams are pinned elsewhere: the tables on PostgreSQL in
 * tests/database/agent-connection.test.ts; the tools against the real API and attestor on a
 * delegated token in tests/permissions/mcp-server.test.ts; and the whole path, the realm, the web
 * page, the API and the attestor included, in apps/web/e2e/hosted-mcp-live.test.mjs (the live
 * stack, run by CI's `browser · live stack` job).
 */

import { randomBytes } from 'node:crypto';
import type * as NodeCrypto from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionBroker, ConnectionRefused } from './broker.js';
import {
  bearerOf,
  newConnectionToken,
  parseConnectionToken,
  secretMatches,
} from './connection-token.js';
import { GrantRefused, keycloakProvider, type Grant, type IdentityProvider } from './identity.js';
import { connectionManager, ManageRefused, type ContextCheck } from './manage.js';
import { NotAPerson, personVerifier } from './person.js';
import { tokenBuckets } from './rate-limit.js';
import { readConnectionKey, SealRefused, sealerFromKey } from './sealing.js';
import {
  challengeDescription,
  startHosted,
  type HostedLogEntry,
  type HostedServers,
} from './server.js';
import {
  personLockKey,
  type Connection,
  type ConnectionStore,
  type Delegation,
  type DelegationUpdate,
  type NewConnection,
  type NewDelegation,
  type PersonOps,
} from './store.js';

const ORG = '0d4b7b8e-1c2f-4e0a-9d61-5f0a2b9c7e11';
const ROLE = '6a1f2e3d-4c5b-4a69-8778-9f8e7d6c5b4a';
const OTHER_ORG = '11111111-2222-4333-8444-555555555555';
const PERSON = 'person-subject-1';
const AGENT = 'knowledge-fabric-mcp';

/** The store, in memory: the same contract as `pgConnectionStore`, row locks as a mutex. */
function memoryStore(): ConnectionStore & {
  connections: Map<string, Connection>;
  delegations: Map<string, Delegation>;
} {
  const connections = new Map<string, Connection>();
  const delegations = new Map<string, Delegation>();
  let chain = Promise.resolve();
  let locked = false;
  // A transaction, as PostgreSQL gives one: what `work` changed is kept only if it resolves, and
  // undone if it throws. Without this the store forgave an update thrown away by a rollback.
  const transaction =
    <T>(work: () => Promise<T>) =>
    async (): Promise<T> => {
      const before = { connections: new Map(connections), delegations: new Map(delegations) };
      try {
        return await work();
      } catch (error: unknown) {
        connections.clear();
        for (const [k, v] of before.connections) connections.set(k, v);
        delegations.clear();
        for (const [k, v] of before.delegations) delegations.set(k, v);
        throw error;
      }
    };
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const run = chain.then(transaction(work));
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const patch = (id: string, change: DelegationUpdate) => {
    const row = delegations.get(id)!;
    delegations.set(id, {
      ...row,
      ...(change.sealed === undefined ? {} : { sealed: change.sealed }),
      ...('sessionId' in change ? { sessionId: change.sessionId } : {}),
      ...(change.expiresAt === undefined ? {} : { expiresAt: change.expiresAt }),
      ...(change.ended === undefined ? {} : { endedAt: new Date(), endReason: change.ended }),
    });
    return Promise.resolve();
  };
  return {
    connections,
    delegations,
    find: (id) => {
      const connection = connections.get(id);
      return Promise.resolve(
        connection === undefined
          ? undefined
          : { connection, delegation: delegations.get(connection.delegationId)! },
      );
    },
    touch: (id, at) => {
      const row = connections.get(id);
      if (row !== undefined) connections.set(id, { ...row, lastUsedAt: at });
      return Promise.resolve();
    },
    withDelegation: (id, work) =>
      serial(() => work(delegations.get(id)!, (change) => patch(id, change))),
    listFor: (subject) =>
      locked
        ? Promise.reject(new Error('listFor called under the person’s lock'))
        : Promise.resolve(
            [...connections.values()]
              .filter((c) => c.subject === subject)
              .map((connection) => ({
                connection,
                delegation: delegations.get(connection.delegationId)!,
              })),
          ),
    forPerson: (subject, agentClientId, work) =>
      serial(() => {
        const live = [...delegations.values()].find(
          (d) =>
            d.subject === subject && d.agentClientId === agentClientId && d.endedAt === undefined,
        );
        const ops: PersonOps = {
          replace(previous, next: NewDelegation) {
            if (previous !== undefined) void patch(previous.id, { ended: 'replaced' });
            delegations.set(next.id, {
              ...next,
              createdAt: new Date(),
              endedAt: undefined,
              endReason: undefined,
            });
            for (const [id, c] of connections) {
              if (c.subject === subject && c.revokedAt === undefined) {
                connections.set(id, { ...c, delegationId: next.id });
              }
            }
            return Promise.resolve();
          },
          update: patch,
          add(delegationId, owner, c: NewConnection) {
            connections.set(c.id, {
              ...c,
              subject: owner,
              delegationId,
              createdAt: new Date(),
              lastUsedAt: undefined,
              revokedAt: undefined,
            });
            return Promise.resolve();
          },
          revoke(id, at) {
            const c = connections.get(id);
            if (c === undefined || c.subject !== subject || c.revokedAt !== undefined) {
              return Promise.resolve(false);
            }
            connections.set(id, { ...c, revokedAt: at });
            return Promise.resolve(true);
          },
          liveConnections: (delegationId) =>
            Promise.resolve(
              [...connections.values()].filter(
                (c) => c.delegationId === delegationId && c.revokedAt === undefined,
              ).length,
            ),
          unrevokedConnections: () =>
            Promise.resolve(
              [...connections.values()].filter(
                (c) => c.subject === subject && c.revokedAt === undefined,
              ).length,
            ),
        };
        // The person's lock is held: a call back into the store here would need a second pool
        // connection, which deadlocks once the pool is exhausted. Refuse it, as that pool would.
        locked = true;
        return work(live, ops).finally(() => {
          locked = false;
        });
      }),
  };
}

/** An identity provider whose tokens are opaque random strings, and which remembers them all. */
function fakeIdentity(subject = PERSON) {
  const live = new Map<string, string>();
  const issued: string[] = [];
  const state = {
    refreshes: 0,
    ended: [] as string[],
    offline: true,
    subject,
    failNext: undefined as GrantRefused | undefined,
  };
  const mint = (): Grant => {
    const accessToken = `access-${randomBytes(12).toString('hex')}`;
    const refreshToken = `refresh-${randomBytes(12).toString('hex')}`;
    issued.push(accessToken, refreshToken);
    live.set(refreshToken, state.subject);
    return {
      accessToken,
      accessExpiresIn: 300,
      refreshToken,
      refreshExpiresIn: 259_200,
      subject: state.subject,
      authorizedParty: AGENT,
      sessionId: 'session-1',
      offline: state.offline,
    };
  };
  const provider: IdentityProvider = {
    redeem: (code) => {
      if (code !== 'good-code') return Promise.reject(new GrantRefused('invalid_grant', 'no'));
      return Promise.resolve(mint());
    },
    refresh: (refreshToken) => {
      state.refreshes += 1;
      if (state.failNext !== undefined) {
        const failure = state.failNext;
        state.failNext = undefined;
        return Promise.reject(failure);
      }
      if (!live.delete(refreshToken))
        return Promise.reject(new GrantRefused('invalid_grant', 'reused'));
      return Promise.resolve(mint());
    },
    end: (refreshToken) => {
      state.ended.push(refreshToken);
      live.delete(refreshToken);
      return Promise.resolve();
    },
  };
  return { provider, state, issued };
}

const KEY = randomBytes(32);

interface Rig {
  store: ReturnType<typeof memoryStore>;
  identity: ReturnType<typeof fakeIdentity>;
  manager: ReturnType<typeof connectionManager>;
  broker: ReturnType<typeof connectionBroker>;
  clock: { now: number };
  context: ContextCheck & { calls: number };
}

function rig(options: { verdict?: 'confirmed' | 'refused' | 'unavailable' } = {}): Rig {
  const store = memoryStore();
  const identity = fakeIdentity();
  const clock = { now: Date.parse('2026-12-24T12:00:00Z') };
  const sealer = sealerFromKey(KEY);
  const broker = connectionBroker({
    store,
    sealer,
    identity: identity.provider,
    manageUrl: 'https://kf.example.test/assistants',
    now: () => clock.now,
  });
  const context = Object.assign(
    (() => {
      context.calls += 1;
      return Promise.resolve(options.verdict ?? 'confirmed');
    }) as ContextCheck,
    { calls: 0 },
  );
  const manager = connectionManager({
    store,
    sealer,
    identity: identity.provider,
    broker,
    agentClientId: AGENT,
    checkContext: context,
    now: () => clock.now,
  });
  return { store, identity, manager, broker, clock, context };
}

const request = (name = 'Claude on my laptop') => ({
  name,
  organizationId: ORG,
  actingRoleId: ROLE,
  classification: 'internal' as const,
  code: 'good-code',
  codeVerifier: 'v'.repeat(43),
  redirectUri: 'https://kf.example.test/assistants/callback',
});

describe('connection token', () => {
  it('parses only its own shape and matches only its own secret', () => {
    const made = newConnectionToken();
    expect(made.token).toMatch(/^kfc_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/);
    const parsed = parseConnectionToken(made.token)!;
    expect(parsed.id).toBe(made.id);
    expect(secretMatches(made.secretHash, parsed)).toBe(true);
    const other = parseConnectionToken(newConnectionToken().token)!;
    expect(secretMatches(made.secretHash, { id: made.id, secret: other.secret })).toBe(false);
    // The id is bound into the digest: a secret moved onto another row does not match it.
    expect(secretMatches(made.secretHash, { id: other.id, secret: parsed.secret })).toBe(false);
    // A stored hash of the wrong length is a mismatch, not a throw.
    expect(secretMatches(made.secretHash.subarray(0, 16), parsed)).toBe(false);
    for (const bad of [
      '',
      'kfc_',
      `${made.token}x`,
      made.token.replace('kfc_', 'kfx_'),
      made.token.toUpperCase(),
    ]) {
      expect(parseConnectionToken(bad), bad).toBeUndefined();
    }
  });

  it('compares in constant time', async () => {
    // The compare is the crypto module's timingSafeEqual, every time, whether or not it matches
    // (and when the stored length is wrong, too): `===` on the digests would answer early.
    vi.resetModules();
    const calls: number[] = [];
    vi.doMock('node:crypto', async (original) => {
      const real = await original<typeof NodeCrypto>();
      return {
        ...real,
        timingSafeEqual: (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
          calls.push(a.byteLength);
          return real.timingSafeEqual(a, b);
        },
      };
    });
    const fresh = await import('./connection-token.js');
    const made = fresh.newConnectionToken();
    const parsed = fresh.parseConnectionToken(made.token)!;
    expect(fresh.secretMatches(made.secretHash, parsed)).toBe(true);
    expect(fresh.secretMatches(Buffer.alloc(32), parsed)).toBe(false);
    expect(fresh.secretMatches(Buffer.alloc(7), parsed)).toBe(false);
    expect(calls).toEqual([32, 32, 32]);
    vi.doUnmock('node:crypto');
    vi.resetModules();
  });

  it('reads a bearer header and nothing else', () => {
    expect(bearerOf('Bearer abc')).toBe('abc');
    expect(bearerOf('bearer abc')).toBe('abc');
    expect(bearerOf('Basic abc')).toBeUndefined();
    expect(bearerOf('Bearer a b')).toBeUndefined();
    expect(bearerOf(['Bearer a', 'Bearer b'])).toBeUndefined();
    expect(bearerOf(undefined)).toBeUndefined();
  });
});

describe('sealing', () => {
  it('takes the person’s lock on a key PostgreSQL accepts, one per person and client', () => {
    // PostgreSQL refuses a NUL in any text parameter; the first live connection failed on one.
    const key = personLockKey('d4c3b2a1-0000-4000-8000-000000000001', 'knowledge-fabric-mcp');
    expect(key).not.toMatch(/\0/);
    expect(personLockKey('a,b', 'c')).not.toBe(personLockKey('a', 'b,c'));
  });

  it('opens only for the row it was sealed to, and refuses a tampered envelope', () => {
    const sealer = sealerFromKey(KEY);
    const binding = { delegationId: 'd-1', subject: PERSON };
    const sealed = sealer.seal('refresh-secret', binding);
    expect(sealed).toMatch(/^kfmd1\./);
    expect(sealed).not.toContain('refresh-secret');
    expect(sealer.open(sealed, binding)).toBe('refresh-secret');
    expect(() => sealer.open(sealed, { ...binding, delegationId: 'd-2' })).toThrow(SealRefused);
    expect(() => sealer.open(sealed, { ...binding, subject: 'someone-else' })).toThrow(SealRefused);
    // Every seal draws a fresh nonce, so tamper many. The character changed is the one tested:
    // choosing it by the last character while changing the one before left the envelope as it
    // was once in about 64 runs, and main's CI went red on 0137a50d.
    for (let i = 0; i < 64; i += 1) {
      const fresh = sealer.seal('refresh-secret', binding);
      const at = fresh.length - 2;
      const tampered = fresh.slice(0, at) + (fresh[at] === 'A' ? 'B' : 'A') + fresh.slice(at + 1);
      expect(tampered).not.toBe(fresh);
      expect(() => sealer.open(tampered, binding)).toThrow(SealRefused);
    }
    expect(() => sealerFromKey(randomBytes(32)).open(sealed, binding)).toThrow(SealRefused);
  });

  it('reads the key only from an owner-only file of 32 bytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kf-mcp-key-'));
    try {
      const path = join(dir, 'connection-key');
      writeFileSync(path, `${randomBytes(32).toString('base64')}\n`, { mode: 0o600 });
      expect(readConnectionKey(path)).toHaveLength(32);
      chmodSync(path, 0o640);
      expect(() => readConnectionKey(path)).toThrow(/readable by others|owner/);
      writeFileSync(path, `${randomBytes(16).toString('base64')}\n`, { mode: 0o600 });
      chmodSync(path, 0o600);
      expect(() => readConnectionKey(path)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the broker', () => {
  let r: Rig;
  beforeEach(() => {
    r = rig();
  });

  it('answers a live connection with its delegation, cached until near expiry', async () => {
    const { token, connection } = await r.manager.create(PERSON, request());
    const first = await r.broker.resolve(`Bearer ${token}`);
    expect(first.connection.id).toBe(connection.id);
    expect(first.accessToken).toMatch(/^access-/);
    expect(r.identity.state.refreshes).toBe(1);
    r.clock.now += 200_000;
    expect((await r.broker.resolve(`Bearer ${token}`)).accessToken).toBe(first.accessToken);
    expect(r.identity.state.refreshes).toBe(1);
    // Within thirty seconds of the access token's end, it refreshes.
    r.clock.now += 75_000;
    const third = await r.broker.resolve(`Bearer ${token}`);
    expect(third.accessToken).not.toBe(first.accessToken);
    expect(r.identity.state.refreshes).toBe(2);
  });

  it('refreshes once for many concurrent requests (the refresh token rotates)', async () => {
    const { token } = await r.manager.create(PERSON, request());
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => r.broker.resolve(`Bearer ${token}`)),
    );
    expect(new Set(answers.map((a) => a.accessToken)).size).toBe(1);
    expect(r.identity.state.refreshes).toBe(1);
  });

  it('refuses a revoked connection at once, cached token or not', async () => {
    const { token, connection } = await r.manager.create(PERSON, request());
    await r.broker.resolve(`Bearer ${token}`);
    await r.manager.revoke(PERSON, connection.id);
    const refusal = await r.broker.resolve(`Bearer ${token}`).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ConnectionRefused);
    expect((refusal as ConnectionRefused).code).toBe('connection_revoked');
    expect((refusal as ConnectionRefused).status).toBe(401);
    expect((refusal as ConnectionRefused).message).toContain('https://kf.example.test/assistants');
  });

  it('refuses an expired delegation, and one the provider no longer honours', async () => {
    const { token } = await r.manager.create(PERSON, request());
    r.clock.now += 259_200_000 + 1;
    const expired = await r.broker.resolve(`Bearer ${token}`).catch((e: unknown) => e);
    expect((expired as ConnectionRefused).code).toBe('connection_expired');

    const s = rig();
    const made = await s.manager.create(PERSON, request());
    s.identity.state.failNext = new GrantRefused('invalid_grant', 'session gone');
    const gone = await s.broker.resolve(`Bearer ${made.token}`).catch((e: unknown) => e);
    expect((gone as ConnectionRefused).code).toBe('connection_expired');
    expect([...s.store.delegations.values()][0]!.endReason).toBe('expired');
    // And it stays refused without asking the provider again.
    const again = await s.broker.resolve(`Bearer ${made.token}`).catch((e: unknown) => e);
    expect((again as ConnectionRefused).code).toBe('connection_expired');
    expect(s.identity.state.refreshes).toBe(1);
  });

  it('refuses a delegation ended elsewhere, though its access token is still cached', async () => {
    // Another server process, or the last revoke through the management port, ends the row; the
    // cache in this process must not outlive it.
    const { token } = await r.manager.create(PERSON, request());
    expect((await r.broker.resolve(`Bearer ${token}`)).accessToken).toMatch(/^access-/);
    const refreshes = r.identity.state.refreshes;
    const [id, row] = [...r.store.delegations.entries()][0]!;
    r.store.delegations.set(id, { ...row, endedAt: new Date(r.clock.now), endReason: 'expired' });
    const refusal = await r.broker.resolve(`Bearer ${token}`).catch((e: unknown) => e);
    expect((refusal as ConnectionRefused).code).toBe('connection_expired');
    expect(r.identity.state.refreshes).toBe(refreshes);
  });

  it('records the end when the provider answers for somebody else, and ends that grant', async () => {
    const { token } = await r.manager.create(PERSON, request());
    r.identity.state.subject = 'somebody-else';
    r.clock.now += 300_000; // past the cached access token: the next request refreshes
    const refusal = await r.broker.resolve(`Bearer ${token}`).catch((e: unknown) => e);
    expect((refusal as ConnectionRefused).code).toBe('connection_expired');
    const row = [...r.store.delegations.values()][0]!;
    // Committed, not rolled back with the refusal: the next request does not ask again.
    expect(row.endReason).toBe('expired');
    expect(r.identity.state.ended).toHaveLength(1);
    const refreshes = r.identity.state.refreshes;
    await r.broker.resolve(`Bearer ${token}`).catch(() => undefined);
    expect(r.identity.state.refreshes).toBe(refreshes);
  });

  it('gives one answer for an unknown id and a wrong secret', async () => {
    const { token } = await r.manager.create(PERSON, request());
    const parsed = parseConnectionToken(token)!;
    const wrongSecret = `kfc_${parsed.id.replaceAll('-', '')}_${'A'.repeat(43)}`;
    const unknown = newConnectionToken().token;
    const answers = await Promise.all(
      [wrongSecret, unknown].map((t) => r.broker.resolve(`Bearer ${t}`).catch((e: unknown) => e)),
    );
    expect(answers.map((a) => (a as ConnectionRefused).code)).toEqual([
      'invalid_connection_token',
      'invalid_connection_token',
    ]);
    expect((answers[0] as Error).message).toBe((answers[1] as Error).message);
    expect(r.identity.state.refreshes).toBe(0);
  });

  it('says what to do with no token, or something that is not one', async () => {
    const none = await r.broker.resolve(undefined).catch((e: unknown) => e);
    expect((none as ConnectionRefused).code).toBe('no_connection_token');
    const jwt = await r.broker.resolve('Bearer eyJhbGciOi.x.y').catch((e: unknown) => e);
    expect((jwt as ConnectionRefused).code).toBe('invalid_connection_token');
    expect((jwt as Error).message).toMatch(/begin "kfc_"/);
  });
});

describe('an assistant never exceeds its person', () => {
  it('makes no connection from a grant for somebody else, and ends that grant', async () => {
    const r = rig();
    r.identity.state.subject = 'somebody-else';
    const refusal = await r.manager.create(PERSON, request()).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ManageRefused);
    expect((refusal as ManageRefused).code).toBe('not_your_grant');
    expect(r.identity.state.ended).toHaveLength(1);
    expect(r.store.connections.size).toBe(0);
  });

  it('makes none in a context the API refuses the person, and ends that grant', async () => {
    const r = rig({ verdict: 'refused' });
    const refusal = await r.manager.create(PERSON, request()).catch((e: unknown) => e);
    expect((refusal as ManageRefused).code).toBe('context_refused');
    expect(r.context.calls).toBe(1);
    expect(r.identity.state.ended).toHaveLength(1);
    expect(r.store.connections.size).toBe(0);
  });

  it('makes none from a grant that is not offline', async () => {
    const r = rig();
    r.identity.state.offline = false;
    const refusal = await r.manager.create(PERSON, request()).catch((e: unknown) => e);
    expect((refusal as ManageRefused).code).toBe('not_offline');
    expect(r.store.connections.size).toBe(0);
  });

  it('tells the person what to do when the provider fails the code (a sign-in too old)', async () => {
    // Keycloak 26.4 answers 500 to a code from a browser session older than the realm's offline
    // maximum (identity.ts, GrantRefused). The provider adapter names it, the manager says why.
    const provider = keycloakProvider({
      endpoints: {
        tokenEndpoint: 'https://idp.example.test/token',
        revocationEndpoint: 'https://idp.example.test/revoke',
        jwksUri: 'https://idp.example.test/certs',
      },
      clientId: AGENT,
      clientSecret: () => 'not-a-real-secret',
      fetcher: () => Promise.resolve(new Response('{"error":"unknown_error"}', { status: 500 })),
    });
    const failure = await provider
      .redeem('a-code', 'v'.repeat(43), 'https://kf.example.test/assistants/callback')
      .catch((e: unknown) => e);
    expect((failure as GrantRefused).kind).toBe('failed');
    const r = rig();
    r.identity.provider.redeem = () => Promise.reject(failure);
    const refusal = await r.manager.create(PERSON, request()).catch((e: unknown) => e);
    expect((refusal as ManageRefused).code).toBe('sign_in_too_old');
    expect((refusal as ManageRefused).status).toBe(502);
    expect((refusal as ManageRefused).message).toMatch(/sign out, sign in again/);
    expect(r.store.connections.size).toBe(0);
  });

  it('ends the redeemed grant whatever fails after it, the store included', async () => {
    const r2 = rig();
    r2.store.forPerson = () => Promise.reject(new Error('the database went away'));
    await expect(r2.manager.create(PERSON, request())).rejects.toThrow('the database went away');
    expect(r2.identity.state.ended).toHaveLength(1);
    const r4 = rig();
    r4.store.forPerson = () => Promise.reject(new Error('the database went away'));
    await expect(r4.manager.renew(PERSON, request())).rejects.toThrow('the database went away');
    expect(r4.identity.state.ended).toHaveLength(1);
  });

  it('lets nobody list or revoke another person’s connection', async () => {
    const r = rig();
    const { connection } = await r.manager.create(PERSON, request());
    expect(await r.manager.list('somebody-else')).toEqual([]);
    const refusal = await r.manager.revoke('somebody-else', connection.id).catch((e: unknown) => e);
    expect((refusal as ManageRefused).status).toBe(404);
    expect(r.store.connections.get(connection.id)!.revokedAt).toBeUndefined();
  });

  it('ends the delegation at the provider when its last connection is revoked', async () => {
    const r = rig();
    const one = await r.manager.create(PERSON, request('laptop'));
    const two = await r.manager.create(PERSON, request('desktop'));
    // Both follow the person's one delegation; the first grant was replaced by the second.
    expect(new Set([...r.store.connections.values()].map((c) => c.delegationId)).size).toBe(1);
    await r.manager.revoke(PERSON, one.connection.id);
    expect([...r.store.delegations.values()].filter((d) => d.endedAt === undefined)).toHaveLength(
      1,
    );
    const before = r.identity.state.ended.length;
    await r.manager.revoke(PERSON, two.connection.id);
    expect(r.identity.state.ended.length).toBe(before + 1);
    expect([...r.store.delegations.values()].every((d) => d.endedAt !== undefined)).toBe(true);
    const listed = await r.manager.list(PERSON);
    expect(listed.map((c) => c.status)).toEqual(['revoked', 'revoked']);
  });

  it('renews an expired connection under the same token', async () => {
    const r = rig();
    const { token } = await r.manager.create(PERSON, request());
    r.clock.now += 259_200_000 + 1;
    await expect(r.broker.resolve(`Bearer ${token}`)).rejects.toThrow(/expired/);
    await r.manager.renew(PERSON, {
      code: 'good-code',
      codeVerifier: 'v'.repeat(43),
      redirectUri: 'https://kf.example.test/assistants/callback',
    });
    expect((await r.broker.resolve(`Bearer ${token}`)).accessToken).toMatch(/^access-/);
  });
});

describe('the person verifier', () => {
  it('takes only the web application’s own token for a person', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
    const issuer = 'https://idp.example.test/realms/kf';
    const verifier = personVerifier({
      issuer,
      webClientId: 'knowledge-fabric-web',
      keys: async () => {
        const { importJWK } = await import('jose');
        return importJWK(jwk, 'RS256');
      },
    });
    const sign = (claims: Record<string, unknown>) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(issuer)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
    expect(await verifier.subjectOf(await sign({ sub: PERSON, azp: 'knowledge-fabric-web' }))).toBe(
      PERSON,
    );
    // An agent's token (even this server's own) never manages connections: no agent makes one.
    await expect(
      verifier.subjectOf(await sign({ sub: PERSON, azp: AGENT, act: { client_id: AGENT } })),
    ).rejects.toThrow(NotAPerson);
    await expect(
      verifier.subjectOf(
        await sign({ sub: PERSON, azp: 'knowledge-fabric-web', act: { client_id: 'x' } }),
      ),
    ).rejects.toThrow(NotAPerson);
    await expect(verifier.subjectOf('not-a-jwt')).rejects.toThrow(NotAPerson);
  });
});

describe('the hosted MCP endpoint', () => {
  let r: Rig;
  let servers: HostedServers;
  let logs: HostedLogEntry[];
  let apiCalls: { url: string; headers: Record<string, string> }[];
  let stderr: string[];
  let base: string;

  beforeEach(async () => {
    r = rig();
    logs = [];
    apiCalls = [];
    stderr = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
    const fakeApi: typeof fetch = (input, init) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      apiCalls.push({ url: String(input), headers });
      return Promise.resolve(
        new Response(JSON.stringify({ results: [], lexical: [], semantic: [], withheldCount: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    };
    servers = await startHosted({
      apiUrl: new URL('http://127.0.0.1:9/'),
      publicHostname: 'kf.example.test',
      broker: r.broker,
      manager: r.manager,
      person: { subjectOf: () => Promise.reject(new NotAPerson('none')) },
      perConnection: tokenBuckets({ burst: 5, perMinute: 60, now: () => r.clock.now }),
      failedPerAddress: tokenBuckets({ burst: 3, perMinute: 1, now: () => r.clock.now }),
      managePerSubject: tokenBuckets({ burst: 4, perMinute: 1, now: () => r.clock.now }),
      log: (entry) => logs.push(entry),
      fetchImpl: fakeApi,
      httpPort: 0,
      managePort: 0,
    });
    base = `http://127.0.0.1:${String((servers.mcp.address() as AddressInfo).port)}/mcp`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await servers.close();
  });

  async function client(token: string, extraHeaders: Record<string, string> = {}) {
    const c = new Client({ name: 'kf-hosted-test', version: '0.0.0' });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(base), {
        requestInit: { headers: { authorization: `Bearer ${token}`, ...extraHeaders } },
      }),
    );
    return c;
  }

  it('acts in the connection’s own context, whatever the client sends', async () => {
    const { token, connection } = await r.manager.create(PERSON, request());
    const c = await client(token, {
      'x-kf-organization': OTHER_ORG,
      'x-kf-classification': 'restricted',
      'x-kf-acting-role': OTHER_ORG,
    });
    const result = await c.callTool({ name: 'search', arguments: { query: 'pump' } });
    expect(result.isError ?? false).toBe(false);
    await c.close();
    expect(apiCalls).toHaveLength(1);
    const call = apiCalls[0]!;
    expect(new URL(call.url).pathname).toBe('/search');
    expect(call.headers['x-kf-organization']).toBe(ORG);
    expect(call.headers['x-kf-acting-role']).toBe(ROLE);
    expect(call.headers['x-kf-classification']).toBe('internal');
    // The API is asked with the person's delegated token, never the connection token.
    expect(call.headers['authorization']).toMatch(/^Bearer access-/);
    expect(call.headers['authorization']).not.toContain(token);
    expect(
      logs.some((l) => l.connection === connection.id && l.tool === 'search' && l.outcome === 'ok'),
    ).toBe(true);
  });

  it('refuses the next request after revocation with a 401 that says what to do', async () => {
    const { token, connection } = await r.manager.create(PERSON, request());
    const c = await client(token);
    await c.callTool({ name: 'search', arguments: { query: 'pump' } });
    await r.manager.revoke(PERSON, connection.id);
    const answer = await fetch(base, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(answer.status).toBe(401);
    expect(answer.headers.get('www-authenticate')).toMatch(
      /^Bearer realm="knowledge-fabric", error="invalid_token"/,
    );
    const body = (await answer.json()) as { error: string; message: string };
    expect(body.error).toBe('connection_revoked');
    expect(body.message).toMatch(/revoked/);
    await expect(c.callTool({ name: 'search', arguments: { query: 'pump' } })).rejects.toThrow();
    await c.close().catch(() => undefined);
  });

  it('answers every refusal with a challenge Node can send, and keeps serving', async () => {
    // The messages are typographic (Knowledge Fabric’s); a header value outside Latin-1 made
    // writeHead throw and took the whole process down on the first request with no token
    // (found on the live stack, 2026-12-24).
    const { token, connection } = await r.manager.create(PERSON, request());
    const ask = (authorization?: string) =>
      fetch(base, {
        method: 'POST',
        headers: {
          ...(authorization === undefined ? {} : { authorization }),
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
    const seen: string[] = [];
    for (const authorization of [
      undefined,
      'Bearer eyJhbGciOiJSUzI1NiJ9.e30.x',
      `Bearer ${token}x`,
    ]) {
      const answer = await ask(authorization);
      expect(answer.status).toBe(401);
      const challenge = answer.headers.get('www-authenticate') ?? '';
      expect(challenge).toMatch(
        /^Bearer realm="knowledge-fabric", error="invalid_token", error_description="[\x20\x21\x23-\x5B\x5D-\x7E]*"$/,
      );
      seen.push(((await answer.json()) as { error: string }).error);
    }
    await r.manager.revoke(PERSON, connection.id);
    r.clock.now += 60_000; // three failures spent this address's burst; a minute refills one
    const revoked = await ask(`Bearer ${token}`);
    expect(revoked.status).toBe(401);
    seen.push(((await revoked.json()) as { error: string }).error);
    expect(seen).toStrictEqual([
      'no_connection_token',
      'invalid_connection_token',
      'invalid_connection_token',
      'connection_revoked',
    ]);
    expect(challengeDescription('Knowledge Fabric’s “page” — go…\\')).toBe(
      "Knowledge Fabric's 'page' - go...",
    );
  });

  it('writes no token, secret or delegated credential to any log line', async () => {
    const { token } = await r.manager.create(PERSON, request());
    const c = await client(token);
    await c.callTool({ name: 'search', arguments: { query: 'pump' } });
    await c.close();
    const parsed = parseConnectionToken(token)!;
    await fetch(base, { method: 'POST', headers: { authorization: `Bearer ${token}x` } });
    await fetch(base, {
      method: 'POST',
      headers: { authorization: `Bearer kfc_${parsed.id}_${'B'.repeat(43)}` },
    });
    const everything = JSON.stringify(logs) + stderr.join('');
    expect(logs.length).toBeGreaterThan(2);
    for (const secret of [token, parsed.secret, ...r.identity.issued]) {
      expect(everything, 'a credential reached the log').not.toContain(secret);
    }
    for (const sealed of [...r.store.delegations.values()].map((d) => d.sealed)) {
      expect(everything).not.toContain(sealed);
    }
  });

  it('limits failed attempts per address, and requests per connection', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      statuses.push(
        (
          await fetch(base, {
            method: 'POST',
            headers: { authorization: `Bearer ${newConnectionToken().token}` },
          })
        ).status,
      );
    }
    expect(statuses).toEqual([401, 401, 401, 429, 429]);

    const { token } = await r.manager.create(PERSON, request());
    const seen: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const answer = await fetch(base, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/list' }),
      });
      seen.push(answer.status);
      await answer.body?.cancel();
    }
    expect(seen.slice(0, 5).every((s) => s === 200)).toBe(true);
    expect(seen.slice(5)).toEqual([429, 429]);
  });

  it('survives a request target that no URL parser accepts, on both listeners', async () => {
    // `new URL('//', base)` throws, and Node's HTTP parser hands such a target to the listener;
    // thrown there, it was an uncaught exception that took the process down.
    const { connect } = await import('node:net');
    const raw = (port: number, line: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = connect(port, '127.0.0.1', () => {
          socket.write(
            `${line}\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
          );
        });
        let answer = '';
        socket.on('data', (chunk: Buffer) => (answer += chunk.toString('latin1')));
        socket.on('end', () => resolve(answer.split('\r\n', 1)[0] ?? ''));
        socket.on('error', reject);
      });
    const mcpPort = (servers.mcp.address() as AddressInfo).port;
    const managePort = (servers.manage.address() as AddressInfo).port;
    for (const target of ['//', '//a@b', '//[']) {
      expect(await raw(mcpPort, `POST ${target} HTTP/1.1`)).toMatch(/^HTTP\/1\.1 404 /);
      expect(await raw(managePort, `GET ${target}connections HTTP/1.1`)).toMatch(
        /^HTTP\/1\.1 404 /,
      );
    }
    // And both still answer the next request.
    expect((await fetch(base, { method: 'POST' })).status).toBe(401);
    expect((await fetch(`http://127.0.0.1:${String(managePort)}/connections`)).status).toBe(401);
  });

  it('limits a person’s management calls', async () => {
    const own = await startHosted({
      apiUrl: new URL('http://127.0.0.1:9/'),
      publicHostname: 'kf.example.test',
      broker: r.broker,
      manager: r.manager,
      person: {
        subjectOf: (t) =>
          t === 'person-token' ? Promise.resolve(PERSON) : Promise.reject(new NotAPerson('no')),
      },
      perConnection: tokenBuckets({ burst: 5, perMinute: 60, now: () => r.clock.now }),
      failedPerAddress: tokenBuckets({ burst: 3, perMinute: 1, now: () => r.clock.now }),
      managePerSubject: tokenBuckets({ burst: 4, perMinute: 1, now: () => r.clock.now }),
      log: (entry) => logs.push(entry),
      httpPort: 0,
      managePort: 0,
    });
    try {
      const url = `http://127.0.0.1:${String((own.manage.address() as AddressInfo).port)}/connections`;
      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        statuses.push(
          (await fetch(url, { headers: { authorization: 'Bearer person-token' } })).status,
        );
      }
      expect(statuses).toStrictEqual([200, 200, 200, 200, 429, 429]);
    } finally {
      await own.close();
    }
  });

  it('answers only at /mcp, and only for its own host name', async () => {
    const { token } = await r.manager.create(PERSON, request());
    const elsewhere = await fetch(base.replace('/mcp', '/other'), {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(elsewhere.status).toBe(404);
    const port = (servers.mcp.address() as AddressInfo).port;
    const { request: send } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const req = send(
        {
          host: '127.0.0.1',
          port,
          path: '/mcp',
          method: 'POST',
          headers: { host: 'evil.example', authorization: `Bearer ${token}` },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
    const origin = await fetch(base, {
      method: 'POST',
      headers: { origin: 'https://evil.example', authorization: `Bearer ${token}` },
    });
    expect(origin.status).toBe(403);
  });
});
