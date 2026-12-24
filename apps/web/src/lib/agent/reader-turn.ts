/**
 * The server's half of a turn answered on the reader's own computer (ADR 0046; @kf/agent
 * reader-turn.ts): the key turn tokens are signed with, who a token is bound to, and the one
 * replay guard every finish in this process consults.
 */

import { createHmac, randomBytes } from 'node:crypto';
import { TurnReplayGuard, type ReaderBinding } from '@kf/agent';
import type { Caller } from '../api';
import { loadWebIdentityConfig } from '../auth';

let developmentTurnKey: Uint8Array | undefined;

/**
 * The key turn tokens are signed with. Derived from the web session key under its own label, so it
 * is as secret as the sessions it serves, rotates with them, and is never the answer seal's key;
 * in development, one per process.
 */
export function turnKey(): Uint8Array {
  const identity = loadWebIdentityConfig();
  if (identity.profile === 'dogfood') {
    return createHmac('sha256', identity.sessionKey).update('kf-agent-reader-turn-v1').digest();
  }
  developmentTurnKey ??= randomBytes(32);
  return developmentTurnKey;
}

/** Who a turn is prepared for: the signed-in person in their current context. */
export function readerBinding(caller: Caller): ReaderBinding {
  return {
    actorId: caller.actorId,
    organizationId: caller.organizationId,
    actingRoleId: caller.actingRoleId,
    maxClassification: caller.maxClassification,
  };
}

const GUARD = Symbol.for('kf.web.reader-turn-replay-guard');

/**
 * The single-use record of finished turn tokens. One per process, kept on `globalThis` so a module
 * evaluated twice (the development server's reloads, two bundles of one route) still shares it. KF
 * runs one web process (`deploy/systemd/kf-web.service`); SPEC §100 records what several would need.
 */
export function readerReplayGuard(): TurnReplayGuard {
  const holder = globalThis as { [GUARD]?: TurnReplayGuard };
  holder[GUARD] ??= new TurnReplayGuard();
  return holder[GUARD];
}
