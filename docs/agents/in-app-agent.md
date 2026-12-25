# The in-app agent, and how a person is told

Milestone M4 ([KF-WAR-0006](../warrants/KF-WAR-0006/manifest.toml)), building
[ADR 0040](../decisions/0040-the-experience-scope-is-the-product.md) decisions 7, 8 and 9 and SAS
§24B: KF-SAS-RQ-266, RQ-271, RQ-272, RQ-273 and RQ-274.

## What a person sees

`/agent` in the web application, and `AgentDock` (`apps/web/src/app/agent/agent-dock.tsx`), the same
chat as one panel the dashboard can mount. One column that works at phone width.

- **Ask.** The answer cites every record it drew on — each a link to the record — names the backend
  that produced it ("LAMU on this host" or the provider's model), and says how many matching
  records the reader's grants do not reach. That count is `withheldCount` from `GET /search` for the
  same query and reader (ADR 0037). When semantic ranking was unavailable the answer says so
  (KF-SAS-RQ-216).
- **"Record that …".** The agent picks one act from M2's closed list (`AGENT_ACTS`) and shows its
  real form: the same fields, labels and limits a person filling it sees, because `draftAgentAct`
  builds both. Nothing is written. One click commits it as the person's act with the in-app agent's
  participation, unverified until someone with authority verifies it. An institutional act is
  proposed into the person's Needs you and is not performed (KF-SAS-RQ-265, RQ-266).

## How it works

`@kf/agent` (`packages/agent`) holds the logic; the web application's server actions
(`apps/web/src/app/agent/actions.ts`) run it as the signed-in person.

1. **Identity.** The web application exchanges the person's access token (RFC 8693, Keycloak
   standard token exchange) for one issued to the in-app agent's client, declared with
   `kf declare-agent` (ADR 0035). Every call the agent makes carries that token, so the database
   records the agent's participation on each read and write. With no agent client configured, the
   agent reads as the person and refuses to commit a draft, because a write it made would carry no
   participation.
2. **Retrieval** through the API only: `GET /search`, then `POST /context-source/retrieve` and
   `POST /context-source/read` for each reference, over loopback (KF-SAS-RQ-253). Every read is
   checked against current authority and recorded in `search.context_disclosure` (KF-SAS-RQ-250).
   A missing or stale master record is compiled once, as the person's act.
3. **Routing**, below.
4. **Citation check.** The model is given numbered sources and must cite by number. An answer that
   cites a number that is not a source of this turn, or mentions a record id that is not one, is
   refused (KF-CHAT-002). It is not trimmed.

## The backend router (KF-SAS-RQ-271, RQ-272)

**The setting** is per organization: `core.model_routing_policy.provider_ceiling`, the highest
classification that may leave the host to a provider's model or in a notification. It is `none`,
`public` or `internal`. Nothing set means `internal`, ADR 0040's default. It is written only by
`set_model_routing_policy`, an institutional act, so no agent can widen it. The database refuses
`confidential` and `restricted` in every session, an administrator's included (KF-ROUTE-001).
`GET /model-routing` reads it.

**The decision.** The router reads the highest classification of everything a turn carries: this
turn's records, plus every earlier answer in the conversation.

| Highest classification in the turn | Provider configured | LAMU on the host | Answered by                                       |
| ---------------------------------- | ------------------- | ---------------- | ------------------------------------------------- |
| at or below the ceiling            | yes                 | any              | the provider (or LAMU if preferred)               |
| at or below the ceiling            | no                  | yes              | LAMU                                              |
| above the ceiling                  | any                 | yes              | LAMU, only                                        |
| above the ceiling                  | any                 | no               | refused, KF-ROUTE-004                             |
| anything, and LAMU fails           | any                 | yes, failing     | refused, KF-CHAT-001; never retried on a provider |

**The enforcement point** is `ProviderBackend.complete` (`packages/agent/src/backends.ts`). It is
the last line before the provider's transport is handed a byte. It re-checks every context item's
own classification and every earlier answer's label against the ceiling, on the exact request about
to be sent. If anything may not leave, it throws KF-ROUTE-003 naming the records, and the transport
is never called. Under a `none` ceiling it refuses everything, including the person's own words.
The router chooses the backend. This guard is what makes a router bug, or a caller that skips the
router, fail closed.

**LAMU** is reached at its OpenAI-compatible `POST /v1/chat/completions`. The adapter refuses any
address that is not loopback, so an "on-host" backend cannot be pointed off the host. Any other
OpenAI-compatible server on the host (Ollama, LM Studio) is reached the same way, under the same
rule; `KF_AGENT_LAMU_MODEL` names its model, which those servers require.

**The provider** is a cloud model, of one of two kinds, behind the one egress guard above: the
guard does not know or care which vendor's transport it wraps.

- `KF_AGENT_PROVIDER=openai_compatible`: any OpenAI-compatible Chat Completions endpoint (OpenAI,
  Google Gemini's OpenAI-compatible endpoint, Mistral, OpenRouter, …;
  `packages/agent/src/openai-compatible.ts`). `KF_AGENT_PROVIDER_BASE_URL` (https; loopback http
  only for a recording double), `KF_AGENT_PROVIDER_MODEL` and `KF_AGENT_PROVIDER_NAME` name it; the
  key is read from the same owner-only file on each call and sent only as that request's bearer. A
  failure names its cause, never the provider's body, which can quote the request or the key.
- `KF_AGENT_PROVIDER=anthropic`: the Claude API through `@anthropic-ai/sdk`. The model is
  `claude-opus-5-6` by
  default, or `claude-sonnet-5-6`, `claude-haiku-5-5`, or the earlier `claude-opus-5-5` or
  `claude-sonnet-5`, at effort `medium`. Opus 5.6 and Sonnet 5.6 need the account's 30-day data
  retention; under zero data retention name `claude-opus-5-5`. The key is read from an owner-only file on each
  call (`KF_AGENT_PROVIDER_KEY_FILE`). The SDK is given that key explicitly, and the web application
  refuses to start a turn if `ANTHROPIC_API_KEY` is in its environment. On the owner's workstation
  the key lives in the secrets store and is materialized for a run with `secrets run --`. It is never
  in the repository or an env file.

## A model on the reader's own computer (ADR 0046, REQ-277 to REQ-279)

A person can have Ask answered by a model they run on the computer they are using: Ollama or LM
Studio now, LAMU later. The browser reaches it at `127.0.0.1`; the server never does. The flow is
three steps (`packages/agent/src/reader-turn.ts`, `apps/web/src/app/agent/reader-actions.ts`):

1. **Prepare, on the server.** `prepareReaderTurn` searches, retrieves and reads as the person, as
   any turn does, with `modelRecipient: "reader_device"` on every context-source call. Each read
   is then a disclosure row with `model_recipient = 'reader_device'`. It returns this turn's
   messages (four passages of at most 2,400 characters, the last six turns, the question) and a
   turn token. The token is HMAC-signed under a key derived from the web session key with its own
   label. It names the reader, a nonce, a fifteen-minute expiry, the model, the question and the
   sources (number, record, revision, title, classification), and holds no record text. An address
   that is not the reader's computer is refused before anything is read (KF-ROUTE-006,
   `packages/agent/src/loopback.ts`).
2. **Ask, in the browser.** The page sends the messages to `{origin}/v1/chat/completions`, streamed,
   with no cookie, credential or referrer, declared `targetAddressSpace: 'loopback'`
   (`apps/web/src/lib/reader-model/client.ts`). The words are shown as they come, marked unchecked.
   A reasoning model's thinking is never shown or returned as the answer, whether its server
   sends it beside the content (`reasoning_content`, `reasoning`) or inside it as a leading
   `<think>` block. The model may write 2,048 tokens, thinking included (`READER_MAX_TOKENS`): an
   answer's 800 and room to think. A model that thinks until it runs out of room and writes no
   answer is reported as that, and Ask is answered on the server path instead.
3. **Finish, on the server.** `finishReaderTurn` verifies the token (KF-CHAT-003 if forged,
   altered, expired, or for someone else) and consumes it (KF-CHAT-004 the second time). It strips
   a leading `<think>` block, or an unfinished one to the end, and checks the citations against
   the token's sources (KF-CHAT-002). It seals the answer at the reader's ceiling (or the sources'
   label, if higher), not at the sources' label: the text came from the browser, and uncited words
   beside valid citations can hold anything the reader can read. A follow-up asked on the server
   path is routed by that label, so text a reader returned never leaves for a provider under a
   lower one. The sources' label is `sourcesClassification`, for display. The answer is shown under
   the token's question.

**The router does not decide this.** The provider ceiling governs the provider; the reader's model
may be given what the reader may read (ADR 0046 decision 2). If no model is saved on this device,
the page uses the server path above unchanged. It also uses it if the model cannot be reached,
stops, or spends all its room thinking, or if the saved address is refused, and the reply says why.

**Setting it up** is `/your-model`, in the browser: find Ollama (11434) or LM Studio (1234), choose a
model, test it. The test asks for one word with room for a short think (256 tokens); a model that
replies at all passes, even one still thinking when that room runs out. The choice is kept in
`localStorage` (`kf.readerModel.v1`). For Ollama on Windows the person sets `OLLAMA_ORIGINS` to the
KF address (the page shows it with a copy button) and restarts Ollama. For LM Studio they turn on
"Enable CORS". Edge or Chrome asks once to let the site reach apps on this device. The CSP's
`connect-src` names `127.0.0.1` and `localhost` only.

## The embedding pump (SAS §100.44)

A record is findable by meaning once the worker's embedding pump has handed its text to the
retrieval engine (`apps/worker/src/embedding.ts`, `20261007500000`). Until this milestone the pump
claimed one batch of 32 records per two-second tick, so however fast the engine was a large ingest
became findable at most 960 records a minute.

- **Concurrent and bounded.** Up to `KF_EMBEDDING_CONCURRENCY` engine requests in flight (1 to 16;
  default 1, the fixture stack 4). Each consumer claims one record, embeds it with no transaction
  open, completes it, and claims the next, until nothing is claimable; only then does the pump
  sleep.
- **Never twice under a race.** A claim is a lease on one record, at least twice the engine timeout
  (60 s), so it cannot lapse under a live worker, and claims skip locked rows, so two workers never
  hold one record. A record edited while it is being embedded is marked, not released: its new text
  is embedded after the old one is answered, never beside it, so a stale vector cannot land last.
  (Before `20261007500000` an edit released the claim and a second consumer could embed the new text
  while the old was still in flight; whichever answered last was kept.) What remains is waste, not
  a duplicate: when the client gives up on a slow engine (60 s) the engine may still store that
  vector, and the retry stores it again in the same slot.
- **Failures back off, then are recorded.** A record the engine refused, or that could not be
  completed, waits 15 s · 2^(attempts−1) (capped at an hour) and after eight attempts is recorded as
  given up in its queue row — `failed_at`, the class of failure, the count — and is not claimed again
  until it is enqueued again (an edit, or `stack.sh reindex`). `retrieval.embedding_backlog()` counts
  the queue for the worker's log. An engine that fails the handshake costs no record an attempt:
  nothing is claimed, and the pump backs off as a whole, doubling from 2 s to five minutes.
- **The band version** is untouched by any of this (§64A): vectors still land after the act that
  moved it, and the client still rebuilds its bitmaps when the engine's slot count moves.

Measured on this workstation's copy of the fixture stack (not the owner's), Véracier's 2 245
records re-enqueued and drained to empty, bge-m3 on the fixture's GPU embedder, each run twice,
interleaved; the host was shared with other work (load average 50 to 80, I/O pressure 50 to 85 %),
and the copy's PostgreSQL ran with `synchronous_commit = off` for both, so the commits did not wait
on that disk:

| pump                                  | run 1     | run 2     |
| ------------------------------------- | --------- | --------- |
| before (one batch of 32 per 2 s tick) | 877 / min | 604 / min |
| after, 1 in flight                    | 2 234     | 2 454     |
| after, 4 in flight                    | 2 911     | 2 811     |
| after, 8 in flight                    | 2 910     | 2 683     |

Four saturates the fixture's embedder, which embeds one request at a time behind a lock. On a CPU
embedder the default is one: the same model on four pinned cores embedded 60 records at 13 a minute
with one in flight and 10 to 11 with two or four, where long records also outran the timeout and
were embedded again.

## The agent as the joining guide (KF-WAR-0007)

While the reader's own qualification record is open, every turn also reads `GET /start-here/guide`
(`packages/agent/src/guide.ts`). The guide — their pack, next requirements in order, named contact
and the closed lists of what a guide may and may not do — rides as **one more numbered source**,
labelled like any record, and only its record-free rules (`GUIDE_RULES`) go into the system
prompt. When the route answers 404 (no open record), the turn is exactly what it was without it.

**Its label is the record's level.** A qualification record is confidential (ADR 0038 decision 12),
but `assign_qualification` creates its envelope at the kind's default, `internal`, because the
envelope says only the scope. What the guide carries is the confidential part, so the API serves
the envelope's label raised to `confidential` (`guideClassification`), and the agent raises it
again (`guideLabel`; absent or unknown is `restricted`). Under any ceiling a guided turn is
answered on the host or refused (KF-ROUTE-004), and its sealed answer keeps the rest of the
conversation on the host. A deployment without LAMU therefore cannot answer a qualifying person's
questions in chat; their Start Here page is unaffected.

**What it may do.** "Record that …" offers the guide's one act, `submit_qualification_evidence`, on
the person's own record only (the draft's target is the guide's record, whatever the model says),
filled only by the host's model. It names evidence and credits nothing. Crediting and accepting
are on no agent's list, `submitDraft` refuses them before any call, the route refuses an agent's
credit, and the database refuses it again (KF-QUAL-011). The model's prose is not checked against
the may-not list; the rules tell it never to claim a requirement is satisfied, and the record is
what says whether one is.

## The KF MCP server lands drafts the same way

`submit_act` in the KF MCP server (`apps/mcp/src/server.ts`) calls the same `submitDraft` the chat
does (`@kf/agent/submit`, a subpath that loads none of the model backends). The two surfaces differ
only in their words; what lands and how — the draft rebuilt from the fields, a submit act performed
and read back for its verification, an institutional act only proposed — is one implementation.

## The conversation is not stored

The server stores no question, no answer and no conversation. The page holds the conversation in
memory and loses it on reload.

The reason: an answer is a projection of records the reader may read now. A stored answer would be
a copy of record text outside the record, with its own retention, its own export and backup
exposure, and a grant problem: when a grant is withdrawn, the stored answer would keep quoting the
record. The context source exists to avoid that. What a turn disclosed is already recorded, as
transient observations under §64B: each read in `search.context_disclosure` and each query in
`search.recorded_query`, both swept at 90 days.

Because the browser carries earlier answers back as context for a follow-up, each answer is sealed
with an HMAC over its text and classification. The key is derived from the web session key and the
browser never sees it. An earlier answer whose seal does not verify is treated as `restricted`, so
a lowered label can only keep a conversation on the host.

`tests/permissions/agent-chat.test.ts` ("a turn keeps nothing") counts every table's rows before and
after a turn and allows only the transient disclosure tables to change.

## Notifications (KF-SAS-RQ-274)

`kf-notify@.service` (`apps/notify`) runs as `kf-notify`, on a database login that inherits
`kf_notifier` and reads no table.

- **The daily digest** (`kf-notify-digest.timer`, 07:00). It calls `core.needs_you_digest()`, which
  returns each person's Needs you — the same three lists, read grants and clearance as
  `GET /needs-you` — with a title and an identifier only for items at or below the organization's
  provider ceiling. Everything else is a count and a link. The composer does not print a title from
  a row not marked disclosed, even if the row carries one. Subjects carry no titles. A person
  with nothing waiting gets nothing. A person can turn the digest off with
  `set_notification_preference` (`digest: off`); nobody else can turn it off for them, including an
  agent acting for them (KF-NOTIFY-001). SMTP settings come from `/etc/kf/notify/smtp.json` (0600),
  over TLS or STARTTLS. A plain connection is allowed only to a loopback relay.
- **The urgent push** (`kf-notify-urgent.timer`, every five minutes). It calls
  `core.urgent_pushes(since, item)` (`20261011500000`). The urgent kinds are an act an agent
  proposed and its person must perform, and a warrant blocker opened in the organization (for its
  organization-wide technical authorities). A failed backup or alert is the third kind, and
  `kf-alert@` already pushes it on `OnFailure=`. The function returns each item once per person
  who may be told of it now: a live member of the organization, with the push on, who reads every
  record the item names under their grants and clearance at that moment. An item a person cannot
  read is never pushed to them. A title comes back only when every record it names may leave the
  host under the organization's provider ceiling, as for the digest.
  - **A person's own destination.** A person sets it with `PUT /notification-destination`
    (`{ "destination": "https://ntfy.sh/<topic>" }`, or `null` to clear it). The API checks it is one
    topic of 24 to 64 characters on a push server the deployment names (`KF_NOTIFY_PUSH_SERVERS`,
    default `https://ntfy.sh`). It seals the URL to kf-notify's X25519 key
    (`KF_NOTIFY_DESTINATION_PUBLIC_KEY`), bound to that person, and only then dispatches
    `set_push_destination`. The ledger, the table and the backup hold the sealed value, never the
    URL, and the database refuses a plaintext one in every session (KF-NOTIFY-004). Only the person
    reads their row, and only kf-notify (`/etc/kf/notify/destination-key`) can open it. An agent
    acting for the person cannot set it (KF-NOTIFY-001). The table is not in the preservation
    export, because a restore target has its own key. Each item is one push to that topic:
    "Needs you: <title>" when the database disclosed a title, otherwise the fixed line "Something in
    Knowledge Fabric needs you. Open Needs you." A tap opens Needs you, never a record's address.
  - **The host's alert path.** The person named by `KF_NOTIFY_PUSH_PERSON`, if they have set no
    destination of their own, gets one fixed-line push per run through `scripts/alert-dispatch.sh`
    with the event `urgent`, as before. When kf-notify has its own routing file,
    `/etc/kf/notify/alert-routes.json` (ADR 0042), that push goes to every destination it routes
    `urgent` to (ntfy or e-mail, the same fixed line), instead of `/etc/kf/notify/alert-webhook-url`.
  - **Everyone else** learns of urgent items from their digest. Nothing that is not urgent is ever
    pushed. A person can turn the push off (`push: off`).
  - **Once per item and person.** The boundary file in `/var/lib/kf-notify` keeps the last item
    seen, and for each person whose push failed, the last item they received. The next run sends
    them the rest and nothing twice. After 12 failed runs in a row (an hour) those items are left
    to the digest. A failed push fails the unit, so `OnFailure=` reaches the operator. The log
    carries counts only.

Timer liveness: both timers declare `X-KF-MaxSilenceSec`, so `scripts/timer-liveness.sh` reports a
stopped or silent one.

## Limits, recorded

- **What a person types is not classified** (KF-WAR-0006 RR-001). The router classifies what KF put
  in the context. Text a person pastes into a question can still reach a provider when the turn's
  context allows one. Drafting prefers LAMU for the same reason: dictated words are about to become
  a record.
- **The reader's own model** (SPEC §100.74 to §100.82): the used-token set is per web process; no
  organization switch forbids reader models; KF cannot see which program answered on the loopback
  port, only that the answer cites what was served; the model app may keep its own logs; `[::1]` is
  blocked by CSP; drafting stays on the server path.
- **LAMU's own forwarding.** LAMU can be configured to forward to a cloud gateway
  (`LAMU_GATEWAY_URL`). KF cannot see that from outside, so the host's commissioning must keep it
  unset.
- **One push destination per person, ntfy only.** This previously read: "The urgent push reaches
  the one person the deployment's alert topic belongs to." Each person may now set their own
  (`20261011500000`). What remains: a destination is an ntfy topic, with no access token, on a
  server the deployment names. A free topic is public to whoever learns it (KF-WAR-0006 RR-002),
  which is why a title is sent only at or below the provider ceiling. A new notifier key leaves
  every earlier destination unopenable. Those people are told by the digest until they set it
  again.
- **The urgent boundary** is the last item a run saw, as (time, item id), kept in `/var/lib/kf-notify`
  at the database's microsecond precision (`20261007500100`). This previously read: "kept at
  millisecond precision … an item committed after a later item, in the same millisecond, can be
  missed by the push". That edge is closed: a later item in the same instant is after the boundary
  by its id, and a seen item never is (`tests/database/notifications.test.ts`). What remains: an
  item's time is when its transaction began, so an item whose transaction began before a run and
  committed after it is behind the boundary that run set. The window is how long a proposing
  transaction stays open, milliseconds for an act through the API. The digest still lists it.
