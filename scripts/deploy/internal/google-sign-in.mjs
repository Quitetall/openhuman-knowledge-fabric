/* global fetch, URLSearchParams, AbortSignal */
// Google sign-in on a running Keycloak, made to match the committed realm.
//
// The committed realm (deploy/keycloak/knowledge-fabric-realm.json) carries everything about
// Google sign-in except the one thing git must never hold, the client secret: the first-login
// flow that never creates an account, the realm's binding of it, and the messages a person reads
// when it refuses. A realm that already exists does not re-import that file, so this module
// applies those parts through the admin API, reading them from the file rather than restating
// them, and then registers the identity provider with the client id and secret its caller read
// from the environment. See docs/deployment/identity-and-login.md, "Sign in with Google".
//
// What it never does: print, log or put in an error message a client secret or an admin
// password (every message passes through the caller's redaction as well), rewrite a first-login
// flow that already exists and differs from the committed one (it refuses and lists the
// differences), or register a provider whose first-login flow could create or auto-link an
// account.

export const REALM = 'knowledge-fabric';
export const GOOGLE_ALIAS = 'google';

/**
 * Authenticators that put an account behind an external identity without the person proving
 * they own it: one creates a Keycloak account for any unknown identity, the other links an
 * existing account on a matching email alone. A first-login flow containing either is refused.
 */
export const ACCOUNT_MAKING_AUTHENTICATORS = Object.freeze([
  'idp-create-user-if-unique',
  'idp-auto-link',
]);

/** What Keycloak 26.4 answers in place of a stored client secret. */
const MASKED_SECRET = '**********';

export class Refusal extends Error {}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One flow from a realm export, as a tree in execution order. */
function exportedFlow(realm, alias, seen = new Set()) {
  if (seen.has(alias)) throw new Refusal(`the committed realm's flow "${alias}" contains itself`);
  seen.add(alias);
  const flows = Array.isArray(realm.authenticationFlows) ? realm.authenticationFlows : [];
  const flow = flows.find((candidate) => isRecord(candidate) && candidate.alias === alias);
  if (flow === undefined) throw new Refusal(`the committed realm has no flow "${alias}"`);
  const configs = Array.isArray(realm.authenticatorConfig) ? realm.authenticatorConfig : [];
  const executions = [...(flow.authenticationExecutions ?? [])]
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
    .map((execution) => {
      if (execution.authenticatorFlow === true) {
        return {
          requirement: execution.requirement,
          flow: exportedFlow(realm, execution.flowAlias, seen),
        };
      }
      let config = null;
      if (typeof execution.authenticatorConfig === 'string') {
        const found = configs.find(
          (candidate) => candidate.alias === execution.authenticatorConfig,
        );
        if (found === undefined) {
          throw new Refusal(
            `the committed realm's flow "${alias}" names a missing config "${execution.authenticatorConfig}"`,
          );
        }
        config = { alias: found.alias, config: { ...(found.config ?? {}) } };
      }
      return { requirement: execution.requirement, authenticator: execution.authenticator, config };
    });
  return {
    alias: flow.alias,
    description: flow.description ?? '',
    providerId: flow.providerId ?? 'basic-flow',
    executions,
  };
}

/** Every authenticator a flow tree runs, subflows included. */
export function authenticatorsOf(tree) {
  return tree.executions.flatMap((execution) =>
    execution.flow === undefined ? [execution.authenticator] : authenticatorsOf(execution.flow),
  );
}

/**
 * What the committed realm says about signing in through an identity provider: the first-login
 * flow it binds, as a tree, and the realm messages it overrides. Refuses a realm whose bound flow
 * could create or auto-link an account, so a regressed file is never applied anywhere.
 */
export function committedSignIn(realm) {
  if (!isRecord(realm)) throw new Refusal('the committed realm is not a JSON object');
  const flowAlias = realm.firstBrokerLoginFlow;
  if (typeof flowAlias !== 'string' || flowAlias === '') {
    throw new Refusal('the committed realm binds no first-login flow');
  }
  const flow = exportedFlow(realm, flowAlias);
  const making = authenticatorsOf(flow).filter((id) => ACCOUNT_MAKING_AUTHENTICATORS.includes(id));
  if (making.length > 0) {
    throw new Refusal(
      `the committed first-login flow "${flowAlias}" runs ${making.join(', ')}: it could give an ` +
        'unproven external account a Keycloak account',
    );
  }
  if (!authenticatorsOf(flow).includes('idp-detect-existing-broker-user')) {
    throw new Refusal(
      `the committed first-login flow "${flowAlias}" does not look up an existing account`,
    );
  }
  const texts = isRecord(realm.localizationTexts) ? realm.localizationTexts : {};
  const localization = {};
  for (const [locale, entries] of Object.entries(texts)) {
    if (isRecord(entries) && Object.keys(entries).length > 0) localization[locale] = { ...entries };
  }
  return { flowAlias, flow, localization };
}

/**
 * The identity provider's representation. `providerId` is `google` on a host; the live browser
 * test registers an OIDC stand-in under the same alias, flow and flags, which is why the rest is
 * not specific to Google.
 */
export function identityProvider({
  clientId,
  clientSecret,
  flowAlias,
  providerId = 'google',
  displayName = 'Google',
  config = {},
}) {
  return {
    alias: GOOGLE_ALIAS,
    displayName,
    providerId,
    enabled: true,
    // Inert here, and kept on because the owner asked for it: nothing in the first-login flow
    // creates an account or verifies an email, so there is nothing for it to mark verified.
    trustEmail: true,
    // Google's tokens are not kept: Knowledge Fabric never calls Google on the person's behalf.
    storeToken: false,
    addReadTokenRoleOnCreate: false,
    authenticateByDefault: false,
    linkOnly: false,
    hideOnLogin: false,
    firstBrokerLoginFlowAlias: flowAlias,
    postBrokerLoginFlowAlias: '',
    config: {
      clientId,
      clientSecret,
      defaultScope: 'openid email profile',
      // IMPORT reads the profile only when an account is created, and none ever is. FORCE would
      // copy Google's name and email over the person's Keycloak account at every sign-in, and
      // the email is what the first-login flow finds accounts by.
      syncMode: 'IMPORT',
      ...config,
    },
  };
}

// ── the admin API ───────────────────────────────────────────────────────────────────────────

/**
 * A Keycloak admin session. `redact` is applied to every message this module builds from what
 * Keycloak answered, so a body that echoes a request cannot carry a secret out.
 */
export async function adminSession({ origin, username, password, redact, fetchImpl = fetch }) {
  const base = origin.replace(/\/+$/, '');
  const response = await fetchImpl(`${base}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username,
      password,
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Refusal(`Keycloak refused the admin credential (HTTP ${response.status})`);
  }
  const body = await response.json().catch(() => ({}));
  if (typeof body.access_token !== 'string') throw new Refusal('Keycloak returned no admin token');
  return adminClient({ origin: base, token: body.access_token, redact, fetchImpl });
}

export function adminClient({ origin, token, redact = (text) => text, fetchImpl = fetch }) {
  const base = origin.replace(/\/+$/, '');
  async function call(method, path, body, contentType = 'application/json') {
    const response = await fetchImpl(`${base}/admin${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': contentType }),
      },
      ...(body === undefined
        ? {}
        : { body: contentType === 'application/json' ? JSON.stringify(body) : body }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    let json;
    try {
      json = text === '' ? undefined : JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, json, location: response.headers.get('location') };
  }
  function failed(method, path, answer) {
    const said = isRecord(answer.json)
      ? (answer.json.errorMessage ?? answer.json.error ?? answer.json.error_description)
      : undefined;
    return new Refusal(
      redact(
        `Keycloak answered HTTP ${answer.status} to ${method} ${path}` +
          (typeof said === 'string' ? `: ${said}` : ''),
      ),
    );
  }
  async function expect(method, path, body, statuses, contentType) {
    const answer = await call(method, path, body, contentType);
    if (!statuses.includes(answer.status)) throw failed(method, path, answer);
    return answer;
  }
  return {
    get: async (path) => (await expect('GET', path, undefined, [200])).json,
    /** undefined on 404, the body otherwise. */
    find: async (path) => {
      const answer = await call('GET', path);
      if (answer.status === 404) return undefined;
      if (answer.status !== 200) throw failed('GET', path, answer);
      return answer.json;
    },
    post: (path, body) => expect('POST', path, body, [200, 201, 204]),
    put: (path, body) => expect('PUT', path, body, [200, 204]),
    putText: (path, text) => expect('PUT', path, text, [200, 204], 'text/plain'),
    delete: (path) => expect('DELETE', path, undefined, [200, 204, 404]),
  };
}

const enc = encodeURIComponent;

/** A live flow as the same tree `committedSignIn` builds, or undefined when it does not exist. */
export async function liveFlow(admin, realm, alias) {
  const flows = await admin.get(`/realms/${enc(realm)}/authentication/flows`);
  const top = (Array.isArray(flows) ? flows : []).find((flow) => flow.alias === alias);
  if (top === undefined) return undefined;
  const rows = await admin.get(
    `/realms/${enc(realm)}/authentication/flows/${enc(alias)}/executions`,
  );
  const root = {
    alias: top.alias,
    description: top.description ?? '',
    providerId: top.providerId ?? 'basic-flow',
    executions: [],
  };
  // The listing is the tree flattened depth-first, each row at its `level`.
  const stack = [root];
  for (const row of [...rows]) {
    const level = row.level ?? 0;
    stack.length = level + 1;
    const parent = stack[level];
    if (row.authenticationFlow === true) {
      const flow = {
        alias: row.displayName,
        description: row.description ?? '',
        providerId: row.providerId ?? 'basic-flow',
        executions: [],
      };
      parent.executions.push({ requirement: row.requirement, flow });
      stack.push(flow);
    } else {
      let config = null;
      if (typeof row.authenticationConfig === 'string' && row.authenticationConfig !== '') {
        const found = await admin.get(
          `/realms/${enc(realm)}/authentication/config/${enc(row.authenticationConfig)}`,
        );
        config = { alias: found.alias, config: { ...(found.config ?? {}) } };
      }
      parent.executions.push({
        requirement: row.requirement,
        authenticator: row.providerId,
        config,
      });
    }
  }
  return root;
}

/**
 * Where two flow trees differ, as readable lines. Descriptions and config aliases are labels and
 * are not compared; the order, requirement and authenticator of every step, and every config
 * value, are.
 */
export function flowDifferences(want, have, path = want.alias) {
  const lines = [];
  if (want.alias !== have.alias) lines.push(`${path}: named "${have.alias}", not "${want.alias}"`);
  if (want.providerId !== have.providerId) {
    lines.push(`${path}: is a ${have.providerId}, not a ${want.providerId}`);
  }
  const count = Math.max(want.executions.length, have.executions.length);
  for (let index = 0; index < count; index += 1) {
    const w = want.executions[index];
    const h = have.executions[index];
    const at = `${path} step ${index + 1}`;
    if (w === undefined) {
      lines.push(`${at}: an extra ${h.flow?.alias ?? h.authenticator}`);
      continue;
    }
    if (h === undefined) {
      lines.push(`${at}: missing ${w.flow?.alias ?? w.authenticator}`);
      continue;
    }
    if (w.requirement !== h.requirement) {
      lines.push(`${at}: ${h.requirement}, not ${w.requirement}`);
    }
    if ((w.flow === undefined) !== (h.flow === undefined)) {
      lines.push(
        `${at}: ${h.flow?.alias ?? h.authenticator}, not ${w.flow?.alias ?? w.authenticator}`,
      );
      continue;
    }
    if (w.flow !== undefined) {
      lines.push(...flowDifferences(w.flow, h.flow, `${path} > ${w.flow.alias}`));
      continue;
    }
    if (w.authenticator !== h.authenticator) {
      lines.push(`${at}: ${h.authenticator}, not ${w.authenticator}`);
    }
    const wc = w.config?.config ?? {};
    const hc = h.config?.config ?? {};
    for (const key of new Set([...Object.keys(wc), ...Object.keys(hc)])) {
      if (wc[key] !== hc[key]) {
        lines.push(
          `${at} (${w.authenticator}) config ${key}: ${JSON.stringify(hc[key] ?? null)}, not ` +
            JSON.stringify(wc[key] ?? null),
        );
      }
    }
  }
  return lines;
}

async function directChildren(admin, realm, alias) {
  const rows = await admin.get(
    `/realms/${enc(realm)}/authentication/flows/${enc(alias)}/executions`,
  );
  return rows.filter((row) => (row.level ?? 0) === 0).sort((a, b) => a.index - b.index);
}

async function addExecutions(admin, realm, parent, executions) {
  for (const [position, execution] of executions.entries()) {
    const base = `/realms/${enc(realm)}/authentication/flows/${enc(parent)}/executions`;
    if (execution.flow !== undefined) {
      await admin.post(`${base}/flow`, {
        alias: execution.flow.alias,
        description: execution.flow.description,
        provider: 'registration-page-form',
        type: execution.flow.providerId,
      });
    } else {
      await admin.post(`${base}/execution`, { provider: execution.authenticator });
    }
    // Added to an empty flow in order, so the step just added is the one at this position.
    const row = (await directChildren(admin, realm, parent))[position];
    if (row === undefined) {
      throw new Refusal(`Keycloak did not list the step just added to "${parent}"`);
    }
    await admin.put(base, { ...row, requirement: execution.requirement });
    if (execution.config !== null && execution.config !== undefined) {
      await admin.post(`/realms/${enc(realm)}/authentication/executions/${enc(row.id)}/config`, {
        alias: execution.config.alias,
        config: execution.config.config,
      });
    }
    if (execution.flow !== undefined) {
      await addExecutions(admin, realm, execution.flow.alias, execution.flow.executions);
    }
  }
}

async function createFlow(admin, realm, tree) {
  await admin.post(`/realms/${enc(realm)}/authentication/flows`, {
    alias: tree.alias,
    description: tree.description,
    providerId: tree.providerId,
    topLevel: true,
    builtIn: false,
  });
  await addExecutions(admin, realm, tree.alias, tree.executions);
}

/** The fields of `want` that `have` does not match; the client secret is never compared. */
export function providerDifferences(want, have) {
  const lines = [];
  for (const [key, value] of Object.entries(want)) {
    if (key === 'config') continue;
    if ((have[key] ?? '') !== value) {
      lines.push(`${key}: ${JSON.stringify(have[key] ?? null)}, not ${JSON.stringify(value)}`);
    }
  }
  for (const [key, value] of Object.entries(want.config ?? {})) {
    if (key === 'clientSecret') continue;
    const current = have.config?.[key];
    if (current !== value) {
      // The client id is compared but not shown: it is read from the secrets store like the
      // secret, and stays out of output for the same reason.
      lines.push(
        key === 'clientId'
          ? 'config clientId: differs from KF_GOOGLE_OAUTH_CLIENT_ID'
          : `config ${key}: ${JSON.stringify(current ?? null)}, not ${JSON.stringify(value)}`,
      );
    }
  }
  return lines;
}

/**
 * Make the live realm match: the committed first-login flow (created when absent, refused when
 * present and different), the committed messages, the realm's binding, and the provider.
 * Returns what it changed (or would change, with `dryRun`) as lines for the operator.
 */
export async function applyGoogleSignIn({
  admin,
  realm = REALM,
  committed,
  provider,
  dryRun = false,
  replaceSecret = false,
}) {
  const changes = [];
  const r = `/realms/${enc(realm)}`;
  if (
    authenticatorsOf(committed.flow).some((id) => ACCOUNT_MAKING_AUTHENTICATORS.includes(id)) ||
    provider.firstBrokerLoginFlowAlias !== committed.flowAlias
  ) {
    throw new Refusal('the provider must be bound to the committed first-login flow');
  }

  // 1. The first-login flow.
  const existing = await liveFlow(admin, realm, committed.flowAlias);
  if (existing === undefined) {
    changes.push(`first-login flow "${committed.flowAlias}": created from the committed realm`);
    if (!dryRun) await createFlow(admin, realm, committed.flow);
  } else {
    const differences = flowDifferences(committed.flow, existing);
    if (differences.length > 0) {
      throw new Refusal(
        `the realm already has a first-login flow "${committed.flowAlias}" that differs from ` +
          `the committed one; nothing was changed. Compare it in the admin console:\n  ` +
          differences.join('\n  '),
      );
    }
  }

  // 2. The messages a person reads when the flow refuses.
  for (const [locale, entries] of Object.entries(committed.localization)) {
    const current = (await admin.find(`${r}/localization/${enc(locale)}`)) ?? {};
    for (const [key, text] of Object.entries(entries)) {
      if (current[key] === text) continue;
      changes.push(`message ${locale}/${key}: ${current[key] === undefined ? 'added' : 'updated'}`);
      if (!dryRun) await admin.putText(`${r}/localization/${enc(locale)}/${enc(key)}`, text);
    }
  }

  // 3. The realm's own binding, so a provider added later through the console gets the same
  //    flow by default. A whole-representation PUT: Keycloak 26.4 ignores some fields in a
  //    partial one and still answers 204.
  const realmRepresentation = await admin.get(r);
  if (realmRepresentation.firstBrokerLoginFlow !== committed.flowAlias) {
    changes.push(
      `realm first-login flow: "${realmRepresentation.firstBrokerLoginFlow}" -> "${committed.flowAlias}"`,
    );
    if (!dryRun) {
      await admin.put(r, { ...realmRepresentation, firstBrokerLoginFlow: committed.flowAlias });
    }
  }

  // 4. The identity provider.
  const instance = `${r}/identity-provider/instances/${enc(provider.alias)}`;
  const current = await admin.find(instance);
  if (current === undefined) {
    changes.push(`identity provider "${provider.alias}": created`);
    if (!dryRun) await admin.post(`${r}/identity-provider/instances`, provider);
  } else {
    if (current.providerId !== provider.providerId) {
      throw new Refusal(
        `the realm already has an identity provider "${provider.alias}" of type ` +
          `${current.providerId}, not ${provider.providerId}; nothing was changed to it`,
      );
    }
    const differences = providerDifferences(provider, current);
    if (differences.length > 0 || replaceSecret) {
      changes.push(
        `identity provider "${provider.alias}": updated` +
          (differences.length > 0 ? ` (${differences.join('; ')})` : '') +
          (replaceSecret ? ' (client secret replaced)' : ''),
      );
      if (!dryRun) {
        await admin.put(instance, {
          ...current,
          ...provider,
          internalId: current.internalId,
          config: {
            ...current.config,
            ...provider.config,
            // The masked value tells Keycloak to keep the secret it holds.
            clientSecret: replaceSecret ? provider.config.clientSecret : MASKED_SECRET,
          },
        });
      }
    }
  }

  if (!dryRun) await verifyGoogleSignIn({ admin, realm, committed, provider });
  return changes;
}

/** Read everything back; refuse when the realm does not now say what was applied. */
export async function verifyGoogleSignIn({ admin, realm = REALM, committed, provider }) {
  const r = `/realms/${enc(realm)}`;
  const problems = [];
  const flow = await liveFlow(admin, realm, committed.flowAlias);
  if (flow === undefined) problems.push(`no first-login flow "${committed.flowAlias}"`);
  else problems.push(...flowDifferences(committed.flow, flow));
  const realmRepresentation = await admin.get(r);
  if (realmRepresentation.firstBrokerLoginFlow !== committed.flowAlias) {
    problems.push(`the realm binds "${realmRepresentation.firstBrokerLoginFlow}"`);
  }
  for (const [locale, entries] of Object.entries(committed.localization)) {
    const current = (await admin.find(`${r}/localization/${enc(locale)}`)) ?? {};
    for (const [key, text] of Object.entries(entries)) {
      if (current[key] !== text) problems.push(`message ${locale}/${key} is not the committed one`);
    }
  }
  const current = await admin.find(`${r}/identity-provider/instances/${enc(provider.alias)}`);
  if (current === undefined) problems.push(`no identity provider "${provider.alias}"`);
  else problems.push(...providerDifferences(provider, current));
  if (problems.length > 0) {
    throw new Refusal(
      `read back, the realm does not say what was applied:\n  ${problems.join('\n  ')}`,
    );
  }
}
