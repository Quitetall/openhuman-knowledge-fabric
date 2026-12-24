/**
 * `kf-mcp --hosted`: the KF MCP server for everyone on the host (KF-ADR-0047 decision 7).
 *
 *   127.0.0.1:KF_MCP_HTTP_PORT/mcp      Streamable HTTP, stateless, what nginx proxies at
 *                                       https://<host>/mcp. Every request carries a connection
 *                                       token; each is answered by a server built for that one
 *                                       connection, over the person's delegated token, with the
 *                                       same thirteen tools as the single-person form.
 *   127.0.0.1:KF_MCP_MANAGE_PORT        the web application's connection management, on the
 *                                       person's own access token. Never proxied.
 *
 * What a log line holds: the connection's public id, the tool, the outcome, the status and the
 * refusal code. Never a token, a header, a query or a record.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  hostHeaderValidation,
  NodeStreamableHTTPServerTransport,
  originValidation,
} from '@modelcontextprotocol/node';
import { FabricApi } from '../api.js';
import { createKfMcpServer, type Log } from '../server.js';
import { ConnectionRefused, type Broker } from './broker.js';
import { ManageRefused, parseCodeGrant, parseNewConnection, type Manager } from './manage.js';
import { NotAPerson, type PersonVerifier } from './person.js';
import type { RateLimiter } from './rate-limit.js';
import { bearerOf } from './connection-token.js';

const MAX_MANAGE_BODY = 16 * 1024;

export interface HostedLogEntry {
  readonly service?: string;
  readonly connection?: string;
  readonly tool?: string;
  readonly outcome: string;
  readonly status?: number;
  readonly code?: string;
  readonly route?: string;
}

export type HostedLog = (entry: HostedLogEntry) => void;

export const stderrHostedLog: HostedLog = (entry) => {
  process.stderr.write(`${JSON.stringify({ service: 'kf-mcp', ...entry })}\n`);
};

/**
 * The request target's path, as sent: everything before `?` or `#`. Never `new URL(...)`, which
 * throws on a target such as `//` that Node's parser accepts; thrown in the listener, that took
 * the process down.
 */
export function rawPath(request: IncomingMessage): string {
  const target = request.url ?? '/';
  const end = target.search(/[?#]/);
  return end === -1 ? target : target.slice(0, end);
}

/** Run a listener's synchronous part; whatever it throws is that request's 500, never the process's. */
function guarded(
  log: HostedLog,
  handle: (request: IncomingMessage, response: ServerResponse) => void,
): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    try {
      handle(request, response);
    } catch {
      log({ outcome: 'error', status: 500 });
      failClosed(response);
    }
  };
}

/** A handler that failed after all: a 500 if nothing was sent yet, else the socket closed. */
function failClosed(response: ServerResponse): void {
  try {
    if (!response.headersSent) {
      response.writeHead(500, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end('{"error":"internal","message":"The MCP server failed."}');
      return;
    }
  } catch {
    // Fall through: nothing more can be said on this response.
  }
  response.destroy();
}

function json(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  if (response.headersSent) return;
  const data = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(data);
}

/** The caller's address: nginx's X-Real-IP when the peer is loopback (nginx itself), else the peer. */
function addressOf(request: IncomingMessage): string {
  const peer = request.socket.remoteAddress ?? 'unknown';
  const loopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  const forwarded = request.headers['x-real-ip'];
  return loopback && typeof forwarded === 'string' && forwarded.length <= 64 ? forwarded : peer;
}

/**
 * RFC 6750 §3's `error_description`: printable ASCII without `"` or `\\`. A header value outside
 * Latin-1 makes Node's writeHead throw, and the messages are typographic (’, “ ”, —), so they are
 * transliterated here; the JSON body keeps the sentence as written.
 */
export function challengeDescription(message: string): string {
  return message
    .replace(/[\u2018\u2019\u201C\u201D"]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E]|\\/g, '');
}

function refusal401(response: ServerResponse, error: ConnectionRefused): void {
  // RFC 6750 §3: a Bearer challenge. No `resource_metadata`: this server takes the token a person
  // made in Knowledge Fabric, not an OAuth flow of the client's own (KF-ADR-0047, options rejected).
  const description = challengeDescription(error.message);
  json(
    response,
    error.status,
    { error: error.code, message: error.message },
    error.status === 401
      ? {
          'www-authenticate': `Bearer realm="knowledge-fabric", error="invalid_token", error_description="${description}"`,
        }
      : {},
  );
}

export interface HostedServers {
  readonly mcp: Server;
  readonly manage: Server;
  close(): Promise<void>;
}

export interface HostedOptions {
  readonly apiUrl: URL;
  readonly publicHostname: string;
  readonly broker: Broker;
  readonly manager: Manager;
  readonly person: PersonVerifier;
  readonly perConnection: RateLimiter;
  readonly failedPerAddress: RateLimiter;
  /** Management calls per person: each one may redeem a grant or take a row lock. */
  readonly managePerSubject: RateLimiter;
  readonly log?: HostedLog;
  readonly fetchImpl?: typeof fetch;
}

/** The public MCP endpoint's request handler. */
export function mcpHandler(
  options: HostedOptions,
): (request: IncomingMessage, response: ServerResponse) => void {
  const log = options.log ?? stderrHostedLog;
  const validateHost = hostHeaderValidation([
    options.publicHostname,
    'localhost',
    '127.0.0.1',
    '[::1]',
  ]);
  const validateOrigin = originValidation([options.publicHostname]);
  return guarded(log, (request, response) => {
    if (!validateHost(request, response) || !validateOrigin(request, response)) return;
    if (rawPath(request) !== '/mcp') {
      json(response, 404, {
        error: 'not_found',
        message: 'Knowledge Fabric’s MCP server is at /mcp.',
      });
      return;
    }
    const address = addressOf(request);
    void (async () => {
      let resolved;
      try {
        resolved = await options.broker.resolve(request.headers.authorization);
      } catch (error: unknown) {
        if (error instanceof ConnectionRefused) {
          const counted =
            error.code === 'invalid_connection_token' || error.code === 'no_connection_token';
          if (counted && !options.failedPerAddress.take(address)) {
            log({ outcome: 'limited', status: 429, code: 'too_many_failures' });
            json(
              response,
              429,
              {
                error: 'too_many_failures',
                message: 'Too many attempts with a token that is not recognised. Wait a minute.',
              },
              { 'retry-after': '60' },
            );
            return;
          }
          log({
            ...(error.connectionId === undefined ? {} : { connection: error.connectionId }),
            outcome: 'refused',
            status: error.status,
            code: error.code,
          });
          refusal401(response, error);
          return;
        }
        log({ outcome: 'error', status: 500 });
        json(response, 500, {
          error: 'internal',
          message: 'Knowledge Fabric’s MCP server failed.',
        });
        return;
      }
      const { connection, accessToken } = resolved;
      if (!options.perConnection.take(connection.id)) {
        log({ connection: connection.id, outcome: 'limited', status: 429, code: 'rate_limited' });
        json(
          response,
          429,
          {
            error: 'rate_limited',
            message:
              'This connection is making requests faster than Knowledge Fabric allows. Wait a moment.',
          },
          { 'retry-after': '10' },
        );
        return;
      }
      // The connection's context, fixed when the person made it. The MCP client's own headers
      // reach nothing: FabricApi sends only these.
      const api = new FabricApi(
        {
          apiUrl: options.apiUrl,
          tokens: { describe: 'connection', token: () => Promise.resolve(accessToken) },
          organizationId: connection.organizationId,
          actingRoleId: connection.actingRoleId,
          classification: connection.classification,
        },
        options.fetchImpl,
      );
      const toolLog: Log = (entry) => log({ connection: connection.id, ...entry });
      const server = createKfMcpServer(api, toolLog);
      const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      response.on('close', () => {
        void transport.close();
        void server.close();
      });
      try {
        await server.connect(transport);
        await transport.handleRequest(request, response);
      } catch {
        log({ connection: connection.id, outcome: 'error', status: 500 });
        if (!response.headersSent) response.writeHead(500).end();
      }
    })().catch(() => {
      // Never the process: one request's failure is that request's 500.
      log({ outcome: 'error', status: 500 });
      failClosed(response);
    });
  });
}

async function body(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_MANAGE_BODY) throw new ManageRefused('too_large', 'The request is too large.');
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ManageRefused('invalid_json', 'The request is not JSON.');
  }
}

/** The management endpoint's request handler: loopback, the web application, a person's token. */
export function manageHandler(
  options: HostedOptions,
): (request: IncomingMessage, response: ServerResponse) => void {
  const log = options.log ?? stderrHostedLog;
  const validateHost = hostHeaderValidation(['localhost', '127.0.0.1', '[::1]']);
  return guarded(log, (request, response) => {
    if (!validateHost(request, response)) return;
    // A browser never talks to this listener: a request naming any Origin is refused.
    if (request.headers.origin !== undefined) {
      json(response, 403, { error: 'forbidden', message: 'Not for browsers.' });
      return;
    }
    const path = rawPath(request);
    const method = request.method ?? 'GET';
    const route =
      method === 'GET' && path === '/connections'
        ? 'list'
        : method === 'POST' && path === '/connections'
          ? 'create'
          : method === 'POST' && path === '/connections/renew'
            ? 'renew'
            : method === 'POST' && /^\/connections\/[0-9a-f-]{36}\/revoke$/.test(path)
              ? 'revoke'
              : undefined;
    if (route === undefined) {
      json(response, 404, { error: 'not_found', message: 'No such route.' });
      return;
    }
    void (async () => {
      try {
        const token = bearerOf(request.headers.authorization);
        if (token === undefined) throw new NotAPerson('no token');
        const subject = await options.person.subjectOf(token);
        if (!options.managePerSubject.take(subject)) {
          throw new ManageRefused(
            'rate_limited',
            'Too many requests to manage connections. Wait a minute.',
            429,
          );
        }
        switch (route) {
          case 'list':
            json(response, 200, { connections: await options.manager.list(subject) });
            break;
          case 'create': {
            const made = await options.manager.create(
              subject,
              parseNewConnection(await body(request)),
            );
            log({ connection: made.connection.id, route, outcome: 'ok', status: 201 });
            json(response, 201, made);
            break;
          }
          case 'renew': {
            const renewed = await options.manager.renew(
              subject,
              parseCodeGrant(await body(request)),
            );
            log({ route, outcome: 'ok', status: 200 });
            json(response, 200, renewed);
            break;
          }
          case 'revoke': {
            const id = path.split('/')[2]!;
            await options.manager.revoke(subject, id);
            log({ connection: id, route, outcome: 'ok', status: 200 });
            json(response, 200, { revoked: id });
            break;
          }
        }
      } catch (error: unknown) {
        if (error instanceof NotAPerson) {
          log({ route, outcome: 'refused', status: 401, code: 'not_a_person' });
          json(response, 401, {
            error: 'not_a_person',
            message: 'Sign in to Knowledge Fabric again.',
          });
          return;
        }
        if (error instanceof ManageRefused) {
          log({ route, outcome: 'refused', status: error.status, code: error.code });
          json(response, error.status, { error: error.code, message: error.message });
          return;
        }
        log({ route, outcome: 'error', status: 500 });
        json(response, 500, {
          error: 'internal',
          message: 'Knowledge Fabric’s MCP server failed.',
        });
      }
    })().catch(() => {
      // Never the process: one request's failure is that request's 500.
      log({ outcome: 'error', status: 500 });
      failClosed(response);
    });
  });
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}

export async function startHosted(
  options: HostedOptions & { readonly httpPort: number; readonly managePort: number },
): Promise<HostedServers> {
  const mcp = createServer(mcpHandler(options));
  const manage = createServer(manageHandler(options));
  // Bound well above an MCP tool call's duration and below nginx's read timeout.
  mcp.requestTimeout = 120_000;
  manage.requestTimeout = 30_000;
  await listen(mcp, options.httpPort);
  await listen(manage, options.managePort);
  return {
    mcp,
    manage,
    close: () =>
      Promise.all(
        [mcp, manage].map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
      ).then(() => undefined),
  };
}

export function portOf(server: Server): number {
  return (server.address() as AddressInfo).port;
}
