/**
 * Who is asking to manage connections: the signed-in person, on the web application's own access
 * token for them (KF-ADR-0047 decision 5).
 *
 * The management listener is loopback only and the web application is its one caller, but the web
 * application is not trusted to NAME the person: it forwards the person's current access token and
 * this verifies it — the realm's signature (RS256, the realm's keys), issuer, expiry, and that it
 * was issued to the web application itself (`azp`) with no `act`. So a delegated agent token, the
 * hosted server's own included, can never create, list, renew or revoke a connection: only a person
 * signed in to the web application can, and only their own.
 *
 * This verification binds nothing in the database. Every read and write of a record through a
 * connection is still identified by kf-attestor and bound by the database, exactly as before.
 */

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export class NotAPerson extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotAPerson';
  }
}

export interface PersonVerifier {
  /** The person's subject, or NotAPerson. */
  subjectOf(token: string): Promise<string>;
}

export function personVerifier(options: {
  readonly issuer: string;
  readonly webClientId: string;
  readonly keys: JWTVerifyGetKey | URL;
}): PersonVerifier {
  const keys = options.keys instanceof URL ? createRemoteJWKSet(options.keys) : options.keys;
  return {
    async subjectOf(token) {
      let payload;
      try {
        ({ payload } = await jwtVerify(token, keys, {
          issuer: options.issuer,
          algorithms: ['RS256'],
          clockTolerance: 30,
        }));
      } catch {
        throw new NotAPerson('the token is not a current token from this realm');
      }
      if (payload['azp'] !== options.webClientId) {
        throw new NotAPerson('only the web application may manage a person’s connections');
      }
      if (payload['act'] !== undefined) {
        throw new NotAPerson('an agent’s token cannot manage connections');
      }
      if (typeof payload.sub !== 'string' || payload.sub === '' || payload.sub.length > 512) {
        throw new NotAPerson('the token names no person');
      }
      return payload.sub;
    },
  };
}
