# Knowledge Fabric web boundary

This application has two identity profiles. They never fall back into each other.

- `development`: requires `KF_ALLOW_FIXED_IDENTITY=1` plus explicit `KF_DEV_*` values. It sends
  header identity and is non-authoritative.
- `dogfood`: requires OIDC authorization-code flow with PKCE. It stores an encrypted,
  `HttpOnly`, `Secure`, `SameSite=Lax`, host-only session cookie, forwards only bearer identity
  to the KF API, and requires an explicit role assignment, organization, and classification
  ceiling. The API validates that context before the web session retains it.

Dogfood web configuration:

```text
KF_DEPLOYMENT_PROFILE=dogfood
KF_WEB_OIDC_ISSUER=https://identity.example/realms/knowledge-fabric
KF_WEB_OIDC_CLIENT_ID=knowledge-fabric-web
KF_WEB_OIDC_REDIRECT_URI=https://fabric.example/auth/callback
KF_WEB_SESSION_SECRET_FILE=/run/secrets/kf_web_session_secret
KF_API_URL=http://127.0.0.1:4000
```

The secret file contains the canonical base64 encoding of exactly 32 random bytes, with an
optional trailing newline. Production refuses `KF_WEB_SESSION_SECRET` so the encryption key does
not ride in the process environment. Inline `KF_WEB_SESSION_SECRET` remains available only for
development fixtures. Encrypted session values are capped at 3,800 bytes, including a reserved
authority context; an oversized identity-provider token fails login instead of being silently
dropped by the browser's cookie limit.

The context picker asks the API (`GET /session/contexts`, the bearer token and nothing else) which
live role assignments the person holds, in every organization they hold one in, and offers them
grouped by organization under its legal name, each with ceilings up to the person's clearance
there. Whose assignments these are is the verified token's to say: kf-attestor lists the linked
person's own, and no organization they hold nothing in is named. The typed-ids form stays
available beneath the list as a fallback. Nothing is granted by the list: the choice is still
validated by the API before it is kept.

Optional: `KF_WEB_ORGANIZATION=<organization UUIDv7>` names the deployment's organization. It is a
preference, not a limit: the picker lists it first (after the context already in use) when the
person holds an assignment there, and fills the typed-ids form with it only when nothing is
listed. It never hides another organization the person holds an assignment in, and never adds one
they do not.

A successful choice is also remembered in `__Host-kf_context_hint` (sealed like the session, no
token, 12 hours from the choice). The session lives only as long as its access token, so after
renewal the callback re-validates the remembered context with the API for the same OIDC subject
and, if accepted, returns the person to the page they asked for without the picker. Sign-out
clears it.

Web client must be public, use authorization code plus required PKCE S256, and allow exact
callback and post-logout URLs. Access token must carry KF API audience. OIDC role claims are
ignored; subject must already be linked to `org.person`, and selected role assignment must be
live in selected organization.

## Runtime seams

Functional now:

- `GET /documents`
- `POST /documents`
- `GET /documents/:id`
- `GET /documents/:id/source` through the authenticated web proxy; API retrieves an exact immutable
  storage version and rechecks its recorded size and SHA-256 digest
- `GET /documents/:id/workbench` with a unique authored-fragment target, finalized Compilation
  Basis, retained run diagnostics, compiled views, and bounded semantic diff; ambiguous mappings
  return no target facts and disable controls
- `GET /documents/:id/projections/:viewId` through the authenticated web proxy, constrained to the
  exact workbench Basis and reverified immutable bytes
- `POST /documents/:id/proposals` for a human `source_patch` through the sole typed
  `record_document_proposal` action, with exact target, row-version, revision, current Holder,
  Basis id, and Basis digest preconditions
- `GET /search` for classification-aware canonical search; the API limits results to the selected
  organization and caller classification ceiling before returning them. `/search` renders the
  composed answer (KF-SAS-RQ-224): the lexical and semantic lists apart, each under its ranking's
  name; near misses only when the reader ticks for them, labelled with their scoring function
  (RQ-217); the withheld count as one sentence in ADR 0037's terms; and why the semantic ranking is
  missing when the engine could not rank (RQ-216)
- `GET /search/recorded-queries` and `POST /search/recorded-queries/:id/replay` behind
  `/search/recorded`: the reader's own recorded queries, and a replay of one at their ceiling now,
  which shows what the original ceiling withheld and counts toward access demand (RQ-221)
- `POST /search/demand/replay` behind the same page: replays every recorded query asked below the
  reader's ceiling, at that ceiling, and shows only the records the reader may read with how many
  distinct people wanted each — never a query's text, id, time or asker (ADR 0029, amended
  2026-09-24). Other people's recorded queries are deliberately never listed
- `GET /publications/:publicationId/revisions/:controlledRevisionId/views/:compiledViewId` is a
  read-only API delivery boundary for an already-authorized signed public bundle. It is
  fail-closed until operators supply immutable signed-bundle storage and trusted public
  verification keys to the read-only package loader, which binds public-only RLS and re-verifies
  authority, signature, receipt, and bytes. The route has no approve, sign, or publish operation.
- `GET /objects/:id` (the Object View). It never compiles: a stale master record answers
  `409 master_record_stale`
- `POST /objects/:id/refresh`, the same view after recompiling the caller's master record, recorded
  as the person. The Object View page issues it without a click only on the person's own
  navigation (`Sec-Fetch-Site` `same-origin` or `none`, never a prefetch); any other arrival
  asks first
- `GET /objects/:id/available-actions`
- `POST /actions/:actionType`
- `POST /verifications/bulk`, one `verify_record` act per record with basis `promoted_in_bulk`,
  answered per record (API only; this client has no control for it yet)
- `POST /capture/observation` from the capture form at `/capture` (ADR 0034, KF-SAS-RQ-200/203).
  The form asks for the note and, optionally, tags and the objects it is about; it sends no role,
  idempotency key or row version in the body. The session's selected role travels as the
  `x-kf-acting-role` header, as on every request; the API forms the idempotency key from a
  gesture id this page generates once per form render (so a double submit replays) and the note's
  digest. The result shows the observation's verification label exactly as the API returned it,
  which at capture is the unverified label. This app writes nothing itself:
  `tests/conformance/capture-surfaces.test.ts` refuses a database driver, `@kf/database`, the
  dispatcher, or a SQL write statement anywhere under `apps/web`.
- `GET /ml/runs/:authorityId/revisions/:revisionId` with independent event, lineage-member,
  segment, and promotion-receipt cursors (`limit`/`afterSequence`, `memberLimit`/`afterMember`,
  `segmentLimit`/`afterOrdinal`, `promotionLimit`/`afterReceiptDigest`)

Workbench source metadata, Parsed Block preview, outline, and provenance use `GET /documents/:id`.
Compilation and proposal controls additionally require `GET /documents/:id/workbench` to return
exactly one target/Basis mapping. ML metrics remain attached to ML run lineage; no
document-to-run relation is inferred.

Fail-closed surfaces:

- raw-text source editing/upload from the workbench: no safe operation can invent an artifact
  version or Holder; proposals accept only an already-recorded exact typed Holder replacement
- proposal application, document approval, compilation acceptance, and publication mutation:
  human-authority workflows remain disabled in this workbench
- public signed-bundle delivery: route exists but returns `public_projection_unconfigured` until
  operator-owned immutable bundle storage and trusted verification keys are composed into the
  package loader; no private-key custody or signing belongs to the API
- composition DAG, topics, backlinks, ADR links, and traceability navigation are read-only typed
  projections under the exact visible Basis; empty results are explicit and never inferred from
  source text
- machine graph projection: only an exact retained view listed by the workbench is downloadable;
  no graph view is claimed when the compiler did not retain one
- document-linked metrics: no typed document-to-run binding

## Real-Keycloak E2E blocker

The repository ships a workstation realm,
[`deploy/keycloak/knowledge-fabric-realm.json`](../../deploy/keycloak/knowledge-fabric-realm.json),
which Compose imports: the public `knowledge-fabric-web` client (PKCE S256) and the
`knowledge-fabric-api` audience. It does not ship a user, a test subject link, or a live KF role
assignment — `scripts/deploy/create-dev-user.sh` and `pnpm kf:grant-authority` supply those. Browser tests use a controlled OIDC and KF API fixture
to exercise redirects, PKCE, encrypted session, context validation, access denial, and UI
boundaries. That is browser proof of web behavior, not proof against real Keycloak. Real-provider
qualification remains blocked until those operator-owned records exist and TLS hostnames are
available.

## The experience (ADR 0040, milestone M3)

- `/` is the dashboard for a signed-in person: the panels of `GET /dashboard`, in its declared
  layout order, each scoped by the reader's grants; a panel the API marks empty is not rendered.
  Nothing in the page branches on a role or title. Needs you is a separated slot
  (`src/app/components/needs-you-slot.tsx`) holding KF-WAR-0004's (M2) panel, filled from
  `GET /needs-you`; it renders nothing, and collapses, when nothing waits on the reader. A
  gesture there returns to `/`, which shows its outcome. `/needs-you` is the same panel alone.
  A signed-out visitor sees how to sign in and the status report, which is also at `/status`.
- `/master-document` reads `GET /master-document`: the compiled claim by record type, paged with
  the `next` cursor, the living organization overview first when the reader's grants reach it.
  "Compile now" is the act `POST /master-record/compile`, with one idempotency key per render.
- Start Here (ADR 0038, ADR 0040 decision 12; milestone M5): `/start-here` is the signed-in
  person's qualification as the five stages, generated by the API (`GET /start-here`) and never
  edited; its digest is shown. The person acknowledges what is theirs to acknowledge and submits a
  record as evidence there. The dashboard's first panel, `start_here`, is present only while their
  own qualification is open. `/join/<token>` is where an invitation link leads: after sign-in it
  sends the invited person to Start Here and tells anyone else only that the link is not theirs.
  `/qualification/<id>` is the same page for the person's contact and reviewers, who credit
  submitted evidence from Needs you, where one gesture accepts the work and, on the last
  requirement, closes the record. `e2e/joining.test.mjs` walks it in a browser, at phone width too.
  For a pack that closes on acceptance, the record's page offers Accept to whoever holds the
  pack's acceptor role once nothing is missing.
- Qualification packs (ADR 0038 decisions 3, 6 and 13): `/qualification/packs` lists the packs
  the reader may read (`GET /qualification/packs`), each by title, its standing, who drafted and
  who approved it; `/qualification/packs/<id>` shows one (`GET /qualification/packs/:id`): every
  revision, what it requires in words, and Approve — offered only to another person who holds the
  authority, never to the revision's drafter (KF-SAS-RQ-047) — then Assign, the person and their
  contact found by name. `/qualification/packs/new` drafts one by choosing: roles in words,
  resources and scope found by search and picked at their current revision
  (`GET /qualification/packs/references`), gated acts and what comes first ticked, keys derived;
  the pack validator's problems are said in words, and no document is shown.
- The density switch (`kf_density` cookie, `data-density` on `<html>`) is presentation only.
- `e2e/experience.test.mjs` holds the layout, the collapse of empty panels, presentation-only
  density and phone width (390 px) in a real browser.

## Browser suites

`e2e/*.test.mjs` drive Chromium through `playwright-core` under `node --test`, one top-level test
per file.
Get the browser once with `pnpm --filter @kf/web exec playwright-core install chromium` (add
`--with-deps` on a bare Linux machine), or point the suites at one you have with
`KF_BROWSER_EXECUTABLE` or `KF_BROWSER_CHANNEL`.

**Mocked** suites serve their own OIDC provider, API and model from the test process and build and
start this application themselves (`next build` into `.next-e2e-<pid>`, then `next start`), so
they need nothing running: `browser` (sign-in, context, documents, ML, Ask), `experience`,
`gestures-capture`, `joining` (Start Here, its evidence picked from a search), `master-document`,
`notifications` (the settings page, its test push and its words), `pages` (the pages held to the
owner's rule, and Install the app with the Home Screen metadata), `people` (roles and invitations
in words), `qualification-packs` (the pack list and review, approve and assign), `reader-model`
(Ask on the reader's own computer, against a stand-in model on `127.0.0.1`), `role-presets`
(changing what a role grants, offered only where the API's preflight allows it) and `work-items`.
`house-rule` needs no build: it plants every offence
`e2e/house-rule.mjs` refuses (a raw id, a digest, a snake_case code, an error, JSON, sideways
scroll) and requires each to be reported. Build the workspace packages they import once, then run
them all or one:

```sh
pnpm --filter "@kf/web^..." build
pnpm --filter @kf/web test:browser                    # every suite; the live ones skip
cd apps/web && node --test e2e/joining.test.mjs       # one
```

`KF_E2E_SCREENSHOTS=<dir>` keeps a picture of each page the gestures, joining and experience suites
visit.

**Live** suites sign in through Keycloak's own form and walk a running fixture stack. Each is
opt-in by its own variable and otherwise skips with "live stack walk":

| suite                  | opt in                      | needs                                                                                                          |
| ---------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `veracier-live`        | `KF_VERACIER_LIVE=1`        | the Véracier sample loaded                                                                                     |
| `experience-live`      | `KF_EXPERIENCE_LIVE=1`      | the Véracier sample loaded (its role presets)                                                                  |
| `multi-org-live`       | `KF_MULTI_LIVE=1`           | every corpus's `--sample` in one stack (`fixtures/multi`)                                                      |
| `agent-live`           | `KF_AGENT_LIVE=1`           | a web application started with the in-app agent's variables (see the file's header)                            |
| `hosted-mcp-live`      | `KF_HOSTED_MCP_LIVE=1`      | the Véracier sample loaded into a stack started with `KF_STACK_MCP=1` (KF-ADR-0047)                            |
| `google-sign-in-live`  | `KF_GOOGLE_LIVE=1`          | the Véracier sample loaded; the stack brought up with `KF_WEB_IDP_HINTS=google` to walk the Fabric's button    |
| `passkey-sign-in-live` | `KF_PASSKEY_LIVE=1`         | the Véracier sample loaded, in a realm imported from the committed file (passkeys on); see below               |
| `reader-model-live`    | `KF_READER_MODEL_LIVE=1`    | the Véracier sample loaded; the suite serves the reader's model itself on `127.0.0.1`                          |
| `capture-pdf-live`     | `KF_CAPTURE_PDF_LIVE=1`     | the Véracier sample loaded, and `pdftotext` (poppler-utils) on the API's host                                  |
| `add-folder-live`      | `KF_ADD_FOLDER_LIVE=1`      | the Véracier sample loaded; adds two small files each run (see the file's header)                              |
| `record-media-live`    | `KF_RECORD_MEDIA_LIVE=1`    | the Véracier sample loaded                                                                                     |
| `record-verify-live`   | `KF_RECORD_VERIFY_LIVE=1`   | the Véracier sample loaded                                                                                     |
| `done-when-live`       | `KF_DONE_WHEN_LIVE=1`       | the Véracier sample loaded: every navigation page at 1280 and 390 px, house rule                               |
| `master-document-live` | `KF_MASTER_DOCUMENT_LIVE=1` | the Véracier sample loaded; it files one work list and item as the CEO                                         |
| `qualification-live`   | `KF_QUALIFICATION_LIVE=1`   | the Véracier sample loaded: a pack drafted, approved by another person, assigned and qualified from Start Here |
| `role-presets-live`    | `KF_ROLE_PRESETS_LIVE=1`    | the Véracier sample loaded; as the CEO it gives one role a record and takes it away again                      |

`done-when-live` also connects a phone on the notification settings page, and the test push it sends
must arrive at a stand-in ntfy server the suite serves on `127.0.0.1:18990`
(`KF_DONE_WHEN_NTFY_PORT`). Start the stack with the API given a notifier public key and that server:
`KF_NOTIFY_DESTINATION_PUBLIC_KEY=<any X25519 public key, base64url>` and
`KF_NOTIFY_PUSH_SERVERS=http://127.0.0.1:18990` in the environment of `stack.sh up` (no notifier
runs, so the private half need not be kept).

`record-media` (mocked) and `record-media-live` (`KF_RECORD_MEDIA_LIVE=1`, the Véracier sample
loaded) check that a photo shows and a voice note plays on its record at phone width; the live one
records them from `/capture` as `antoine.morel`.

`record-verify` (mocked) and `record-verify-live` (`KF_RECORD_VERIFY_LIVE=1`, the Véracier sample
loaded) check one-click Verify on a record and the plain reason shown when a person may not; the
live one records two notes as `antoine.morel`, verifies one as `farida.benziane`, and opens the
other as its author and as `helene.daubrac`.

`KF_VERACIER_WEB` is the web origin the Véracier suites and `reader-model-live` open (default
`http://localhost:3100`);
`multi-org-live` reads the stack's `KF_STACK_*` (`fixtures/lib/stack.mjs`). Passwords come from the
personas files the loader writes, `~/.config/kf/<corpus>-personas.txt` unless
`KF_<CORPUS>_PERSONAS` names another (`KF_VERACIER_PERSONAS`, `KF_ENTERPRISE_RAG_BENCH_PERSONAS`,
`KF_DRBENCH_PERSONAS`, `KF_THEAGENTCOMPANY_PERSONAS`); a load generates any that are missing. One
throw-away stack serves the first three, `google-sign-in-live` and `capture-pdf-live`, beside any other stack:

```sh
export KF_STACK_PROJECT=kf-e2e KF_STACK_STATE=/tmp/kf-e2e KF_STACK_WEB_PORT=3300 \
  KF_STACK_API_PORT=4300 KF_STACK_KEYCLOAK_PORT=18380 KF_STACK_PG_PORT=15732 \
  KF_STACK_OBJECTS_PORT=19300 KF_VERACIER_SEMANTIC=0 KF_STACK_MCP=1 KF_WEB_IDP_HINTS=google
fixtures/multi/stack.sh up && fixtures/multi/stack.sh load --sample
(cd apps/web && KF_VERACIER_LIVE=1 KF_EXPERIENCE_LIVE=1 KF_MULTI_LIVE=1 KF_HOSTED_MCP_LIVE=1 \
  KF_GOOGLE_LIVE=1 KF_CAPTURE_PDF_LIVE=1 KF_VERACIER_WEB=http://localhost:3300 \
  KF_HOSTED_MCP_URL=http://localhost:4310/mcp node --test --test-concurrency=1 \
  e2e/veracier-live.test.mjs e2e/experience-live.test.mjs e2e/multi-org-live.test.mjs \
  e2e/hosted-mcp-live.test.mjs e2e/google-sign-in-live.test.mjs e2e/capture-pdf-live.test.mjs)
fixtures/multi/stack.sh reset
```

`google-sign-in-live` cannot drive Google. Instead it makes a second realm in the stack's
Keycloak that stands in for Google, and registers it as the `google` provider. It does this with
the code `scripts/deploy/configure-google-idp.mjs` runs on a host. The suite then walks one
persona (`KF_GOOGLE_LIVE_PERSONA`, default `claire.fontaine`), and that persona is one no other
suite signs in as:

1. Refused without a one-time code.
2. Enrols a code.
3. Links Google after the password and the code.
4. Signs in with Google alone.

An unknown Google account must be refused without a Keycloak account being made. The suite
removes the stand-in, the code and the link when it ends.
`docs/deployment/identity-and-login.md` (Sign in with Google) says what it proves.

`passkey-sign-in-live` holds its passkey in Chromium's virtual authenticator (`e2e/passkey.mjs`:
CTAP 2, internal, resident keys, user verification), the same one the receipts runner's
`sign-in-passkey` step uses on a host. One persona (`KF_PASSKEY_LIVE_PERSONA`, default
`nadia.tazi`, whom no other suite signs in as) sets up a one-time code at sign-in, adds a passkey
in Keycloak's account console (Signing in), and signs out. It then signs in with the passkey
twice, typing nothing: once by the username field's offer of it, and once by **Sign in with
Passkey** with that offer turned off. Last, it removes the passkey in the console. The suite then
removes the code and any passkey left through the admin API. A realm imported before 2026-12-24
has no passkey option, and the suite fails on it, saying so.

The Véracier sample is read from `KF_VERACIER_CORPUS` (default `/mnt/4tb/data/veracier`). A
machine without the corpus gets the sample with
`node fixtures/veracier/fetch-sample.mjs --corpus <dir>`, which needs poppler and tesseract with
the eng, fra, deu, ita and spa data (`TESSDATA_PREFIX` names it).

**In CI** (`.github/workflows/ci.yml`) `browser · mocked` runs every suite with no live variable
set, and `browser · live stack` brings up the multi stack on the runner, fetches the Véracier
sample (cached under its pinned revision), loads every sample, and runs `veracier-live`,
`experience-live`, `multi-org-live`, `hosted-mcp-live` (the stack under `KF_STACK_MCP=1`),
`google-sign-in-live` (with `KF_WEB_IDP_HINTS=google`), `passkey-sign-in-live`,
`reader-model-live`, `capture-pdf-live`, `add-folder-live`, `record-media-live` and
`record-verify-live`, then `master-document-live` and
`role-presets-live` in a run of their own, since they write; on failure it uploads the stack's logs as the
`browser-live-stack-logs` artifact. Neither job takes `node --test`'s exit status as its verdict,
since that is 0 when everything skipped: `scripts/browser-suite-gate.mjs` reads the TAP and fails
the mocked job on any skip but a live one, and the live job on any skip at all. `agent-live` does
not run in CI: the stack does not start the web application with the agent's variables or create
its Keycloak client.
