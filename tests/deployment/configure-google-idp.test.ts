import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../../scripts/deploy/configure-google-idp.mjs';
import { committedSignIn } from '../../scripts/deploy/internal/google-sign-in.mjs';
import { KeycloakAdminStandIn } from './keycloak-admin-stand-in.js';

/**
 * scripts/deploy/configure-google-idp.mjs against a stand-in admin API (keycloak-admin-stand-in.ts).
 *
 * The properties the owner relies on when running it on the host: it reads every credential from
 * the environment and refuses without one, it never prints a credential (not even when Keycloak
 * echoes a request body back in an error), it makes the realm say what the committed realm says
 * about Google sign-in and then nothing more on a second run, and it refuses, changing nothing,
 * a realm whose first-login flow of the same name says something else.
 */

const ROOT = join(import.meta.dirname, '..', '..');
const REALM_FILE = join(ROOT, 'deploy', 'keycloak', 'knowledge-fabric-realm.json');
const ORIGIN = 'https://keycloak.example.test:8444';
// Distinctive, so any appearance in the output is found.
const CLIENT_ID = 'stand-in-client-id-4f1c.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-stand-in-secret-7d2e9a';
const ADMIN_PASSWORD = 'stand-in-admin-password-c81b';
const ENV = {
  KF_GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID,
  KF_GOOGLE_OAUTH_CLIENT_SECRET: CLIENT_SECRET,
  KF_KEYCLOAK_ADMIN_PASSWORD: ADMIN_PASSWORD,
};

const committed = committedSignIn(JSON.parse(readFileSync(REALM_FILE, 'utf8')));

async function run(
  keycloak: KeycloakAdminStandIn,
  args: readonly string[] = [],
  env: Record<string, string | undefined> = ENV,
) {
  const out: string[] = [];
  const err: string[] = [];
  const status = await main(['--keycloak', ORIGIN, ...args], env, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    fetch: keycloak.fetch as typeof fetch,
  });
  return { status, out: out.join('\n'), err: err.join('\n') };
}

function expectNoCredential(text: string): void {
  for (const value of [CLIENT_ID, CLIENT_SECRET, ADMIN_PASSWORD]) {
    expect(text).not.toContain(value);
  }
}

const scratch: string[] = [];
afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('configure-google-idp', () => {
  it('refuses without its credentials, naming each missing one, before any request', async () => {
    const keycloak = new KeycloakAdminStandIn(ADMIN_PASSWORD);
    const result = await run(keycloak, [], {});
    expect(result.status).toBe(1);
    expect(result.err).toMatch(/KF_GOOGLE_OAUTH_CLIENT_ID is not set/);
    expect(result.err).toMatch(/KF_GOOGLE_OAUTH_CLIENT_SECRET is not set/);
    expect(result.err).toMatch(/KF_KEYCLOAK_ADMIN_PASSWORD is not set/);
    expect(keycloak.requests).toHaveLength(0);

    const partial = await run(keycloak, [], { ...ENV, KF_GOOGLE_OAUTH_CLIENT_SECRET: ' ' });
    expect(partial.status).toBe(1);
    expect(partial.err).toMatch(/KF_GOOGLE_OAUTH_CLIENT_SECRET is not set/);
    expectNoCredential(partial.err + partial.out);
    expect(keycloak.requests).toHaveLength(0);
  });

  it('refuses a cleartext Keycloak off loopback, and credentials in the URL', async () => {
    const keycloak = new KeycloakAdminStandIn(ADMIN_PASSWORD);
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      fetch: keycloak.fetch as typeof fetch,
    };
    expect(await main(['--keycloak', 'http://keycloak.example.test:8080'], ENV, io)).toBe(1);
    expect(await main(['--keycloak', 'https://kf-admin:x@keycloak.example.test'], ENV, io)).toBe(1);
    expect(await main([], ENV, io)).toBe(1);
    expect(err.join('\n')).toMatch(/https unless it is loopback/);
    expect(err.join('\n')).toMatch(/must not carry credentials/);
    expect(err.join('\n')).toMatch(/--keycloak is required/);
    expect(keycloak.requests).toHaveLength(0);
  });

  it('makes the realm say what the committed one says, then changes nothing on a second run', async () => {
    const keycloak = new KeycloakAdminStandIn(ADMIN_PASSWORD);
    const first = await run(keycloak);
    expect(first.err).toBe('');
    expect(first.status).toBe(0);
    expect(first.out).toMatch(/created from the committed realm/);
    expect(first.out).toContain(`${ORIGIN}/realms/knowledge-fabric/broker/google/endpoint`);

    expect(keycloak.realm['firstBrokerLoginFlow']).toBe(committed.flowAlias);
    expect(Object.fromEntries(keycloak.localization)).toStrictEqual(committed.localization);
    const google = keycloak.providers.get('google')!;
    expect(google).toMatchObject({
      alias: 'google',
      providerId: 'google',
      enabled: true,
      trustEmail: true,
      linkOnly: false,
      hideOnLogin: false,
      storeToken: false,
      firstBrokerLoginFlowAlias: committed.flowAlias,
      config: {
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        defaultScope: 'openid email profile',
        syncMode: 'IMPORT',
      },
    });

    const writes = keycloak.writes.length;
    const second = await run(keycloak);
    expect(second.status).toBe(0);
    expect(second.out).toMatch(/already matches the committed realm/);
    expect(keycloak.writes).toHaveLength(writes);
    expectNoCredential(first.out + first.err + second.out + second.err);
  });

  it('never prints a credential, even when Keycloak echoes the request back', async () => {
    const keycloak = new KeycloakAdminStandIn(ADMIN_PASSWORD);
    keycloak.echoProviderErrors = true;
    const result = await run(keycloak);
    expect(result.status).toBe(1);
    // The echoed body did reach the message, and was redacted on the way out.
    expect(result.err).toMatch(/identity-provider\/instances: .*\[redacted\]/);
    expectNoCredential(result.out + result.err);
  });

  it('refuses, changing nothing, a realm whose flow of that name says something else', async () => {
    const keycloak = new KeycloakAdminStandIn(ADMIN_PASSWORD);
    // The committed flow with its re-authentication step made optional: what a console edit
    // that "fixed" a confused person's link would leave.
    const drifted = structuredClone(committed.flow);
    const verify = drifted.executions[1]!;
    if (verify.flow === undefined) throw new Error('the committed flow changed shape');
    verify.requirement = 'ALTERNATIVE';
    keycloak.seedFlow(drifted);
    const result = await run(keycloak);
    expect(result.status).toBe(1);
    expect(result.err).toMatch(/differs from the committed one; nothing was changed/);
    expect(result.err).toMatch(/step 2: ALTERNATIVE, not REQUIRED/);
    expect(keycloak.writes).toHaveLength(0);
    expect(keycloak.providers.size).toBe(0);
  });

  it('refuses a provider "google" of another type rather than converting it', async () => {
    const keycloak = new KeycloakAdminStandIn(ADMIN_PASSWORD);
    keycloak.providers.set('google', { alias: 'google', providerId: 'oidc', config: {} });
    const result = await run(keycloak);
    expect(result.status).toBe(1);
    expect(result.err).toMatch(/of type oidc, not google/);
    expect(keycloak.providers.get('google')).toMatchObject({ providerId: 'oidc' });
  });

  it('with --dry-run reports the changes and writes nothing', async () => {
    const keycloak = new KeycloakAdminStandIn(ADMIN_PASSWORD);
    const result = await run(keycloak, ['--dry-run']);
    expect(result.status).toBe(0);
    expect(result.out).toMatch(/would change/);
    expect(result.out).toMatch(/identity provider "google": created/);
    expect(keycloak.writes).toHaveLength(0);
  });

  it('leaves a stored secret alone unless --replace-secret, which writes the new one', async () => {
    const keycloak = new KeycloakAdminStandIn(ADMIN_PASSWORD);
    expect((await run(keycloak)).status).toBe(0);
    const rotated = { ...ENV, KF_GOOGLE_OAUTH_CLIENT_SECRET: 'GOCSPX-rotated-secret-0b3f' };
    const quiet = await run(keycloak, [], rotated);
    expect(quiet.status).toBe(0);
    expect(quiet.out).toMatch(/--replace-secret writes the one in the environment/);
    expect(keycloak.providers.get('google')).toMatchObject({
      config: { clientSecret: CLIENT_SECRET },
    });
    const replaced = await run(keycloak, ['--replace-secret'], rotated);
    expect(replaced.status).toBe(0);
    expect(replaced.out).toMatch(/client secret replaced/);
    expect(replaced.out + replaced.err).not.toContain('GOCSPX-rotated-secret-0b3f');
    expect(keycloak.providers.get('google')).toMatchObject({
      config: { clientSecret: 'GOCSPX-rotated-secret-0b3f' },
    });
  });

  it('refuses a realm file whose bound first-login flow can create an account', async () => {
    // The stock flow: what the realm bound before Google sign-in, and what an unreviewed
    // re-export could quietly restore.
    const realm = JSON.parse(readFileSync(REALM_FILE, 'utf8')) as Record<string, unknown>;
    realm['firstBrokerLoginFlow'] = 'first broker login';
    const directory = mkdtempSync(join(tmpdir(), 'kf-google-idp-'));
    scratch.push(directory);
    const file = join(directory, 'realm.json');
    writeFileSync(file, JSON.stringify(realm));
    const keycloak = new KeycloakAdminStandIn(ADMIN_PASSWORD);
    const result = await run(keycloak, ['--realm-file', file]);
    expect(result.status).toBe(1);
    expect(result.err).toMatch(/runs idp-create-user-if-unique/);
    expect(keycloak.requests).toHaveLength(0);
  });
});
