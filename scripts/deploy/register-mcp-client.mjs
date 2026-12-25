#!/usr/bin/env node
/* global fetch, URLSearchParams, AbortSignal */
// Register the hosted MCP server's agent client in a running realm, and write its secret where
// kf-mcp reads it (KF-ADR-0047; docs/deployment/identity-and-login.md, "An assistant connected from
// the app").
//
// A realm that is already running does not re-import deploy/keycloak/knowledge-fabric-realm.json,
// so a host that had a realm before this release needs this once. The client is the committed
// realm's `knowledge-fabric-mcp`, exactly: confidential, the browser flow with PKCE S256 for the
// one redirect given here, `offline_access` as its only optional scope, no token exchange, and the
// mappers that stamp `act.client_id` and the API audience on every token issued to it.
//
//   sudo node /opt/kf/scripts/deploy/register-mcp-client.mjs \
//     --issuer https://<host>:8444/realms/knowledge-fabric \
//     --redirect https://<host>/assistants/callback \
//     --secret-file /etc/kf/mcp/client-secret --owner kf-mcp
//
// It asks for the realm administrator's password (master realm, `admin-cli`; --admin-user names
// another administrator) unless --admin-password-file names an owner-only file holding it. It
// prints neither the password nor the client secret; the secret goes straight to --secret-file,
// written 0600 (and chowned to --owner when run as root). Idempotent: an existing client keeps
// everything it has, gains the redirect, and has its secret written again.

import { execFileSync } from 'node:child_process';
import { chmodSync, chownSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const CLIENT_ID = 'knowledge-fabric-mcp';
const here = dirname(fileURLToPath(import.meta.url));
const REALM_FILE = join(here, '..', '..', 'deploy', 'keycloak', 'knowledge-fabric-realm.json');

function fail(message) {
  process.stderr.write(`register-mcp-client: ${message}\n`);
  process.exit(2);
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    if (
      ![
        '--issuer',
        '--redirect',
        '--secret-file',
        '--owner',
        '--admin-user',
        '--admin-password-file',
      ].includes(name)
    ) {
      fail(`unknown argument ${JSON.stringify(name)}`);
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) fail(`${name} needs a value`);
    out[name.slice(2)] = value;
    i += 1;
  }
  return out;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
function secureUrl(value, what) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`${what} is not a URL`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    fail(`${what} must be https (or loopback http)`);
  }
  return url;
}

async function hidden(prompt) {
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8').split('\n')[0].trim();
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const write = rl._writeToOutput?.bind(rl);
  rl._writeToOutput = (text) => {
    if (text.startsWith(prompt)) write?.(prompt);
  };
  const answer = await new Promise((resolve) => rl.question(prompt, resolve));
  rl.close();
  process.stderr.write('\n');
  return answer.trim();
}

function ownerOnly(path, what) {
  const info = statSync(path);
  if ((info.mode & 0o077) !== 0) fail(`${what} ${path} is readable by others; chmod 600 it`);
  return readFileSync(path, 'utf8').trim();
}

const options = args(process.argv.slice(2));
for (const required of ['issuer', 'redirect', 'secret-file']) {
  if (options[required] === undefined) fail(`--${required} is required`);
}
const issuer = secureUrl(options.issuer, '--issuer');
const realmMatch = /^\/realms\/([^/]+)\/?$/.exec(issuer.pathname);
if (realmMatch === null) fail('--issuer must be <keycloak origin>/realms/<realm>');
const realm = realmMatch[1];
const origin = issuer.origin;
const redirect = secureUrl(options.redirect, '--redirect');
if (
  redirect.pathname !== '/assistants/callback' ||
  redirect.search !== '' ||
  redirect.hash !== ''
) {
  fail('--redirect must be <web origin>/assistants/callback');
}
const secretFile = options['secret-file'];
if (!secretFile.startsWith('/')) fail('--secret-file must be an absolute path');

const template = JSON.parse(readFileSync(REALM_FILE, 'utf8')).clients.find(
  (c) => c.clientId === CLIENT_ID,
);
if (template === undefined) fail(`${REALM_FILE} has no ${CLIENT_ID} client`);

const password =
  options['admin-password-file'] !== undefined
    ? ownerOnly(options['admin-password-file'], 'the admin password file')
    : await hidden(`Keycloak administrator password for ${origin} (not shown): `);
if (password === '') fail('no administrator password given');

async function call(method, url, { body, headers = {}, form } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      ...headers,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(form === undefined ? {} : { body: new URLSearchParams(form) }),
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  });
  const text = await response.text();
  if (!response.ok) {
    // Keycloak's own error words, which never carry a credential.
    let detail;
    try {
      const parsed = JSON.parse(text);
      detail = parsed.error_description ?? parsed.errorMessage ?? parsed.error ?? '';
    } catch {
      detail = '';
    }
    fail(
      `${method} ${new URL(url).pathname} answered ${response.status} ${String(detail).slice(0, 200)}`,
    );
  }
  return text === '' ? undefined : JSON.parse(text);
}

const token = (
  await call('POST', `${origin}/realms/master/protocol/openid-connect/token`, {
    form: {
      client_id: 'admin-cli',
      grant_type: 'password',
      username: options['admin-user'] ?? 'admin',
      password,
    },
  })
).access_token;
const auth = { authorization: `Bearer ${token}` };
const admin = `${origin}/admin/realms/${encodeURIComponent(realm)}`;
const find = async () =>
  ((await call('GET', `${admin}/clients?clientId=${CLIENT_ID}`, { headers: auth })) ?? []).find(
    (c) => c.clientId === CLIENT_ID,
  );

let client = await find();
if (client === undefined) {
  const { id: _id, protocolMappers, ...rest } = template;
  await call('POST', `${admin}/clients`, {
    headers: auth,
    body: {
      ...rest,
      redirectUris: [redirect.toString()],
      protocolMappers: protocolMappers.map(({ id: _mapperId, ...mapper }) => mapper),
    },
  });
  client = await find();
  process.stdout.write(`registered ${CLIENT_ID} in realm ${realm}\n`);
} else {
  const redirectUris = [...new Set([...(client.redirectUris ?? []), redirect.toString()])].sort();
  if (redirectUris.length !== (client.redirectUris ?? []).length) {
    await call('PUT', `${admin}/clients/${client.id}`, {
      headers: auth,
      body: { ...client, redirectUris },
    });
  }
  process.stdout.write(`${CLIENT_ID} already registered in realm ${realm}; redirect ensured\n`);
}
if (client === undefined) fail(`${CLIENT_ID} was not found after registering it`);

let secret = (await call('GET', `${admin}/clients/${client.id}/client-secret`, { headers: auth }))
  ?.value;
if (typeof secret !== 'string' || secret === '') {
  secret = (await call('POST', `${admin}/clients/${client.id}/client-secret`, { headers: auth }))
    ?.value;
}
if (typeof secret !== 'string' || secret === '') fail('the realm returned no client secret');

const temporary = `${secretFile}.tmp-${process.pid}`;
writeFileSync(temporary, `${secret}\n`, { mode: 0o600, flag: 'wx' });
chmodSync(temporary, 0o600);
if (options.owner !== undefined && process.getuid?.() === 0) {
  const uid = Number(execFileSync('id', ['-u', options.owner], { encoding: 'utf8' }).trim());
  const gid = Number(execFileSync('id', ['-g', options.owner], { encoding: 'utf8' }).trim());
  chownSync(temporary, uid, gid);
}
renameSync(temporary, secretFile);
process.stdout.write(
  `redirect ${redirect.toString()}; client secret written to ${secretFile} (0600)\n`,
);
