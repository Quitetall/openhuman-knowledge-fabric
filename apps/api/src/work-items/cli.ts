/**
 * `kf items`, `kf item`, `kf lists` — a team's findings in fewer steps than a chat channel
 * (KF-ADR-0044). Over the API, as the person, for the reason `kf note` gives: the API is the one
 * place a person is identified and an act dispatched as them.
 *
 * Nothing is typed twice. The API, the token source, the organization and the current list come
 * from flags, then the environment (KF_API, KF_TOKEN_FILE or KF_TOKEN_COMMAND, KF_ORGANIZATION,
 * KF_ACTING_ROLE, KF_LIST, KF_CLASSIFICATION), then ~/.config/kf/work-items.json, which
 * `kf items setup` writes once. A person with one organization never names it: it is asked of the
 * API and remembered. No acting role is sent unless one is configured: the work-item routes use the
 * person's only assignment. Output is one short line per item, and never a UUID.
 *
 * The token is read from its file (owner-only) or printed by its command on every call, as the
 * MCP server reads it (docs/agents/mcp.md): access tokens live minutes, so a long-lived setup
 * names where a fresh one comes from, never a token's value.
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { readSecretFile } from '@kf/operations';
import {
  HELP_TEXT,
  formatItemDetail,
  formatItemFull,
  formatItemLine,
  formatListLine,
  formatPostResults,
  utcStamp,
  type PostResponse,
  type WorkItemDetail,
  type WorkItemsFullResponse,
  type WorkItemsResponse,
  type WorkListsResponse,
} from '@kf/work-post';
import {
  configPath,
  readConfig,
  readCursor,
  writeConfig,
  writeCursor,
  type StoredConfig,
} from './config.js';

const run = promisify(execFile);

export class WorkCliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
    this.name = 'WorkCliError';
  }
}

const usageError = (message: string): WorkCliError => new WorkCliError(message, 2);

const KEY = /^[A-Za-z][A-Za-z0-9]{1,9}$/;
/** A key as the first word of `kf items post`: capitals only, so a one-word line is not a key. */
const UPPER_KEY = /^[A-Z][A-Z0-9]{1,9}$/;
const ITEM_REF = /^([A-Za-z][A-Za-z0-9]{1,9})-([1-9][0-9]{0,8})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const REQUEST_TIMEOUT_MS = 30_000;

export function workItemsUsage(): string {
  return [
    'kf items — a team’s findings, one line each (work items, KF-ADR-0044)',
    '',
    '  kf items --full [KEY] [--open|--mine|…]         every item: at, ev, close, latest; one call',
    '  kf items [KEY] [--open|--closed|--mine|--new]   the list, one line per item',
    '  kf items post [KEY] "line"... | -m "line"... | -  file, assign, note, close: a line each',
    '  kf item KEY-N                                    one item and its history',
    '  kf items report [KEY]                            the status, written for you (markdown)',
    '  kf items use KEY                                 make KEY your current list',
    '  kf lists                                         the lists you can read',
    '  kf lists new KEY "title" [--restricted]          a new list the whole organization reads',
    '  kf items setup --api URL --token-file F          once; see Setup below',
    '',
    '  --full reads everything in one call; there is no need to read items one by one.',
    '  --restricted: classification internal — readable by people whose role covers internal',
    '  records, plus anyone you share the list with. Not an invite-only list.',
    '  --new shows what changed since your last `kf items` on that list. --json prints the API’s',
    '  answer. `kf items post` ends with the list’s counts after the post, and exits 1 when any',
    '  line failed. KEY defaults to KF_LIST, then your current list, then your only list.',
    '',
    'Post grammar (one operation per line):',
    ...HELP_TEXT.split('\n').map((line) => `  ${line}`),
    '',
    'Setup, once:',
    '  1. A token source. Either a file holding your access token, owner-only (chmod 600) —',
    '       scripts/deploy/login-token.sh <username> ~/.config/kf/token',
    '     writes one — or a command that prints a fresh token (--token-command), which is what',
    '     keeps a setup working past the token’s lifetime (minutes; the realm’s access-token',
    '     lifespan). There is no `kf login`: the realm registers no redirect a terminal can receive.',
    '  2. kf items setup --api https://kf.example --token-file ~/.config/kf/token',
    '     (or --token-command "<command>"). With one organization, it is found and remembered;',
    '     with several, add --organization <uuid>. --acting-role <uuid> only if you hold several',
    '     assignments and want one other than the API would derive.',
    '  Flags, then KF_API, KF_TOKEN_FILE or KF_TOKEN_COMMAND, KF_ORGANIZATION, KF_ACTING_ROLE,',
    '  KF_LIST and KF_CLASSIFICATION, override ~/.config/kf/work-items.json (written 0600, no token).',
  ].join('\n');
}

export interface Connection {
  readonly api?: string;
  readonly tokenFile?: string;
  readonly tokenCommand?: string;
  readonly organization?: string;
  readonly actingRole?: string;
}

export type WorkCommand =
  | {
      readonly kind: 'items';
      readonly key?: string;
      readonly state?: 'open' | 'closed';
      readonly mine: boolean;
      readonly fresh: boolean;
      readonly full: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: 'post';
      readonly key?: string;
      readonly lines: readonly string[];
      readonly stdin: boolean;
      readonly json: boolean;
    }
  | { readonly kind: 'report'; readonly key?: string; readonly json: boolean }
  | { readonly kind: 'use'; readonly key: string }
  | { readonly kind: 'setup' }
  | { readonly kind: 'item'; readonly ref: string; readonly json: boolean }
  | { readonly kind: 'lists'; readonly json: boolean }
  | {
      readonly kind: 'lists-new';
      readonly key: string;
      readonly title: string;
      readonly restricted: boolean;
    }
  | { readonly kind: 'help' };

export interface ParsedWorkArgs {
  readonly command: WorkCommand;
  readonly connection: Connection;
}

const VALUE_FLAGS = new Set([
  'api',
  'token-file',
  'token-command',
  'organization',
  'acting-role',
  'message',
]);
const SWITCHES = new Set(['open', 'closed', 'mine', 'new', 'full', 'json', 'restricted', 'help']);

interface Tokens {
  readonly positionals: string[];
  readonly values: Map<string, string>;
  readonly messages: string[];
  readonly switches: Set<string>;
  readonly stdin: boolean;
}

function tokenize(argv: readonly string[]): Tokens {
  const out: Tokens = {
    positionals: [],
    values: new Map(),
    messages: [],
    switches: new Set(),
    stdin: false,
  };
  let stdin = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--') {
      out.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token === '-') {
      stdin = true;
      continue;
    }
    if (token === '-h') {
      out.switches.add('help');
      continue;
    }
    if (token === '-m') {
      const value = argv[++i];
      if (value === undefined) throw usageError('-m needs a line after it');
      out.messages.push(value);
      continue;
    }
    if (!token.startsWith('--')) {
      out.positionals.push(token);
      continue;
    }
    const match = /^--([a-z-]+)(?:=(.*))?$/su.exec(token);
    if (match === null) throw usageError(`unexpected argument ${token}`);
    const name = match[1]!;
    if (SWITCHES.has(name)) {
      if (match[2] !== undefined) throw usageError(`--${name} takes no value`);
      out.switches.add(name);
      continue;
    }
    if (!VALUE_FLAGS.has(name)) throw usageError(`unknown option --${name}`);
    const value = match[2] ?? argv[++i];
    if (value === undefined || (name !== 'message' && (value === '' || value.startsWith('--')))) {
      throw usageError(`--${name} needs a value`);
    }
    if (name === 'message') {
      out.messages.push(value);
      continue;
    }
    if (out.values.has(name)) throw usageError(`--${name} is given twice`);
    out.values.set(name, value);
  }
  return { ...out, stdin };
}

/** Switches a command does not take are refused by name, not ignored. */
function only(tokens: Tokens, command: string, allowed: readonly string[]): void {
  for (const name of tokens.switches) {
    if (name !== 'help' && !allowed.includes(name)) {
      throw usageError(`--${name} is not an option of ${command}`);
    }
  }
  if (tokens.messages.length > 0 && command !== 'kf items post') {
    throw usageError(`-m is an option of kf items post, not ${command}`);
  }
  if (tokens.stdin && command !== 'kf items post') {
    throw usageError(`- (read stdin) is an option of kf items post, not ${command}`);
  }
}

function listKey(raw: string): string {
  if (!KEY.test(raw)) {
    throw usageError(
      `"${raw}" is not a list key: 2 to 10 letters or digits, starting with a letter`,
    );
  }
  return raw.toUpperCase();
}

/** Parse `kf items …`, `kf item …` or `kf lists …`. Pure. */
export function parseWorkArgs(
  top: 'items' | 'item' | 'lists',
  argv: readonly string[],
): ParsedWorkArgs {
  const tokens = tokenize(argv);
  const value = (name: string): string | undefined => tokens.values.get(name);
  const connection: Connection = {
    ...(value('api') === undefined ? {} : { api: value('api')! }),
    ...(value('token-file') === undefined ? {} : { tokenFile: value('token-file')! }),
    ...(value('token-command') === undefined ? {} : { tokenCommand: value('token-command')! }),
    ...(value('organization') === undefined ? {} : { organization: value('organization')! }),
    ...(value('acting-role') === undefined ? {} : { actingRole: value('acting-role')! }),
  };
  if (connection.tokenFile !== undefined && connection.tokenCommand !== undefined) {
    throw usageError('give --token-file or --token-command, not both');
  }
  for (const [name, id] of [
    ['--organization', connection.organization],
    ['--acting-role', connection.actingRole],
  ] as const) {
    if (id !== undefined && !UUID.test(id)) throw usageError(`${name} is a uuid`);
  }
  if (tokens.switches.has('help')) return { command: { kind: 'help' }, connection };
  const json = tokens.switches.has('json');
  const [first, ...rest] = tokens.positionals;

  if (top === 'item') {
    only(tokens, 'kf item', ['json']);
    if (first === undefined || rest.length > 0) {
      throw usageError('kf item KEY-N: name one item, such as SOMA-3 (or its number, 3)');
    }
    if (!ITEM_REF.test(first) && !/^[1-9][0-9]{0,8}$/.test(first)) {
      throw usageError(`"${first}" is not an item: write KEY-N, such as SOMA-3`);
    }
    return { command: { kind: 'item', ref: first.toUpperCase(), json }, connection };
  }

  if (top === 'lists') {
    if (first === undefined) {
      only(tokens, 'kf lists', ['json']);
      return { command: { kind: 'lists', json }, connection };
    }
    if (first !== 'new')
      throw usageError(`kf lists takes no "${first}"; did you mean kf lists new?`);
    only(tokens, 'kf lists new', ['restricted']);
    if (rest.length !== 2 || rest[1]!.trim() === '') {
      throw usageError('kf lists new KEY "title" [--restricted]');
    }
    return {
      command: {
        kind: 'lists-new',
        key: listKey(rest[0]!),
        title: rest[1]!.trim(),
        restricted: tokens.switches.has('restricted'),
      },
      connection,
    };
  }

  switch (first) {
    case 'post': {
      only(tokens, 'kf items post', ['json']);
      let lines = [...rest];
      let key: string | undefined;
      const hasOther = lines.length > 1 || tokens.messages.length > 0 || tokens.stdin;
      if (lines[0] !== undefined && UPPER_KEY.test(lines[0]) && (hasOther || lines.length === 1)) {
        key = lines[0];
        lines = lines.slice(1);
      }
      lines.push(...tokens.messages);
      if (tokens.stdin && lines.length > 0) {
        throw usageError('post either lines or - (stdin), not both');
      }
      if (!tokens.stdin && lines.every((line) => line.trim() === '')) {
        throw usageError(
          `nothing to post${key === undefined ? '' : ` to ${key}`}: give a "line", -m "line" or - for stdin`,
        );
      }
      return {
        command: {
          kind: 'post',
          ...(key === undefined ? {} : { key }),
          lines,
          stdin: tokens.stdin,
          json,
        },
        connection,
      };
    }
    case 'report':
      only(tokens, 'kf items report', ['json']);
      if (rest.length > 1) throw usageError('kf items report [KEY]');
      return {
        command: {
          kind: 'report',
          ...(rest[0] === undefined ? {} : { key: listKey(rest[0]) }),
          json,
        },
        connection,
      };
    case 'use':
      only(tokens, 'kf items use', []);
      if (rest.length !== 1) throw usageError('kf items use KEY');
      return { command: { kind: 'use', key: listKey(rest[0]!) }, connection };
    case 'setup':
      only(tokens, 'kf items setup', []);
      if (rest.length > 0) throw usageError('kf items setup takes options only');
      return { command: { kind: 'setup' }, connection };
    default: {
      only(tokens, 'kf items', ['open', 'closed', 'mine', 'new', 'full', 'json']);
      if (rest.length > 0) throw usageError(`unexpected "${rest[0]!}"; kf items [KEY] [--open|…]`);
      if (tokens.switches.has('open') && tokens.switches.has('closed')) {
        throw usageError('--open or --closed, not both');
      }
      const state = tokens.switches.has('open')
        ? 'open'
        : tokens.switches.has('closed')
          ? 'closed'
          : undefined;
      return {
        command: {
          kind: 'items',
          ...(first === undefined ? {} : { key: listKey(first) }),
          ...(state === undefined ? {} : { state }),
          mine: tokens.switches.has('mine'),
          fresh: tokens.switches.has('new'),
          full: tokens.switches.has('full'),
          json,
        },
        connection,
      };
    }
  }
}

// ── Settings and the API ─────────────────────────────────────────────────────────────────────

type TokenSource = { readonly file: string } | { readonly command: string };

export interface Settings {
  readonly api: URL;
  readonly token: TokenSource;
  readonly organization?: string;
  readonly actingRole?: string;
  readonly classification?: string;
}

const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === '' ? undefined : value.trim();

function apiUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw usageError(`the API address "${raw}" is not a URL`);
  }
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) {
    throw usageError('the API over http must be loopback; use https for anything else');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw usageError('the API is http (loopback) or https');
  }
  if (url.username !== '' || url.password !== '')
    throw usageError('the API URL carries no credentials');
  return url;
}

/** Flags, then the environment, then the stored configuration. */
export function resolveSettings(
  connection: Connection,
  env: NodeJS.ProcessEnv,
  stored: StoredConfig | undefined,
): Settings {
  if (env['KF_TOKEN'] !== undefined) {
    throw usageError(
      'KF_TOKEN is refused: an inline token sits in shell history. Name a file (KF_TOKEN_FILE) ' +
        'or a command (KF_TOKEN_COMMAND).',
    );
  }
  const raw =
    connection.api ?? nonEmpty(env['KF_API']) ?? nonEmpty(env['KF_API_ORIGIN']) ?? stored?.api;
  if (raw === undefined) {
    throw usageError('no API: run kf items setup --api URL --token-file F (kf items --help)');
  }
  const fromFlags =
    connection.tokenFile !== undefined
      ? { file: connection.tokenFile }
      : connection.tokenCommand !== undefined
        ? { command: connection.tokenCommand }
        : undefined;
  const fromEnv =
    nonEmpty(env['KF_TOKEN_FILE']) !== undefined
      ? { file: nonEmpty(env['KF_TOKEN_FILE'])! }
      : nonEmpty(env['KF_TOKEN_COMMAND']) !== undefined
        ? { command: nonEmpty(env['KF_TOKEN_COMMAND'])! }
        : undefined;
  const fromStore =
    stored?.tokenFile !== undefined
      ? { file: stored.tokenFile }
      : stored?.tokenCommand !== undefined
        ? { command: stored.tokenCommand }
        : undefined;
  const token = fromFlags ?? fromEnv ?? fromStore;
  if (token === undefined) {
    throw usageError('no token source: run kf items setup --token-file F (kf items --help)');
  }
  const organization =
    connection.organization ?? nonEmpty(env['KF_ORGANIZATION']) ?? stored?.organization;
  const actingRole = connection.actingRole ?? nonEmpty(env['KF_ACTING_ROLE']) ?? stored?.actingRole;
  const classification = nonEmpty(env['KF_CLASSIFICATION']);
  return {
    api: apiUrl(raw),
    token,
    ...(organization === undefined ? {} : { organization }),
    ...(actingRole === undefined ? {} : { actingRole }),
    ...(classification === undefined ? {} : { classification }),
  };
}

export interface WorkCliIo {
  readonly env: NodeJS.ProcessEnv;
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
  readonly readStdin: () => Promise<string>;
  readonly fetch: typeof fetch;
  /** Prints a token: `/bin/sh -c` with a timeout. A test seam. */
  readonly runTokenCommand?: (command: string) => Promise<string>;
}

interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
}

async function defaultTokenCommand(command: string): Promise<string> {
  const { stdout } = await run('/bin/sh', ['-c', command], {
    timeout: 20_000,
    maxBuffer: 64 * 1024,
    windowsHide: true,
  });
  return stdout;
}

class WorkApi {
  private organizationId: string | undefined;

  constructor(
    readonly settings: Settings,
    private readonly io: WorkCliIo,
    private readonly stored: StoredConfig | undefined,
  ) {
    this.organizationId = settings.organization;
  }

  get origin(): string {
    return this.settings.api.origin;
  }

  private async token(): Promise<string> {
    const source = this.settings.token;
    let token: string;
    if ('file' in source) {
      try {
        token = readSecretFile(source.file, 'the token file', undefined, this.io.env).trim();
      } catch (error: unknown) {
        throw new WorkCliError(error instanceof Error ? error.message : String(error));
      }
    } else {
      try {
        token = (await (this.io.runTokenCommand ?? defaultTokenCommand)(source.command)).trim();
      } catch {
        throw new WorkCliError('the token command failed; run it by hand to see why');
      }
    }
    if (token === '') throw new WorkCliError('the token source gave an empty token');
    return token;
  }

  async call(
    method: 'GET' | 'POST',
    path: string,
    options: {
      readonly query?: Readonly<Record<string, string>>;
      readonly body?: unknown;
      readonly organization?: boolean;
      readonly actingRole?: string;
    } = {},
  ): Promise<Answer> {
    const url = new URL(path, this.settings.api);
    for (const [name, value] of Object.entries(options.query ?? {})) {
      url.searchParams.set(name, value);
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${await this.token()}`,
      accept: 'application/json, text/markdown',
    };
    if (options.organization !== false) headers['x-kf-organization'] = await this.organization();
    const role = options.actingRole ?? this.settings.actingRole;
    if (role !== undefined) headers['x-kf-acting-role'] = role;
    if (this.settings.classification !== undefined) {
      headers['x-kf-classification'] = this.settings.classification;
    }
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await this.io.fetch(url, {
        method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new WorkCliError(`the API at ${url.origin} did not answer`);
    }
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text === '' ? null : JSON.parse(text);
    } catch {
      // Markdown, or an answer that is not JSON: kept as text.
    }
    return { status: response.status, body, text };
  }

  /** The organization: configured, or the person's only one, asked of the API and remembered. */
  async organization(): Promise<string> {
    if (this.organizationId !== undefined) return this.organizationId;
    const answer = await this.call('GET', '/session/contexts', { organization: false });
    if (answer.status !== 200) throw refusal(answer, 'your organizations');
    const organizations = (
      (
        answer.body as {
          organizations?: { organizationId: string; legalName: string; refused: unknown }[];
        }
      ).organizations ?? []
    ).filter((o) => o.refused === null);
    if (organizations.length !== 1) {
      throw new WorkCliError(
        organizations.length === 0
          ? 'you hold no live assignment in any organization this API serves'
          : `you belong to ${String(organizations.length)} organizations; choose one with ` +
              'kf items setup --organization <uuid>:\n' +
              organizations.map((o) => `  ${o.organizationId}  ${o.legalName}`).join('\n'),
      );
    }
    this.organizationId = organizations[0]!.organizationId;
    if (this.stored !== undefined && this.stored.organization === undefined) {
      writeConfig(this.io.env, { ...this.stored, organization: this.organizationId });
    }
    return this.organizationId;
  }
}

function refusal(answer: Answer, what: string): WorkCliError {
  const body =
    typeof answer.body === 'object' && answer.body !== null
      ? (answer.body as Record<string, unknown>)
      : {};
  const code = typeof body['error'] === 'string' ? body['error'] : '';
  const message = typeof body['message'] === 'string' ? body['message'] : '';
  if (answer.status === 404) return new WorkCliError(`No ${what} is visible to you.`);
  if (answer.status === 401) {
    return new WorkCliError(
      `Not signed in (${code || 'unauthorized'}${message ? `: ${message}` : ''}). ` +
        'Refresh your token, or see kf items --help, "Setup".',
    );
  }
  if (code === 'acting_assignment_ambiguous' && Array.isArray(body['assignments'])) {
    const listed = (body['assignments'] as Record<string, unknown>[])
      .map((a) => `  ${String(a['assignmentId'])}  ${String(a['roleId'])}`)
      .join('\n');
    return new WorkCliError(
      `You hold several assignments here; choose one with kf items setup --acting-role <uuid>:\n${listed}`,
    );
  }
  return new WorkCliError(
    `${String(answer.status)} ${code || 'error'}${message === '' ? '' : `: ${message}`}`,
  );
}

// ── Commands ─────────────────────────────────────────────────────────────────────────────────

async function lists(api: WorkApi): Promise<WorkListsResponse['lists']> {
  const answer = await api.call('GET', '/work-lists');
  if (answer.status !== 200) throw refusal(answer, 'list');
  return (answer.body as WorkListsResponse).lists;
}

/** The list a command is about: named, KF_LIST, the current one, or the person's only one. */
async function currentKey(
  api: WorkApi,
  io: WorkCliIo,
  stored: StoredConfig | undefined,
  named: string | undefined,
): Promise<string> {
  const chosen = named ?? nonEmpty(io.env['KF_LIST'])?.toUpperCase() ?? stored?.lists?.[api.origin];
  if (chosen !== undefined) return chosen;
  const readable = await lists(api);
  if (readable.length === 1) return readable[0]!.key;
  if (readable.length === 0) {
    throw new WorkCliError('You can read no list yet. Create one: kf lists new KEY "title"');
  }
  throw new WorkCliError(
    ['Which list? Name one, or make it current with kf items use KEY:']
      .concat(readable.map((list) => `  ${formatListLine(list)}`))
      .join('\n'),
  );
}

function saveStored(io: WorkCliIo, stored: StoredConfig | undefined, change: StoredConfig): string {
  return writeConfig(io.env, { ...(stored ?? {}), ...change });
}

export async function runWorkCommand(
  top: 'items' | 'item' | 'lists',
  argv: readonly string[],
  io: WorkCliIo,
): Promise<number> {
  const say = (text: string) => io.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  try {
    const { command, connection } = parseWorkArgs(top, argv);
    if (command.kind === 'help') {
      say(workItemsUsage());
      return 0;
    }
    const stored = readConfig(io.env);
    if (command.kind === 'setup') return await setup(connection, io, stored, say);
    const api = new WorkApi(resolveSettings(connection, io.env, stored), io, stored);

    switch (command.kind) {
      case 'items': {
        const key = await currentKey(api, io, stored, command.key);
        const since = command.fresh ? readCursor(io.env, api.origin, key) : undefined;
        const answer = await api.call('GET', `/work-lists/${key}/items`, {
          query: {
            ...(command.state === undefined ? {} : { state: command.state }),
            ...(command.mine ? { assignee: 'me' } : {}),
            ...(since === undefined ? {} : { changedSince: since }),
            ...(command.full ? { full: '1' } : {}),
          },
        });
        if (answer.status !== 200) throw refusal(answer, `list ${key}`);
        const body = answer.body as WorkItemsResponse;
        writeCursor(io.env, api.origin, key, body.cursor);
        if (command.json) {
          say(JSON.stringify(body));
          return 0;
        }
        if (body.items.length === 0) {
          say(
            since !== undefined
              ? `${key}: nothing new since ${utcStamp(since)} UTC.`
              : `${key}: no ${command.state === undefined ? '' : `${command.state} `}items${command.mine ? ' assigned to you' : ''}.`,
          );
          return 0;
        }
        say(
          command.full
            ? (body as WorkItemsFullResponse).items.map(formatItemFull).join('\n')
            : body.items.map(formatItemLine).join('\n'),
        );
        return 0;
      }
      case 'post': {
        const key = await currentKey(api, io, stored, command.key);
        const text = command.stdin ? await io.readStdin() : command.lines.join('\n');
        if (text.trim() === '') throw usageError('nothing to post: the input is empty');
        const answer = await api.call('POST', `/work-lists/${key}/post`, { body: { text } });
        if (answer.status !== 200) throw refusal(answer, `list ${key}`);
        const body = answer.body as PostResponse;
        say(command.json ? JSON.stringify(body) : formatPostResults(text, body));
        return body.failed > 0 ? 1 : 0;
      }
      case 'item': {
        const ref = /^\d+$/.test(command.ref)
          ? `${await currentKey(api, io, stored, undefined)}-${command.ref}`
          : command.ref;
        const answer = await api.call('GET', `/work-items/${ref}`);
        if (answer.status !== 200) throw refusal(answer, `item ${ref}`);
        say(
          command.json
            ? JSON.stringify(answer.body)
            : formatItemDetail(answer.body as WorkItemDetail),
        );
        return 0;
      }
      case 'report': {
        const key = await currentKey(api, io, stored, command.key);
        const answer = await api.call('GET', `/work-lists/${key}/report`, {
          ...(command.json ? { query: { format: 'json' } } : {}),
        });
        if (answer.status !== 200) throw refusal(answer, `list ${key}`);
        say(command.json ? JSON.stringify(answer.body) : answer.text);
        return 0;
      }
      case 'use': {
        const found = (await lists(api)).find((list) => list.key === command.key);
        if (found === undefined)
          throw new WorkCliError(`No list ${command.key} is visible to you.`);
        saveStored(io, readConfig(io.env), {
          lists: { ...(readConfig(io.env)?.lists ?? {}), [api.origin]: found.key },
        });
        say(`Current list: ${formatListLine(found)}`);
        return 0;
      }
      case 'lists': {
        const readable = await lists(api);
        const current = nonEmpty(io.env['KF_LIST'])?.toUpperCase() ?? stored?.lists?.[api.origin];
        if (command.json) say(JSON.stringify({ lists: readable }));
        else if (readable.length === 0) say('No lists yet. Create one: kf lists new KEY "title"');
        else say(readable.map((list) => formatListLine(list, list.key === current)).join('\n'));
        return 0;
      }
      case 'lists-new':
        return await createList(api, io, stored, command, say);
    }
  } catch (error: unknown) {
    if (error instanceof WorkCliError) {
      io.stderr.write(`${error.message}\n`);
      return error.exitCode;
    }
    io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

async function setup(
  connection: Connection,
  io: WorkCliIo,
  stored: StoredConfig | undefined,
  say: (text: string) => unknown,
): Promise<number> {
  const change: { -readonly [K in keyof StoredConfig]: StoredConfig[K] } = {};
  if (connection.api !== undefined) change.api = apiUrl(connection.api).origin;
  if (connection.tokenFile !== undefined) change.tokenFile = connection.tokenFile;
  if (connection.tokenCommand !== undefined) change.tokenCommand = connection.tokenCommand;
  if (connection.organization !== undefined) change.organization = connection.organization;
  if (connection.actingRole !== undefined) change.actingRole = connection.actingRole;
  if (Object.keys(change).length === 0) {
    throw usageError(
      'kf items setup --api URL (--token-file F | --token-command CMD) [--organization UUID]',
    );
  }
  // One token source: naming one forgets the other.
  const next: StoredConfig = Object.fromEntries(
    Object.entries({ ...(stored ?? {}), ...change }).filter(
      ([name]) =>
        !(name === 'tokenCommand' && change.tokenFile !== undefined) &&
        !(name === 'tokenFile' && change.tokenCommand !== undefined),
    ),
  );
  const settings = resolveSettings(
    {},
    { ...io.env, KF_API: '', KF_TOKEN_FILE: '', KF_TOKEN_COMMAND: '', KF_ORGANIZATION: '' },
    next,
  );
  const path = writeConfig(io.env, next);
  // Prove it works now, not at the first real command: identify, find the organization when it
  // is not named, and read the lists.
  const api = new WorkApi(settings, io, readConfig(io.env));
  let readable: WorkListsResponse['lists'];
  try {
    await api.organization();
    readable = await lists(api);
  } catch (error: unknown) {
    io.stderr.write(
      `Saved ${path}, but the API did not accept it yet: ` +
        `${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
  say(
    `Saved ${path}: API ${settings.api.origin}, organization ${await api.organization()}. ` +
      `You can read ${String(readable.length)} list${readable.length === 1 ? '' : 's'}` +
      (readable.length === 0 ? '; create one with kf lists new KEY "title".' : ': kf lists.'),
  );
  return 0;
}

async function createList(
  api: WorkApi,
  io: WorkCliIo,
  stored: StoredConfig | undefined,
  command: Extract<WorkCommand, { kind: 'lists-new' }>,
  say: (text: string) => unknown,
): Promise<number> {
  // The generic act route names the assignment acted under; with none configured, the person's
  // only one, from the session route.
  let role = api.settings.actingRole;
  if (role === undefined) {
    const session = await api.call('GET', '/session/assignments');
    if (session.status !== 200) throw refusal(session, 'assignment');
    const assignments =
      (session.body as { assignments?: { assignmentId: string; roleId: string }[] }).assignments ??
      [];
    if (assignments.length !== 1) {
      throw new WorkCliError(
        `You hold ${String(assignments.length)} assignments here; choose one with ` +
          'kf items setup --acting-role <uuid>:\n' +
          assignments.map((a) => `  ${a.assignmentId}  ${a.roleId}`).join('\n'),
      );
    }
    role = assignments[0]!.assignmentId;
  }
  const answer = await api.call('POST', '/actions/create_work_list', {
    actingRole: role,
    body: {
      targetIds: [],
      payload: {
        key: command.key,
        title: command.title,
        ...(command.restricted ? { classification: 'internal' } : {}),
      },
      idempotencyKey: `kf-lists-new-${randomUUID()}`,
    },
  });
  if (answer.status !== 201 && answer.status !== 200) throw refusal(answer, 'list');
  const current = stored?.lists?.[api.origin];
  if (current === undefined) {
    saveStored(io, stored, { lists: { ...(stored?.lists ?? {}), [api.origin]: command.key } });
  }
  // Exactly what the classification does: internal is read by whoever's role covers internal
  // records organization-wide, as well as by those the list is shared with. Never "private".
  say(
    `Created ${command.key}: ${command.title}. ` +
      (command.restricted
        ? 'Classification internal: readable by people whose role covers internal records, ' +
          'plus anyone you share the list with. Not an invite-only list.'
        : 'Classification public: the whole organization reads it.') +
      (current === undefined ? ' It is your current list.' : ''),
  );
  return 0;
}

export function processIo(): WorkCliIo {
  return {
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
    fetch,
    readStdin: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
      return Buffer.concat(chunks).toString('utf8');
    },
  };
}

export { configPath };
