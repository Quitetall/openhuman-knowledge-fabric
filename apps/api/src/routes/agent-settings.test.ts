/**
 * The notification settings a person reads, and the one test push they may send (ADR 0040
 * decision 9, KF-SAS-RQ-274; SAS §100.57).
 *
 * No database: the preference query is answered by a fake boundary, and the test push goes to a
 * stand-in ntfy server on loopback that keeps what it received and echoes it as ntfy does, so the
 * assertions are about what a phone would have been sent. Nothing reaches a real push server.
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ActionRequest } from '@kf/actions';
import { generateDestinationKey } from '@kf/authorization';
import type { Pool } from '@kf/database';
import type { Caller, IdentifyCaller } from './actions/contracts.js';
import {
  registerAgentSettingsRoutes,
  TEST_PUSH,
  TEST_PUSH_INTERVAL_MS,
  type AgentSettingsRoutesOptions,
} from './agent-settings.js';

const ORGANIZATION_ID = '11111111-1111-7111-8111-111111111111';
const ACTOR_ID = '44444444-4444-7444-8444-444444444444';
const OTHER_ACTOR_ID = '66666666-6666-7666-8666-666666666666';
const BIND_PRINCIPAL = 'select core.bind_principal($1, $2, $3, $4, $5) as ceiling';
const TOPIC = 'kf-test-0123456789abcdefghijkl';

const key = generateDestinationKey();

let ntfy: Server;
let server = '';
let answer: 'echo' | 'refuse' = 'echo';
const phone: { path: string; title: string | undefined; body: string }[] = [];

beforeAll(async () => {
  ntfy = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      if (answer === 'refuse') {
        response.writeHead(500).end(`no such topic ${request.url ?? ''}`);
        return;
      }
      phone.push({ path: request.url ?? '', title: request.headers['title'] as string, body });
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ id: 'x', event: 'message', topic: 't', message: body }));
    });
  });
  await new Promise<void>((resolve) => ntfy.listen(0, '127.0.0.1', resolve));
  server = `http://127.0.0.1:${String((ntfy.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise((resolve) => ntfy.close(resolve));
});

function boundary(row: Record<string, unknown>) {
  const client = {
    query: vi.fn(async (sql: string, params: readonly unknown[] = []) => {
      if (sql === BIND_PRINCIPAL) return { rows: [{ ceiling: params[3] }] };
      if (sql.includes('core.notification_preference')) return { rows: [row] };
      return { rows: [] };
    }),
    release: vi.fn(),
  };
  return { connect: vi.fn(async () => client) } as unknown as Pool;
}

function person(overrides: Partial<Caller> = {}): IdentifyCaller {
  return vi.fn(async () => ({
    actorId: ACTOR_ID,
    actingRoleId: '55555555-5555-7555-8555-555555555555',
    organizationId: ORGANIZATION_ID,
    maxClassification: 'internal',
    authentication: { authenticatedAt: undefined, assuranceLevel: undefined, methods: [] },
    attestation: 'a7'.repeat(32),
    ...overrides,
  }));
}

/** Neither a settings read nor a test push is an act: the dispatcher throws if either calls it. */
const refuseWrites = vi.fn(async (_request: ActionRequest): Promise<never> => {
  throw new Error('a settings read or a test push dispatched an action');
});

/** Each option may be given, or given as undefined to leave it out (no notifier key, say). */
type Overrides = {
  readonly [K in keyof AgentSettingsRoutesOptions]?: AgentSettingsRoutesOptions[K] | undefined;
};

async function app(overrides: Overrides = {}) {
  const instance = Fastify();
  const options: Record<string, unknown> = {
    pool: boundary({ digest: 'off', push: 'urgent', revision: '3', destination: true }),
    identify: person(),
    execute: refuseWrites,
    pushDestination: { publicKey: key.publicKey, servers: [server] },
    ...overrides,
  };
  for (const [name, value] of Object.entries(options)) {
    if (value === undefined) delete options[name];
  }
  registerAgentSettingsRoutes(instance, options as unknown as AgentSettingsRoutesOptions);
  await instance.ready();
  return instance;
}

describe('the notification settings a person reads', () => {
  it('says what this deployment offers beside the person’s own choice', async () => {
    const instance = await app({ emailDigest: 'connected' });
    const response = await instance.inject({ method: 'GET', url: '/notification-preference' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      digest: 'off',
      push: 'urgent',
      revision: 3,
      pushDestination: true,
      pushAvailable: true,
      pushServers: [server],
      email: 'connected',
    });
  });

  it('says email is not connected unless the deployment says it is, and push unavailable without the key', async () => {
    const instance = await app({ pushDestination: undefined });
    const body = (await instance.inject({ method: 'GET', url: '/notification-preference' })).json();
    expect(body).toMatchObject({ pushAvailable: false, pushServers: [], email: 'not_connected' });
  });
});

describe('the test push', () => {
  it('sends the fixed test message to the destination given, once, and records nothing', async () => {
    phone.length = 0;
    const instance = await app();
    const response = await instance.inject({
      method: 'POST',
      url: '/notification-destination/test',
      payload: { destination: `${server}/${TOPIC}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ sent: true });
    expect(phone).toEqual([{ path: `/${TOPIC}`, title: TEST_PUSH.title, body: TEST_PUSH.body }]);
    expect(refuseWrites).not.toHaveBeenCalled();
  });

  it('refuses a destination on a server this deployment does not send to, without naming it', async () => {
    phone.length = 0;
    const instance = await app();
    const response = await instance.inject({
      method: 'POST',
      url: '/notification-destination/test',
      payload: { destination: `https://push.example.net/${TOPIC}` },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('invalid_destination');
    expect(response.body).not.toContain(TOPIC);
    expect(response.body).not.toContain('push.example.net');
    expect(phone).toEqual([]);
  });

  it('is never sent by an agent acting for the person', async () => {
    phone.length = 0;
    const instance = await app({ identify: person({ agent: 'helper' }) });
    const response = await instance.inject({
      method: 'POST',
      url: '/notification-destination/test',
      payload: { destination: `${server}/${TOPIC}` },
    });
    expect(response.statusCode).toBe(403);
    expect(phone).toEqual([]);
  });

  it('is sent once per person in its interval, and again after it', async () => {
    phone.length = 0;
    let clock = 1_000_000;
    let who = ACTOR_ID;
    const instance = await app({
      now: () => clock,
      identify: vi.fn(async () => ({ ...(await person()({ headers: {} })), actorId: who })),
    });
    const send = () =>
      instance.inject({
        method: 'POST',
        url: '/notification-destination/test',
        payload: { destination: `${server}/${TOPIC}` },
      });
    expect((await send()).statusCode).toBe(200);
    expect((await send()).statusCode).toBe(429);
    who = OTHER_ACTOR_ID;
    expect((await send()).statusCode).toBe(200);
    who = ACTOR_ID;
    clock += TEST_PUSH_INTERVAL_MS;
    expect((await send()).statusCode).toBe(200);
    expect(phone).toHaveLength(3);
  });

  it('says the push server refused it, and never quotes the server or names the topic', async () => {
    answer = 'refuse';
    try {
      const instance = await app();
      const response = await instance.inject({
        method: 'POST',
        url: '/notification-destination/test',
        payload: { destination: `${server}/${TOPIC}` },
      });
      expect(response.statusCode).toBe(502);
      expect(response.json()).toEqual({
        error: 'push_failed',
        message: 'the push server answered 500',
      });
      expect(response.body).not.toContain(TOPIC);
    } finally {
      answer = 'echo';
    }
  });

  it('answers 503 when the deployment has no notifier key', async () => {
    const instance = await app({ pushDestination: undefined });
    const response = await instance.inject({
      method: 'POST',
      url: '/notification-destination/test',
      payload: { destination: `${server}/${TOPIC}` },
    });
    expect(response.statusCode).toBe(503);
  });
});
