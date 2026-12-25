/**
 * What a person pastes into their assistant, built from the server's address and their token
 * (KF-ADR-0047; docs/agents/mcp.md says the same in prose, and its test holds both to this).
 *
 *   Claude Code     one command: `claude mcp add` over HTTP with the token as a bearer header,
 *                   for every project of theirs (`--scope user`).
 *   Claude Desktop  a local bridge, because Desktop's own "custom connectors" are reached from
 *                   Anthropic's cloud and cannot see this private network: `mcp-remote`, pinned,
 *                   run by Node.js on their computer, HTTP only, never an OAuth sign-in (a refused
 *                   token is an error, not a browser window). The token is in `env`, not in
 *                   `args`: Desktop on Windows does not quote spaces in args, and a value in env
 *                   stays out of the process list.
 */

/** mcp-remote, pinned: what `npx` fetches is exactly what this was checked against. */
export const MCP_REMOTE = 'mcp-remote@0.18.4';
export const SERVER_NAME = 'knowledge-fabric';
const TOKEN = /^kfc_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/;

function checked(url: URL, token: string): string {
  if (!TOKEN.test(token)) throw new Error('not a connection token');
  return url.toString();
}

export function claudeCodeCommand(url: URL, token: string): string {
  return (
    `claude mcp add --transport http --scope user ${SERVER_NAME} ${checked(url, token)} ` +
    `--header "Authorization: Bearer ${token}"`
  );
}

export interface DesktopConfig {
  readonly mcpServers: Record<
    string,
    {
      readonly command: string;
      readonly args: readonly string[];
      readonly env: Record<string, string>;
    }
  >;
}

export function claudeDesktopConfig(url: URL, token: string): DesktopConfig {
  return {
    mcpServers: {
      [SERVER_NAME]: {
        command: 'npx',
        args: [
          '-y',
          MCP_REMOTE,
          checked(url, token),
          '--transport',
          'http-only',
          '--no-oauth',
          '--header',
          'Authorization:${KF_AUTH_HEADER}',
        ],
        env: { KF_AUTH_HEADER: `Bearer ${token}` },
      },
    },
  };
}

export function claudeDesktopConfigText(url: URL, token: string): string {
  return JSON.stringify(claudeDesktopConfig(url, token), null, 2);
}
