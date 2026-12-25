/**
 * The web application's side of connection management (KF-ADR-0047): kf-mcp's loopback
 * management listener, called with the signed-in person's own access token, which kf-mcp verifies
 * (a web token, for a person, with no `act`). The web application names nobody: who the
 * connections belong to is whoever that token is for.
 */

import type { AssistantConfig } from './config';
import type { AuthorityContext } from '../auth';

export interface ConnectionRow {
  readonly id: string;
  readonly name: string;
  readonly organizationId: string;
  readonly actingRoleId: string;
  readonly classification: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly expiresAt: string;
  readonly status: 'live' | 'revoked' | 'expired';
  readonly revokedAt: string | null;
}

export class AssistantServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AssistantServiceError';
  }

  /** A refusal a person can act on, as opposed to the service being down. */
  get isRefusal(): boolean {
    return this.status >= 400 && this.status < 500;
  }
}

const UNAVAILABLE =
  'The assistant service on this Knowledge Fabric is not answering. Try again in a minute, or ask the person who runs it.';

async function call<T>(
  config: AssistantConfig,
  accessToken: string,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  fetcher: typeof fetch = fetch,
): Promise<T> {
  let response: Response;
  try {
    response = await fetcher(new URL(path, config.manageUrl), {
      method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new AssistantServiceError(503, 'unavailable', UNAVAILABLE);
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = undefined;
  }
  if (!response.ok) {
    const value = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<
      string,
      unknown
    >;
    const message = typeof value['message'] === 'string' ? value['message'] : UNAVAILABLE;
    const code = typeof value['error'] === 'string' ? value['error'] : 'unavailable';
    throw new AssistantServiceError(response.status, code, message);
  }
  return parsed as T;
}

export async function listConnections(
  config: AssistantConfig,
  accessToken: string,
  fetcher?: typeof fetch,
): Promise<ConnectionRow[]> {
  const answer = await call<{ connections: ConnectionRow[] }>(
    config,
    accessToken,
    'GET',
    '/connections',
    undefined,
    fetcher,
  );
  return Array.isArray(answer.connections) ? answer.connections : [];
}

export interface CodeGrant {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
}

export async function createConnection(
  config: AssistantConfig,
  accessToken: string,
  request: CodeGrant & { readonly name: string; readonly context: AuthorityContext },
  fetcher?: typeof fetch,
): Promise<{ connection: ConnectionRow; token: string }> {
  return call(
    config,
    accessToken,
    'POST',
    '/connections',
    {
      name: request.name,
      organizationId: request.context.organizationId,
      actingRoleId: request.context.actingRoleId,
      classification: request.context.maxClassification,
      code: request.code,
      codeVerifier: request.codeVerifier,
      redirectUri: request.redirectUri,
    },
    fetcher,
  );
}

export async function renewConnections(
  config: AssistantConfig,
  accessToken: string,
  grant: CodeGrant,
  fetcher?: typeof fetch,
): Promise<{ expiresAt: string }> {
  return call(config, accessToken, 'POST', '/connections/renew', grant, fetcher);
}

export async function revokeConnection(
  config: AssistantConfig,
  accessToken: string,
  id: string,
  fetcher?: typeof fetch,
): Promise<void> {
  await call(
    config,
    accessToken,
    'POST',
    `/connections/${encodeURIComponent(id)}/revoke`,
    {},
    fetcher,
  );
}

/** The redirect the hosted MCP server's client is registered with: this origin's callback. */
export function assistantRedirectUri(webRedirectUri: string): string {
  return new URL('/assistants/callback', webRedirectUri).toString();
}

export const MAX_CONNECTION_NAME = 80;

/** A connection's name as kf-mcp will store it, or undefined when it is not one. */
export function connectionName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim().replace(/\s+/g, ' ');
  return name.length >= 1 && name.length <= MAX_CONNECTION_NAME ? name : undefined;
}
