/**
 * A connection token: what a person pastes into Claude, once, to connect it to the hosted
 * Knowledge Fabric (KF-ADR-0047 decision 1).
 *
 *   kfc_<connection id, 32 hex>_<secret, 43 base64url characters>
 *
 * The id is public: it names the connection in the database and in the log, and finding a row by
 * it reveals nothing about the secret. The secret is 32 random bytes. The server keeps only a
 * SHA-256 over a domain tag, the id and the secret — never the secret — and compares it in
 * constant time (`timingSafeEqual` over two 32-byte digests, so not even the length of what was
 * presented decides when the comparison stops). 256 bits of entropy need no slow hash: there is
 * nothing to guess.
 *
 * The `kfc_` prefix is there so a secret scanner can find one pasted where it should not be
 * (`.gitleaks.toml`).
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const TOKEN = /^kfc_([0-9a-f]{32})_([A-Za-z0-9_-]{43})$/;
const HASH_TAG = 'kf-connection-token-v1';

export interface ConnectionToken {
  /** The connection's id, as the database stores it (a uuid). */
  readonly id: string;
  /** The whole token, to show the person once. Never logged, never stored. */
  readonly token: string;
  /** What the database keeps. */
  readonly secretHash: Buffer;
}

function uuidOf(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function digest(id: string, secret: string): Buffer {
  return createHash('sha256')
    .update(HASH_TAG)
    .update('\0')
    .update(id)
    .update('\0')
    .update(secret)
    .digest();
}

/** A new token for a new connection. */
export function newConnectionToken(): ConnectionToken {
  const id = randomUUID();
  const secret = randomBytes(32).toString('base64url');
  return {
    id,
    token: `kfc_${id.replaceAll('-', '')}_${secret}`,
    secretHash: digest(id, secret),
  };
}

export interface PresentedToken {
  readonly id: string;
  /** Kept only to compare; never logged. */
  readonly secret: string;
}

/** The parts of a presented token, or undefined when it is not one. */
export function parseConnectionToken(presented: string): PresentedToken | undefined {
  const match = TOKEN.exec(presented);
  if (match === null) return undefined;
  return { id: uuidOf(match[1]!), secret: match[2]! };
}

/** Whether a presented secret is the one whose hash was stored, in constant time. */
export function secretMatches(stored: Uint8Array, presented: PresentedToken): boolean {
  const computed = digest(presented.id, presented.secret);
  // A stored hash of any other length cannot match; compare anyway, against itself, so the time
  // taken does not depend on what was stored.
  if (stored.length !== computed.length) {
    timingSafeEqual(computed, computed);
    return false;
  }
  return timingSafeEqual(stored, computed);
}

/** The bearer token from an Authorization header, or undefined when there is none. */
export function bearerOf(header: string | string[] | undefined): string | undefined {
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer[ ]+(\S+)[ ]*$/i.exec(header);
  return match?.[1];
}
