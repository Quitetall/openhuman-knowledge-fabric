import {
  apiBaseUrl,
  callerHeaders,
  decodeSuccessfulResponse,
  get,
  parseResponse,
  type Caller,
} from './client';
import { act } from './operations';
import { record } from './validation';

/**
 * How a person is told that something needs them (ADR 0040 decision 9, KF-SAS-RQ-274):
 *
 *   GET  /notification-preference          their own choice, and what this deployment offers
 *   POST /actions/set_notification_preference  their own act: the daily email on or off, the
 *                                          urgent push on or off
 *   POST /notification-destination/test    one fixed test message to the address they give
 *   PUT  /notification-destination         that address, sealed to the notifier's key, or none
 *
 * Every one is the person's own; the database refuses an agent acting for them (KF-NOTIFY-001).
 */

export interface NotificationSettings {
  readonly digest: 'daily' | 'off';
  readonly push: 'urgent' | 'off';
  /** Whether a phone address is set; never the address. */
  readonly pushDestination: boolean;
  /** Whether this deployment can send to a phone at all (it has the notifier's key). */
  readonly pushAvailable: boolean;
  /** The push servers an address may be on, e.g. https://ntfy.sh. */
  readonly pushServers: readonly string[];
  /** Whether the daily email can reach anyone yet. */
  readonly email: 'connected' | 'not_connected';
}

export function parseNotificationSettings(value: unknown): NotificationSettings {
  const v = record(value);
  const digest = v?.['digest'];
  const push = v?.['push'];
  const servers = v?.['pushServers'];
  if (
    (digest !== 'daily' && digest !== 'off') ||
    (push !== 'urgent' && push !== 'off') ||
    typeof v?.['pushDestination'] !== 'boolean'
  ) {
    throw new Error('notification-preference did not match its contract');
  }
  return {
    digest,
    push,
    pushDestination: v['pushDestination'],
    // An API from before the settings page answers without these: say what is safe.
    pushAvailable: v['pushAvailable'] === true,
    pushServers: Array.isArray(servers)
      ? servers.filter((server): server is string => typeof server === 'string')
      : [],
    email: v['email'] === 'connected' ? 'connected' : 'not_connected',
  };
}

export function getNotificationSettings(caller: Caller): Promise<NotificationSettings> {
  return get('/notification-preference', caller, parseNotificationSettings);
}

export function setNotificationPreference(
  caller: Caller,
  input: { digest: 'daily' | 'off'; push: 'urgent' | 'off'; idempotencyKey: string },
): Promise<unknown> {
  return act(
    'set_notification_preference',
    {
      targetIds: [caller.organizationId],
      payload: { digest: input.digest, push: input.push },
      idempotencyKey: input.idempotencyKey,
    },
    caller,
  );
}

async function send(
  caller: Caller,
  method: 'POST' | 'PUT',
  path: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetch(`${apiBaseUrl()}${path}`, {
    method,
    headers: callerHeaders(caller),
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  return decodeSuccessfulResponse(await parseResponse(response), (value) => value);
}

/** One fixed test message to `destination`; rejects with the API's refusal. */
export function sendTestPush(caller: Caller, destination: string): Promise<unknown> {
  return send(caller, 'POST', '/notification-destination/test', { destination });
}

/** Set the person's phone address (sealed by the API before it is recorded), or none. */
export function setPushDestination(caller: Caller, destination: string | null): Promise<unknown> {
  return send(caller, 'PUT', '/notification-destination', { destination });
}
