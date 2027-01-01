/**
 * docs/agents/mcp.md tells a person how to point Claude Code, Claude Desktop, LAMU and Codex at
 * kf-mcp. Every snippet in it is configuration someone pastes, so each is held here to the code
 * that reads it: the environment `apps/mcp/src/config.ts` accepts, the entry point
 * `apps/mcp/package.json` declares, the tools `apps/mcp/src/server.ts` registers, what a host
 * release ships and runs. The hosted snippets (KF-ADR-0047) are held to the very text the app's
 * "Connect an assistant" page gives by `apps/web/src/lib/assistants/assistants.test.ts`.
 *
 * The LAMU snippet's shape (a YAML `servers:` map in mcp-servers.yaml, spawned over stdio) is
 * LAMU's aggregator configuration, which lives in another repository; this test checks the shape
 * the doc states, not LAMU's parser. It does not start any client.
 *
 * The LAMU commands the doc names are held to a list copied by hand from LAMU's table of replaced
 * commands at LAMU `main` `6335a584` (the forms LAMU replaced on 2026-12-22, each now refused with
 * its replacement's name). A command LAMU renames later is not seen here.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigRefused, loadConfig } from '../../apps/mcp/src/config.js';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const DOC = read('docs/agents/mcp.md');

const ORG = '01a114e0-339e-7463-afe2-e09d9261e893';
const ROLE = '01a114e0-339e-7463-afe2-e09d9261e894';
const ENTRY = '/apps/mcp/dist/main.js';

function blocks(language: string): string[] {
  return [...DOC.matchAll(new RegExp('```' + language + '\\n([\\s\\S]*?)```', 'g'))].map(
    (match) => match[1]!,
  );
}

function filled(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).map(([key, value]) => [
      key,
      value.replace('<organization uuid>', ORG).replace('<assignment uuid>', ROLE),
    ]),
  );
}

function problems(env: Record<string, string>): readonly string[] {
  try {
    loadConfig(filled(env));
  } catch (error: unknown) {
    if (error instanceof ConfigRefused) return error.problems;
    throw error;
  }
  return [];
}

interface Snippet {
  readonly client: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Record<string, string>;
}

/** The `knowledge-fabric` entries of every JSON block with an `mcpServers` map. */
function jsonServers(): Snippet[] {
  return blocks('json')
    .map((text) => JSON.parse(text) as { mcpServers?: Record<string, Snippet> })
    .map((value) => value.mcpServers?.['knowledge-fabric'])
    .filter((server): server is Snippet => server !== undefined);
}

/** The developer's stdio entry: `node` on a checkout's entry point. */
function claudeCode(): Snippet {
  const server = jsonServers().find((candidate) => candidate.command === 'node');
  if (server === undefined) throw new Error('no Claude Code stdio snippet');
  return { ...server, client: 'Claude Code' };
}

function lamu(): Snippet & { readonly text: string } {
  const text = blocks('yaml').find((block) => block.startsWith('servers:\n'));
  if (text === undefined) throw new Error('no LAMU mcp-servers.yaml snippet');
  const field = (name: string) => new RegExp(`^ {4}${name}: (.*)$`, 'm').exec(text)?.[1];
  const args = /^\[(.*)\]$/.exec(field('args') ?? '')?.[1]?.split(', ') ?? [];
  const env: Record<string, string> = {};
  const lines = text.split('\n');
  for (const line of lines.slice(lines.indexOf('    env:') + 1)) {
    const match = /^ {6}([A-Z_]+): (.*)$/.exec(line);
    if (match === null) break;
    env[match[1]!] = match[2]!;
  }
  return { client: 'LAMU', command: field('command') ?? '', args, env, text };
}

function codex(): Snippet & { readonly text: string } {
  const text = blocks('toml').find((block) => block.startsWith('[mcp_servers.knowledge-fabric]'));
  if (text === undefined) throw new Error('no Codex snippet');
  const command = /^command = "(.*)"$/m.exec(text)?.[1] ?? '';
  const args = [...(/^args = \[(.*)\]$/m.exec(text)?.[1] ?? '').matchAll(/"([^"]*)"/g)].map(
    (match) => match[1]!,
  );
  const env = Object.fromEntries(
    [...(/^env = \{(.*)\}$/m.exec(text)?.[1] ?? '').matchAll(/([A-Z_]+) = "([^"]*)"/g)].map(
      (match) => [match[1]!, match[2]!],
    ),
  );
  return { client: 'Codex', command, args, env, text };
}

describe('the MCP configuration doc agrees with the code', () => {
  const snippets = [claudeCode(), lamu(), codex()];

  it('gives every client an environment kf-mcp accepts', () => {
    for (const snippet of snippets) {
      expect(Object.keys(snippet.env).length, snippet.client).toBeGreaterThan(0);
      expect(problems(snippet.env), snippet.client).toEqual([]);
    }
  });

  it('launches the entry point the package declares, from a checkout, with node', () => {
    const pkg = JSON.parse(read('apps/mcp/package.json')) as {
      name: string;
      bin: Record<string, string>;
    };
    expect(pkg.bin['kf-mcp']).toBe(`.${ENTRY.slice('/apps/mcp'.length)}`);
    expect(DOC).toContain(`pnpm --filter ${pkg.name}... build`);
    for (const snippet of snippets) {
      expect(snippet.command, snippet.client).toBe('node');
      expect(snippet.args, snippet.client).toHaveLength(1);
      expect(snippet.args[0]!.endsWith(ENTRY), snippet.client).toBe(true);
      expect(snippet.args[0]!.startsWith('/opt/'), snippet.client).toBe(false);
    }
  });

  it('says a host release ships the hosted server, and the release and its unit do', () => {
    expect(read('scripts/deploy/build-release.sh')).toMatch(
      /^pnpm --filter @kf\/mcp deploy --prod "\$release_root\/apps\/mcp"$/m,
    );
    expect(read('deploy/systemd/kf-mcp.service')).toMatch(
      /^ExecStart=.* \/usr\/bin\/node \/opt\/kf\/apps\/mcp\/dist\/main\.js --hosted$/m,
    );
    const flat = DOC.replace(/\s+/g, ' ');
    expect(flat).toContain('A release ships the hosted server (`/opt/kf/apps/mcp`');
    expect(flat).toContain('A host release ships only the hosted server above.');
    expect(DOC).toContain('sudo systemctl enable --now kf-mcp');
    expect(DOC).toContain('kf declare-agent --client knowledge-fabric-mcp');
    expect(DOC).toContain('/opt/kf/scripts/deploy/register-mcp-client.mjs');
  });

  it('says claude.ai cannot reach a private network, quoting Anthropic, and where Desktop reads its file', () => {
    const flat = DOC.replace(/\s+/g, ' ');
    expect(flat).toContain(
      "Claude connects to your remote MCP server from Anthropic's cloud infrastructure, rather than from your local device",
    );
    expect(flat).toContain('https://support.claude.com/en/articles/11175166');
    expect(DOC).toContain('%APPDATA%\\Claude\\claude_desktop_config.json');
    expect(DOC).toContain('Node.js LTS');
  });

  it('configures LAMU as a stdio server in mcp-servers.yaml, unsandboxed so it reaches the API', () => {
    const snippet = lamu();
    expect(DOC).toContain('`~/.config/lamu/mcp-servers.yaml`');
    expect(snippet.text).not.toMatch(/^ {4}sandbox: true$/m);
    expect(snippet.text).not.toMatch(/^ {4}type: (?!stdio)/m);
    // LAMU reads no TOML MCP table; the doc once gave one.
    expect(blocks('toml').filter((block) => block.includes('[mcp.servers.'))).toEqual([]);
  });

  it("names LAMU's current commands for its MCP server, and none of the forms they replaced", () => {
    // The LAMU instructions, up to the Codex entry; the correction paragraph below it names the
    // old forms on purpose.
    const start = DOC.indexOf('**LAMU**');
    const prose = DOC.slice(start, DOC.indexOf('**Codex**', start)).replace(/\s+/g, ' ');
    expect(start).toBeGreaterThan(-1);
    for (const now of [
      '`lamu mcp stdio`',
      '`lamu mcp list --probe`',
      '`lamu mcp add --from-claude`',
    ]) {
      expect(prose, now).toContain(now);
    }
    // LAMU's replaced forms, and the override it reports as set but not read.
    for (const gone of [
      'lamu start',
      'lamu mcp probe',
      'lamu mcp import-claude',
      'LAMU_MCP_SERVERS',
    ]) {
      expect(prose, gone).not.toContain(gone);
    }
  });

  it('names only variables kf-mcp reads, and refuses the inline-token ones it says it refuses', () => {
    const config = read('apps/mcp/src/config.ts');
    // KF_AUTH_HEADER is the Claude Desktop entry's own, read by its bridge from the setup the app
    // gives; KF_WEB_* are the web application's (apps/web/src/lib/assistants/config.ts).
    const elsewhere: Record<string, string> = {
      KF_AUTH_HEADER: read('apps/web/src/lib/assistants/setup.ts'),
    };
    const web = read('apps/web/src/lib/assistants/config.ts');
    const named = new Set(DOC.match(/\bKF_[A-Z_]+\b/g));
    for (const name of named) {
      const other = elsewhere[name];
      if (other !== undefined) expect(other, name).toContain(`\${${name}}`);
      else expect(name.startsWith('KF_WEB_') ? web : config, name).toContain(`'${name}'`);
    }
    expect(problems({ ...claudeCode().env, KF_MCP_TOKEN: 'a.b.c' }).join()).toMatch(/inline/);
    expect(problems({ ...claudeCode().env, KF_TOKEN: 'a.b.c' }).join()).toMatch(/inline/);
  });

  it('lists exactly the tools the server registers', () => {
    const registered = [
      ...read('apps/mcp/src/server.ts').matchAll(/registerTool\(\s*'([a-z_]+)'/g),
    ].map((match) => match[1]!);
    const table = DOC.slice(DOC.indexOf('## Tools'), DOC.indexOf('### What an agent can write'));
    const listed = [...table.matchAll(/^\| `([a-z_]+)` +\|/gm)].map((match) => match[1]!);
    expect(registered.length).toBeGreaterThan(0);
    expect(new Set(listed)).toEqual(new Set(registered));
  });
});
