---
schema: oh.war/atom/v1
adr_uuid: 01a2a9e7-abbf-7d48-a51d-4fe64ef9aa44
local_alias: KF-ADR-0047
role: adr
jurisdiction: bound
order: 30
classification: public
status: proposed
decided: 2026-12-24
---

# ADR KF-0047: An assistant connects from the app, with a token that stands for its person's delegation

- **Status:** proposed 2026-12-24 (implemented as written; the owner's to accept)
- **Decision owner:** technical authority
- **Scope:** how a person's own Claude (Claude Code, Claude Desktop) reaches the hosted Knowledge
  Fabric over MCP: the token they are given, what it maps to, the server that honours it, and how
  it ends
- **Extends:** ADR 0033 (the database binds a principal only on an attestation), ADR 0035 (an agent
  acts for a named human), ADR 0039 (the first host is a VPS on a tailnet), ADR 0040 (agents
  submit; authority verifies)
- **Amends:** SAS §82 (`kf-mcp` held no database login; the hosted server holds one, confined to
  its own two tables)

## Context

The first host is reachable only on a tailnet (ADR 0039), behind nginx. The people who use it are
not technical and work on Windows. They want the assistant they already use to search and read the
record, and to submit what they capture, as themselves. Until now `kf-mcp` ran only on a
developer's machine, over stdio, fed by a token helper the developer writes (docs/agents/mcp.md):
nothing a person could set up.

Three facts constrain the design.

- **claude.ai cannot reach the host.** Custom connectors are called "from Anthropic's cloud
  infrastructure, rather than from your local device", servers behind a VPN "won't connect", and
  even Claude Desktop's remote connectors are "configured and brokered through your Claude
  account" (Anthropic help centre, article 11175166, read 2026-12-24). Only a client running on
  the person's PC reaches a tailnet address: Claude Code over Streamable HTTP with a header, and
  Claude Desktop through a local stdio bridge (`mcp-remote`) that does the same.
- **The API takes only a person's delegated token** (ADR 0033, ADR 0035): an access token of at
  most 300 s whose `sub` is the person and whose `act.client_id` equals its `azp`, a client
  declared in `org.declared_agent`. A long-lived secret the API trusted on its own would be an
  identity path around the attestor.
- **A person cannot paste a token every five minutes.** Whatever they paste must last, and must
  be revocable from the app at once.

## Decision

1. **A connection token, made in the app.** "Connect an assistant" (`/assistants`, More menu): the
   person names the connection, the app asks the realm for an offline grant to the
   `knowledge-fabric-mcp` client in the person's own browser (PKCE S256), and shows the token once,
   with the exact Claude Code command and the Claude Desktop configuration. The page lists every
   connection (name, made, last used, expires, state) with Revoke, and Renew when any is live.
   The token is `kfc_<id>_<secret>`: a 128-bit id and a 256-bit secret. It is never stored; its
   SHA-256 (domain-separated, over the id and the secret) is, and the server compares it with
   `timingSafeEqual`, the same work for an unknown id as for a wrong secret.
2. **The token stands for a delegation, never for authority.** A connection row names the person,
   the organization, the assignment and the classification ceiling chosen at sign-in, and points at
   the person's one live delegation for this client (`org.agent_delegation`): the offline refresh
   token, sealed with AES-256-GCM under a host key file, its additional data the delegation id and
   the person. Per request the server finds the connection, checks the hash, refuses it if revoked
   or expired, and uses an access token minted from the delegation — cached until 30 s before its
   300 s expiry, refreshed under a row lock so one refresh token is never used twice (Keycloak
   kills the whole session on reuse). The API then sees exactly the person's delegated token, with
   `act.client_id = knowledge-fabric-mcp`, so ADR 0035 holds unchanged: the person's role,
   clearance and grants, the agent's participation sealed on every act. Context headers the client
   sends are ignored; the connection's own are used.
3. **One delegation per person and client, shared by their connections.** A new grant replaces the
   delegation and moves every unrevoked connection of the person to it, so Renew keeps every token
   and nothing changes in Claude. A grant from another browser session ends the one it replaces.
   Revoking the last connection ends the delegation at the realm with RFC 7009 revocation, which
   ends that grant alone; the logout endpoint was measured to sign the person out of their browser
   as well, and is never used.
4. **The hosted server.** `kf-mcp --hosted`, `kf-mcp.service` on the host (its own user, hardened
   like the other units, `EnvironmentFile=/etc/kf/mcp.env`, secrets only as files), loopback port
   4310 behind nginx's `location = /mcp` (rate-limited per address, buffering off, passing the
   exact path `/mcp` whatever form the client sent it in), and a second
   loopback port 4311 that only the web application calls to list, make, renew and revoke a
   person's connections, on the person's own token (azp the web client, no `act`). It accepts
   only its public host name and loopback as `Host`, and only its public origin as `Origin`. It
   holds one database login, `kf_mcp`, which may select, insert and update the two tables and
   nothing else (no delete, no other table), and it refuses to start on a login holding more.
   Every other table it reaches through the API, as before (RQ-150, RQ-203).
5. **Refusals say what to do.** A missing, unknown, revoked or expired token is a 401 with
   `WWW-Authenticate: Bearer realm="knowledge-fabric", error="invalid_token"` and a JSON body
   whose `error` is `no_connection_token`, `invalid_connection_token`, `connection_revoked` or
   `connection_expired` and whose `message` names the page to fix it on; an unreachable realm is a 503. Failed attempts are limited per address (burst 10, 10 a minute) and use per connection
   (burst 60, 240 a minute), on top of nginx's 4 a second; management calls per person (burst
   20, 30 a minute). No token, secret or delegated credential is written to any log line; a log
   line names the connection by id. A request the server cannot route (a target no URL parser
   accepts) is that request's 404 or 500, never the process's: it routes on the raw path, and a
   listener that throws answers 500.
6. **The release ships it.** `build-release.sh` deploys `@kf/mcp`; `provision-host.sh` makes the
   user, the login, the connection key, `/etc/kf/mcp.env` and the web application's
   `KF_WEB_MCP_PUBLIC_URL`, and installs the unit without enabling it. The owner registers the
   realm client on a running realm (`scripts/deploy/register-mcp-client.mjs`), declares it
   (`kf declare-agent`), and enables the unit. The stdio and `--http` modes are unchanged.
7. **A refusal that ends a delegation commits first.** A refresh runs under the delegation's row
   lock; when the provider refuses it (`invalid_grant`) or answers for another person, the end is
   recorded and the transaction commits before the refusal is raised, so the next request does
   not ask again. A grant just redeemed is ended at the provider on every failure after it, the
   database's included, and a replaced session is ended only after the replacement commits.
   Nothing under the person's lock takes a second database connection: under a full pool that
   would wait on itself.

## Options rejected

- **MCP's own OAuth, with Keycloak as the authorization server.** Claude Code and Claude Desktop
  would each discover the realm and register themselves. Dynamic client registration would make
  every PC its own realm client, each to be declared as an agent, and Keycloak offers it and
  Client ID Metadata Documents only as experimental features; Claude Desktop's remote servers are
  brokered through Anthropic's cloud, which cannot reach the tailnet; the tokens would live in each client's store, outside
  the app's list and its Revoke; and the MCP specification forbids passing a client's token
  through to the API, so the server would still need a delegation of its own.
- **Claude Code's own OAuth, with a pre-registered realm client.** It fixes Claude Code alone,
  leaves Claude Desktop without a way in, and keeps the tokens in each PC's credential store,
  outside the app's list and its Revoke.
- **Token exchange of the person's browser token**, as the in-app agent does. An exchanged token
  cannot be refreshed offline, and dies with the browser session (30 minutes idle).
- **The API or the web application holding the delegations.** Either widens what a compromise of
  a process that already holds authority yields: the API would hold every person's refresh token
  beside `kf_app`. The MCP server holds them sealed, with a login that can read nothing else.
- **A key derived from the connection token**, so the server could not open a delegation without
  the client present. A delegation rotates on every refresh and is shared by the person's
  connections; a key per token would force a new paste at every renewal.
- **A static API key per person**, checked by the API. It is an identity path around ADR 0033's
  attestation and ADR 0035's declared agents.
- **Ending a delegation through the logout endpoint.** Measured to end the person's browser session
  too.

## How we will know

- **Keycloak, measured** (docs/deployment/identity-and-login.md, "An assistant connected from the
  app"): the committed client's offline grant has the ADR 0035 shape; `/revoke` ends one grant
  and nothing else; signing out of the app leaves a connection working; a reused refresh token
  kills the session (hence the row lock); a code from a browser session older than the offline
  maximum is answered 500 (hence `sign_in_too_old`). The decision is wrong if a later Keycloak
  changes any of these; the probe is re-run before each Keycloak upgrade.
- **`apps/mcp/src/hosted/hosted.test.ts`**: the token's shape and its constant-time compare (the
  compare is counted, and runs for an unknown id); sealing bound to its row; a revoked connection
  refused at once with a cached token; an expired or provider-ended delegation refused, and
  refreshed once for eight concurrent requests; a grant for somebody else, in a context the API
  refuses, or not offline, makes no connection and is ended; nobody lists or revokes another's
  connection; context headers are ignored; no token or credential in any log line or on stderr;
  the rate limits; `Host`, `Origin` and the path checked; a malformed request target answered
  on both listeners; a refusal's end kept (the test store rolls back what a throwing transaction
  wrote, as PostgreSQL does, and refuses a second store call under the person's lock); the grant
  ended when the database fails. Each was watched failing against a planted defect, including the
  code a security review of 2026-12-24 flagged.
- **`tests/database/agent-connection.test.ts`**: the guards (a revoked connection stays revoked,
  a context and hash never change, a connection follows its own person's delegation, one live
  delegation per person and client, a delegation ends once, a plaintext token is refused) and the
  `kf_mcp` login's exact privileges.
- **`apps/web/e2e/hosted-mcp-live.test.mjs`** in CI's live stack: a Véracier persona makes a
  connection in the app; the official MCP client finds the same exact-match total and withheld
  count the search page states for that person, with widening headers sent; reads a record; and is
  refused 401 `connection_revoked` the moment the person revokes it.
- **Use.** The decision is wrong if people on the first host cannot connect Claude from the page
  alone, or if weekly renewal (below) is more than they will do.

## What this does not decide

- How long a connection lasts. It is the realm's offline-session limits: on the committed realm 3
  days unused and 7 days at most, and a renewal needs a browser sign-in younger than 7 days, while
  a remembered device keeps its sign-in up to 30 days. Matching the two
  (`offlineSessionMaxLifespan` 30 days) is the owner's call.
- Writing from a connection beyond `AGENT_ACTS`, or trusting an assistant's submissions (the
  verification policies of ADR 0040 apply to `knowledge-fabric-mcp` like any declared agent).
- A connection per assistant client id. Every connection acts as `knowledge-fabric-mcp`; the
  ledger tells connections apart only through the server's log.
- Claude on the web and the mobile apps, which cannot reach a tailnet.

## Consequences

SAS §82 changes: the hosted `kf-mcp` holds a database login, and the capture-surface conformance
test allows `@kf/database` in its store alone, writing its two tables alone. Two tables join the
master-record boundary's exemptions and the preservation export's exclusions: a connection is
operational state, revoked and re-made at will, not a record. The realm gains a client and the
release a unit, a user and a key file; a host installed before this release needs the owner's
three steps once.
