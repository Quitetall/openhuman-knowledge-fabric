# The KF MCP server

`apps/mcp` (`kf-mcp`) lets an agent — Claude Code, Claude Desktop, LAMU, Codex — read and write the
Fabric for one named person, over that person's delegated token ([ADR 0035](../decisions/0035-an-agent-acts-for-a-named-human.md)),
under the rule [ADR 0040](../decisions/0040-the-experience-scope-is-the-product.md) records:
**agents submit; authority verifies** (SAS §24B, KF-SAS-RQ-263 to RQ-266).

It runs two ways:

- **Hosted**, the way people use it ([KF-ADR-0047](../decisions/0047-an-assistant-connects-from-the-app.md)):
  `kf-mcp --hosted` runs on the Knowledge Fabric host behind `https://<host>/mcp`, for everybody.
  A person makes a connection in the app (**More → Connect an assistant**) and pastes what the
  page gives into Claude. Steps below, for Windows.
- **On your own machine**, for developers: `kf-mcp` over stdio, from a checkout, with a token
  source you provide ([For developers](#for-developers-kf-mcp-on-your-own-machine)).

It holds no authority of its own (KF-SAS-RQ-150). Every tool call is one call to the Fabric API
with the person's token; the API identifies the caller through `kf-attestor` as it identifies the
web application's, and the database binds the person and seals the agent's participation from the
attestation. The hosted server keeps one database login, `kf_mcp`, which reaches only its two
tables of connections and delegations (`org.agent_connection`, `org.agent_delegation`): a
connection token is stored only as a hash, and the person's delegation only sealed. It logs tool
names, outcomes, refusal codes and connection ids, never a token.

## Tools

| Tool               | What it does                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| `search`           | Fused, lexical and semantic rankings over what the person may read, and `withheldCount`          |
| `read_record`      | One record's Object View, labelled verified or UNVERIFIED (compiles a stale master record first) |
| `master_record`    | The person's master record (their scope, compiled)                                               |
| `context_retrieve` | The context source's retrieval: SourceRefs, no text                                              |
| `context_read`     | One SourceRef's text, re-checked against current authority                                       |
| `list_actions`     | The closed list of acts this agent may write, their fields, and how each lands                   |
| `draft_act`        | The form a person would fill for one act, filled; writes nothing (RQ-266)                        |
| `submit_act`       | Writes one act from the closed list (below)                                                      |
| `list_needs_you`   | What waits on the person: records to verify, their agents' submissions, proposals                |
| `items`            | A work list, a line per item; `full: true` adds location, evidence, close, latest (ADR 0044)     |
| `item`             | One work item (`KEY-N`): its fields and its history as sentences                                 |
| `items_post`       | Many work-item operations in one call, in the post grammar: file, assign, note, close, reopen    |
| `items_report`     | A work list's status, written for a newcomer (markdown)                                          |

The four work-item tools answer in the same short lines `kf items` prints, not JSON: an agent pays
for every token it reads. `items_post` sends its lines to `POST /work-lists/:key/post`, which applies
each as its own act (`open_work_item`, `update_work_item`, `close_work_item`, `reopen_work_item`,
all on `AGENT_ACTS`): the person's act with the agent's participation. Its answer ends with the
list after the post in one line (`SOMA: 12 open (A 4 · B 6 · C 2) · 3 closed`), so no `items` call
is needed just to see where the list stands. Its description
carries the grammar (`HELP_TEXT` in `@kf/work-post`), so the tool list alone teaches it. None needs
`KF_ACTING_ROLE`: the work-item routes use the person's only assignment, as capture does.

### What an agent can write

Only the acts in `AGENT_ACTS` (`packages/domain/src/agent-acts.ts`); the act name is a schema enum,
so anything else is refused before a request is sent (KF-SAS-RQ-020).

- **Submitted** — `record_observation`, `propose_decision`, `create_initiative`,
  `withdraw_observation`: performed for the person, recorded as **their act with the agent's
  participation**, and **UNVERIFIED** until a person with authority verifies it from Needs you —
  or a verification policy in force for that record kind, act and agent verifies it on arrival, in
  which case the answer names the policy.
- **Submitted, credits nothing** — `submit_qualification_evidence`: names a record as evidence for
  a requirement of the person's own qualification record (the database refuses anyone else's,
  KF-QUAL-031). A reviewer decides from Needs you. Crediting and accepting are on no agent's list,
  and the database refuses an agent that tries (KF-QUAL-011).
- **Submitted, through `items_post`** — `open_work_item`, `update_work_item`, `close_work_item`,
  `reopen_work_item` (ADR 0044): the person's act with the agent's participation, unverified like
  any other. `create_work_list` is not on the list: a person creates a list, and the database
  refuses an agent that tries (KF-WORK-001).
- **Proposed** — `promote_observation`, `accept_decision`, `reject_decision` (institutional, ADR
  0016 `requires: act`): recorded as a proposal and **not performed**. It waits in the person's
  Needs you; only they perform it, on their own token, with every check run at that moment.

The agent cannot verify, confirm a proposal, set a verification policy, or perform an
institutional act. The API refuses an agent's token each of these by name (`agent_cannot_answer`),
and the database refuses them again (`KF-AGENT-001`, `KF-AGENT-002`), so none is reachable around
this server either.

## Connect Claude to the hosted Knowledge Fabric (Windows)

You need a Windows PC that is on the company's private network (Tailscale shows it connected), the
Fabric's address (for example `https://kf-vps-1.taildf1017.ts.net`), and Claude Code or Claude
Desktop.

**Claude on the web (claude.ai), the Claude mobile apps, and Claude Desktop's own "Add custom
connector" cannot reach it.** Anthropic's help centre says so: "Claude connects to your remote MCP
server from Anthropic's cloud infrastructure, rather than from your local device", servers "behind
a VPN … won't connect", and "Even though Cowork and Claude Desktop run on your computer, remote
connectors are configured and brokered through your Claude account"
([Get started with custom connectors using remote MCP](https://support.claude.com/en/articles/11175166)).
Knowledge Fabric is on a private network, so Claude must connect from your own PC, as below.

### 1. Make a connection in the app

1. Open Knowledge Fabric in your browser and sign in.
2. Open **More → Connect an assistant**.
3. Give the connection a name you will recognise later, such as `Claude on my laptop`, and choose
   **Make connection token**. If your sign-in has lapsed, the sign-in page asks you to sign in
   again first.
4. The page shows a **connection token** once, with the exact setup for Claude Code and Claude
   Desktop. Copy what you need now: the token is not shown again. Lost it? Revoke that connection
   and make another.

The connection works as you, in the role and at the classification ceiling you are signed in with
when you make it; to connect in another role, switch role first. Whatever the assistant does is
recorded as your act, with the participation of the assistant client (`knowledge-fabric-mcp`).
It can never see or do more than you can.

### 2a. Claude Code

Open **PowerShell** (Start menu, type `PowerShell`) and paste the command the page gave you. It
looks like this, with your Fabric's address and your token:

```powershell
claude mcp add --transport http --scope user knowledge-fabric https://<fabric address>/mcp --header "Authorization: Bearer <connection token>"
```

`claude mcp list` then shows `knowledge-fabric` as connected, and `/mcp` inside Claude Code lists
its tools. `--scope user` makes it available in every folder you open with Claude Code.

### 2b. Claude Desktop

Claude Desktop starts local servers itself, so it reaches the Fabric through a small bridge,
[`mcp-remote`](https://www.npmjs.com/package/mcp-remote), which runs on your PC.

1. Install **Node.js LTS** from [nodejs.org](https://nodejs.org/) (the Windows installer, with
   its defaults). Claude Desktop runs the bridge with the Node.js installed on your PC.
2. Open Claude Desktop's **Settings** from its application menu (not your Claude account's
   settings), then **Developer → Edit Config**. This opens
   `%APPDATA%\Claude\claude_desktop_config.json`.
3. Paste the setup the page gave you. If the file already lists other servers, add the
   `knowledge-fabric` entry inside its `mcpServers` instead of replacing the file. It looks like
   this:

```json
{
  "mcpServers": {
    "knowledge-fabric": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote@0.18.4",
        "https://<fabric address>/mcp",
        "--transport",
        "http-only",
        "--no-oauth",
        "--header",
        "Authorization:${KF_AUTH_HEADER}"
      ],
      "env": {
        "KF_AUTH_HEADER": "Bearer <connection token>"
      }
    }
  }
}
```

4. Save the file, **quit Claude Desktop completely** and open it again (closing the window may not
   be enough: if its icon is still by the clock, right-click it and quit). The Fabric's tools are
   then listed from the **+** button at the bottom left of the message box, under **Connectors**.

The token sits in `env`, and the header argument has no space around its colon, because Claude
Desktop on Windows does not quote spaces in `args` when it starts `npx` (the `mcp-remote` README).
If the tools do not appear, Claude Desktop's logs are in `%APPDATA%\Claude\logs`
(`mcp-server-knowledge-fabric.log`).

### When it stops working

Every refusal says what to do. The ones you may meet:

| The assistant reports        | What it means, and what to do                                                                                     |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `connection_revoked` (401)   | The connection was revoked in the app. Make a new one and paste its setup.                                        |
| `connection_expired` (401)   | It went unused for some days, or its sign-in reached its limit. **Renew my connections** on the page: same token. |
| `invalid_connection_token`   | The token is not one of yours, or was pasted incompletely. Paste the page's setup again.                          |
| `identity_unavailable` (503) | The sign-in service did not answer. Try again in a minute.                                                        |
| `rate_limited` (429)         | Too many calls at once. Wait a little.                                                                            |

A connection lapses after a few days unused, and in any case some days after the sign-in that made
it (the realm's offline-session limits; on the committed realm 3 days unused and 7 days at most).
Renewing signs you in again and keeps every token, so nothing changes in Claude. If renewing is
refused because your sign-in is too old, your browser sign-in is older than that limit: sign out, sign in
again, and renew.

**Revoke** on the page stops a connection at once: its next request is refused. Signing out of
the app does not end your connections.

## On the host (owner)

A release ships the hosted server (`/opt/kf/apps/mcp`, `scripts/deploy/build-release.sh`), and
`scripts/deploy/provision-host.sh` makes what it needs on the host. On a host that already runs
the Fabric, install the release with `install-release.sh` and apply its migrations first, then
take the provisioner's MCP steps alone (the full run is never applied to kf-vps-1):

```sh
sudo /opt/kf/scripts/deploy/provision-host.sh --only mcp --check   # changes nothing; lists what it lacks
sudo /opt/kf/scripts/deploy/provision-host.sh --only mcp
```

`--only mcp` is the full run's MCP steps, in the full run's order, and no other:

| Step           | What it makes                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| Account        | `kf-mcp`, once                                                                                               |
| Directory      | `/etc/kf/mcp`, `0750 root:kf-mcp`                                                                            |
| Settings       | `/etc/kf/mcp.env` from `mcp.env.example`, `0640 root:kf-mcp`                                                 |
| Their values   | `OIDC_ISSUER` from `/etc/kf/api.env`; on a tailnet host `KF_MCP_PUBLIC_ORIGIN`; each only over a placeholder |
| Unit           | `kf-mcp.service`, copied when missing or different, never enabled                                            |
| Connection key | `/etc/kf/mcp/connection-key`, 32 random bytes as base64, `0600 kf-mcp`; never replaced                       |
| Database       | on this host's own cluster, `kf_mcp_login` holding `kf_mcp` only, and `/etc/kf/mcp/database-url`             |
| Web            | on a tailnet host, `KF_WEB_MCP_PUBLIC_URL` in `/etc/kf/web.env`, which turns the app's page on               |
| nginx          | on a tailnet host, the `/mcp` location to the unit's loopback port and its `kf_mcp` rate zone (below)        |

No other account, directory, setting, secret, unit, login or role is created, changed or reported,
and `--check` lists only these. Two things it needs and may not make it names instead:
`kf-alert@.service` absent (the unit `kf-mcp` sends its failures to), and the `kf_mcp` role absent
(this release's migrations create it). Any other `--only` value, a list, or a second `--only` is
refused with exit 64 before anything is read. Run it from `/opt/kf`: it installs the unit and
renders nginx from the release it runs from.

**nginx.** The full run replaces the site whenever it differs from the release's rendering.
`--only mcp` replaces it only when the `/mcp` lines are the whole difference, so the write adds
them and changes nothing a person set. If the site differs in anything else (a hand edit the
template does not carry, an older template), it is left as it is: the report names it as a
person's step and prints the difference and the exact lines to add, and once they are in the file
as printed, `--check` stops naming it. nginx reads the site at step 3's reload, after `nginx -t`.

`/etc/kf/mcp/client-secret` is left empty, owner-only, for step 1. Three steps are the owner's,
once:

1. **The realm client.** A realm imported before this release has no `knowledge-fabric-mcp`
   client, and a running realm never re-imports `deploy/keycloak/knowledge-fabric-realm.json`.
   Register it, which also writes its secret where the unit reads it:

   ```sh
   sudo node /opt/kf/scripts/deploy/register-mcp-client.mjs \
     --issuer https://<host>:8444/realms/knowledge-fabric \
     --redirect https://<host>/assistants/callback \
     --secret-file /etc/kf/mcp/client-secret --owner kf-mcp
   ```

   It asks for the Keycloak administrator's password and prints neither it nor the secret.

2. **Declare the client** as an agent ([ADR 0035](../decisions/0035-an-agent-acts-for-a-named-human.md)),
   over the owner credential, as yourself:

   ```sh
   kf declare-agent --client knowledge-fabric-mcp --declared-by <your person uuid> \
     --reason 'people connect Claude from the app (KF-ADR-0047)'
   ```

3. **Start it**, and restart the web application so it offers the page:

   ```sh
   sudo systemctl enable --now kf-mcp
   sudo systemctl restart kf-web
   sudo nginx -t && sudo systemctl reload nginx
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<host>/mcp   # 401: up, and refusing strangers
   ```

`kf-mcp` refuses to start on a login that holds more than `kf_mcp`, on a connection key or client
secret anyone else can read, and on any inline token variable. Its settings are in
`apps/mcp/src/config.ts` (`loadHostedConfig`): `KF_API_URL`, `KF_MCP_HTTP_PORT` (default 4310,
what nginx proxies to), `KF_MCP_MANAGE_PORT` (default 4311, loopback, for the web application only),
`KF_MCP_PUBLIC_ORIGIN`, `KF_MCP_WEB_ORIGIN`, `OIDC_ISSUER`, `KF_MCP_CLIENT_ID`,
`KF_MCP_WEB_CLIENT_ID`, `KF_MCP_CLIENT_SECRET_FILE`, `KF_MCP_CONNECTION_KEY_FILE` and
`DATABASE_URL_FILE`. `docs/deployment/identity-and-login.md` ("An assistant connected from the
app") records the realm client and what was measured on Keycloak.

## For developers: kf-mcp on your own machine

The stdio server runs on the agent's machine, from a checkout of this repository, for one person
and a token source you provide. A host release ships only the hosted server above.

### 1. Declare the agent (owner)

Each agent is its own OAuth client in the realm, with standard token exchange on and a mapper that
stamps `act.client_id` with its own id (`docs/deployment/identity-and-login.md`, "Using it —
derived"). On the Véracier fixture, `node fixtures/veracier/stack/agent-client.mjs <client-id>`
registers one and writes its secret owner-only under the stack's state directory. Then declare it
to the Fabric, over the owner credential:

```sh
pnpm kf:declare-agent --client <client-id> --declared-by <your person uuid> \
  --reason 'Claude Code on my workstation drafts and captures for me'
```

### 2. Give the server a token source — never an inline token

The delegated token lives at most the realm's access-token lifespan (≤ 300 s, KF-SAS-RQ-241), so the
server asks for it on every call. Configure exactly one of:

- `KF_MCP_TOKEN_FILE` — a file holding the token, mode `0600`, owned by you; re-read on every call,
  so a helper only has to rewrite it. A file anyone else can read is refused.
- `KF_MCP_TOKEN_COMMAND` — a command that prints a fresh token on stdout, run by `/bin/sh -c`
  (20 s timeout) when the last one is within 30 s of expiry (like a git credential helper). Keep
  the agent client's secret where the command can read it and nothing else can — for example
  `secrets run -- …`.

Knowledge Fabric ships no token helper: you write one. It is the step-3 `curl` of
`docs/deployment/identity-and-login.md` ("Using it — derived") with the person's own access token
as `subject_token`, printing the response's `access_token`. There is deliberately no variable that
takes a token's value: `KF_MCP_TOKEN` and `KF_TOKEN` make the server refuse to start.

The other variables (`apps/mcp/src/config.ts`): `KF_API_URL` (loopback http, or https; default
`http://127.0.0.1:4000`), `KF_ORGANIZATION` (uuid, required), `KF_ACTING_ROLE` (the assignment uuid
you act under; optional for capture, which derives the person's only one, and required for
everything else the API binds), `KF_CLASSIFICATION` (the ceiling asked for: `public`, `internal`,
`confidential` or `restricted`, default `internal`; the database clamps it to your clearance) and,
with `--http`, `KF_MCP_HTTP_PORT`.

### 3. Register it with the client

Build it once in the checkout:

```sh
pnpm install --frozen-lockfile
pnpm --filter @kf/mcp... build
```

The entry point is then `<checkout>/apps/mcp/dist/main.js` (`kf-mcp`, `apps/mcp/package.json`).
Below, `/home/<you>/Projects/KnowledgeFabric/code` stands for the checkout; use your own path.

**Claude Code** (`.mcp.json` in a project, or `claude mcp add-json`):

```json
{
  "mcpServers": {
    "knowledge-fabric": {
      "command": "node",
      "args": ["/home/<you>/Projects/KnowledgeFabric/code/apps/mcp/dist/main.js"],
      "env": {
        "KF_API_URL": "http://127.0.0.1:4000",
        "KF_ORGANIZATION": "<organization uuid>",
        "KF_ACTING_ROLE": "<assignment uuid>",
        "KF_CLASSIFICATION": "confidential",
        "KF_MCP_TOKEN_FILE": "/home/<you>/.local/state/kf/agent-token"
      }
    }
  }
}
```

**LAMU** (`~/.config/lamu/mcp-servers.yaml`, or `$XDG_CONFIG_HOME/lamu/mcp-servers.yaml` when
`XDG_CONFIG_HOME` is set; LAMU ADR 0063). `lamu mcp stdio`, LAMU's MCP server, the command an MCP
client runs (`lamu init --claude-code` or `--codex` registers it), reads the file at startup,
spawns each server over stdio and puts its tools behind its own, namespaced `<server>__<tool>`
(here `knowledge-fabric__search` and so on):

```yaml
servers:
  knowledge-fabric:
    command: node
    args: [/home/<you>/Projects/KnowledgeFabric/code/apps/mcp/dist/main.js]
    env:
      KF_API_URL: http://127.0.0.1:4000
      KF_ORGANIZATION: <organization uuid>
      KF_ACTING_ROLE: <assignment uuid>
      KF_MCP_TOKEN_COMMAND: secrets run -- <your token helper>
```

An `env` value may be `${VAR}`, read from `lamu mcp stdio`'s own environment. Leave `sandbox` off
(the default): a sandboxed downstream server gets no network, so it cannot reach `KF_API_URL`.
`lamu mcp list` shows the entry. `lamu mcp list --probe` does not check it: the probe starts the
command without the entry's `env`, so kf-mcp refuses to start and the entry shows `✗`. Check it
where it runs instead: when `lamu mcp stdio` starts it writes
`lamu aggregator: N proxied tool(s) from downstream servers` to stderr, and the client's tool list
then includes `knowledge-fabric__search`. `lamu mcp add --from-claude` copies `~/.claude.json`'s
servers into this file but not their `env`, so add the variables above by hand after importing.

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.knowledge-fabric]
command = "node"
args = ["/home/<you>/Projects/KnowledgeFabric/code/apps/mcp/dist/main.js"]
env = { KF_ORGANIZATION = "<organization uuid>", KF_ACTING_ROLE = "<assignment uuid>", KF_MCP_TOKEN_FILE = "/home/<you>/.local/state/kf/codex-token" }
```

Each agent should be a different declared client, so the ledger says which one acted.

This section once pointed every client at `/opt/kf/current/apps/mcp/dist/main.js`, a path no host
has (the live release is `/opt/kf`); gave LAMU a TOML `[mcp.servers.…]` table, which LAMU does not
read; and named a `kf-agent-token` command that does not exist.
`tests/deployment/mcp-configuration-doc.test.ts` now holds the snippets to the code.

Until 2027-01-01 the LAMU entry named LAMU's commands as they were before its command line changed
on 2026-12-22 (LAMU `main` at `c81bf31d`): `lamu start`, now `lamu mcp stdio`; `lamu mcp probe`,
now `lamu mcp list --probe`; `lamu mcp import-claude`, now `lamu mcp add --from-claude`; and a
`$LAMU_MCP_SERVERS` override, which LAMU no longer reads. LAMU refuses each old command with its
replacement's name. It also said the probe checks the handshake, which it did not do for this
entry at LAMU `20fb9c89` either: then, as now, the probe started the command without the entry's
`env`.

### Streamable HTTP

`kf-mcp --http` serves the same tools on `http://127.0.0.1:$KF_MCP_HTTP_PORT/mcp` (default 4310),
loopback only, with `Host` and `Origin` checked. It holds one person's token source, like the
stdio form. `kf-mcp --hosted` is the server for many people, each by their own connection token.

## Trusting an agent for a kind of record

By default every agent submission waits for a person. An organization can decide that one declared
agent's records of one kind, written by one act, are verified on arrival — an institutional act,
so a person with act authority makes it, never an agent:

```sh
curl -s -X POST "$KF_API_URL/actions/set_verification_policy" -H "authorization: Bearer $OWN_TOKEN" \
  -H "x-kf-organization: $ORG" -H "x-kf-acting-role: $ROLE" -H 'content-type: application/json' \
  -d '{"targetIds":["'$ORG'"],"idempotencyKey":"policy-bench-agent-1",
       "reason":"the bench agent’s readings have matched the log for a month",
       "payload":{"object_type":"observation","action_type":"record_observation",
                  "agent_client_id":"bench-agent","mode":"verified_on_submit"}}'
```

`mode: required` reverts it; every setting is kept (`GET /verification-policies` shows those in
force). A record verified this way says `verified_by_policy` and names the policy; the database
refuses a policy that names an institutional act (`KF-VPOL-001`).

## Proven by

`tests/permissions/mcp-server.test.ts` (the MCP client through the real API, attestor and
database), `tests/database/agents-as-colleagues.test.ts` (each database guard, and each falsified),
`apps/mcp/src/config.test.ts`, `packages/domain/src/agent-acts.test.ts`, and
`tests/deployment/mcp-configuration-doc.test.ts` (this page's snippets against `config.ts`, the
package's entry point, the registered tools, the release builder, the unit and the app's own setup
text). That last test checks the LAMU snippet's stated shape, not LAMU's parser, and starts no
client; it holds the LAMU commands this page names to a list copied from LAMU, so it cannot see a
rename LAMU makes later.

The LAMU entry was checked by hand on 2027-01-01 against a LAMU build whose MCP code is that of
LAMU `main` at `6335a584`, under a throwaway home: with the snippet above, `lamu mcp stdio`
answered `tools/list` with all thirteen tools as `knowledge-fabric__*`; `lamu mcp list --probe`
showed `✗` for the entry, and `✓` only once the shell that ran it exported `KF_ORGANIZATION` and a
token source itself. Nothing checks this again when LAMU changes.

The hosted server: `apps/mcp/src/hosted/hosted.test.ts` (the token, its constant-time check, the
sealed delegation, revocation and expiry, rate limits, no credential in any log line, and an
assistant that never exceeds its person, through the official MCP client over HTTP),
`tests/database/agent-connection.test.ts` (the two tables, their guards and the `kf_mcp` login's
exact reach), `tests/deployment/tailnet-host.test.ts` (the `/mcp` route and the unit),
`tests/deployment/provision-host.test.ts` ("--only mcp": on a host that already runs the Fabric,
it makes what the full run's MCP steps make, with the same type, mode and bytes, its one account
and its one login's SQL, and changes no other path; `--check` changes nothing and lists only
those steps; a second run changes nothing; a hand-edited site is left alone and its difference
named), and
`apps/web/e2e/hosted-mcp-live.test.mjs` (a persona connects in the app, the official client
searches and reads as that person, and is refused once the person revokes it; CI's
`browser · live stack`).
