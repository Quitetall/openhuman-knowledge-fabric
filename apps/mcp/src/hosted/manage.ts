/**
 * Making, listing, renewing and revoking a person's connections (KF-ADR-0047 decisions 1, 2 and
 * 5). The web application is the only caller, on loopback, with the person's own access token.
 *
 * MAKING ONE. The web application has sent the person through the realm's authorization endpoint
 * for this server's agent client, asking for `offline_access`; their single sign-on session makes
 * that a redirect, not a sign-in. It hands the code here with its PKCE verifier. This server — the
 * only holder of the client's secret — redeems it, and keeps the result only if:
 *
 *   - the grant is for the person who asked (`sub` of the code's tokens equals the subject of the
 *     web token that asked), so nobody makes a connection that acts as somebody else;
 *   - it is an offline grant, so it outlives the browser session that made it;
 *   - the API accepts the context the person chose, for the delegated token, exactly as it would
 *     answer the agent's first call: an organization they belong to, an assignment they hold, a
 *     ceiling within their clearance. A refused context ends the grant and makes nothing.
 *
 * A person has one live delegation per agent client, shared by their connections (`store.ts` says
 * why). A new grant replaces it; one from another provider session ends the old session first.
 *
 * REVOKING ONE takes effect on the next request (`broker.ts` reads the row every time). When it was
 * the person's last live connection, the delegation is ended at the provider too: nothing is left
 * that could mint a token for them.
 */

import { randomUUID } from 'node:crypto';
import { newConnectionToken } from './connection-token.js';
import { GrantRefused, type Grant, type IdentityProvider } from './identity.js';
import type { Broker } from './broker.js';
import type { Sealer } from './sealing.js';
import type { Classification, ConnectionStore, Delegation, PersonOps } from './store.js';

/** Any letter case; each is stored and compared lowercased, as PostgreSQL prints a uuid. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLASSIFICATIONS = new Set<Classification>([
  'public',
  'internal',
  'confidential',
  'restricted',
]);
export const MAX_CONNECTION_NAME = 80;
/** A person keeps at most this many live connections. */
export const MAX_LIVE_CONNECTIONS = 20;

export class ManageRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 429 | 502 | 503 = 400,
  ) {
    super(message);
    this.name = 'ManageRefused';
  }
}

export interface ConnectionView {
  readonly id: string;
  readonly name: string;
  readonly organizationId: string;
  readonly actingRoleId: string;
  readonly classification: Classification;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly expiresAt: string;
  readonly status: 'live' | 'revoked' | 'expired';
  readonly revokedAt: string | null;
}

export interface CodeGrant {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
}

export interface NewConnectionRequest extends CodeGrant {
  readonly name: string;
  readonly organizationId: string;
  readonly actingRoleId: string;
  readonly classification: Classification;
}

/** Whether the API accepts `context` for a delegated token: 'confirmed', 'refused' or 'unavailable'. */
export type ContextCheck = (
  accessToken: string,
  context: { organizationId: string; actingRoleId: string; classification: Classification },
) => Promise<'confirmed' | 'refused' | 'unavailable'>;

export interface Manager {
  list(subject: string): Promise<ConnectionView[]>;
  create(
    subject: string,
    request: NewConnectionRequest,
  ): Promise<{ connection: ConnectionView; token: string }>;
  renew(subject: string, grant: CodeGrant): Promise<{ expiresAt: string }>;
  revoke(subject: string, id: string): Promise<void>;
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;
}

/** Validate a creation request's body; every refusal is a sentence a person can act on. */
export function parseNewConnection(body: unknown): NewConnectionRequest {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const name = typeof b['name'] === 'string' ? b['name'].trim().replace(/\s+/g, ' ') : '';
  if (name.length < 1 || name.length > MAX_CONNECTION_NAME) {
    throw new ManageRefused(
      'invalid_name',
      `Give the connection a name of 1 to ${String(MAX_CONNECTION_NAME)} characters, such as “Claude on my laptop”.`,
    );
  }
  const organizationId = text(b['organizationId'], 36)?.toLowerCase();
  const actingRoleId = text(b['actingRoleId'], 36)?.toLowerCase();
  const classification = b['classification'];
  if (organizationId === undefined || !UUID.test(organizationId)) {
    throw new ManageRefused('invalid_context', 'The connection names no organization.');
  }
  if (actingRoleId === undefined || !UUID.test(actingRoleId)) {
    throw new ManageRefused('invalid_context', 'The connection names no assignment.');
  }
  if (
    typeof classification !== 'string' ||
    !CLASSIFICATIONS.has(classification as Classification)
  ) {
    throw new ManageRefused('invalid_context', 'The connection names no classification ceiling.');
  }
  return {
    name,
    organizationId,
    actingRoleId,
    classification: classification as Classification,
    ...parseCodeGrant(b),
  };
}

export function parseCodeGrant(body: unknown): CodeGrant {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const code = text(b['code'], 4096);
  const codeVerifier = text(b['codeVerifier'], 128);
  const redirectUri = text(b['redirectUri'], 2048);
  if (code === undefined || codeVerifier === undefined || redirectUri === undefined) {
    throw new ManageRefused('invalid_grant', 'The sign-in step did not finish; start again.');
  }
  return { code, codeVerifier, redirectUri };
}

function view(
  connection: {
    id: string;
    name: string;
    organizationId: string;
    actingRoleId: string;
    classification: Classification;
    createdAt: Date;
    lastUsedAt: Date | undefined;
    revokedAt: Date | undefined;
  },
  delegation: Delegation,
  now: number,
): ConnectionView {
  const expired = delegation.endedAt !== undefined || delegation.expiresAt.getTime() <= now;
  return {
    id: connection.id,
    name: connection.name,
    organizationId: connection.organizationId,
    actingRoleId: connection.actingRoleId,
    classification: connection.classification,
    createdAt: connection.createdAt.toISOString(),
    lastUsedAt: connection.lastUsedAt?.toISOString() ?? null,
    expiresAt: (delegation.endedAt ?? delegation.expiresAt).toISOString(),
    status: connection.revokedAt !== undefined ? 'revoked' : expired ? 'expired' : 'live',
    revokedAt: connection.revokedAt?.toISOString() ?? null,
  };
}

export function connectionManager(options: {
  readonly store: ConnectionStore;
  readonly sealer: Sealer;
  readonly identity: IdentityProvider;
  readonly broker: Broker;
  readonly agentClientId: string;
  readonly checkContext: ContextCheck;
  readonly now?: () => number;
}): Manager {
  const now = options.now ?? Date.now;

  /** Redeem a code for the person who asked, or refuse and end whatever it granted. */
  async function grantFor(subject: string, request: CodeGrant): Promise<Grant> {
    let grant: Grant;
    try {
      grant = await options.identity.redeem(
        request.code,
        request.codeVerifier,
        request.redirectUri,
      );
    } catch (error: unknown) {
      if (error instanceof GrantRefused && error.kind === 'unavailable') {
        throw new ManageRefused(
          'identity_unavailable',
          'The sign-in service did not answer; try again.',
          503,
        );
      }
      if (error instanceof GrantRefused && error.kind === 'failed') {
        // Most often a browser sign-in older than the realm's offline-session maximum (identity.ts).
        throw new ManageRefused(
          'sign_in_too_old',
          'The sign-in service could not start a connection from this sign-in. If you have stayed ' +
            'signed in on this browser for more than a week, sign out, sign in again and try once ' +
            'more; otherwise try again in a few minutes.',
          502,
        );
      }
      throw new ManageRefused(
        'invalid_grant',
        'The sign-in step was refused or had already been used; start again.',
      );
    }
    const refuse = async (refusal: ManageRefused): Promise<never> => {
      await options.identity.end(grant.refreshToken).catch(() => undefined);
      throw refusal;
    };
    if (grant.subject !== subject) {
      return refuse(
        new ManageRefused(
          'not_your_grant',
          'The sign-in step was completed by another account than the one signed in here.',
          403,
        ),
      );
    }
    if (!grant.offline) {
      return refuse(
        new ManageRefused(
          'not_offline',
          'Knowledge Fabric’s sign-in service did not grant lasting access. Ask the person who runs it.',
          503,
        ),
      );
    }
    return grant;
  }

  /**
   * Make `grant` the person's live delegation, inside `forPerson`. Returns the new id and, when
   * the one it replaces lives in another provider session, that session's refresh token: the
   * caller ends it at the provider once the transaction has committed, never before (a rollback
   * would leave a live row whose grant is already gone).
   */
  async function adopt(
    subject: string,
    live: Delegation | undefined,
    grant: Grant,
    replace: PersonOps['replace'],
  ): Promise<{ id: string; endAfterCommit: string | undefined }> {
    const id = randomUUID();
    let endAfterCommit: string | undefined;
    if (live !== undefined && live.sessionId !== undefined && live.sessionId !== grant.sessionId) {
      // Another provider session: end it, or it lingers until its idle bound with nobody using it.
      // The same session is NOT ended: the new grant lives in it.
      try {
        endAfterCommit = options.sealer.open(live.sealed, { delegationId: live.id, subject });
      } catch {
        // Unopenable: it is replaced below, and dies at its idle bound.
      }
    }
    await replace(live, {
      id,
      subject,
      agentClientId: options.agentClientId,
      sealed: options.sealer.seal(grant.refreshToken, { delegationId: id, subject }),
      sessionId: grant.sessionId,
      expiresAt: new Date(now() + grant.refreshExpiresIn * 1000),
    });
    return { id, endAfterCommit };
  }

  /** End a grant at the provider, best effort: it is over here whatever the provider says. */
  const endQuietly = (refreshToken: string | undefined): Promise<void> =>
    refreshToken === undefined
      ? Promise.resolve()
      : options.identity.end(refreshToken).catch(() => undefined);

  /**
   * Run `work` under the person's lock with a grant just redeemed. On ANY failure the grant is
   * ended at the provider (nothing here holds it any more); on success the session it replaced is.
   */
  async function withGrant(
    subject: string,
    grant: Grant,
    work: (
      live: Delegation | undefined,
      ops: PersonOps,
    ) => Promise<{ replaced: Delegation | undefined; endAfterCommit: string | undefined }>,
  ): Promise<void> {
    let done;
    try {
      done = await options.store.forPerson(subject, options.agentClientId, work);
    } catch (error: unknown) {
      await endQuietly(grant.refreshToken);
      throw error;
    }
    if (done.replaced !== undefined) options.broker.forget(done.replaced.id);
    await endQuietly(done.endAfterCommit);
  }

  return {
    async list(subject) {
      const rows = await options.store.listFor(subject);
      return rows.map(({ connection, delegation }) => view(connection, delegation, now()));
    },

    async create(subject, request) {
      const grant = await grantFor(subject, request);
      const context = {
        organizationId: request.organizationId,
        actingRoleId: request.actingRoleId,
        classification: request.classification,
      };
      let verdict: Awaited<ReturnType<ContextCheck>>;
      try {
        verdict = await options.checkContext(grant.accessToken, context);
      } catch (error: unknown) {
        await endQuietly(grant.refreshToken);
        throw error;
      }
      if (verdict !== 'confirmed') {
        await endQuietly(grant.refreshToken);
        throw verdict === 'refused'
          ? new ManageRefused(
              'context_refused',
              'Knowledge Fabric did not accept that organization, assignment and level for you. Choose them again and retry.',
              403,
            )
          : new ManageRefused(
              'api_unavailable',
              'Knowledge Fabric did not answer; try again.',
              503,
            );
      }
      const token = newConnectionToken();
      await withGrant(subject, grant, async (live, ops) => {
        if ((await ops.unrevokedConnections()) >= MAX_LIVE_CONNECTIONS) {
          throw new ManageRefused(
            'too_many_connections',
            `You already have ${String(MAX_LIVE_CONNECTIONS)} connections. Revoke one you no longer use first.`,
            409,
          );
        }
        const adopted = await adopt(subject, live, grant, ops.replace);
        await ops.add(adopted.id, subject, {
          id: token.id,
          name: request.name,
          secretHash: token.secretHash,
          ...context,
        });
        return { replaced: live, endAfterCommit: adopted.endAfterCommit };
      });
      const found = await options.store.find(token.id);
      if (found === undefined) throw new Error('the connection just made cannot be read back');
      return { connection: view(found.connection, found.delegation, now()), token: token.token };
    },

    async renew(subject, request) {
      const grant = await grantFor(subject, request);
      const expiresAt = new Date(now() + grant.refreshExpiresIn * 1000);
      await withGrant(subject, grant, async (live, ops) => {
        // Every connection of theirs that is not revoked follows the new delegation (`replace`),
        // including one whose delegation had already expired.
        if ((await ops.unrevokedConnections()) === 0) {
          throw new ManageRefused(
            'nothing_to_renew',
            'You have no connection to renew. Make one instead.',
            404,
          );
        }
        const adopted = await adopt(subject, live, grant, ops.replace);
        return { replaced: live, endAfterCommit: adopted.endAfterCommit };
      });
      return { expiresAt: expiresAt.toISOString() };
    },

    async revoke(subject, given) {
      const id = given.toLowerCase();
      if (!UUID.test(id)) throw new ManageRefused('not_found', 'No such connection of yours.', 404);
      const ended = await options.store.forPerson(
        subject,
        options.agentClientId,
        async (live, ops) => {
          const done = await ops.revoke(id, new Date(now()));
          if (!done)
            throw new ManageRefused(
              'not_found',
              'No such connection of yours, or it was already revoked.',
              404,
            );
          if (live === undefined || (await ops.liveConnections(live.id)) > 0) return undefined;
          // The last one: end the delegation here, and at the provider once this commits, so
          // nothing remains that could mint a token for this person.
          await ops.update(live.id, { ended: 'revoked' });
          return live;
        },
      );
      if (ended !== undefined) {
        options.broker.forget(ended.id);
        let refresh: string | undefined;
        try {
          refresh = options.sealer.open(ended.sealed, { delegationId: ended.id, subject });
        } catch {
          // Unopenable: ended here regardless, and an offline session nobody holds a token for
          // dies at its idle bound.
        }
        await endQuietly(refresh);
      }
    },
  };
}
