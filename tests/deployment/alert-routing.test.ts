/**
 * Routed alerts (ADR 0042): one event, every destination the routing file names, each through its
 * adapter, against real local servers.
 *
 * Nothing is mocked inside the dispatcher. `scripts/alert-dispatch.sh` runs as a unit would run it,
 * hands the event to apps/notify/dist/alert-route.js, and that speaks real TLS to an HTTPS server
 * (ntfy, webhook, Healthchecks) and an SMTP server in this process. The only thing the test supplies
 * is a trust root, through NODE_EXTRA_CA_CERTS, which is what a private CA would supply on a host.
 *
 * What these tests hold, beyond "it delivers": a phone and an inbox receive one fixed line and
 * nothing that names the host, the unit or a record; a URL written with http:// or a secret file
 * readable by others is refused before anything is sent; and one destination failing fails the
 * run without stopping delivery to the others.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:tls';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'alert-dispatch.sh');
const FAILURE_LINE = 'Service needs attention. Check the service locally.';
const URGENT_LINE = 'Something in Knowledge Fabric needs you. Open Needs you.';

let workspace: string;
let certificate: string;
let key: Buffer;
let cert: Buffer;
let https: HttpsServer | undefined;
let smtps: TlsServer | undefined;
let smtpPlain: NetServer | undefined;
let httpsPort = 0;
let smtpsPort = 0;
let smtpPlainPort = 0;

interface Request {
  readonly path: string;
  readonly body: string;
  readonly authorization: string | undefined;
}
let requests: Request[] = [];
interface Mail {
  auth: string[];
  recipients: string[];
  data: string;
}
let mails: Mail[] = [];

/** A minimal SMTP server: enough of RFC 5321 for nodemailer, and a record of what it was told. */
function smtpSession(socket: Socket, greeting = '220 fake ESMTP'): void {
  const mail: Mail = { auth: [], recipients: [], data: '' };
  let buffer = '';
  let mode: 'command' | 'data' | 'auth-plain' | 'auth-user' | 'auth-pass' = 'command';
  const say = (line: string) => socket.write(`${line}\r\n`);
  say(greeting);
  socket.on('data', (chunk) => {
    buffer += String(chunk);
    let index;
    while ((index = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      if (mode === 'data') {
        if (line === '.') {
          mode = 'command';
          mails.push(mail);
          say('250 queued');
        } else {
          mail.data += `${line}\n`;
        }
        continue;
      }
      if (mode === 'auth-plain' || mode === 'auth-user' || mode === 'auth-pass') {
        mail.auth.push(Buffer.from(line, 'base64').toString('utf8'));
        if (mode === 'auth-user') {
          mode = 'auth-pass';
          say('334 UGFzc3dvcmQ6');
        } else {
          mode = 'command';
          say('235 accepted');
        }
        continue;
      }
      const verb = line.split(' ')[0]!.toUpperCase();
      if (verb === 'EHLO' || verb === 'HELO') {
        socket.write('250-fake\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
      } else if (verb === 'AUTH') {
        const [, method, initial] = line.split(' ');
        if (method?.toUpperCase() === 'PLAIN' && initial !== undefined) {
          mail.auth.push(Buffer.from(initial, 'base64').toString('utf8'));
          say('235 accepted');
        } else if (method?.toUpperCase() === 'PLAIN') {
          mode = 'auth-plain';
          say('334 ');
        } else {
          mode = 'auth-user';
          say('334 VXNlcm5hbWU6');
        }
      } else if (verb === 'MAIL' || verb === 'RSET' || verb === 'NOOP') {
        say('250 OK');
      } else if (verb === 'RCPT') {
        mail.recipients.push(line);
        say('250 OK');
      } else if (verb === 'DATA') {
        mode = 'data';
        say('354 go ahead');
      } else if (verb === 'QUIT') {
        say('221 bye');
        socket.end();
      } else {
        say('502 not implemented');
      }
    }
  });
  socket.on('error', () => undefined);
}

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), 'kf-alert-routing-'));
  const keyPath = join(workspace, 'key.pem');
  certificate = join(workspace, 'cert.pem');
  const openssl = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certificate,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { encoding: 'utf8' },
  );
  expect(openssl.status, `openssl failed: ${openssl.stderr}`).toBe(0);
  key = readFileSync(keyPath);
  cert = readFileSync(certificate);

  https = createHttpsServer({ key, cert }, (request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += String(chunk);
    });
    request.on('end', () => {
      const path = request.url!;
      requests.push({ path, body, authorization: request.headers.authorization });
      if (path.startsWith('/ntfy/')) {
        response.writeHead(200).end(JSON.stringify({ event: 'message', message: body }));
      } else if (path.startsWith('/hc/')) {
        response.writeHead(200).end('OK');
      } else if (path.startsWith('/down/')) {
        response.writeHead(500).end('private-provider-content');
      } else {
        response.writeHead(200).end('');
      }
    });
  });
  smtps = createTlsServer({ key, cert }, (socket) => smtpSession(socket));
  // Offers no STARTTLS: a relay that would take a password in clear text.
  smtpPlain = createNetServer((socket) => smtpSession(socket));
  await Promise.all([
    new Promise<void>((resolve) => https!.listen(0, '127.0.0.1', resolve)),
    new Promise<void>((resolve) => smtps!.listen(0, '127.0.0.1', resolve)),
    new Promise<void>((resolve) => smtpPlain!.listen(0, '127.0.0.1', resolve)),
  ]);
  httpsPort = (https.address() as { port: number }).port;
  smtpsPort = (smtps.address() as { port: number }).port;
  smtpPlainPort = (smtpPlain.address() as { port: number }).port;
}, 60_000);

afterAll(() => {
  https?.close();
  smtps?.close();
  smtpPlain?.close();
  rmSync(workspace, { recursive: true, force: true });
});

afterEach(() => {
  requests = [];
  mails = [];
});

let counter = 0;
/** Write one owner-only (by default) file in the workspace and return its path. */
function file(contents: string, mode = 0o600): string {
  counter += 1;
  const path = join(workspace, `f-${String(counter)}`);
  writeFileSync(path, contents);
  chmodSync(path, mode);
  return path;
}

function url(path: string): string {
  return `https://127.0.0.1:${String(httpsPort)}${path}\n`;
}

function routesFile(routes: unknown, mode = 0o600): string {
  return file(JSON.stringify(routes), mode);
}

async function dispatch(
  args: readonly string[],
  routes: string,
  env: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn('bash', [SCRIPT, ...args], {
      env: {
        PATH: process.env['PATH'] ?? '/usr/bin:/bin',
        HOME: workspace,
        LANG: 'C.UTF-8',
        TMPDIR: workspace,
        KF_ALERT_ROUTES: routes,
        NODE_EXTRA_CA_CERTS: certificate,
        ...env,
      },
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      output += String(chunk);
    });
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });
}

function everyDestination() {
  return {
    schema: 'kf.alert.routes.v1',
    destinations: {
      phone: {
        adapter: 'ntfy',
        urlFile: file(url('/ntfy/topic')),
        tokenFile: file('tk_public-fixture-token\n'),
      },
      'ops-mail': {
        adapter: 'email',
        host: '127.0.0.1',
        port: smtpsPort,
        security: 'tls',
        username: 'alerts@example.org',
        passwordFile: file('public-fixture-password\n'),
        from: 'kf@example.org',
        to: ['ops@example.org', 'owner@example.org'],
      },
      hook: { adapter: 'webhook', urlFile: file(url('/hook/1')) },
      deadman: { adapter: 'healthchecks', urlFile: file(url('/hc/check-uuid')) },
    },
    routes: { failure: ['phone', 'ops-mail', 'hook'], urgent: ['phone'], heartbeat: ['deadman'] },
  };
}

describe('routed alerts', () => {
  it('delivers a failure to every routed destination, saying nothing a phone or inbox should not', async () => {
    const result = await dispatch(
      ['failure', 'kf-backup-halberd.service'],
      routesFile(everyDestination()),
    );
    expect(result.code, result.output).toBe(0);

    const ntfy = requests.filter((r) => r.path === '/ntfy/topic');
    expect(ntfy.map((r) => r.body)).toEqual([FAILURE_LINE]);
    expect(ntfy[0]!.authorization).toBe('Bearer tk_public-fixture-token');

    expect(mails).toHaveLength(1);
    const mail = mails[0]!;
    expect(mail.auth.join('\n')).toContain('public-fixture-password');
    expect(mail.recipients).toHaveLength(2);
    expect(mail.data).toContain('Subject: Knowledge Fabric: service needs attention');
    expect(mail.data).toContain(FAILURE_LINE);
    expect(mail.data).not.toContain('halberd');

    const hook = requests.filter((r) => r.path === '/hook/1');
    expect(hook).toHaveLength(1);
    const body = JSON.parse(hook[0]!.body) as Record<string, unknown>;
    expect(body['schema']).toBe('kf.alert.v1');
    expect(body['unit']).toBe('kf-backup-halberd.service');
    const permitted = [
      'schema',
      'event',
      'unit',
      'host',
      'at',
      'logs',
      'result',
      'exitStatus',
      'invocationId',
    ];
    expect(Object.keys(body).filter((k) => !permitted.includes(k))).toEqual([]);
    // Healthchecks takes only the heartbeat.
    expect(requests.filter((r) => r.path.startsWith('/hc/'))).toEqual([]);
  });

  it('sends the heartbeat to Healthchecks only, with an empty body', async () => {
    const result = await dispatch(['heartbeat'], routesFile(everyDestination()));
    expect(result.code, result.output).toBe(0);
    expect(requests).toEqual([{ path: '/hc/check-uuid', body: '', authorization: undefined }]);
    expect(mails).toEqual([]);
  });

  it('pushes an urgent item as one fixed line, whatever it was called with', async () => {
    const result = await dispatch(
      ['urgent', 'Acquisition target is Halberd Aero'],
      routesFile(everyDestination()),
    );
    expect(result.code, result.output).toBe(0);
    expect(requests.map((r) => r.body)).toEqual([URGENT_LINE]);
  });

  it('attempts every destination and fails the run when any one of them failed', async () => {
    const routes = everyDestination();
    const broken = {
      ...routes,
      destinations: {
        ...routes.destinations,
        hook: { adapter: 'webhook', urlFile: file(url('/down/hook')) },
      },
    };
    const result = await dispatch(['failure', 'kf-backup.service'], routesFile(broken));
    expect(result.code).toBe(1);
    // The others were told, once each.
    expect(requests.filter((r) => r.path === '/ntfy/topic')).toHaveLength(1);
    expect(mails).toHaveLength(1);
    // The broken one was retried, then reported by name, never by URL or by its answer.
    expect(requests.filter((r) => r.path === '/down/hook')).toHaveLength(3);
    expect(result.output).toContain('alert delivery to hook (webhook) failed after 3 attempt(s)');
    expect(result.output).toContain('1 destination(s) did not accept');
    expect(result.output).not.toContain('/down/hook');
    expect(result.output).not.toContain('private-provider-content');
  }, 60_000);

  it('refuses a cleartext endpoint for that destination and still delivers to the rest', async () => {
    const routes = everyDestination();
    const clear = {
      ...routes,
      destinations: {
        ...routes.destinations,
        hook: {
          adapter: 'webhook',
          urlFile: file(`http://127.0.0.1:${String(httpsPort)}/hook/clear\n`),
        },
      },
    };
    const result = await dispatch(['failure', 'kf-backup.service'], routesFile(clear));
    expect(result.code).toBe(1);
    expect(result.output).toContain('refusing to send an alert in clear text');
    expect(requests.filter((r) => r.path === '/hook/clear')).toEqual([]);
    expect(requests.filter((r) => r.path === '/ntfy/topic')).toHaveLength(1);
  });

  it('refuses a secret file readable beyond its owner', async () => {
    const routes = everyDestination();
    const open = {
      ...routes,
      routes: { failure: ['hook'], urgent: ['phone'], heartbeat: ['deadman'] },
      destinations: {
        phone: routes.destinations.phone,
        deadman: routes.destinations.deadman,
        hook: { adapter: 'webhook', urlFile: file(url('/hook/open'), 0o640) },
      },
    };
    const result = await dispatch(['failure', 'kf-backup.service'], routesFile(open));
    expect(result.code).toBe(1);
    expect(result.output).toContain('already disclosed');
    expect(requests).toEqual([]);
  });

  it('refuses a routing file readable beyond its owner before sending anything', async () => {
    const result = await dispatch(
      ['failure', 'kf-backup.service'],
      routesFile(everyDestination(), 0o644),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain('owner-only');
    expect(requests).toEqual([]);
    expect(mails).toEqual([]);
  });

  it('refuses an unknown adapter before sending anything', async () => {
    const routes = everyDestination();
    const slack = {
      ...routes,
      destinations: {
        ...routes.destinations,
        hook: { adapter: 'slack', urlFile: file(url('/hook/s')) },
      },
    };
    const result = await dispatch(['failure', 'kf-backup.service'], routesFile(slack));
    expect(result.code).toBe(1);
    expect(result.output).toContain('unknown adapter');
    expect(requests).toEqual([]);
  });

  it('refuses an event the routing file does not route', async () => {
    const routes = everyDestination();
    const noUrgent = {
      ...routes,
      routes: { failure: ['phone', 'ops-mail', 'hook'], heartbeat: ['deadman'] },
    };
    const result = await dispatch(['urgent'], routesFile(noUrgent));
    expect(result.code).toBe(1);
    expect(result.output).toContain('routes no destination for urgent');
  });

  it('will not hand a password to a relay that does not offer STARTTLS', async () => {
    const routes = {
      schema: 'kf.alert.routes.v1',
      destinations: {
        mail: {
          adapter: 'email',
          host: '127.0.0.1',
          port: smtpPlainPort,
          security: 'starttls',
          username: 'alerts@example.org',
          passwordFile: file('public-fixture-password\n'),
          from: 'kf@example.org',
          to: ['ops@example.org'],
        },
      },
      routes: { failure: ['mail'] },
    };
    const result = await dispatch(['failure', 'kf-backup.service'], routesFile(routes));
    expect(result.code).toBe(1);
    expect(result.output).toContain('the SMTP relay did not accept the message');
    expect(mails).toEqual([]);
  }, 60_000);

  it('without a routing file, behaves exactly as the single webhook always has', async () => {
    const result = await dispatch(
      ['failure', 'kf-backup.service'],
      join(workspace, 'no-routes.json'),
      {
        KF_ALERT_WEBHOOK_URL_FILE: file(url('/hook/legacy')),
        CURL_CA_BUNDLE: certificate,
      },
    );
    expect(result.code, result.output).toBe(0);
    expect(requests.map((r) => r.path)).toEqual(['/hook/legacy']);
    expect((JSON.parse(requests[0]!.body) as { schema: string }).schema).toBe('kf.alert.v1');
  });
});
