#!/usr/bin/env node
// Turn on "Sign in with Google" on a running Keycloak, made to match the committed realm.
//
//   secrets run --only KF_GOOGLE_OAUTH_CLIENT_ID,KF_GOOGLE_OAUTH_CLIENT_SECRET,KF_KEYCLOAK_ADMIN_PASSWORD -- \
//     node scripts/deploy/configure-google-idp.mjs --keycloak https://<host>:8444 [--dry-run]
//
// Every credential comes from the environment and nothing else, and none is ever printed:
//
//   KF_GOOGLE_OAUTH_CLIENT_ID      the Google OAuth web client's id
//   KF_GOOGLE_OAUTH_CLIENT_SECRET  its secret
//   KF_KEYCLOAK_ADMIN_PASSWORD     the master-realm administrator's password
//   KF_KEYCLOAK_ADMIN_USER         that administrator (default kf-admin; --admin-user also sets it)
//
// Options:
//   --keycloak <origin>   Keycloak's origin, https unless loopback (required)
//   --realm <name>        default knowledge-fabric
//   --realm-file <path>   the committed realm to match (default deploy/keycloak/knowledge-fabric-realm.json)
//   --dry-run             say what would change, change nothing
//   --replace-secret      write KF_GOOGLE_OAUTH_CLIENT_SECRET over the provider's stored one
//                         (a stored secret cannot be read back, so it is otherwise left alone)
//
// It creates the committed first-login flow when the realm lacks it (and refuses, changing
// nothing, when the realm has one of that name that differs), adds the committed messages, binds
// the flow as the realm's default, registers or updates the provider `google`, then reads all of
// it back. Run twice, the second run changes nothing. docs/deployment/identity-and-login.md,
// "Sign in with Google", says what it is for and why each setting is what it is.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  adminSession,
  applyGoogleSignIn,
  committedSignIn,
  GOOGLE_ALIAS,
  identityProvider,
  REALM,
  Refusal,
} from './internal/google-sign-in.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REALM_FILE = resolve(
  HERE,
  '..',
  '..',
  'deploy',
  'keycloak',
  'knowledge-fabric-realm.json',
);
const USAGE =
  'usage: node scripts/deploy/configure-google-idp.mjs --keycloak <origin> [--realm <name>] ' +
  '[--realm-file <path>] [--admin-user <name>] [--dry-run] [--replace-secret]';

function parse(argv) {
  const options = {
    realm: REALM,
    realmFile: DEFAULT_REALM_FILE,
    dryRun: false,
    replaceSecret: false,
  };
  const valued = {
    '--keycloak': 'keycloak',
    '--realm': 'realm',
    '--realm-file': 'realmFile',
    '--admin-user': 'adminUser',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--replace-secret') options.replaceSecret = true;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument in valued) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--'))
        throw new Refusal(`${argument} needs a value`);
      options[valued[argument]] = value;
      index += 1;
    } else throw new Refusal(`unknown argument ${JSON.stringify(argument)}`);
  }
  return options;
}

/** https, or http on loopback; never credentials in the URL. */
function keycloakOrigin(raw) {
  if (raw === undefined) throw new Refusal('--keycloak is required');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Refusal('--keycloak is not an absolute URL');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Refusal('--keycloak must not carry credentials; they are read from the environment');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Refusal(
      '--keycloak must be https unless it is loopback: the admin password crosses it',
    );
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Refusal('--keycloak is an origin (scheme, host, port), with no path');
  }
  return url.origin;
}

/** One credential from the environment: present, one line, bounded. Never echoed. */
function credential(env, name, missing) {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    missing.push(`${name} is not set`);
    return '';
  }
  if (/[\r\n\0]/.test(value) || value.length > 4096 || value !== value.trim()) {
    missing.push(`${name} is not a single line without surrounding spaces`);
    return '';
  }
  return value;
}

export async function main(argv = process.argv.slice(2), env = process.env, io = {}) {
  const out = io.out ?? ((line) => process.stdout.write(`${line}\n`));
  const err = io.err ?? ((line) => process.stderr.write(`${line}\n`));
  const fetchImpl = io.fetch ?? globalThis.fetch;
  const secrets = [];
  const redact = (text) =>
    secrets.reduce(
      (acc, secret) => (secret === '' ? acc : acc.split(secret).join('[redacted]')),
      String(text),
    );
  try {
    const options = parse(argv);
    if (options.help) {
      out(USAGE);
      return 0;
    }
    const origin = keycloakOrigin(options.keycloak);
    const problems = [];
    const clientId = credential(env, 'KF_GOOGLE_OAUTH_CLIENT_ID', problems);
    const clientSecret = credential(env, 'KF_GOOGLE_OAUTH_CLIENT_SECRET', problems);
    const adminPassword = credential(env, 'KF_KEYCLOAK_ADMIN_PASSWORD', problems);
    secrets.push(clientId, clientSecret, adminPassword);
    const adminUser = options.adminUser ?? env.KF_KEYCLOAK_ADMIN_USER ?? 'kf-admin';
    if (problems.length > 0) {
      throw new Refusal(
        `${problems.join('; ')}. Run it under \`secrets run --only ` +
          'KF_GOOGLE_OAUTH_CLIENT_ID,KF_GOOGLE_OAUTH_CLIENT_SECRET,KF_KEYCLOAK_ADMIN_PASSWORD --\`.',
      );
    }
    let realmText;
    try {
      realmText = readFileSync(options.realmFile, 'utf8');
    } catch {
      throw new Refusal(`cannot read the committed realm at ${options.realmFile}`);
    }
    let realmExport;
    try {
      realmExport = JSON.parse(realmText);
    } catch {
      throw new Refusal(`${options.realmFile} is not JSON`);
    }
    const committed = committedSignIn(realmExport);
    const provider = identityProvider({ clientId, clientSecret, flowAlias: committed.flowAlias });

    const admin = await adminSession({
      origin,
      username: adminUser,
      password: adminPassword,
      redact,
      fetchImpl,
    });
    const changes = await applyGoogleSignIn({
      admin,
      realm: options.realm,
      committed,
      provider,
      dryRun: options.dryRun,
      replaceSecret: options.replaceSecret,
    });
    if (changes.length === 0) {
      out(`${options.realm} at ${origin}: Google sign-in already matches the committed realm`);
    } else {
      out(`${options.realm} at ${origin}: ${options.dryRun ? 'would change' : 'changed'}`);
      for (const line of changes) out(`  ${redact(line)}`);
    }
    if (!options.dryRun) {
      out('  read back: the flow, its binding, the messages and the provider match');
      out(
        `  Google's authorized redirect URI must be exactly ` +
          `${origin}/realms/${options.realm}/broker/${GOOGLE_ALIAS}/endpoint`,
      );
      if (changes.every((line) => !line.includes('client secret')) && !options.replaceSecret) {
        out(
          '  the stored client secret is never read back; --replace-secret writes the one in the environment',
        );
      }
    }
    return 0;
  } catch (error) {
    if (error instanceof Refusal) {
      err(`configure-google-idp: ${redact(error.message)}`);
      return 1;
    }
    // Anything else: its message only, redacted. A stack could carry a request body.
    err(
      `configure-google-idp: failed: ${redact(error instanceof Error ? error.message : String(error))}`,
    );
    return 2;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
