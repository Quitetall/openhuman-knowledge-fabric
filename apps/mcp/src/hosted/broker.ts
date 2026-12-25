/**
 * From a connection token to the person's delegated access token, per request (KF-ADR-0047
 * decision 4).
 *
 *   1. The token is parsed; its id names one row; its secret is compared with the stored hash in
 *      constant time. Anything else is a 401 that says, in a sentence, what to do.
 *   2. The connection must not be revoked and its delegation must be live and unexpired. Both are
 *      read from the database on EVERY request, so a revocation takes effect on the very next
 *      call, whatever is cached.
 *   3. The access token is the delegation's: one cached until thirty seconds before it expires
 *      (at most the realm's 300 s), else a refresh under the delegation's row lock, single-flight
 *      in this process, with the rotated refresh token sealed back in the same transaction.
 *   4. What the API is asked with is the connection's own context — organization, assignment,
 *      ceiling — fixed when the person made it. Nothing an MCP client sends changes it.
 *
 * The token, the secret, the refresh token and the access token never reach a log line or an
 * error message; a refusal names the connection only by its public id.
 */

import { GrantRefused, type IdentityProvider } from './identity.js';
import { bearerOf, parseConnectionToken, secretMatches } from './connection-token.js';
import type { Sealer } from './sealing.js';
import type { Connection, ConnectionStore, Delegation } from './store.js';

/** Refresh this long before the access token's stated expiry. */
const EARLY_MS = 30_000;

export type RefusalCode =
  | 'no_connection_token'
  | 'invalid_connection_token'
  | 'connection_revoked'
  | 'connection_expired'
  | 'identity_unavailable';

export class ConnectionRefused extends Error {
  constructor(
    readonly code: RefusalCode,
    message: string,
    readonly status: 401 | 503 = 401,
    readonly connectionId?: string,
  ) {
    super(message);
    this.name = 'ConnectionRefused';
  }
}

export interface Resolved {
  readonly connection: Connection;
  readonly accessToken: string;
}

export interface Broker {
  resolve(authorization: string | string[] | undefined): Promise<Resolved>;
  /** Drop what is cached for a delegation: called on revocation and renewal. */
  forget(delegationId: string): void;
}

function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function connectionBroker(options: {
  readonly store: ConnectionStore;
  readonly sealer: Sealer;
  readonly identity: IdentityProvider;
  /** Where a person manages their connections, for the sentence a refusal ends with. */
  readonly manageUrl: string;
  readonly now?: () => number;
}): Broker {
  const now = options.now ?? Date.now;
  const cache = new Map<string, { token: string; until: number }>();
  const inFlight = new Map<string, Promise<string>>();
  const where = `Make or renew one at ${options.manageUrl}`;

  const expired = (connection: Connection, delegation: Delegation) =>
    new ConnectionRefused(
      'connection_expired',
      `This Knowledge Fabric connection ("${connection.name}") expired on ` +
        `${day(delegation.endedAt ?? delegation.expiresAt)}. ${where}: renewing keeps the same ` +
        'token, so nothing needs to change in your assistant.',
      401,
      connection.id,
    );

  /**
   * A fresh access token for `delegation`, refreshed under its row lock. A refusal that ends the
   * delegation is RETURNED from the locked callback and thrown only after it commits: thrown
   * inside, it rolled back the very update that recorded the end, so the next request asked the
   * provider again with a refresh token it had already refused.
   */
  async function refreshed(connection: Connection, delegation: Delegation): Promise<string> {
    type Outcome =
      | { readonly token: string; readonly until: number; readonly delegationId: string }
      | { readonly refusal: ConnectionRefused; readonly endAtProvider?: string };
    const outcome = await options.store.withDelegation(
      delegation.id,
      async (row, update): Promise<Outcome> => {
        if (row.endedAt !== undefined || row.expiresAt.getTime() <= now()) {
          if (row.endedAt === undefined) await update({ ended: 'expired' });
          return { refusal: expired(connection, row) };
        }
        const binding = { delegationId: row.id, subject: row.subject };
        let refresh: string;
        try {
          refresh = options.sealer.open(row.sealed, binding);
        } catch {
          // A key that does not open it is a host problem, not the person's: never "expired".
          return {
            refusal: new ConnectionRefused(
              'identity_unavailable',
              'Knowledge Fabric cannot use this connection right now. Ask the person who runs it.',
              503,
              connection.id,
            ),
          };
        }
        let grant;
        try {
          grant = await options.identity.refresh(refresh);
        } catch (error: unknown) {
          if (error instanceof GrantRefused && error.kind === 'invalid_grant') {
            await update({ ended: 'expired' });
            return { refusal: expired(connection, { ...row, endedAt: new Date(now()) }) };
          }
          return {
            refusal: new ConnectionRefused(
              'identity_unavailable',
              'Knowledge Fabric’s sign-in service did not answer. Try again in a minute.',
              503,
              connection.id,
            ),
          };
        }
        if (grant.subject !== row.subject) {
          // The provider answered for somebody else: never act on it, and end what it issued.
          await update({ ended: 'expired' });
          return {
            refusal: expired(connection, { ...row, endedAt: new Date(now()) }),
            endAtProvider: grant.refreshToken,
          };
        }
        await update({
          sealed: options.sealer.seal(grant.refreshToken, binding),
          sessionId: grant.sessionId,
          expiresAt: new Date(now() + grant.refreshExpiresIn * 1000),
        });
        return {
          token: grant.accessToken,
          until: now() + grant.accessExpiresIn * 1000 - EARLY_MS,
          delegationId: row.id,
        };
      },
    );
    // Committed: only now is the outcome real.
    if ('refusal' in outcome) {
      cache.delete(delegation.id);
      if (outcome.endAtProvider !== undefined) {
        await options.identity.end(outcome.endAtProvider).catch(() => undefined);
      }
      throw outcome.refusal;
    }
    cache.set(outcome.delegationId, { token: outcome.token, until: outcome.until });
    return outcome.token;
  }

  return {
    forget(delegationId) {
      cache.delete(delegationId);
    },

    async resolve(authorization) {
      const bearer = bearerOf(authorization);
      if (bearer === undefined) {
        throw new ConnectionRefused(
          'no_connection_token',
          'This is Knowledge Fabric’s MCP server, and it needs a connection token: send ' +
            `"Authorization: Bearer <token>". ${where}.`,
        );
      }
      const presented = parseConnectionToken(bearer);
      if (presented === undefined) {
        throw new ConnectionRefused(
          'invalid_connection_token',
          'That is not a Knowledge Fabric connection token (they begin "kfc_"). Copy it again ' +
            `from the page where you made it, or ${where.charAt(0).toLowerCase()}${where.slice(1)}.`,
        );
      }
      const found = await options.store.find(presented.id);
      // The same answer for an id that names nothing and a secret that does not match: which of
      // the two it was is not the caller's to learn.
      if (found === undefined || !secretMatches(found.connection.secretHash, presented)) {
        throw new ConnectionRefused(
          'invalid_connection_token',
          'This Knowledge Fabric connection token is not recognised: it may be mistyped or ' +
            `incomplete. ${where}.`,
        );
      }
      const { connection, delegation } = found;
      if (connection.revokedAt !== undefined) {
        throw new ConnectionRefused(
          'connection_revoked',
          `This Knowledge Fabric connection ("${connection.name}") was revoked on ` +
            `${day(connection.revokedAt)}, and it cannot be used again. ${where}.`,
          401,
          connection.id,
        );
      }
      if (delegation.endedAt !== undefined || delegation.expiresAt.getTime() <= now()) {
        throw expired(connection, delegation);
      }
      const cached = cache.get(delegation.id);
      let accessToken: string;
      if (cached !== undefined && now() < cached.until) {
        accessToken = cached.token;
      } else {
        let pending = inFlight.get(delegation.id);
        if (pending === undefined) {
          pending = refreshed(connection, delegation).finally(() => inFlight.delete(delegation.id));
          inFlight.set(delegation.id, pending);
        }
        accessToken = await pending;
      }
      await options.store.touch(connection.id, new Date(now())).catch(() => undefined);
      return { connection, accessToken };
    },
  };
}
