/**
 * Whether this Knowledge Fabric offers "Connect an assistant", and where (KF-ADR-0047).
 *
 *   KF_WEB_MCP_PUBLIC_URL   where a person's assistant reaches the hosted MCP server:
 *                           https://<host>/mcp. Set, the feature is on; unset, the page says the
 *                           host does not offer it. provision-host.sh fills it on a tailnet host.
 *   KF_WEB_MCP_MANAGE_URL   kf-mcp's management listener, loopback http (default
 *                           http://127.0.0.1:4311): where a connection is made, listed, renewed
 *                           and revoked, on the person's own access token.
 *   KF_WEB_MCP_CLIENT_ID    the hosted MCP server's agent client (default knowledge-fabric-mcp):
 *                           the authorization request is for it, not for the web application.
 */

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const CLIENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/;

export interface AssistantConfig {
  readonly publicUrl: URL;
  readonly manageUrl: URL;
  readonly clientId: string;
}

export class AssistantConfigRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssistantConfigRefused';
  }
}

export function loadAssistantConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AssistantConfig | undefined {
  const publicValue = env['KF_WEB_MCP_PUBLIC_URL'];
  if (publicValue === undefined || publicValue.trim() === '') return undefined;
  let publicUrl: URL;
  let manageUrl: URL;
  try {
    publicUrl = new URL(publicValue);
    manageUrl = new URL(env['KF_WEB_MCP_MANAGE_URL'] ?? 'http://127.0.0.1:4311');
  } catch {
    throw new AssistantConfigRefused(
      'KF_WEB_MCP_PUBLIC_URL and KF_WEB_MCP_MANAGE_URL must be URLs',
    );
  }
  const loopbackPublic = publicUrl.protocol === 'http:' && LOOPBACK.has(publicUrl.hostname);
  if (
    (publicUrl.protocol !== 'https:' && !loopbackPublic) ||
    publicUrl.pathname !== '/mcp' ||
    publicUrl.search !== '' ||
    publicUrl.username !== '' ||
    publicUrl.password !== ''
  ) {
    throw new AssistantConfigRefused('KF_WEB_MCP_PUBLIC_URL must be https://<host>/mcp');
  }
  if (
    manageUrl.protocol !== 'http:' ||
    !LOOPBACK.has(manageUrl.hostname) ||
    manageUrl.pathname !== '/'
  ) {
    throw new AssistantConfigRefused(
      'KF_WEB_MCP_MANAGE_URL must be loopback http (kf-mcp’s management listener)',
    );
  }
  const clientId = env['KF_WEB_MCP_CLIENT_ID'] ?? 'knowledge-fabric-mcp';
  if (!CLIENT_ID.test(clientId))
    throw new AssistantConfigRefused('KF_WEB_MCP_CLIENT_ID is not a client id');
  return { publicUrl, manageUrl, clientId };
}
