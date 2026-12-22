import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseWorkArgs, resolveSettings, runWorkCommand, type WorkCliIo } from './cli.js';
import { configPath, readConfig, writeConfig } from './config.js';

const ORG = '0193f1a2-0000-7000-8000-00000000000a';
const OTHER_ORG = '0193f1a2-0000-7000-8000-00000000000b';
// A made-up bearer token: {"alg":"RS256"}.{"sub":"x"}.sig, base64url-encoded at runtime. Built
// here rather than written as a literal because a JWT-shaped literal is what gitleaks'
// generic-api-key rule reports (.gitleaks.toml records the one that was).
const b64url = (part: string | object) =>
  Buffer.from(typeof part === 'string' ? part : JSON.stringify(part)).toString('base64url');
const TOKEN = [b64url({ alg: 'RS256' }), b64url({ sub: 'x' }), b64url('sig')].join('.');

describe('parsing', () => {
  const parse = (top: 'items' | 'item' | 'lists', ...argv: string[]) =>
    parseWorkArgs(top, argv).command;

  it('reads kf items and its filters', () => {
    expect(parse('items')).toEqual({
      kind: 'items',
      mine: false,
      fresh: false,
      full: false,
      json: false,
    });
    expect(parse('items', 'soma', '--open', '--mine')).toEqual({
      kind: 'items',
      key: 'SOMA',
      state: 'open',
      mine: true,
      fresh: false,
      full: false,
      json: false,
    });
    expect(parse('items', '--full', 'soma', '--open')).toMatchObject({
      key: 'SOMA',
      state: 'open',
      full: true,
    });
    expect(() => parse('item', 'SOMA-3', '--full')).toThrow('--full is not an option of kf item');
    expect(parse('items', '--closed', '--new', '--json')).toMatchObject({
      state: 'closed',
      fresh: true,
      json: true,
    });
    expect(() => parse('items', '--open', '--closed')).toThrow('--open or --closed, not both');
    expect(() => parse('items', 'S')).toThrow('is not a list key');
    expect(() => parse('items', '--frobnicate')).toThrow('unknown option --frobnicate');
  });

  it('reads kf items post: a key, then lines, -m lines or stdin', () => {
    expect(parse('items', 'post', 'SOMA', 'A thing', 'SOMA-3 note: x')).toEqual({
      kind: 'post',
      key: 'SOMA',
      lines: ['A thing', 'SOMA-3 note: x'],
      stdin: false,
      json: false,
    });
    // A line is never taken for a key: it has a space, or lower case.
    expect(parse('items', 'post', 'A thing')).toMatchObject({ lines: ['A thing'] });
    expect(parse('items', 'post', 'Rev')).toMatchObject({ lines: ['Rev'] });
    expect(parse('items', 'post', '-m', 'A one', '-m', 'B two')).toMatchObject({
      lines: ['A one', 'B two'],
    });
    expect(parse('items', 'post', 'SOMA', '-')).toEqual({
      kind: 'post',
      key: 'SOMA',
      lines: [],
      stdin: true,
      json: false,
    });
    expect(() => parse('items', 'post', 'SOMA')).toThrow('nothing to post to SOMA');
    expect(() => parse('items', 'post', '-', 'A x')).toThrow('not both');
    expect(() => parse('items', 'post', 'A x', '--open')).toThrow('--open is not an option');
    expect(() => parse('items', '-m', 'A x')).toThrow('-m is an option of kf items post');
  });

  it('reads the other commands', () => {
    expect(parse('items', 'report', 'soma', '--json')).toEqual({
      kind: 'report',
      key: 'SOMA',
      json: true,
    });
    expect(parse('items', 'use', 'soma')).toEqual({ kind: 'use', key: 'SOMA' });
    expect(parse('item', 'soma-3')).toEqual({ kind: 'item', ref: 'SOMA-3', json: false });
    expect(parse('item', '3')).toMatchObject({ ref: '3' });
    expect(() => parse('item', 'three')).toThrow('is not an item');
    expect(parse('lists')).toEqual({ kind: 'lists', json: false });
    expect(parse('lists', 'new', 'sec', 'Security findings', '--restricted')).toEqual({
      kind: 'lists-new',
      key: 'SEC',
      title: 'Security findings',
      restricted: true,
    });
    expect(parse('items', '--help')).toEqual({ kind: 'help' });
  });

  it('reads the connection flags, and refuses two token sources or a bad id', () => {
    expect(
      parseWorkArgs('items', ['setup', '--api', 'https://kf.example', '--token-file=/t'])
        .connection,
    ).toEqual({ api: 'https://kf.example', tokenFile: '/t' });
    expect(() =>
      parseWorkArgs('items', ['setup', '--token-file', 'a', '--token-command', 'b']),
    ).toThrow('not both');
    expect(() => parseWorkArgs('items', ['--organization', 'acme'])).toThrow('is a uuid');
  });
});

describe('settings: flags, then the environment, then the stored configuration', () => {
  const stored = { api: 'https://stored.example', tokenFile: '/stored', organization: ORG };

  it('takes each from the first place that names it', () => {
    expect(resolveSettings({}, {}, stored)).toMatchObject({
      token: { file: '/stored' },
      organization: ORG,
    });
    const fromEnv = resolveSettings(
      {},
      {
        KF_API: 'https://env.example',
        KF_TOKEN_COMMAND: 'print-token',
        KF_ORGANIZATION: OTHER_ORG,
      },
      stored,
    );
    expect(fromEnv.api.origin).toBe('https://env.example');
    expect(fromEnv.token).toEqual({ command: 'print-token' });
    expect(fromEnv.organization).toBe(OTHER_ORG);
    const fromFlags = resolveSettings(
      { api: 'http://127.0.0.1:4000', tokenFile: '/flag' },
      { KF_API: 'https://env.example' },
      stored,
    );
    expect(fromFlags.api.origin).toBe('http://127.0.0.1:4000');
    expect(fromFlags.token).toEqual({ file: '/flag' });
  });

  it('refuses an inline token, plain http off loopback, and no API at all', () => {
    expect(() => resolveSettings({}, { KF_TOKEN: 'x' }, stored)).toThrow('KF_TOKEN is refused');
    expect(() => resolveSettings({ api: 'http://kf.example' }, {}, stored)).toThrow('loopback');
    expect(() => resolveSettings({}, {}, undefined)).toThrow('no API');
  });
});

// ── Commands, against a stand-in API ─────────────────────────────────────────────────────────

let home: string;
let tokenFile: string;
let calls: { method: string; path: string; headers: Record<string, string>; body: unknown }[];
let routes: Record<string, (url: URL, body: unknown) => { status: number; body: unknown }>;

function io(env: NodeJS.ProcessEnv = {}, stdin = '') {
  const out: string[] = [];
  const err: string[] = [];
  const value: WorkCliIo = {
    env: { XDG_CONFIG_HOME: home, ...env },
    stdout: { write: (text: string) => out.push(text) },
    stderr: { write: (text: string) => err.push(text) },
    readStdin: () => Promise.resolve(stdin),
    fetch: ((input: URL, init: RequestInit) => {
      const url = new URL(input);
      const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
      calls.push({
        method: init.method ?? 'GET',
        path: `${url.pathname}${url.search}`,
        headers: init.headers as Record<string, string>,
        body,
      });
      const route = routes[`${init.method ?? 'GET'} ${url.pathname}`];
      const answer =
        route === undefined ? { status: 404, body: { error: 'not_found' } } : route(url, body);
      const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
      return Promise.resolve(new Response(text, { status: answer.status }));
    }) as typeof fetch,
  };
  return { io: value, out: () => out.join(''), err: () => err.join('') };
}

const row = (ref: string, over: Record<string, unknown> = {}) => ({
  ref,
  number: Number(ref.split('-')[1]),
  title: `Finding ${ref}`,
  category: 'B',
  state: 'open',
  resolution: null,
  location: null,
  assignee: null,
  filedBy: { id: 'p', name: 'Sophie Pélissier' },
  changedAt: '2026-12-22T13:58:00.000Z',
  lastChange: 'Sophie Pélissier opened it',
  ...over,
});

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kf-work-items-cli-'));
  tokenFile = join(home, 'token');
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  calls = [];
  routes = {
    'GET /session/contexts': () => ({
      status: 200,
      body: {
        personId: 'p',
        organizations: [{ organizationId: ORG, legalName: 'Véracier SAS', refused: null }],
      },
    }),
    'GET /work-lists': () => ({
      status: 200,
      body: {
        lists: [
          {
            key: 'SOMA',
            title: 'Soma punch list',
            classification: 'public',
            open: 1,
            closed: 0,
            independentClose: ['A'],
            changedAt: '2026-12-22T13:58:00.000Z',
          },
        ],
      },
    }),
    'GET /work-lists/SOMA/items': (url) => ({
      status: 200,
      body: {
        list: { key: 'SOMA', title: 'Soma punch list' },
        cursor: url.searchParams.has('changedSince')
          ? '2026-12-22T14:00:00.000002Z'
          : '2026-12-22T13:58:00.000001Z',
        items: url.searchParams.has('changedSince')
          ? []
          : [row('SOMA-3', { category: 'A', assignee: { id: 'q', name: 'Pauline Besson' } })],
      },
    }),
    'POST /work-lists/SOMA/post': () => ({
      status: 200,
      body: {
        results: [
          {
            line: 1,
            ok: true,
            ref: 'SOMA-4',
            summary: 'Opened SOMA-4 · B · New one',
            warnings: [],
          },
          { line: 2, ok: false, error: 'SOMA-3 close: needs evidence after it.' },
        ],
        opened: 1,
        updated: 0,
        closed: 0,
        reopened: 0,
        failed: 1,
        listStatus: 'SOMA: 2 open (A 1 · B 1) · 0 closed',
      },
    }),
  };
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const setupEnv = () => ({ KF_API: 'http://127.0.0.1:4000', KF_TOKEN_FILE: tokenFile });

describe('kf items', () => {
  it('prints one line per item, with no uuid, and finds the only list and organization', async () => {
    const run = io(setupEnv());
    expect(await runWorkCommand('items', [], run.io)).toBe(0);
    expect(run.out()).toBe(
      'SOMA-3  A  open  Finding SOMA-3  @Pauline Besson  · Sophie Pélissier opened it\n',
    );
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /session/contexts',
      'GET /work-lists',
      'GET /work-lists/SOMA/items',
    ]);
    const last = calls[2]!;
    expect(last.headers).toMatchObject({
      authorization: `Bearer ${TOKEN}`,
      'x-kf-organization': ORG,
    });
    expect(last.headers['x-kf-acting-role']).toBeUndefined();
  });

  it('--new asks only for what changed since this reader’s last kf items on that list', async () => {
    const first = io(setupEnv());
    await runWorkCommand('items', ['SOMA'], first.io);
    const cursors = join(home, 'kf', 'work-items-cursors.json');
    expect(statSync(cursors).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(cursors, 'utf8'))).toEqual({
      'http://127.0.0.1:4000 SOMA': '2026-12-22T13:58:00.000001Z',
    });
    calls = [];
    const second = io(setupEnv());
    expect(await runWorkCommand('items', ['SOMA', '--new'], second.io)).toBe(0);
    const asked = new URL(`http://x${calls.at(-1)!.path}`);
    expect(asked.searchParams.get('changedSince')).toBe('2026-12-22T13:58:00.000001Z');
    expect(second.out()).toBe('SOMA: nothing new since 22 Dec 13:58 UTC.\n');
    // The cursor moved to what the API answered.
    expect(JSON.parse(readFileSync(cursors, 'utf8'))['http://127.0.0.1:4000 SOMA']).toBe(
      '2026-12-22T14:00:00.000002Z',
    );
  });

  it('--full reads every item, with where, evidence and the latest, in ONE request', async () => {
    routes['GET /work-lists/SOMA/items'] = (url) => ({
      status: 200,
      body: {
        list: { key: 'SOMA', title: 'Soma punch list' },
        cursor: '2026-12-22T13:58:00.000001Z',
        items: [
          {
            ...row('SOMA-3', { category: 'A', location: 'U55.2' }),
            evidence: url.searchParams.get('full') === '1' ? 'DATASHEET: p3' : undefined,
            closingEvidence: null,
            closingReason: null,
            duplicateOf: null,
            closedBy: null,
            latest: {
              at: '2026-12-22T13:58:00.000Z',
              actor: { id: 'p', name: 'Sophie Pélissier' },
              text: 'noted: Rev B unchanged',
            },
          },
          {
            ...row('SOMA-1', { state: 'closed', resolution: 'fixed' }),
            evidence: null,
            closingEvidence: 'MEASURED: 3.3 V',
            closingReason: null,
            duplicateOf: null,
            closedBy: { id: 'q', name: 'Pauline Besson' },
            latest: null,
          },
        ],
      },
    });
    const run = io({ ...setupEnv(), KF_ORGANIZATION: ORG });
    expect(await runWorkCommand('items', ['SOMA', '--full'], run.io)).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /work-lists/SOMA/items?full=1',
    ]);
    expect(run.out()).toBe(
      [
        'SOMA-3  A  open  Finding SOMA-3',
        '  at: U55.2',
        '  ev: DATASHEET: p3',
        '  latest: Sophie Pélissier: noted: Rev B unchanged',
        'SOMA-1  B  fixed  Finding SOMA-1',
        '  closed: fixed by Pauline Besson: MEASURED: 3.3 V',
        '',
      ].join('\n'),
    );
  });

  it('--help shows --full first: reading everything is one call', async () => {
    const run = io(setupEnv());
    expect(await runWorkCommand('items', ['--help'], run.io)).toBe(0);
    const commands = run
      .out()
      .split('\n')
      .filter((line) => /^ {2}kf /.test(line));
    expect(commands[0]).toMatch(/^ {2}kf items --full \[KEY\]/);
  });

  it('post --help says to post first: the answer flags likely duplicates', async () => {
    const run = io(setupEnv());
    expect(await runWorkCommand('items', ['post', '--help'], run.io)).toBe(0);
    expect(run.out()).toContain(
      '  Post findings straight away: the answer flags likely duplicates, with the line that merges them.',
    );
  });

  it('--open --mine ask the API to filter', async () => {
    await runWorkCommand('items', ['SOMA', '--open', '--mine'], io(setupEnv()).io);
    expect(calls.at(-1)!.path).toBe('/work-lists/SOMA/items?state=open&assignee=me');
  });

  it('asks which list when there are several, and says how to choose', async () => {
    const one = routes['GET /work-lists']!;
    routes['GET /work-lists'] = (url, body) => {
      const answer = one(url, body) as { status: number; body: { lists: { key: string }[] } };
      return {
        status: 200,
        body: { lists: [...answer.body.lists, { ...answer.body.lists[0]!, key: 'SEC' }] },
      };
    };
    const run = io(setupEnv());
    expect(await runWorkCommand('items', [], run.io)).toBe(1);
    expect(run.err()).toContain('Which list? Name one, or make it current with kf items use KEY:');
    expect(run.err()).toContain('  SEC  Soma punch list');
  });
});

describe('kf items post', () => {
  it('prints one result line per line, and exits 1 when any line failed', async () => {
    const run = io(setupEnv());
    const code = await runWorkCommand(
      'items',
      ['post', 'SOMA', 'New one', 'SOMA-3 close:'],
      run.io,
    );
    expect(code).toBe(1);
    expect(calls.at(-1)).toMatchObject({
      method: 'POST',
      path: '/work-lists/SOMA/post',
      body: { text: 'New one\nSOMA-3 close:' },
    });
    expect(run.out()).toBe(
      'ok    Opened SOMA-4 · B · New one\n' +
        'FAIL  line 2 "SOMA-3 close:" — SOMA-3 close: needs evidence after it.\n' +
        'SOMA: 2 open (A 1 · B 1) · 0 closed\n',
    );
    // One request: the answer carries the list's state, so no second read is needed.
    expect(calls.filter((c) => c.path.startsWith('/work-lists/SOMA'))).toHaveLength(1);
  });

  it('reads stdin with -, and exits 0 when every line applied', async () => {
    routes['POST /work-lists/SOMA/post'] = (_url, body) => ({
      status: 200,
      body: {
        results: [
          {
            line: 1,
            ok: true,
            ref: 'SOMA-3',
            summary: 'Noted SOMA-3',
            warnings: ['not assigned: nobody called @E1'],
          },
        ],
        opened: 0,
        updated: 1,
        closed: 0,
        reopened: 0,
        failed: 0,
        listStatus: 'SOMA: 1 open (A 1) · 0 closed',
        echo: body,
      },
    });
    const run = io(setupEnv(), 'SOMA-3 @E1 note: checked\n');
    expect(await runWorkCommand('items', ['post', 'SOMA', '-'], run.io)).toBe(0);
    expect(calls.at(-1)!.body).toEqual({ text: 'SOMA-3 @E1 note: checked\n' });
    // A warning is not a failure: the line applied, and says what it did not do.
    expect(run.out()).toBe(
      'ok    Noted SOMA-3  (not assigned: nobody called @E1)\nSOMA: 1 open (A 1) · 0 closed\n',
    );
  });
});

describe('kf item, and refusals', () => {
  it('says an item it cannot read is not visible, and exits 1', async () => {
    const run = io(setupEnv());
    expect(await runWorkCommand('item', ['SOMA-9'], run.io)).toBe(1);
    expect(run.err()).toBe('No item SOMA-9 is visible to you.\n');
  });

  it('lists the organizations when there are several, and asks for one', async () => {
    routes['GET /session/contexts'] = () => ({
      status: 200,
      body: {
        personId: 'p',
        organizations: [
          { organizationId: ORG, legalName: 'Véracier SAS', refused: null },
          { organizationId: OTHER_ORG, legalName: 'Other SA', refused: null },
        ],
      },
    });
    const run = io(setupEnv());
    expect(await runWorkCommand('items', ['SOMA'], run.io)).toBe(1);
    expect(run.err()).toContain('you belong to 2 organizations');
    expect(run.err()).toContain(`  ${OTHER_ORG}  Other SA`);
  });

  it('refuses a token file others can read', async () => {
    chmodSync(tokenFile, 0o644);
    const run = io(setupEnv());
    expect(await runWorkCommand('items', ['SOMA'], run.io)).toBe(1);
    expect(run.err()).toContain('chmod 600');
    expect(calls).toEqual([]);
  });
});

describe('setup, once', () => {
  it('writes an owner-only configuration with no token in it, and remembers the organization', async () => {
    const run = io();
    const code = await runWorkCommand(
      'items',
      ['setup', '--api', 'http://127.0.0.1:4000/', '--token-file', tokenFile],
      run.io,
    );
    expect(code, run.err()).toBe(0);
    const path = configPath({ XDG_CONFIG_HOME: home });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, 'utf8')).not.toContain(TOKEN);
    expect(readConfig({ XDG_CONFIG_HOME: home })).toMatchObject({
      api: 'http://127.0.0.1:4000',
      tokenFile,
      organization: ORG,
    });
    expect(run.out()).toContain('You can read 1 list: kf lists.');

    // Afterwards nothing is typed but the command: no flags, no environment.
    calls = [];
    const after = io();
    expect(await runWorkCommand('items', [], after.io)).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /work-lists',
      'GET /work-lists/SOMA/items',
    ]);
  });

  it('kf items use remembers the current list per API', async () => {
    writeConfig(
      { XDG_CONFIG_HOME: home },
      { api: 'http://127.0.0.1:4000', tokenFile, organization: ORG },
    );
    const run = io();
    expect(await runWorkCommand('items', ['use', 'soma'], run.io)).toBe(0);
    expect(run.out()).toBe('Current list: SOMA  Soma punch list  · 1 open, 0 closed\n');
    expect(readConfig({ XDG_CONFIG_HOME: home })?.lists).toEqual({
      'http://127.0.0.1:4000': 'SOMA',
    });
    calls = [];
    await runWorkCommand('items', [], io().io);
    expect(calls.map((c) => c.path)).toEqual(['/work-lists/SOMA/items']);
  });
});

describe('kf lists new', () => {
  // --restricted sends classification internal. That is not an invite-only list: whoever's role
  // reads internal records organization-wide reads it too, as well as those it is shared with.
  // The words must say so, and must not promise privacy.
  const created = () => {
    routes['GET /session/assignments'] = () => ({
      status: 200,
      body: { assignments: [{ assignmentId: ORG, roleId: OTHER_ORG }] },
    });
    routes['POST /actions/create_work_list'] = () => ({ status: 201, body: {} });
  };

  it('says what --restricted does in the help: internal, not invite-only', async () => {
    const run = io(setupEnv());
    expect(await runWorkCommand('lists', ['--help'], run.io)).toBe(0);
    const help = run.out().replace(/\s+/g, ' ');
    expect(help).toContain(
      '--restricted: classification internal — readable by people whose role covers internal ' +
        'records, plus anyone you share the list with. Not an invite-only list.',
    );
    expect(help).not.toMatch(/shared by grant|only (people|those) you share/);
  });

  it('says the same when it creates the list, and still sends classification internal', async () => {
    created();
    const run = io(setupEnv());
    expect(
      await runWorkCommand('lists', ['new', 'SEC', 'Security findings', '--restricted'], run.io),
    ).toBe(0);
    expect(calls.at(-1)).toMatchObject({
      path: '/actions/create_work_list',
      body: { payload: { key: 'SEC', title: 'Security findings', classification: 'internal' } },
    });
    expect(run.out()).toBe(
      'Created SEC: Security findings. Classification internal: readable by people whose role ' +
        'covers internal records, plus anyone you share the list with. Not an invite-only list. ' +
        'It is your current list.\n',
    );

    const open = io(setupEnv());
    expect(await runWorkCommand('lists', ['new', 'BENCH', 'Bench findings'], open.io)).toBe(0);
    expect((calls.at(-1)!.body as { payload: Record<string, unknown> }).payload).not.toHaveProperty(
      'classification',
    );
    expect(open.out()).toBe(
      'Created BENCH: Bench findings. Classification public: the whole organization reads it.\n',
    );
  });
});
