/**
 * What `kf items` remembers between calls, so a person types their setup once: the API, where the
 * token comes from, the organization, the current list per API, and the `--new` cursors.
 *
 *   $XDG_CONFIG_HOME/kf/work-items.json          (default ~/.config/kf/), mode 0600
 *   $XDG_CONFIG_HOME/kf/work-items-cursors.json  this reader's cursor per API origin and list
 *
 * Neither file holds a token: the configuration names a token FILE or a token COMMAND, as the
 * MCP server's does (docs/agents/mcp.md), and the token is read from it on every call. The
 * cursor is client-side on purpose: "what changed since I last looked" is the reader's, and a
 * read that recorded it on the server would not be side-effect free.
 */

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface StoredConfig {
  readonly api?: string;
  readonly tokenFile?: string;
  readonly tokenCommand?: string;
  readonly organization?: string;
  readonly actingRole?: string;
  /** The current list, keyed by API origin. */
  readonly lists?: Readonly<Record<string, string>>;
}

export function configDirectory(env: NodeJS.ProcessEnv): string {
  const base = env['XDG_CONFIG_HOME'];
  return join(
    base !== undefined && base !== '' ? base : join(env['HOME'] ?? homedir(), '.config'),
    'kf',
  );
}

export const configPath = (env: NodeJS.ProcessEnv): string =>
  join(configDirectory(env), 'work-items.json');
const cursorPath = (env: NodeJS.ProcessEnv): string =>
  join(configDirectory(env), 'work-items-cursors.json');

function readJson(path: string): Record<string, unknown> | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Owner-only, replaced whole: a reader never sees half a file. */
function writeJson(env: NodeJS.ProcessEnv, path: string, value: unknown): void {
  mkdirSync(configDirectory(env), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

export function readConfig(env: NodeJS.ProcessEnv): StoredConfig | undefined {
  const raw = readJson(configPath(env));
  if (raw === undefined) return undefined;
  const text = (name: string): string | undefined => {
    const value = raw[name];
    return typeof value === 'string' && value !== '' ? value : undefined;
  };
  const lists: Record<string, string> = {};
  if (typeof raw['lists'] === 'object' && raw['lists'] !== null) {
    for (const [origin, key] of Object.entries(raw['lists'])) {
      if (typeof key === 'string') lists[origin] = key;
    }
  }
  const out: { -readonly [K in keyof StoredConfig]: StoredConfig[K] } = { lists };
  for (const name of ['api', 'tokenFile', 'tokenCommand', 'organization', 'actingRole'] as const) {
    const value = text(name);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

export function writeConfig(env: NodeJS.ProcessEnv, config: StoredConfig): string {
  const path = configPath(env);
  writeJson(env, path, config);
  return path;
}

const cursorKey = (origin: string, key: string): string => `${origin} ${key}`;

export function readCursor(
  env: NodeJS.ProcessEnv,
  origin: string,
  key: string,
): string | undefined {
  const value = readJson(cursorPath(env))?.[cursorKey(origin, key)];
  return typeof value === 'string' ? value : undefined;
}

export function writeCursor(
  env: NodeJS.ProcessEnv,
  origin: string,
  key: string,
  cursor: string,
): void {
  const all = readJson(cursorPath(env)) ?? {};
  all[cursorKey(origin, key)] = cursor;
  writeJson(env, cursorPath(env), all);
}
