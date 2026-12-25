import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_MAKING_AUTHENTICATORS,
  STANDARD_TOKEN_EXCHANGE,
  realmPolicyWeaknesses,
} from '../../packages/operations/src/internal/commissioning/realm-policy.js';

/**
 * The committed Keycloak realm is a deployment artifact, and two things about it are
 * load-bearing enough to be asserted rather than remembered.
 *
 * The first is a security property: the export must carry NO users. A realm export containing
 * users contains their credential representations, and a credential committed to git is
 * disclosed permanently — reverting does not undo it. The export was taken with users excluded
 * on purpose, and `scripts/deploy/create-dev-user.sh` supplies the account at runtime instead.
 * A future re-export taken without `exportUsers=false` would silently reintroduce them, and
 * nothing else in the repository would notice.
 *
 * The second is that the realm is actually reachable: compose must pass `--import-realm` and
 * mount the directory holding it. Before 2026-08-27 it did neither, so the stack came up healthy
 * with no realm at all while every OIDC setting pointed at one, and the resulting 404 read as an
 * application fault. See docs/deployment/identity-and-login.md.
 */

const ROOT = join(import.meta.dirname, '..', '..');
const REALM_PATH = join(ROOT, 'deploy', 'keycloak', 'knowledge-fabric-realm.json');
const COMPOSE_PATH = join(ROOT, 'docker-compose.yml');

const REALM = 'knowledge-fabric';
const WEB_CLIENT = 'knowledge-fabric-web';
const API_CLIENT = 'knowledge-fabric-api';
const AGENT_CLIENT = 'knowledge-fabric-agent';
const REDIRECT_URI = 'http://localhost:3000/auth/callback';

interface ProtocolMapper {
  readonly protocolMapper?: string;
  readonly config?: Record<string, string>;
}

interface Client {
  readonly clientId: string;
  readonly publicClient?: boolean;
  readonly redirectUris?: readonly string[];
  readonly attributes?: Record<string, string>;
  readonly protocolMappers?: readonly ProtocolMapper[];
}

interface Execution {
  readonly authenticator?: string;
  readonly authenticatorConfig?: string;
  readonly authenticatorFlow?: boolean;
  readonly flowAlias?: string;
  readonly priority?: number;
  readonly requirement?: string;
}

interface Flow {
  readonly alias: string;
  readonly builtIn?: boolean;
  readonly topLevel?: boolean;
  readonly authenticationExecutions?: readonly Execution[];
}

interface RealmExport {
  readonly realm: string;
  readonly clients?: readonly Client[];
  readonly users?: readonly unknown[];
  readonly authenticationFlows?: readonly Flow[];
  readonly authenticatorConfig?: readonly {
    readonly alias: string;
    readonly config?: Record<string, string>;
  }[];
  readonly firstBrokerLoginFlow?: string;
  readonly identityProviders?: readonly Record<string, unknown>[];
  readonly localizationTexts?: Record<string, Record<string, string>>;
  readonly accessTokenLifespan?: number;
  readonly rememberMe?: boolean;
  readonly ssoSessionIdleTimeoutRememberMe?: number;
  readonly ssoSessionMaxLifespanRememberMe?: number;
  readonly webAuthnPolicyPasswordlessPasskeysEnabled?: boolean;
  readonly webAuthnPolicyPasswordlessUserVerificationRequirement?: string;
}

const DAY_SECONDS = 24 * 60 * 60;

function realm(): RealmExport {
  return JSON.parse(readFileSync(REALM_PATH, 'utf8')) as RealmExport;
}

function client(clientId: string): Client {
  const found = realm().clients?.find((candidate) => candidate.clientId === clientId);
  if (found === undefined) throw new Error(`no client ${clientId} in the realm export`);
  return found;
}

function flow(alias: string): Flow {
  const found = realm().authenticationFlows?.find((candidate) => candidate.alias === alias);
  if (found === undefined) throw new Error(`no flow ${alias} in the realm export`);
  return found;
}

/** A flow's steps in the order Keycloak runs them. */
function steps(alias: string): readonly Execution[] {
  return [...(flow(alias).authenticationExecutions ?? [])].sort(
    (a, b) => (a.priority ?? 0) - (b.priority ?? 0),
  );
}

/** Every authenticator a flow runs, its subflows' included. */
function authenticators(alias: string): string[] {
  return steps(alias).flatMap((step) =>
    step.authenticatorFlow === true ? authenticators(step.flowAlias!) : [step.authenticator!],
  );
}

function configOf(step: Execution): Record<string, string> {
  const found = realm().authenticatorConfig?.find(
    (candidate) => candidate.alias === step.authenticatorConfig,
  );
  if (found === undefined) throw new Error(`no config ${step.authenticatorConfig}`);
  return found.config ?? {};
}

describe('the committed Keycloak realm', () => {
  it('declares the realm every deployment profile points at', () => {
    expect(realm().realm).toBe(REALM);
  });

  it('carries no users, because an exported user carries its credentials', () => {
    expect(realm().users ?? []).toHaveLength(0);
  });

  it('carries no client secret', () => {
    // A confidential client's secret is a secret regardless of how development-only the realm
    // is; `secret` present with a value is the shape a full export produces.
    for (const candidate of realm().clients ?? []) {
      expect(candidate).not.toHaveProperty('secret');
    }
  });

  it('registers the web client as public with the exact reviewed redirect URI', () => {
    const web = client(WEB_CLIENT);
    expect(web.publicClient).toBe(true);
    // Exact, not a prefix or wildcard: a loose redirect URI is how an authorization code is
    // delivered to somebody else.
    expect(web.redirectUris).toStrictEqual([REDIRECT_URI]);
  });

  it('requires PKCE S256 on the web client', () => {
    expect(client(WEB_CLIENT).attributes?.['pkce.code.challenge.method']).toBe('S256');
  });

  it('puts the API into the web client audience', () => {
    // Without this mapper the flow completes and the API rejects every token, because
    // apps/api/src/config.ts validates `aud`. It is the least visible way for login to fail.
    const mappers = client(WEB_CLIENT).protocolMappers ?? [];
    const audience = mappers.filter((mapper) => mapper.protocolMapper === 'oidc-audience-mapper');
    expect(audience.map((mapper) => mapper.config?.['included.client.audience'])).toContain(
      API_CLIENT,
    );
  });

  it('registers the API client the audience refers to', () => {
    // Confidential (`publicClient: false`) and deliberately WITHOUT a secret. The API only
    // validates tokens; it never requests one, so it needs no credential — and a credential is
    // the one thing this file must never carry. A confidential client with no secret cannot be
    // used for a client-credentials flow; that is a consequence, not an oversight.
    const api = client(API_CLIENT);
    // Assert existence by name as well as posture: `publicClient` is optional in an export, so a
    // posture-only check would be satisfied by `undefined ?? false` on a client that had drifted.
    expect(api.clientId).toBe(API_CLIENT);
    expect(api.publicClient ?? false).toBe(false);
  });

  it('ships an agent client shaped as ADR 0035 requires, and passes the commissioning check', () => {
    // Keycloak 26.4's standard token exchange emits no `act` claim of its own; the agent client
    // stamps `act.client_id` with its own id, measured to yield `act: {client_id: <agent>}` on
    // the exchanged token (docs/deployment/identity-and-login.md). The API audience mapper makes
    // the exchanged token one the API accepts; service accounts are off, so the client can hold
    // a token only as a person who exchanged one.
    const agent = client(AGENT_CLIENT) as Client & {
      serviceAccountsEnabled?: boolean;
      standardFlowEnabled?: boolean;
      directAccessGrantsEnabled?: boolean;
    };
    expect(agent.publicClient ?? false).toBe(false);
    expect(agent.attributes?.[STANDARD_TOKEN_EXCHANGE]).toBe('true');
    expect(agent.serviceAccountsEnabled).toBe(false);
    expect(agent.standardFlowEnabled).toBe(false);
    expect(agent.directAccessGrantsEnabled).toBe(false);
    const mappers = agent.protocolMappers ?? [];
    expect(
      mappers.filter(
        (mapper) =>
          mapper.protocolMapper === 'oidc-hardcoded-claim-mapper' &&
          mapper.config?.['claim.name'] === 'act.client_id' &&
          mapper.config['claim.value'] === AGENT_CLIENT &&
          mapper.config['access.token.claim'] === 'true',
      ),
    ).toHaveLength(1);
    expect(
      mappers
        .filter((mapper) => mapper.protocolMapper === 'oidc-audience-mapper')
        .map((mapper) => mapper.config?.['included.client.audience']),
    ).toContain(API_CLIENT);
    // The person's token must name the agent as an audience, or the exchange is refused.
    expect(
      (client(WEB_CLIENT).protocolMappers ?? [])
        .filter((mapper) => mapper.protocolMapper === 'oidc-audience-mapper')
        .map((mapper) => mapper.config?.['included.client.audience']),
    ).toContain(AGENT_CLIENT);
    // And the whole realm passes the reading kf-commissioning gives it.
    expect(realmPolicyWeaknesses(readFileSync(REALM_PATH, 'utf8'))).toStrictEqual([]);
  });

  // KF-ADR-0047: the hosted MCP server's client. It holds a person's delegation as an offline
  // grant the person asked for in their own browser, so it is a confidential browser-flow client
  // with PKCE, offline_access its only optional scope, and no token exchange; it stamps act and the
  // API audience like any agent, so the API takes its tokens as ADR 0035 delegated ones.
  it('ships the hosted MCP server’s client: browser flow, offline grant, no exchange, agent-shaped', () => {
    const mcp = client('knowledge-fabric-mcp') as Client & {
      serviceAccountsEnabled?: boolean;
      standardFlowEnabled?: boolean;
      directAccessGrantsEnabled?: boolean;
      implicitFlowEnabled?: boolean;
      fullScopeAllowed?: boolean;
      defaultClientScopes?: readonly string[];
      optionalClientScopes?: readonly string[];
      secret?: string;
    };
    expect(mcp.publicClient ?? false).toBe(false);
    expect(mcp.secret).toBeUndefined();
    expect(mcp.standardFlowEnabled).toBe(true);
    expect(mcp.directAccessGrantsEnabled).toBe(false);
    expect(mcp.implicitFlowEnabled).toBe(false);
    expect(mcp.serviceAccountsEnabled).toBe(false);
    expect(mcp.fullScopeAllowed).toBe(false);
    expect(mcp.attributes?.['pkce.code.challenge.method']).toBe('S256');
    expect(mcp.attributes?.[STANDARD_TOKEN_EXCHANGE]).toBeUndefined();
    expect(mcp.redirectUris).toStrictEqual(['http://localhost:3000/assistants/callback']);
    expect(mcp.optionalClientScopes).toStrictEqual(['offline_access']);
    expect(mcp.defaultClientScopes).not.toContain('offline_access');
    const mappers = mcp.protocolMappers ?? [];
    expect(
      mappers.filter(
        (mapper) =>
          mapper.protocolMapper === 'oidc-hardcoded-claim-mapper' &&
          mapper.config?.['claim.name'] === 'act.client_id' &&
          mapper.config['claim.value'] === 'knowledge-fabric-mcp' &&
          mapper.config['access.token.claim'] === 'true',
      ),
    ).toHaveLength(1);
    expect(
      mappers
        .filter((mapper) => mapper.protocolMapper === 'oidc-audience-mapper')
        .map((mapper) => mapper.config?.['included.client.audience']),
    ).toStrictEqual([API_CLIENT]);
    // register-mcp-client.mjs copies this client into a running realm; it must stay the one place.
    expect(
      readFileSync(join(ROOT, 'scripts', 'deploy', 'register-mcp-client.mjs'), 'utf8'),
    ).toContain("deploy', 'keycloak', 'knowledge-fabric-realm.json");
  });

  it('enables token exchange on no client but the agent', () => {
    const exchanging = (realm().clients ?? [])
      .filter((candidate) => candidate.attributes?.[STANDARD_TOKEN_EXCHANGE] === 'true')
      .map((candidate) => candidate.clientId);
    expect(exchanging).toStrictEqual([AGENT_CLIENT]);
  });

  // Owner decision 2026-12-24: a code at every sign-in was too much. "Remember me" keeps the
  // provider's session on that device for up to 30 days (7 unused), and that session re-issues the
  // five-minute access token without a prompt; the token's own lifetime does not change.
  it('remembers a device for at most 30 days, 7 unused, without lengthening the token', () => {
    const exported = realm();
    expect(exported.rememberMe).toBe(true);
    expect(exported.ssoSessionIdleTimeoutRememberMe).toBeGreaterThan(0);
    expect(exported.ssoSessionIdleTimeoutRememberMe).toBeLessThanOrEqual(7 * DAY_SECONDS);
    expect(exported.ssoSessionMaxLifespanRememberMe).toBeGreaterThan(0);
    expect(exported.ssoSessionMaxLifespanRememberMe).toBeLessThanOrEqual(30 * DAY_SECONDS);
    expect(exported.accessTokenLifespan).toBe(300);
  });

  // A passkey sign-in skips the password and the code: the browser flow's `Condition - credential`
  // counts it as both factors. That holds only while the authenticator verifies the person (face,
  // fingerprint or PIN); a passkey without user verification would be one factor standing in for two.
  it('offers passkeys only with user verification required', () => {
    const exported = realm();
    expect(exported.webAuthnPolicyPasswordlessPasskeysEnabled).toBe(true);
    expect(exported.webAuthnPolicyPasswordlessUserVerificationRequirement).toBe('required');
  });

  // Sign in with Google (identity-and-login.md). Keycloak's stock "first broker login" creates an
  // account for any external identity it does not recognise, and `registrationAllowed: false`
  // does not stop it: an unknown Google account got a Keycloak account that then failed in the
  // Fabric as `unknown_subject`. The realm binds its own flow instead, which never creates one.
  describe('signing in through an identity provider', () => {
    const bound = (): string => realm().firstBrokerLoginFlow ?? '';

    it('binds a first-login flow of its own, which creates and auto-links nothing', () => {
      expect(bound()).not.toBe('first broker login');
      expect(flow(bound()).builtIn).toBe(false);
      expect(flow(bound()).topLevel).toBe(true);
      const run = authenticators(bound());
      expect(ACCOUNT_MAKING_AUTHENTICATORS).toContain('idp-create-user-if-unique');
      for (const making of ACCOUNT_MAKING_AUTHENTICATORS) expect(run).not.toContain(making);
    });

    it('first finds the existing account, which refuses an identity that has none', () => {
      const [detect, verify] = steps(bound());
      expect(detect).toMatchObject({
        authenticator: 'idp-detect-existing-broker-user',
        requirement: 'REQUIRED',
      });
      expect(verify).toMatchObject({ authenticatorFlow: true, requirement: 'REQUIRED' });
      expect(steps(bound())).toHaveLength(2);
    });

    it('links only after the person signs in as that account: password, then the code or a passkey', () => {
      const verify = steps(bound())[1]!.flowAlias!;
      const [password, secondFactor] = steps(verify);
      expect(password).toMatchObject({
        authenticator: 'idp-username-password-form',
        requirement: 'REQUIRED',
      });
      expect(secondFactor).toMatchObject({ authenticatorFlow: true, requirement: 'CONDITIONAL' });
      expect(steps(verify)).toHaveLength(2);

      // Skipped only when a passkey signed the person in, as in the browser flow.
      const [unlessPasskey, code, none] = steps(secondFactor!.flowAlias!);
      expect(unlessPasskey).toMatchObject({
        authenticator: 'conditional-credential',
        requirement: 'REQUIRED',
      });
      expect(configOf(unlessPasskey!)).toStrictEqual({
        credentials: 'webauthn-passwordless',
        included: 'false',
      });
      // An account with a code is asked for it...
      expect(code).toMatchObject({ authenticatorFlow: true, requirement: 'CONDITIONAL' });
      expect(steps(code!.flowAlias!)).toMatchObject([
        { authenticator: 'conditional-user-configured', requirement: 'REQUIRED' },
        { authenticator: 'auth-otp-form', requirement: 'REQUIRED' },
      ]);
      // ...and one without is refused, rather than linked on its password alone.
      expect(none).toMatchObject({ authenticatorFlow: true, requirement: 'CONDITIONAL' });
      const [notAsked, deny] = steps(none!.flowAlias!);
      expect(notAsked).toMatchObject({
        authenticator: 'conditional-sub-flow-executed',
        requirement: 'REQUIRED',
      });
      expect(configOf(notAsked!)).toStrictEqual({
        flow_to_check: code!.flowAlias,
        check_result: 'not-executed',
      });
      expect(deny).toMatchObject({
        authenticator: 'deny-access-authenticator',
        requirement: 'REQUIRED',
      });
      expect(realm().localizationTexts?.['en']?.[configOf(deny!)['denyErrorMessage']!]).toMatch(
        /no one-time code yet, so Google was not linked/,
      );
    });

    it('tells an unknown Google account there is no account, and to ask whoever invited them', () => {
      // Keycloak's own message for idp-detect-existing-broker-user's refusal, overridden.
      expect(realm().localizationTexts?.['en']?.['federatedIdentityUnavailableMessage']).toMatch(
        /^There is no Knowledge Fabric account for the Google address \{0\}.*nothing was created.*Ask whoever invited you/,
      );
    });

    it('carries no identity provider, so no provider secret', () => {
      // The Google client secret never enters git: scripts/deploy/configure-google-idp.mjs
      // registers the provider on a running Keycloak from the environment.
      expect(realm().identityProviders ?? []).toStrictEqual([]);
    });

    it('is refused by commissioning when a provider runs a flow that makes accounts', () => {
      const exported = JSON.parse(readFileSync(REALM_PATH, 'utf8')) as Record<string, unknown>;
      const google = { alias: 'google', providerId: 'google', enabled: true };
      expect(
        realmPolicyWeaknesses(
          JSON.stringify({
            ...exported,
            identityProviders: [{ ...google, firstBrokerLoginFlowAlias: bound() }],
          }),
        ),
      ).toStrictEqual([]);
      expect(
        realmPolicyWeaknesses(
          JSON.stringify({
            ...exported,
            identityProviders: [{ ...google, firstBrokerLoginFlowAlias: 'first broker login' }],
          }),
        ),
      ).toStrictEqual([
        'identity provider "google"\'s first-login flow "first broker login" runs ' +
          'idp-create-user-if-unique: an external account nobody linked would get a Keycloak ' +
          'account of its own',
      ]);
      // A provider naming no flow takes the realm's.
      expect(
        realmPolicyWeaknesses(
          JSON.stringify({
            ...exported,
            firstBrokerLoginFlow: 'first broker login',
            identityProviders: [google],
          }),
        ),
      ).toHaveLength(1);
    });
  });
});

/**
 * Scoped to the `keycloak` service rather than matched against the whole file: a bare search for
 * `--import-realm` would pass if the flag appeared under any other service, which is exactly the
 * regression this is supposed to catch. Matching is tolerant of quoting and of `./` on the mount
 * source, because neither changes behaviour and a test that reddens on a cosmetic edit trains
 * people to ignore it.
 */
function keycloakService(): string {
  const compose = readFileSync(COMPOSE_PATH, 'utf8');
  // Search from `services:` onward. A bare search for `\n  keycloak:` would also match a volume
  // or network of that name under a later top-level key, and would then slice the wrong block —
  // today's volume is `keycloak-data`, but that is a coincidence to not depend on.
  const services = compose.indexOf('\nservices:');
  if (services === -1) throw new Error('no services block in docker-compose.yml');
  const start = compose.indexOf('\n  keycloak:', services);
  if (start === -1) throw new Error('no keycloak service in docker-compose.yml');
  // Ends at the next key at the same indentation — the next service, or the top-level `volumes:`.
  // A 2-space-indented comment between services would also end it early; that would under-read
  // rather than over-read, so the guards stay conservative.
  const rest = compose.slice(start + 1);
  const next = rest.search(/\n(?: {2}\S|\S)/);
  return next === -1 ? rest : rest.slice(0, next);
}

describe('compose actually imports that realm', () => {
  it('passes --import-realm to Keycloak', () => {
    expect(keycloakService()).toMatch(/command:[\s\S]*--import-realm/);
  });

  it('mounts the realm directory read-only into the import path', () => {
    // Read-only so a container cannot rewrite the committed artifact and make local drift look
    // like the checked-in truth.
    expect(keycloakService()).toMatch(
      /(?:\.\/)?deploy\/keycloak\/?:\/opt\/keycloak\/data\/import:ro/,
    );
  });

  it('scopes those assertions to the keycloak service', () => {
    // Guards the guard: if the slice above ever returned the whole file, the two tests before
    // this one would pass for the wrong reason.
    const section = keycloakService();
    expect(section).toContain('kf-keycloak');
    expect(section).not.toContain('kf-postgres');
    expect(section).not.toContain('kf-seaweedfs');
  });
});
