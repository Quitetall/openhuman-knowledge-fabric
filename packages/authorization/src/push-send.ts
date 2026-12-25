/**
 * Sending one message to one ntfy topic (ADR 0040 decision 9, KF-SAS-RQ-274): the sender kf-notify
 * uses for every urgent push, and the API for the one test a person asks for when they set their
 * destination. Moved here from apps/notify so both send the same way.
 *
 * The stance `alert-dispatch.sh` takes for the operational alerts: the URL is validated again
 * before every send (parseDestination, against the servers this host sends to), redirects are
 * refused, the request is bounded in time, the response must echo the message as ntfy's own JSON,
 * and no error names the URL or quotes the server's answer — either can carry the topic, which is
 * the capability.
 */

import { parseDestination } from './push-destination.js';

export interface PushMessage {
  /** Fixed: a lock screen shows the title line first. */
  readonly title: string;
  readonly body: string;
  /** Where tapping it leads: Needs you, never a record's own address. */
  readonly click?: string;
}

/** Sends one message to one destination URL; rejects with a message that names neither. */
export type PushSender = (destination: string, message: PushMessage) => Promise<void>;

export class PushFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PushFailed';
  }
}

/** ntfy's publish API: POST the body to the topic URL, with Title and Click headers. */
export function ntfySender(
  servers: readonly string[],
  options: { readonly timeoutMs?: number; readonly fetch?: typeof fetch } = {},
): PushSender {
  const send = options.fetch ?? fetch;
  return async (destination, message) => {
    // Again here, not only when it was set: the servers this host sends to may have narrowed.
    const url = parseDestination(destination, servers);
    let response: Response;
    try {
      response = await send(url, {
        method: 'POST',
        body: message.body,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          title: message.title,
          ...(message.click === undefined ? {} : { click: message.click }),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
    } catch {
      throw new PushFailed('the push server could not be reached');
    }
    if (!response.ok) throw new PushFailed(`the push server answered ${String(response.status)}`);
    let echoed: unknown;
    try {
      echoed = JSON.parse(await response.text());
    } catch {
      throw new PushFailed('the push server did not answer as ntfy');
    }
    const answer = echoed as { event?: unknown; message?: unknown } | null;
    if (answer?.event !== 'message' || answer.message !== message.body) {
      throw new PushFailed('the push server did not accept the message');
    }
  };
}
