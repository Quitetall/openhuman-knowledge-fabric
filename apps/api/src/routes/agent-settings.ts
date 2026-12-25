/**
 * What the in-app agent and the notifier read about an organization and a person
 * (ADR 0040 decisions 8 and 9, KF-SAS-RQ-271, RQ-274; 20261007300000).
 *
 *   GET /model-routing             → { providerCeiling, revision, setAt }
 *        The highest classification that may leave the host for the caller's organization: to a
 *        provider's model, or in a notification. `internal` (ADR 0040's default) when nothing was
 *        set, with `revision: null`. Every member may read it: an answer names its backend, and why
 *        a question stayed on the host is not a secret from the person asking.
 *   GET /notification-preference
 *        → { digest, push, revision, pushDestination, pushAvailable, pushServers, email }
 *        The caller's own setting in this organization, or the defaults (`daily`, `urgent`), and
 *        whether they have set a push destination (`true`/`false`) — never the destination. What
 *        the deployment offers beside it, so the settings page can say so in words: whether a
 *        destination can be set here at all (`pushAvailable`), the push servers it may name, and
 *        whether the email digest is connected (`email`, KF_EMAIL_DIGEST; the relay is
 *        kf-notify's, which this process cannot read).
 *   PUT /notification-destination  { destination: "https://ntfy.sh/<topic>" | null }
 *        → { destinationSet, actionId, receipt }
 *        The gesture that sets where the caller's own urgent push goes (20261011500000). The
 *        destination is validated (a push server the deployment names, one long topic), SEALED to
 *        kf-notify's key and bound to the caller, and only then dispatched as
 *        `set_push_destination`, so the ledger never holds the URL. 503 when the deployment has
 *        no destination key; the database refuses it under an agent's attestation
 *        (KF-NOTIFY-001).
 *   POST /notification-destination/test  { destination: "https://ntfy.sh/<topic>" }
 *        → { sent: true }
 *        One fixed test message to the destination the person is about to set, so they see it
 *        arrive before relying on it. The API cannot open a sealed destination (only kf-notify
 *        holds that key), so the test goes to the URL in the request, validated exactly as the
 *        gesture validates it, sent exactly as kf-notify sends (ntfySender: no redirect, bounded
 *        time, the echo checked, no error naming the URL), and recorded nowhere. Refused for an
 *        agent acting for the person (403, as KF-NOTIFY-001 refuses the setting), more than once
 *        in TEST_PUSH_INTERVAL_MS per person (429), and 503 without the notifier key.
 *
 * The first two are changed by acts (`POST /actions/set_model_routing_policy`, institutional, and
 * `POST /actions/set_notification_preference`), never here.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  DestinationRefused,
  ntfySender,
  parseDestination,
  parseDestinationPublicKey,
  PushFailed,
  sealDestination,
  type PushMessage,
  type PushSender,
} from '@kf/authorization';
import { bindPrincipal, withTransaction, type Pool } from '@kf/database';
import { refuseUnidentified } from './actions/auth.js';
import type { ActionRoutesOptions, Caller, IdentifyCaller } from './actions/contracts.js';
import { actionRejectionBody } from './actions/errors.js';

export interface AgentSettingsRoutesOptions {
  readonly pool: Pool;
  readonly identify: IdentifyCaller;
  readonly execute?: ActionRoutesOptions['execute'];
  /** The notifier's public key and the push servers a destination may name; absent: 503. */
  readonly pushDestination?: { readonly publicKey: string; readonly servers: readonly string[] };
  /** Whether the email digest reaches anyone (KF_EMAIL_DIGEST); absent: not connected. */
  readonly emailDigest?: 'connected' | 'not_connected';
  /** How the test push is sent; ntfySender over the deployment's push servers unless given. */
  readonly sendTestPush?: PushSender;
  /** The clock the test push's interval is measured by (tests). */
  readonly now?: () => number;
}

/** What the test push says: fixed, so it can carry nothing from the record. */
export const TEST_PUSH: PushMessage = {
  title: 'Knowledge Fabric',
  body: 'This is a test. Urgent items will reach you here.',
};

/** One test push per person per this many milliseconds. */
export const TEST_PUSH_INTERVAL_MS = 15_000;

/**
 * Seal `destination` for the caller and dispatch `set_push_destination`; `null` clears it. Throws
 * DestinationRefused for a destination this deployment does not send to, and the dispatcher's
 * refusal for an act the database refuses. The URL never leaves this function unsealed.
 */
export async function setPushDestination(
  execute: ActionRoutesOptions['execute'],
  caller: Caller,
  destination: string | null,
  config: { readonly publicKey: string; readonly servers: readonly string[] },
  requestId?: string,
): ReturnType<ActionRoutesOptions['execute']> {
  const sealed =
    destination === null
      ? null
      : sealDestination(
          parseDestination(destination, config.servers),
          parseDestinationPublicKey(config.publicKey),
          { organizationId: caller.organizationId, personId: caller.actorId },
        );
  return execute({
    actionType: 'set_push_destination',
    actorId: caller.actorId,
    actingRoleId: caller.actingRoleId,
    organizationId: caller.organizationId,
    maxClassification: caller.maxClassification,
    attestation: caller.attestation,
    targetIds: [caller.organizationId],
    // A fresh key: the sealed value differs on every seal, so a retried gesture is a new act that
    // sets the same destination again, never an idempotency conflict.
    idempotencyKey: `push-destination-${randomUUID()}`,
    ...(requestId === undefined ? {} : { requestId }),
    payload: { destination: sealed },
  });
}

export function registerAgentSettingsRoutes(
  app: FastifyInstance,
  options: AgentSettingsRoutesOptions,
): void {
  app.get('/model-routing', async (request, reply) => {
    let caller;
    try {
      caller = await options.identify({ headers: request.headers as Record<string, unknown> });
    } catch (error: unknown) {
      return refuseUnidentified(reply, error);
    }
    const row = await withTransaction(options.pool, async (tx) => {
      await bindPrincipal(tx, caller);
      return tx.one<{ ceiling: string; revision: string | null; set_at: Date | null }>(
        `select core.provider_ceiling_in_force($1) as ceiling,
                (select p.revision::text from core.model_routing_policy p
                  where p.organization_id = $1 order by p.revision desc limit 1) as revision,
                (select p.set_at from core.model_routing_policy p
                  where p.organization_id = $1 order by p.revision desc limit 1) as set_at`,
        [caller.organizationId],
      );
    });
    return reply.send({
      providerCeiling: row.ceiling,
      revision: row.revision === null ? null : Number(row.revision),
      setAt: row.set_at === null ? null : row.set_at.toISOString(),
    });
  });

  const pushAvailable = options.pushDestination !== undefined && options.execute !== undefined;
  const sendTest =
    options.sendTestPush ??
    (options.pushDestination === undefined
      ? undefined
      : ntfySender(options.pushDestination.servers, { timeoutMs: 10_000 }));
  const now = options.now ?? Date.now;
  /** When each person last asked for a test, by organization and person. */
  const lastTest = new Map<string, number>();

  app.get('/notification-preference', async (request, reply) => {
    let caller;
    try {
      caller = await options.identify({ headers: request.headers as Record<string, unknown> });
    } catch (error: unknown) {
      return refuseUnidentified(reply, error);
    }
    const row = await withTransaction(options.pool, async (tx) => {
      await bindPrincipal(tx, caller);
      // Row security returns only the caller's own rows in this organization.
      return tx.one<{
        digest: string | null;
        push: string | null;
        revision: string | null;
        destination: boolean | null;
      }>(
        `select (select digest from core.notification_preference
                  order by revision desc limit 1) as digest,
                (select push from core.notification_preference
                  order by revision desc limit 1) as push,
                (select revision::text from core.notification_preference
                  order by revision desc limit 1) as revision,
                (select sealed is not null from core.push_destination
                  order by revision desc limit 1) as destination`,
      );
    });
    return reply.send({
      digest: row.digest ?? 'daily',
      push: row.push ?? 'urgent',
      revision: row.revision === null ? null : Number(row.revision),
      pushDestination: row.destination === true,
      pushAvailable,
      pushServers: pushAvailable ? (options.pushDestination?.servers ?? []) : [],
      email: options.emailDigest ?? 'not_connected',
    });
  });

  app.post<{ Body: { destination?: unknown } }>(
    '/notification-destination/test',
    async (request, reply) => {
      let caller: Caller;
      try {
        caller = await options.identify({ headers: request.headers as Record<string, unknown> });
      } catch (error: unknown) {
        return refuseUnidentified(reply, error);
      }
      if (!pushAvailable || options.pushDestination === undefined || sendTest === undefined) {
        return reply.code(503).send({
          error: 'push_destination_unavailable',
          message:
            'this deployment has no notifier key; urgent items reach you in the daily digest',
        });
      }
      if (caller.agent !== undefined) {
        return reply.code(403).send({
          error: 'notify_person_only',
          message:
            'how a person is notified is their own setting; an agent cannot test it for them',
        });
      }
      const destination = request.body?.destination;
      if (typeof destination !== 'string') {
        return reply.code(400).send({
          error: 'invalid_destination',
          message: 'destination must be an https:// push topic URL',
        });
      }
      let url: string;
      try {
        url = parseDestination(destination, options.pushDestination.servers);
      } catch (error: unknown) {
        if (error instanceof DestinationRefused) {
          // The message names the rule, never the URL.
          return reply.code(400).send({ error: 'invalid_destination', message: error.message });
        }
        throw error;
      }
      const who = `${caller.organizationId}:${caller.actorId}`;
      const at = now();
      const last = lastTest.get(who);
      if (last !== undefined && at - last < TEST_PUSH_INTERVAL_MS) {
        return reply.code(429).send({
          error: 'test_push_too_soon',
          message: 'a test was sent a moment ago; wait a few seconds before sending another',
        });
      }
      if (lastTest.size > 10_000) {
        for (const [key, when] of lastTest) {
          if (at - when >= TEST_PUSH_INTERVAL_MS) lastTest.delete(key);
        }
      }
      lastTest.set(who, at);
      try {
        await sendTest(url, TEST_PUSH);
      } catch (error: unknown) {
        // PushFailed names neither the URL nor the server's answer; anything else is said plainly.
        const message =
          error instanceof PushFailed ? error.message : 'the push server could not be reached';
        return reply.code(502).send({ error: 'push_failed', message });
      }
      return reply.send({ sent: true });
    },
  );

  app.put<{ Body: { destination?: unknown } }>(
    '/notification-destination',
    async (request, reply) => {
      let caller: Caller;
      try {
        caller = await options.identify({ headers: request.headers as Record<string, unknown> });
      } catch (error: unknown) {
        return refuseUnidentified(reply, error);
      }
      if (options.pushDestination === undefined || options.execute === undefined) {
        return reply.code(503).send({
          error: 'push_destination_unavailable',
          message:
            'this deployment has no notifier key (KF_NOTIFY_DESTINATION_PUBLIC_KEY); urgent items ' +
            'reach you in the daily digest',
        });
      }
      const destination = request.body?.destination;
      if (destination !== null && typeof destination !== 'string') {
        return reply.code(400).send({
          error: 'invalid_destination',
          message: 'destination must be an https:// push topic URL, or null to clear it',
        });
      }
      try {
        const result = await setPushDestination(
          options.execute,
          caller,
          destination,
          options.pushDestination,
          String(request.id),
        );
        return reply.send({
          destinationSet: destination !== null,
          actionId: result.actionId,
          ...(result.receipt === undefined ? {} : { receipt: result.receipt }),
        });
      } catch (error: unknown) {
        if (error instanceof DestinationRefused) {
          // The message names the rule, never the URL.
          return reply.code(400).send({ error: 'invalid_destination', message: error.message });
        }
        const refusal = actionRejectionBody(error);
        if (refusal !== undefined) return reply.code(refusal.status).send(refusal.body);
        throw error;
      }
    },
  );
}
