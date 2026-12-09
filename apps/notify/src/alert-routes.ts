/**
 * The notification surface: one routing file that sends each alert event to one or more
 * destinations, each through an adapter (ADR 0042).
 *
 *   /etc/kf/alert/routes.json  (owner-only; KF_ALERT_ROUTES names another)
 *
 *   {
 *     "schema": "kf.alert.routes.v1",
 *     "destinations": {
 *       "phone":    { "adapter": "ntfy", "urlFile": "/etc/kf/alert/ntfy-url" },
 *       "deadman":  { "adapter": "healthchecks", "urlFile": "/etc/kf/alert/heartbeat-url" }
 *     },
 *     "routes": { "failure": ["phone"], "urgent": ["phone"], "heartbeat": ["deadman"] }
 *   }
 *
 * The data-boundary rules of scripts/alert-dispatch.sh hold for every adapter, and are enforced
 * here rather than left to configuration:
 *
 * - No log text and no record content, ever. `webhook` sends the kf.alert.v1 payload (unit, host,
 *   time, systemd's own result words, the invocation id); `ntfy` and `email` send one fixed line
 *   per event and nothing else, not even the host or unit name; `healthchecks` sends an empty body.
 * - Every URL, token and password is read from an owner-only file (or a systemd credential), never
 *   from the routing file, the environment or argv. No error names a URL or quotes a provider's
 *   answer: either can carry the capability.
 * - HTTP adapters speak HTTPS only and refuse redirects. E-mail requires TLS or STARTTLS.
 * - Delivery is attempted to EVERY routed destination, each retried, and the run fails if any one
 *   of them failed: a partial delivery is reported, never rounded up to success.
 *
 * Adding Slack, Discord or Matrix is one more entry in ADAPTERS: a parser for its settings, the
 * events it may carry, and a sender. Nothing else here changes.
 */

import { readSecretFile } from '@kf/operations';
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { createTransport } from 'nodemailer';

export const ROUTES_SCHEMA = 'kf.alert.routes.v1';
export const DEFAULT_ROUTES_FILE = '/etc/kf/alert/routes.json';

/** The event kinds. `digest` is decided in ADR 0042 and not routable yet (decision 6). */
export const EVENTS = ['failure', 'heartbeat', 'urgent', 'digest'] as const;
export type AlertEvent = (typeof EVENTS)[number];
export type RoutableEvent = Exclude<AlertEvent, 'digest'>;

/** The fixed lines a phone or an inbox receives. Nothing else is ever added to them. */
export const FIXED_MESSAGES: Readonly<Record<'failure' | 'urgent', string>> = {
  failure: 'Service needs attention. Check the service locally.',
  urgent: 'Something in Knowledge Fabric needs you. Open Needs you.',
};
export const FIXED_SUBJECTS: Readonly<Record<'failure' | 'urgent', string>> = {
  failure: 'Knowledge Fabric: service needs attention',
  urgent: 'Knowledge Fabric: something needs you',
};

export class RoutesRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoutesRejected';
  }
}

/** Where a secret lives: an owner-only file, or a credential systemd loaded for this unit. */
export type SecretRef =
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'credential'; readonly name: string };

export interface NtfyDestination {
  readonly adapter: 'ntfy';
  readonly urlFile: SecretRef;
  readonly tokenFile?: SecretRef;
}
export interface WebhookDestination {
  readonly adapter: 'webhook';
  readonly urlFile: SecretRef;
}
export interface HealthchecksDestination {
  readonly adapter: 'healthchecks';
  readonly urlFile: SecretRef;
}
export interface EmailDestination {
  readonly adapter: 'email';
  readonly host: string;
  readonly port: number;
  readonly security: 'tls' | 'starttls';
  readonly username?: string;
  readonly passwordFile?: SecretRef;
  readonly from: string;
  readonly to: readonly string[];
}
export type Destination =
  NtfyDestination | WebhookDestination | HealthchecksDestination | EmailDestination;
export type AdapterName = Destination['adapter'];

export interface Routes {
  readonly destinations: ReadonlyMap<string, Destination>;
  readonly routes: ReadonlyMap<RoutableEvent, readonly string[]>;
}

// ---------------------------------------------------------------------------------------------
// Validation. Strict: an unknown key, adapter or event is a refusal, because a typo in an alert
// route is discovered at the worst possible moment.
// ---------------------------------------------------------------------------------------------

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/u;
const ADDRESS = /^[^@\s<>",;:()[\]\\]+@[A-Za-z0-9.-]+$/u;
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$|^\[[0-9A-Fa-f:.]+\]$/u;

type Json = Record<string, unknown>;

/** Whitespace or a control character anywhere: what turns a value into an injected line. */
function spaceOrControl(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f || /\s/u.test(char)) return true;
  }
  return false;
}

function object(value: unknown, what: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RoutesRejected(`${what} must be a JSON object`);
  }
  return value as Json;
}

function onlyKeys(value: Json, allowed: readonly string[], what: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new RoutesRejected(`${what} has an unknown key "${key}"`);
  }
}

function secretRef(value: unknown, what: string): SecretRef {
  if (typeof value !== 'string' || value === '') {
    throw new RoutesRejected(`${what} must name a secret file`);
  }
  if (value.startsWith('credential:')) {
    const name = value.slice('credential:'.length);
    if (!NAME.test(name)) throw new RoutesRejected(`${what} names an invalid systemd credential`);
    return { kind: 'credential', name };
  }
  if (!value.startsWith('/') || value.includes('/../') || value.endsWith('/..')) {
    throw new RoutesRejected(`${what} must be an absolute path or credential:<name>`);
  }
  return { kind: 'file', path: value };
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || value === '' || spaceOrControl(value)) {
    throw new RoutesRejected(`${what} must be non-empty text without spaces or control characters`);
  }
  return value;
}

function address(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length > 254 || !ADDRESS.test(value)) {
    throw new RoutesRejected(`${what} must be one e-mail address`);
  }
  return value;
}

interface Adapter {
  /** The events this adapter may carry. */
  readonly events: ReadonlySet<RoutableEvent>;
  parse(raw: Json, what: string): Destination;
}

function urlOnly<T extends 'webhook' | 'healthchecks'>(adapter: T) {
  return (raw: Json, what: string) => {
    onlyKeys(raw, ['adapter', 'urlFile'], what);
    return { adapter, urlFile: secretRef(raw['urlFile'], `${what}.urlFile`) };
  };
}

export const ADAPTERS: Readonly<Record<AdapterName, Adapter>> = {
  ntfy: {
    // Not the heartbeat: its value is the receiver alerting on ABSENCE, which a phone cannot do.
    events: new Set(['failure', 'urgent']),
    parse(raw, what) {
      onlyKeys(raw, ['adapter', 'urlFile', 'tokenFile'], what);
      const token =
        raw['tokenFile'] === undefined
          ? {}
          : { tokenFile: secretRef(raw['tokenFile'], `${what}.tokenFile`) };
      return { adapter: 'ntfy', urlFile: secretRef(raw['urlFile'], `${what}.urlFile`), ...token };
    },
  },
  webhook: {
    events: new Set(['failure', 'urgent', 'heartbeat']),
    parse: urlOnly('webhook'),
  },
  healthchecks: {
    // A success ping only. A failure routed here would read as "alive".
    events: new Set(['heartbeat']),
    parse: urlOnly('healthchecks'),
  },
  email: {
    events: new Set(['failure', 'urgent']),
    parse(raw, what) {
      onlyKeys(
        raw,
        ['adapter', 'host', 'port', 'security', 'username', 'passwordFile', 'from', 'to'],
        what,
      );
      const host = raw['host'];
      if (typeof host !== 'string' || !HOST.test(host)) {
        throw new RoutesRejected(`${what}.host must be a host name or address`);
      }
      const port = raw['port'];
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new RoutesRejected(`${what}.port must be a port number`);
      }
      const security = raw['security'];
      if (security !== 'tls' && security !== 'starttls') {
        // No "none": an alert names this deployment, and over a network it travels encrypted.
        throw new RoutesRejected(`${what}.security must be "tls" or "starttls"`);
      }
      const to = raw['to'];
      if (!Array.isArray(to) || to.length === 0 || to.length > 10) {
        throw new RoutesRejected(`${what}.to must list one to ten addresses`);
      }
      const hasUser = raw['username'] !== undefined;
      const hasPassword = raw['passwordFile'] !== undefined;
      if (hasUser !== hasPassword) {
        throw new RoutesRejected(`${what} needs username and passwordFile together, or neither`);
      }
      return {
        adapter: 'email',
        host,
        port,
        security,
        from: address(raw['from'], `${what}.from`),
        to: to.map((entry, index) => address(entry, `${what}.to[${String(index)}]`)),
        ...(hasUser
          ? {
              username: text(raw['username'], `${what}.username`),
              passwordFile: secretRef(raw['passwordFile'], `${what}.passwordFile`),
            }
          : {}),
      };
    },
  },
};

/** Parse and validate a routing file's text. Reads no secret. */
export function parseRoutes(raw: string): Routes {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RoutesRejected('the routing file is not JSON');
  }
  const top = object(parsed, 'the routing file');
  onlyKeys(top, ['schema', 'destinations', 'routes'], 'the routing file');
  if (top['schema'] !== ROUTES_SCHEMA) {
    throw new RoutesRejected(`the routing file's schema must be "${ROUTES_SCHEMA}"`);
  }

  const destinations = new Map<string, Destination>();
  for (const [name, value] of Object.entries(object(top['destinations'], 'destinations'))) {
    const what = `destination "${name}"`;
    if (!NAME.test(name)) throw new RoutesRejected(`${what}: names are lowercase a-z, 0-9 and -`);
    const raw = object(value, what);
    const adapterName = raw['adapter'];
    if (typeof adapterName !== 'string' || !Object.hasOwn(ADAPTERS, adapterName)) {
      throw new RoutesRejected(
        `${what} has an unknown adapter; known: ${Object.keys(ADAPTERS).join(', ')}`,
      );
    }
    destinations.set(name, ADAPTERS[adapterName as AdapterName].parse(raw, what));
  }
  if (destinations.size === 0) throw new RoutesRejected('the routing file names no destination');

  const routes = new Map<RoutableEvent, readonly string[]>();
  const used = new Set<string>();
  for (const [event, value] of Object.entries(object(top['routes'], 'routes'))) {
    if (event === 'digest') {
      throw new RoutesRejected(
        'the digest is not routed yet: kf-notify sends it through KF_NOTIFY_SMTP_FILE (ADR 0042)',
      );
    }
    if (!(EVENTS as readonly string[]).includes(event)) {
      throw new RoutesRejected(`routes has an unknown event "${event}"`);
    }
    const kind = event as RoutableEvent;
    if (!Array.isArray(value) || value.length === 0) {
      throw new RoutesRejected(`routes.${kind} must list at least one destination`);
    }
    const names: string[] = [];
    for (const name of value) {
      if (typeof name !== 'string' || !destinations.has(name)) {
        throw new RoutesRejected(`routes.${kind} names a destination that is not defined`);
      }
      if (names.includes(name)) throw new RoutesRejected(`routes.${kind} names "${name}" twice`);
      const adapter = destinations.get(name)!.adapter;
      if (!ADAPTERS[adapter].events.has(kind)) {
        throw new RoutesRejected(`routes.${kind}: the ${adapter} adapter does not carry ${kind}`);
      }
      names.push(name);
      used.add(name);
    }
    routes.set(kind, names);
  }
  for (const name of destinations.keys()) {
    if (!used.has(name)) throw new RoutesRejected(`destination "${name}" is not routed anywhere`);
  }
  return { destinations, routes };
}

/** The secret files a routing file refers to, for provisioning. Reads none of them. */
export function secretFiles(routes: Routes): { readonly ref: SecretRef; readonly what: string }[] {
  const out: { ref: SecretRef; what: string }[] = [];
  for (const [name, d] of routes.destinations) {
    switch (d.adapter) {
      case 'ntfy':
        out.push({ ref: d.urlFile, what: `the https:// ntfy topic URL for destination ${name}` });
        if (d.tokenFile !== undefined) {
          out.push({ ref: d.tokenFile, what: `the ntfy access token for destination ${name}` });
        }
        break;
      case 'webhook':
        out.push({ ref: d.urlFile, what: `the https:// webhook URL for destination ${name}` });
        break;
      case 'healthchecks':
        out.push({
          ref: d.urlFile,
          what: `the https:// Healthchecks ping URL (no /fail, /start, /log or query) for destination ${name}`,
        });
        break;
      case 'email':
        if (d.passwordFile !== undefined) {
          out.push({ ref: d.passwordFile, what: `the SMTP password for destination ${name}` });
        }
        break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Reading the routing file and its secrets.
// ---------------------------------------------------------------------------------------------

/**
 * Read the routing file, refusing one anybody but its owner could read or change: it says where
 * this deployment's alerts go, so whoever can edit it can silence them or send them elsewhere.
 */
export function loadRoutes(path: string): Routes {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    throw new RoutesRejected(`${path} cannot be read`);
  }
  if (!stat.isFile()) throw new RoutesRejected(`${path} must be a regular file, not a link`);
  if ((stat.mode & 0o077) !== 0) {
    throw new RoutesRejected(
      `${path} is mode ${(stat.mode & 0o777).toString(8)}: the routing file must be owner-only. chmod 600 it.`,
    );
  }
  if (typeof process.geteuid === 'function' && stat.uid !== process.geteuid()) {
    throw new RoutesRejected(`${path} must be owned by the account that sends the alerts`);
  }
  if (stat.size > 65536) throw new RoutesRejected(`${path} is larger than 64 KiB`);
  return parseRoutes(readFileSync(path, 'utf8'));
}

export function readSecret(ref: SecretRef, label: string, env: NodeJS.ProcessEnv): string {
  const native = env['KF_SECRET_CUSTODY'] === 'systemd';
  if (ref.kind === 'credential') {
    const directory = env['CREDENTIALS_DIRECTORY'];
    if (!native || directory === undefined || directory === '') {
      throw new RoutesRejected(
        `${label} names credential:${ref.name}, which needs KF_SECRET_CUSTODY=systemd and a loaded credential`,
      );
    }
    return readSecretFile(join(directory, ref.name), label, undefined, env);
  }
  if (native) {
    throw new RoutesRejected(
      `${label} is a plain file, but this unit runs in systemd custody: use credential:<name>`,
    );
  }
  return readSecretFile(ref.path, label, undefined, env);
}

// ---------------------------------------------------------------------------------------------
// Delivery.
// ---------------------------------------------------------------------------------------------

export class DeliveryFailed extends Error {
  /** A configuration fault (a bad URL, a bad token) that waiting will not cure. */
  readonly permanent: boolean;
  constructor(message: string, permanent = false) {
    super(message);
    this.name = 'DeliveryFailed';
    this.permanent = permanent;
  }
}

/** One HTTPS URL, checked again at send time. The message never includes the URL. */
export function httpsUrl(raw: string, adapter: AdapterName, event: RoutableEvent): URL {
  let url: URL;
  try {
    if (spaceOrControl(raw) || raw.includes('\\')) throw new Error();
    url = new URL(raw);
  } catch {
    throw new DeliveryFailed('the endpoint is not a valid URL', true);
  }
  if (url.protocol !== 'https:') {
    throw new DeliveryFailed(
      'the endpoint must be https://; refusing to send an alert in clear text',
      true,
    );
  }
  if (url.username !== '' || url.password !== '') {
    throw new DeliveryFailed('the endpoint must not carry a user or password', true);
  }
  if (
    (adapter === 'ntfy' || adapter === 'healthchecks') &&
    (url.search !== '' || url.hash !== '')
  ) {
    throw new DeliveryFailed('the endpoint must not carry a query or fragment', true);
  }
  if (
    adapter === 'healthchecks' &&
    event === 'heartbeat' &&
    /\/(fail|start|log|[0-9]+)\/?$/u.test(url.pathname)
  ) {
    throw new DeliveryFailed('the Healthchecks URL must be the plain success ping', true);
  }
  return url;
}

/** The facts the webhook payload carries. Never log text. */
export interface AlertFacts {
  readonly event: RoutableEvent;
  readonly unit: string;
  readonly host: string;
  readonly at: string;
  readonly result?: string;
  readonly exitStatus?: string;
  readonly invocationId?: string;
}

/** kf.alert.v1, key for key what scripts/alert-dispatch.sh sends. */
export function webhookPayload(facts: AlertFacts): string {
  return JSON.stringify({
    schema: 'kf.alert.v1',
    event: facts.event,
    unit: facts.unit,
    host: facts.host,
    at: facts.at,
    ...(facts.result ? { result: facts.result } : {}),
    ...(facts.exitStatus ? { exitStatus: facts.exitStatus } : {}),
    ...(facts.invocationId ? { invocationId: facts.invocationId } : {}),
    logs: facts.invocationId
      ? `journalctl _SYSTEMD_INVOCATION_ID=${facts.invocationId}`
      : `journalctl -u ${facts.unit}`,
  });
}

/** Read at most `limit` bytes of a response; never more, whatever the server sends. */
async function boundedText(response: Response, limit = 65536): Promise<string> {
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new DeliveryFailed('the endpoint answered with too much');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function post(
  url: URL,
  body: string,
  headers: Record<string, string>,
  fetcher: typeof fetch,
): Promise<string> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'POST',
      body,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new DeliveryFailed('the endpoint could not be reached');
  }
  const answer = await boundedText(response);
  if (!response.ok) throw new DeliveryFailed(`the endpoint answered ${String(response.status)}`);
  return answer;
}

export interface DeliveryContext {
  readonly env: NodeJS.ProcessEnv;
  readonly fetch: typeof fetch;
}

export async function send(
  name: string,
  destination: Destination,
  facts: AlertFacts,
  context: DeliveryContext,
): Promise<void> {
  const label = `destination ${name}`;
  switch (destination.adapter) {
    case 'webhook': {
      const url = httpsUrl(
        readSecret(destination.urlFile, label, context.env),
        'webhook',
        facts.event,
      );
      await post(url, webhookPayload(facts), { 'content-type': 'application/json' }, context.fetch);
      return;
    }
    case 'healthchecks': {
      const url = httpsUrl(
        readSecret(destination.urlFile, label, context.env),
        'healthchecks',
        facts.event,
      );
      // Healthchecks stores POST bodies: send none. It also answers 200 for an unknown or
      // rate-limited check, so only its exact success word counts.
      const answer = await post(url, '', { 'content-type': 'text/plain' }, context.fetch);
      if (answer !== 'OK') throw new DeliveryFailed('Healthchecks did not accept the ping');
      return;
    }
    case 'ntfy': {
      if (facts.event !== 'failure' && facts.event !== 'urgent') {
        throw new DeliveryFailed(`ntfy does not carry ${facts.event}`);
      }
      const url = httpsUrl(
        readSecret(destination.urlFile, label, context.env),
        'ntfy',
        facts.event,
      );
      const token =
        destination.tokenFile === undefined
          ? undefined
          : readSecret(destination.tokenFile, `${label} token`, context.env);
      if (token !== undefined && !/^[\x21-\x7e]{1,512}$/u.test(token)) {
        throw new DeliveryFailed('the ntfy token file holds something that is not a token', true);
      }
      const message = FIXED_MESSAGES[facts.event];
      const answer = await post(
        url,
        message,
        {
          'content-type': 'text/plain',
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        context.fetch,
      );
      let echoed: unknown;
      try {
        echoed = JSON.parse(answer);
      } catch {
        throw new DeliveryFailed('the endpoint did not answer as ntfy');
      }
      const ack = echoed as { event?: unknown; message?: unknown } | null;
      if (ack?.event !== 'message' || ack.message !== message) {
        throw new DeliveryFailed('ntfy did not accept the message');
      }
      return;
    }
    case 'email': {
      if (facts.event !== 'failure' && facts.event !== 'urgent') {
        throw new DeliveryFailed(`e-mail does not carry ${facts.event}`);
      }
      const password =
        destination.passwordFile === undefined
          ? undefined
          : readSecret(destination.passwordFile, `${label} password`, context.env);
      const transport = createTransport({
        host: destination.host,
        port: destination.port,
        secure: destination.security === 'tls',
        requireTLS: destination.security === 'starttls',
        ignoreTLS: false,
        tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
        ...(destination.username === undefined
          ? {}
          : { auth: { user: destination.username, pass: password ?? '' } }),
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      });
      try {
        const info = await transport.sendMail({
          from: destination.from,
          to: [...destination.to],
          subject: FIXED_SUBJECTS[facts.event],
          text: `${FIXED_MESSAGES[facts.event]}\n`,
        });
        if (info.rejected.length > 0) throw new DeliveryFailed('the relay refused a recipient');
      } catch (error) {
        if (error instanceof DeliveryFailed) throw error;
        // nodemailer's errors can quote the server's answer; none of it is repeated.
        throw new DeliveryFailed('the SMTP relay did not accept the message');
      } finally {
        transport.close();
      }
      return;
    }
  }
}

export interface DispatchOptions {
  readonly attempts?: number;
  readonly retryDelayMs?: number;
  readonly log?: (line: string) => void;
}

/**
 * Deliver one event to every destination routed for it, all at once, each retried. Resolves to
 * the names that failed; an empty list is the only success.
 */
export async function dispatch(
  routes: Routes,
  facts: AlertFacts,
  context: DeliveryContext,
  options: DispatchOptions = {},
): Promise<readonly string[]> {
  const names = routes.routes.get(facts.event);
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  if (names === undefined) {
    log(`the routing file routes no destination for ${facts.event}; nobody has been told`);
    return [`(no route for ${facts.event})`];
  }
  const attempts = options.attempts ?? 3;
  const delay = options.retryDelayMs ?? 5_000;
  const outcomes = await Promise.all(
    names.map(async (name) => {
      const destination = routes.destinations.get(name)!;
      for (let attempt = 1; ; attempt += 1) {
        try {
          await send(name, destination, facts, context);
          return undefined;
        } catch (error) {
          // A configuration fault (an unreadable file, a bad URL) will not improve by waiting.
          const permanent = !(error instanceof DeliveryFailed) || error.permanent;
          const reason = error instanceof Error ? error.message : 'unknown failure';
          if (permanent || attempt >= attempts) {
            log(
              `alert delivery to ${name} (${destination.adapter}) failed after ${String(attempt)} ` +
                `attempt(s) for ${facts.unit} (${facts.event}): ${reason}`,
            );
            return name;
          }
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }),
  );
  return outcomes.filter((name): name is string => name !== undefined);
}

/** systemd's structured facts about a failed unit. A missing unit yields nothing, not an error. */
export function systemdFacts(
  unit: string,
): Pick<AlertFacts, 'result' | 'exitStatus' | 'invocationId'> {
  const result = spawnSync(
    'systemctl',
    ['show', unit, '-p', 'Result', '-p', 'ExecMainStatus', '-p', 'InvocationID'],
    { encoding: 'utf8', timeout: 10_000 },
  );
  if (result.status !== 0 || typeof result.stdout !== 'string') return {};
  const facts: { result?: string; exitStatus?: string; invocationId?: string } = {};
  for (const line of result.stdout.split('\n')) {
    const index = line.indexOf('=');
    if (index < 0) continue;
    const key = line.slice(0, index);
    const value = line.slice(index + 1);
    if (value === '') continue;
    if (key === 'Result') facts.result = value;
    if (key === 'ExecMainStatus') facts.exitStatus = value;
    if (key === 'InvocationID') facts.invocationId = value;
  }
  return facts;
}

export function alertFacts(event: RoutableEvent, unit: string, withSystemd: boolean): AlertFacts {
  return {
    event,
    unit,
    host: hostname(),
    at: new Date().toISOString().replace(/\.\d{3}Z$/u, '.000Z'),
    ...(withSystemd && event === 'failure' ? systemdFacts(unit) : {}),
  };
}
