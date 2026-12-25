/**
 * The MCP server's configuration, from the environment, refused whole when any part is wrong.
 *
 *   KF_API_URL            the Fabric API. Loopback over http, or https anywhere: a delegated token
 *                         never crosses a network in clear. Default http://127.0.0.1:4000.
 *   KF_MCP_TOKEN_FILE     a file holding the person's delegated token (owner-only), re-read on
 *                         every call; or
 *   KF_MCP_TOKEN_COMMAND  a command printing one. Exactly one of the two. Never an inline token:
 *                         there is no variable that takes a token's value.
 *   KF_ORGANIZATION       the organization the person acts in (uuid).
 *   KF_ACTING_ROLE        the assignment they act under (uuid); optional for capture, which derives
 *                         the person's only one, required for everything else the API binds.
 *   KF_CLASSIFICATION     the ceiling asked for (public | internal | confidential | restricted);
 *                         default internal. The database clamps it to the person's clearance and
 *                         refuses one above it (ADR 0033).
 *   KF_MCP_HTTP_PORT      with --http: the loopback port for streamable HTTP (default 4310).
 *
 * `kf-mcp --hosted` (KF-ADR-0047) serves many people and reads a different set: `loadHostedConfig`
 * below. A person's token is not configuration there; each request carries a connection token.
 */

import { commandTokenSource, fileTokenSource, type TokenSource } from './token.js';

export interface McpConfig {
  readonly apiUrl: URL;
  readonly tokens: TokenSource;
  readonly organizationId: string;
  readonly actingRoleId?: string;
  readonly classification: string;
  readonly httpPort: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CLASSIFICATIONS = new Set(['public', 'internal', 'confidential', 'restricted']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export class ConfigRefused extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`kf-mcp refuses to start: ${problems.join('; ')}`);
    this.name = 'ConfigRefused';
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const problems: string[] = [];

  let apiUrl: URL | undefined;
  try {
    apiUrl = new URL(env['KF_API_URL'] ?? 'http://127.0.0.1:4000');
    if (apiUrl.protocol === 'http:' && !LOOPBACK.has(apiUrl.hostname)) {
      problems.push('KF_API_URL over http must be loopback; use https for anything else');
    } else if (apiUrl.protocol !== 'http:' && apiUrl.protocol !== 'https:') {
      problems.push('KF_API_URL must be http (loopback) or https');
    }
    if (apiUrl.username !== '' || apiUrl.password !== '') {
      problems.push('KF_API_URL must not carry credentials');
    }
  } catch {
    problems.push('KF_API_URL is not a URL');
  }

  // There is deliberately no variable that takes a token's value: an inline token sits in a
  // client's configuration file, its process listing and its shell history.
  if (env['KF_MCP_TOKEN'] !== undefined || env['KF_TOKEN'] !== undefined) {
    problems.push(
      'an inline token is refused; name a file (KF_MCP_TOKEN_FILE) or a command ' +
        '(KF_MCP_TOKEN_COMMAND) that holds it',
    );
  }
  const file = env['KF_MCP_TOKEN_FILE'];
  const command = env['KF_MCP_TOKEN_COMMAND'];
  let tokens: TokenSource | undefined;
  if ((file === undefined) === (command === undefined)) {
    problems.push('set exactly one of KF_MCP_TOKEN_FILE and KF_MCP_TOKEN_COMMAND');
  } else {
    tokens = file !== undefined ? fileTokenSource(file) : commandTokenSource(command!);
  }

  const organizationId = env['KF_ORGANIZATION'] ?? '';
  if (!UUID.test(organizationId)) problems.push('KF_ORGANIZATION must name an organization (uuid)');
  const actingRoleId = env['KF_ACTING_ROLE'];
  if (actingRoleId !== undefined && !UUID.test(actingRoleId)) {
    problems.push('KF_ACTING_ROLE must name an assignment (uuid)');
  }
  const classification = env['KF_CLASSIFICATION'] ?? 'internal';
  if (!CLASSIFICATIONS.has(classification)) {
    problems.push('KF_CLASSIFICATION must be public, internal, confidential or restricted');
  }
  const httpPort = Number(env['KF_MCP_HTTP_PORT'] ?? '4310');
  if (!Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65535) {
    problems.push('KF_MCP_HTTP_PORT must be a port number');
  }

  if (problems.length > 0 || apiUrl === undefined || tokens === undefined) {
    throw new ConfigRefused(problems);
  }
  return {
    apiUrl,
    tokens,
    organizationId,
    ...(actingRoleId === undefined ? {} : { actingRoleId }),
    classification,
    httpPort,
  };
}

/**
 * `kf-mcp --hosted`: the MCP server on the host, for every person who connects an assistant
 * (KF-ADR-0047). Refused whole when any part is wrong, like the single-person form.
 *
 *   KF_API_URL                   the Fabric API, as above (loopback http on the host)
 *   KF_MCP_HTTP_PORT             the loopback port nginx proxies `/mcp` to (default 4310)
 *   KF_MCP_MANAGE_PORT           the loopback port the web application manages connections on
 *                                (default 4311); nginx never proxies it
 *   KF_MCP_PUBLIC_ORIGIN         the https origin people reach `/mcp` at; its host name is the only
 *                                Host (beside loopback) and the only Origin accepted
 *   KF_MCP_WEB_ORIGIN            where a person manages connections (default the public origin)
 *   OIDC_ISSUER                  the realm (https, or loopback http)
 *   KF_MCP_CLIENT_ID             this server's agent client, declared with `kf declare-agent`
 *                                (default knowledge-fabric-mcp)
 *   KF_MCP_CLIENT_SECRET_FILE    its client secret, an owner-only file
 *   KF_MCP_WEB_CLIENT_ID         the web application's client: only its tokens manage connections
 *                                (default knowledge-fabric-web)
 *   KF_MCP_CONNECTION_KEY_FILE   32 bytes, base64, owner-only: seals each delegation at rest
 *   DATABASE_URL_FILE            this server's own login (a member of kf_mcp, nothing else)
 */
export interface HostedConfig {
  readonly apiUrl: URL;
  readonly httpPort: number;
  readonly managePort: number;
  readonly publicOrigin: URL;
  readonly webOrigin: URL;
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecretFile: string;
  readonly webClientId: string;
  readonly connectionKeyFile: string;
  readonly databaseUrlFile: string;
}

const CLIENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/;

function port(
  value: string | undefined,
  fallback: string,
  name: string,
  problems: string[],
): number {
  const n = Number(value ?? fallback);
  if (!Number.isInteger(n) || n < 1 || n > 65535) problems.push(`${name} must be a port number`);
  return n;
}

function origin(value: string | undefined, name: string, problems: string[]): URL | undefined {
  if (value === undefined || value === '') {
    problems.push(`${name} must name an https origin`);
    return undefined;
  }
  try {
    const url = new URL(value);
    const loopback = url.protocol === 'http:' && LOOPBACK.has(url.hostname);
    if (
      (url.protocol !== 'https:' && !loopback) ||
      url.pathname !== '/' ||
      url.search !== '' ||
      url.username !== '' ||
      url.password !== ''
    ) {
      problems.push(`${name} must be an https origin (scheme, host and port only)`);
      return undefined;
    }
    return url;
  } catch {
    problems.push(`${name} is not a URL`);
    return undefined;
  }
}

export function loadHostedConfig(env: NodeJS.ProcessEnv = process.env): HostedConfig {
  const problems: string[] = [];
  let apiUrl: URL | undefined;
  try {
    apiUrl = new URL(env['KF_API_URL'] ?? 'http://127.0.0.1:4000');
    if (apiUrl.protocol === 'http:' && !LOOPBACK.has(apiUrl.hostname)) {
      problems.push('KF_API_URL over http must be loopback; use https for anything else');
    } else if (apiUrl.protocol !== 'http:' && apiUrl.protocol !== 'https:') {
      problems.push('KF_API_URL must be http (loopback) or https');
    }
  } catch {
    problems.push('KF_API_URL is not a URL');
  }
  for (const name of ['KF_MCP_TOKEN', 'KF_TOKEN', 'KF_MCP_TOKEN_FILE', 'KF_MCP_TOKEN_COMMAND']) {
    if (env[name] !== undefined) {
      problems.push(
        `${name} is for one person's kf-mcp; --hosted takes a connection token per request`,
      );
    }
  }
  const httpPort = port(env['KF_MCP_HTTP_PORT'], '4310', 'KF_MCP_HTTP_PORT', problems);
  const managePort = port(env['KF_MCP_MANAGE_PORT'], '4311', 'KF_MCP_MANAGE_PORT', problems);
  if (httpPort === managePort) problems.push('KF_MCP_HTTP_PORT and KF_MCP_MANAGE_PORT must differ');
  const publicOrigin = origin(env['KF_MCP_PUBLIC_ORIGIN'], 'KF_MCP_PUBLIC_ORIGIN', problems);
  const webOrigin =
    env['KF_MCP_WEB_ORIGIN'] === undefined
      ? publicOrigin
      : origin(env['KF_MCP_WEB_ORIGIN'], 'KF_MCP_WEB_ORIGIN', problems);
  const issuer = env['OIDC_ISSUER'] ?? '';
  try {
    const url = new URL(issuer);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
      problems.push('OIDC_ISSUER must be https unless it is loopback');
    }
  } catch {
    problems.push('OIDC_ISSUER must name the realm');
  }
  const clientId = env['KF_MCP_CLIENT_ID'] ?? 'knowledge-fabric-mcp';
  if (!CLIENT_ID.test(clientId)) problems.push('KF_MCP_CLIENT_ID is not a client id');
  const webClientId = env['KF_MCP_WEB_CLIENT_ID'] ?? 'knowledge-fabric-web';
  if (!CLIENT_ID.test(webClientId)) problems.push('KF_MCP_WEB_CLIENT_ID is not a client id');
  if (webClientId === clientId) problems.push('KF_MCP_WEB_CLIENT_ID must not be the agent client');
  const required = (name: string): string => {
    const value = env[name];
    if (value === undefined || value === '' || !value.startsWith('/')) {
      problems.push(`${name} must name an absolute path`);
      return '';
    }
    return value;
  };
  const clientSecretFile = required('KF_MCP_CLIENT_SECRET_FILE');
  const connectionKeyFile = required('KF_MCP_CONNECTION_KEY_FILE');
  const databaseUrlFile = required('DATABASE_URL_FILE');
  if (
    problems.length > 0 ||
    apiUrl === undefined ||
    publicOrigin === undefined ||
    webOrigin === undefined
  ) {
    throw new ConfigRefused(problems);
  }
  return {
    apiUrl,
    httpPort,
    managePort,
    publicOrigin,
    webOrigin,
    issuer,
    clientId,
    clientSecretFile,
    webClientId,
    connectionKeyFile,
    databaseUrlFile,
  };
}
