import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  openAssistantTransaction,
  openNewConnection,
  sealAssistantTransaction,
  sealNewConnection,
} from '../auth';
import { AssistantConfigRefused, loadAssistantConfig } from './config';
import {
  AssistantServiceError,
  assistantRedirectUri,
  connectionName,
  listConnections,
  revokeConnection,
} from './manage';
import { claudeCodeCommand, claudeDesktopConfig, MCP_REMOTE } from './setup';

const TOKEN = `kfc_${'a1'.repeat(16)}_${'Z'.repeat(43)}`;
const URL_ = new URL('https://kf-vps-1.taildf1017.ts.net/mcp');
const KEY = randomBytes(32);
const CONTEXT = {
  organizationId: '01a114e0-339e-7463-afe2-e09d9261e893',
  actingRoleId: '01a114e0-339e-7463-afe2-e09d9261e894',
  maxClassification: 'internal' as const,
};

describe('assistant configuration', () => {
  it('is off unless the public MCP address is set', () => {
    expect(loadAssistantConfig({})).toBeUndefined();
    expect(loadAssistantConfig({ KF_WEB_MCP_PUBLIC_URL: '' })).toBeUndefined();
    const on = loadAssistantConfig({ KF_WEB_MCP_PUBLIC_URL: URL_.toString() })!;
    expect(on.publicUrl.toString()).toBe(URL_.toString());
    expect(on.manageUrl.toString()).toBe('http://127.0.0.1:4311/');
    expect(on.clientId).toBe('knowledge-fabric-mcp');
  });

  it('refuses an address an assistant should not be given, and a management listener off loopback', () => {
    for (const env of [
      { KF_WEB_MCP_PUBLIC_URL: 'http://kf.example.test/mcp' },
      { KF_WEB_MCP_PUBLIC_URL: 'https://kf.example.test/other' },
      { KF_WEB_MCP_PUBLIC_URL: 'https://kf.example.test/mcp?x=1' },
      { KF_WEB_MCP_PUBLIC_URL: URL_.toString(), KF_WEB_MCP_MANAGE_URL: 'http://10.0.0.5:4311' },
      { KF_WEB_MCP_PUBLIC_URL: URL_.toString(), KF_WEB_MCP_MANAGE_URL: 'https://127.0.0.1:4311' },
      { KF_WEB_MCP_PUBLIC_URL: URL_.toString(), KF_WEB_MCP_CLIENT_ID: 'bad id' },
    ]) {
      expect(() => loadAssistantConfig(env), JSON.stringify(env)).toThrow(AssistantConfigRefused);
    }
  });

  it('redirects back to this origin’s own callback', () => {
    expect(assistantRedirectUri('https://kf.example.test/auth/callback')).toBe(
      'https://kf.example.test/assistants/callback',
    );
  });
});

describe('what a person pastes', () => {
  it('gives Claude Code one command: HTTP, every project, the token as a bearer header', () => {
    expect(claudeCodeCommand(URL_, TOKEN)).toBe(
      `claude mcp add --transport http --scope user knowledge-fabric ${URL_.toString()} ` +
        `--header "Authorization: Bearer ${TOKEN}"`,
    );
    expect(() => claudeCodeCommand(URL_, 'eyJhbGciOi.not.a.connection.token')).toThrow();
  });

  it('gives Claude Desktop a pinned local bridge that Windows does not mangle', () => {
    const server = claudeDesktopConfig(URL_, TOKEN).mcpServers['knowledge-fabric']!;
    expect(server.command).toBe('npx');
    expect(MCP_REMOTE).toMatch(/^mcp-remote@\d+\.\d+\.\d+$/);
    expect(server.args).toContain(MCP_REMOTE);
    expect(server.args).toContain(URL_.toString());
    // A refused token is an error, never a browser sign-in; and HTTP only, never SSE.
    expect(server.args).toContain('--no-oauth');
    expect(server.args.join(' ')).toContain('--transport http-only');
    // Desktop on Windows does not quote spaces in args: none has one, and the token is in env.
    for (const arg of server.args) expect(arg, arg).not.toMatch(/\s/);
    expect(server.args.join(' ')).not.toContain(TOKEN);
    expect(server.env).toEqual({ KF_AUTH_HEADER: `Bearer ${TOKEN}` });
    expect(server.args).toContain('Authorization:${KF_AUTH_HEADER}');
  });
});

describe('docs/agents/mcp.md', () => {
  // The Windows steps show the page's own text with placeholders; a change to either must be a
  // change to both (tests/deployment/mcp-configuration-doc.test.ts holds the rest of the page).
  const doc = readFileSync(
    join(import.meta.dirname, '..', '..', '..', '..', '..', 'docs', 'agents', 'mcp.md'),
    'utf8',
  );
  const blocks = (language: string) =>
    [...doc.matchAll(new RegExp('```' + language + '\\n([\\s\\S]*?)```', 'g'))].map((m) => m[1]!);
  const placeholders = (text: string) =>
    text
      .replaceAll(URL_.toString(), 'https://<fabric address>/mcp')
      .replaceAll(TOKEN, '<connection token>');

  it('gives the Claude Code command the page gives', () => {
    expect(blocks('powershell').map((block) => block.trim())).toContain(
      placeholders(claudeCodeCommand(URL_, TOKEN)),
    );
  });

  it('gives the Claude Desktop entry the page gives', () => {
    const entries = blocks('json')
      .map((text) => JSON.parse(text) as { mcpServers?: Record<string, { command?: string }> })
      .filter((value) => value.mcpServers?.['knowledge-fabric']?.command === 'npx');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual(
      JSON.parse(placeholders(JSON.stringify(claudeDesktopConfig(URL_, TOKEN)))),
    );
  });
});

describe('the cookies across the connect redirect', () => {
  it('round-trips the transaction, and refuses one tampered with', async () => {
    const transaction = {
      state: 's'.repeat(43),
      verifier: 'v'.repeat(43),
      intent: 'create' as const,
      subject: 'person-1',
      name: 'Claude on my laptop',
      context: CONTEXT,
      expiresAt: Math.floor(Date.now() / 1000) + 600,
    };
    const sealed = await sealAssistantTransaction(transaction, KEY);
    expect(sealed).not.toContain('Claude');
    expect(await openAssistantTransaction(sealed, KEY)).toEqual(transaction);
    expect(await openAssistantTransaction(sealed, randomBytes(32))).toBeUndefined();
    expect(await openAssistantTransaction(`${sealed.slice(0, -3)}AAA`, KEY)).toBeUndefined();
  });

  it('opens a new token only for the person it was made for', async () => {
    const now = Math.floor(Date.now() / 1000);
    const sealed = await sealNewConnection(
      { subject: 'person-1', connectionId: 'c-1', name: 'laptop', token: TOKEN },
      now,
      KEY,
    );
    expect(sealed).not.toContain(TOKEN);
    expect((await openNewConnection(sealed, KEY, 'person-1'))?.token).toBe(TOKEN);
    expect(await openNewConnection(sealed, KEY, 'person-2')).toBeUndefined();
    expect(await openNewConnection(sealed, KEY, '')).toBeUndefined();
  });
});

describe('the management client', () => {
  const config = loadAssistantConfig({ KF_WEB_MCP_PUBLIC_URL: URL_.toString() })!;

  it('asks the loopback listener with the person’s own token', async () => {
    const seen: { url: string; authorization: string | null }[] = [];
    const fetcher: typeof fetch = (input, init) => {
      seen.push({
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization'),
      });
      return Promise.resolve(Response.json({ connections: [] }));
    };
    expect(await listConnections(config, 'person-access-token', fetcher)).toEqual([]);
    expect(seen).toEqual([
      { url: 'http://127.0.0.1:4311/connections', authorization: 'Bearer person-access-token' },
    ]);
  });

  it('passes kf-mcp’s refusal through in its own words', async () => {
    const fetcher: typeof fetch = () =>
      Promise.resolve(
        Response.json(
          { error: 'not_found', message: 'No such connection of yours.' },
          { status: 404 },
        ),
      );
    const refusal = await revokeConnection(config, 't', 'x', fetcher).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(AssistantServiceError);
    expect((refusal as AssistantServiceError).message).toBe('No such connection of yours.');
    expect((refusal as AssistantServiceError).isRefusal).toBe(true);
    const down = await listConnections(config, 't', () =>
      Promise.reject(new Error('ECONNREFUSED')),
    ).catch((e: unknown) => e);
    expect((down as AssistantServiceError).status).toBe(503);
  });

  it('names a connection as kf-mcp stores it', () => {
    expect(connectionName('  Claude   on my\tlaptop ')).toBe('Claude on my laptop');
    expect(connectionName('')).toBeUndefined();
    expect(connectionName('x'.repeat(81))).toBeUndefined();
    expect(connectionName(7)).toBeUndefined();
  });
});
