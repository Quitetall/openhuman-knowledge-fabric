import { describe, expect, it } from 'vitest';
import { httpsUrl, parseRoutes, secretFiles, webhookPayload } from './alert-routes.js';

const VALID = {
  schema: 'kf.alert.routes.v1',
  destinations: {
    phone: {
      adapter: 'ntfy',
      urlFile: '/etc/kf/alert/ntfy-url',
      tokenFile: '/etc/kf/alert/ntfy-token',
    },
    'ops-mail': {
      adapter: 'email',
      host: 'smtp.example.org',
      port: 465,
      security: 'tls',
      username: 'alerts@example.org',
      passwordFile: '/etc/kf/alert/smtp-password',
      from: 'kf@example.org',
      to: ['ops@example.org'],
    },
    hook: { adapter: 'webhook', urlFile: 'credential:webhook-url' },
    deadman: { adapter: 'healthchecks', urlFile: '/etc/kf/alert/heartbeat-url' },
  },
  routes: { failure: ['phone', 'ops-mail', 'hook'], urgent: ['phone'], heartbeat: ['deadman'] },
};

function routes(patch: (value: typeof VALID) => unknown): string {
  return JSON.stringify(patch(structuredClone(VALID)));
}

describe('the routing file', () => {
  it('accepts every adapter and keeps the route order', () => {
    const parsed = parseRoutes(JSON.stringify(VALID));
    expect([...parsed.destinations.keys()]).toEqual(['phone', 'ops-mail', 'hook', 'deadman']);
    expect(parsed.routes.get('failure')).toEqual(['phone', 'ops-mail', 'hook']);
    expect(parsed.routes.get('heartbeat')).toEqual(['deadman']);
  });

  it('lists the secret files it names, and reads none of them', () => {
    const listed = secretFiles(parseRoutes(JSON.stringify(VALID))).map(({ ref }) =>
      ref.kind === 'file' ? ref.path : `credential:${ref.name}`,
    );
    expect(listed).toEqual([
      '/etc/kf/alert/ntfy-url',
      '/etc/kf/alert/ntfy-token',
      '/etc/kf/alert/smtp-password',
      'credential:webhook-url',
      '/etc/kf/alert/heartbeat-url',
    ]);
  });

  it.each([
    ['not JSON', () => '{', 'not JSON'],
    ['a wrong schema', () => routes((v) => ({ ...v, schema: 'kf.alert.routes.v0' })), 'schema'],
    ['an unknown top-level key', () => routes((v) => ({ ...v, extra: 1 })), 'unknown key'],
    [
      'an unknown adapter',
      () =>
        routes((v) => ({
          ...v,
          destinations: { ...v.destinations, phone: { adapter: 'slack', urlFile: '/x' } },
        })),
      'unknown adapter',
    ],
    [
      'an unknown destination key',
      () =>
        routes((v) => ({
          ...v,
          destinations: {
            ...v.destinations,
            hook: { adapter: 'webhook', urlFile: '/x', url: 'https://a' },
          },
        })),
      'unknown key "url"',
    ],
    [
      'a URL written inline instead of a file',
      () =>
        routes((v) => ({
          ...v,
          destinations: { ...v.destinations, hook: { adapter: 'webhook', urlFile: 'https://a/b' } },
        })),
      'absolute path',
    ],
    [
      'an unknown event',
      () => routes((v) => ({ ...v, routes: { ...v.routes, panic: ['phone'] } })),
      'unknown event',
    ],
    [
      'a digest route',
      () => routes((v) => ({ ...v, routes: { ...v.routes, digest: ['ops-mail'] } })),
      'digest is not routed',
    ],
    [
      'an undefined destination',
      () => routes((v) => ({ ...v, routes: { ...v.routes, urgent: ['pager'] } })),
      'not defined',
    ],
    [
      'a duplicated destination',
      () => routes((v) => ({ ...v, routes: { ...v.routes, urgent: ['phone', 'phone'] } })),
      'twice',
    ],
    [
      'an empty route',
      () => routes((v) => ({ ...v, routes: { ...v.routes, urgent: [] } })),
      'at least one',
    ],
    [
      'a heartbeat to a phone',
      () => routes((v) => ({ ...v, routes: { ...v.routes, heartbeat: ['deadman', 'phone'] } })),
      'does not carry heartbeat',
    ],
    [
      'a failure to Healthchecks',
      () =>
        routes((v) => ({
          ...v,
          routes: { ...v.routes, failure: ['phone', 'ops-mail', 'hook', 'deadman'] },
        })),
      'does not carry failure',
    ],
    [
      'an unrouted destination',
      () => routes((v) => ({ ...v, routes: { ...v.routes, failure: ['phone', 'ops-mail'] } })),
      'not routed anywhere',
    ],
    [
      'e-mail without TLS',
      () =>
        routes((v) => ({
          ...v,
          destinations: {
            ...v.destinations,
            'ops-mail': { ...v.destinations['ops-mail'], security: 'none' },
          },
        })),
      '"tls" or "starttls"',
    ],
    [
      'an e-mail user without a password file',
      () =>
        routes((v) => {
          const { passwordFile: _drop, ...mail } = v.destinations['ops-mail'];
          return { ...v, destinations: { ...v.destinations, 'ops-mail': mail } };
        }),
      'together',
    ],
    [
      'a header-injecting address',
      () =>
        routes((v) => ({
          ...v,
          destinations: {
            ...v.destinations,
            'ops-mail': {
              ...v.destinations['ops-mail'],
              to: ['ops@example.org\r\nBcc: x@evil.test'],
            },
          },
        })),
      'one e-mail address',
    ],
  ])('refuses %s', (_case, make, message) => {
    expect(() => parseRoutes(make())).toThrow(message);
  });
});

describe('endpoint URLs', () => {
  it.each([
    ['http://ntfy.example.org/topic', 'ntfy', 'failure', 'clear text'],
    ['https://user:pw@hooks.example.org/x', 'webhook', 'failure', 'user or password'],
    ['https://ntfy.example.org/topic?x=1', 'ntfy', 'failure', 'query'],
    ['https://hc-ping.com/uuid/fail', 'healthchecks', 'heartbeat', 'plain success ping'],
    ['https://hooks.example.org/x\noutput = /tmp/x', 'webhook', 'failure', 'not a valid URL'],
  ] as const)('refuses %s for %s', (url, adapter, event, message) => {
    expect(() => httpsUrl(url, adapter, event)).toThrow(message);
  });

  it('allows a webhook query, as the single-webhook path always has', () => {
    expect(httpsUrl('https://hooks.example.org/x?token=1', 'webhook', 'failure').search).toBe(
      '?token=1',
    );
  });
});

describe('the webhook payload', () => {
  it('is kf.alert.v1 with exactly the permitted keys', () => {
    const body = JSON.parse(
      webhookPayload({
        event: 'failure',
        unit: 'kf-backup.service',
        host: 'host-1',
        at: '2026-12-09T00:00:00.000Z',
        result: 'exit-code',
        exitStatus: '1',
        invocationId: 'abc',
      }),
    ) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      [
        'at',
        'event',
        'exitStatus',
        'host',
        'invocationId',
        'logs',
        'result',
        'schema',
        'unit',
      ].sort(),
    );
    expect(body['logs']).toBe('journalctl _SYSTEMD_INVOCATION_ID=abc');
  });
});
