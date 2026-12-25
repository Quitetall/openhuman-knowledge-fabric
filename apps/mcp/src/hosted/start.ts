/**
 * Assemble `kf-mcp --hosted` from its configuration (KF-ADR-0047): the database login, the sealing
 * key, the agent client, the realm's keys, and the two listeners.
 *
 * The database login must hold `kf_mcp` and nothing else of this system's: a login that could also
 * read records (kf_app) or attest (kf_attestor) would make this process a second place a person is
 * bound, which is exactly what reaching the API over HTTP avoids (`../api.ts`).
 */

import { readFileSync, statSync } from 'node:fs';
import { createPool, withTransaction, type Pool } from '@kf/database';
import type { HostedConfig } from '../config.js';
import { FabricApi } from '../api.js';
import { connectionBroker } from './broker.js';
import { discoverProvider, keycloakProvider } from './identity.js';
import { connectionManager, type ContextCheck } from './manage.js';
import { personVerifier } from './person.js';
import { tokenBuckets } from './rate-limit.js';
import { readConnectionKey, sealerFromKey } from './sealing.js';
import { startHosted, stderrHostedLog, type HostedLog, type HostedServers } from './server.js';
import { pgConnectionStore } from './store.js';

export class HostedRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HostedRefused';
  }
}

/** An owner-only secret file's single line. */
export function readSecretFile(path: string, what: string): string {
  let info;
  try {
    info = statSync(path);
  } catch {
    throw new HostedRefused(`${what} (${path}) cannot be read`);
  }
  if ((info.mode & 0o077) !== 0) {
    throw new HostedRefused(`${what} (${path}) is readable by others; chmod 600 it`);
  }
  const value = readFileSync(path, 'utf8').trim();
  if (value === '') throw new HostedRefused(`${what} (${path}) is empty`);
  return value;
}

/** The roles of this system the login holds, beyond itself. */
export async function loginRoles(pool: Pool): Promise<string[]> {
  return withTransaction(pool, async (tx) => {
    const rows = await tx.query<{ role: string }>(
      `select r.rolname::text as role from pg_roles r
        where r.rolname <> current_user and pg_has_role(current_user, r.oid, 'MEMBER')
          and (r.rolname like 'kf\\_%' or r.rolsuper or r.rolbypassrls)
        order by 1`,
    );
    const owns = await tx.one<{ owns: boolean; superuser: boolean; bypass: boolean }>(
      `select exists (select from pg_class c join pg_namespace n on n.oid = c.relnamespace
                       where n.nspname not in ('pg_catalog', 'information_schema')
                         and n.nspname !~ '^pg_' and pg_has_role(current_user, c.relowner, 'MEMBER')) as owns,
              (select rolsuper from pg_roles where rolname = current_user) as superuser,
              (select rolbypassrls from pg_roles where rolname = current_user) as bypass`,
    );
    return [
      ...rows.map((row) => row.role),
      ...(owns.owns ? ['(a table owner)'] : []),
      ...(owns.superuser ? ['(superuser)'] : []),
      ...(owns.bypass ? ['(bypassrls)'] : []),
    ];
  });
}

export function apiContextCheck(apiUrl: URL, fetchImpl: typeof fetch = fetch): ContextCheck {
  return async (accessToken, context) => {
    const api = new FabricApi(
      {
        apiUrl,
        tokens: { describe: 'connection', token: () => Promise.resolve(accessToken) },
        organizationId: context.organizationId,
        actingRoleId: context.actingRoleId,
        classification: context.classification,
      },
      fetchImpl,
    );
    // The call the web application confirms a chosen context with (`confirmContextWithApi`): the
    // API binds the person, the assignment, the organization and the ceiling, or refuses.
    const answer = await api.call('GET', '/documents');
    if (answer.status >= 200 && answer.status < 300) return 'confirmed';
    if (answer.status === 401 || answer.status === 403 || answer.status === 404) return 'refused';
    return 'unavailable';
  };
}

export async function startHostedFromConfig(
  config: HostedConfig,
  log: HostedLog = stderrHostedLog,
): Promise<HostedServers> {
  const sealer = sealerFromKey(readConnectionKey(config.connectionKeyFile));
  const pool = createPool({
    connectionString: readSecretFile(config.databaseUrlFile, 'the database connection string'),
    maxConnections: 8,
  });
  const extra = (await loginRoles(pool)).filter((role) => role !== 'kf_mcp');
  if (extra.length > 0) {
    await pool.end();
    throw new HostedRefused(
      `the database login holds more than kf_mcp (${extra.join(', ')}): it could read or bind ` +
        'what only the API may',
    );
  }
  const endpoints = await discoverProvider(config.issuer);
  // Read again on every use, so a rotated secret needs a restart of nothing.
  const clientSecret = () => readSecretFile(config.clientSecretFile, 'the agent client secret');
  clientSecret();
  const identity = keycloakProvider({ endpoints, clientId: config.clientId, clientSecret });
  const store = pgConnectionStore(pool);
  const manageUrl = new URL('/assistants', config.webOrigin).toString();
  const broker = connectionBroker({ store, sealer, identity, manageUrl });
  const manager = connectionManager({
    store,
    sealer,
    identity,
    broker,
    agentClientId: config.clientId,
    checkContext: apiContextCheck(config.apiUrl),
  });
  const person = personVerifier({
    issuer: config.issuer,
    webClientId: config.webClientId,
    keys: new URL(endpoints.jwksUri),
  });
  return startHosted({
    apiUrl: config.apiUrl,
    publicHostname: config.publicOrigin.hostname,
    broker,
    manager,
    person,
    // A tool call is one request; an agent working hard makes a few a second.
    perConnection: tokenBuckets({ burst: 60, perMinute: 240 }),
    failedPerAddress: tokenBuckets({ burst: 10, perMinute: 10 }),
    // A person's page lists, makes, renews and revokes: a handful a minute is generous.
    managePerSubject: tokenBuckets({ burst: 20, perMinute: 30 }),
    log,
    httpPort: config.httpPort,
    managePort: config.managePort,
  });
}
