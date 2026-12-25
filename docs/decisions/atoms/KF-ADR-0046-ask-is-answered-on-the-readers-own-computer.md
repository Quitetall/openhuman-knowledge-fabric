---
schema: oh.war/atom/v1
adr_uuid: 01a2a9b1-606a-7f9a-ba17-ec541d29b1fd
local_alias: KF-ADR-0046
role: adr
jurisdiction: bound
order: 30
classification: public
status: proposed
decided: 2026-12-24
---

# ADR KF-0046: Ask is answered on the reader's own computer, by the model they run there

- **Status:** proposed 2026-12-24 (implemented as written; the owner's to accept)
- **Decision owner:** technical authority
- **Scope:** a third kind of answering model beside the on-host and provider kinds — a model on the
  reader's own computer, reached by the reader's browser — and what it may be given, how its answer
  is trusted, and what the person must do to use it
- **Builds on:** ADR 0028 (controlled content does not leave the host to be embedded), ADR 0037
  (withheld counts), ADR 0040 (the in-app agent; decision 8, which model may read what)

## Context

ADR 0040 decision 8 names two kinds of model: LAMU on the host, which may read anything, and a
provider's model, which may read `public` and `internal` content where the organization allows.
KF's first host is a VPS with 4 CPUs and 7 GB of memory (ADR 0039): a model there is too slow to
answer, so `confidential` and `restricted` questions are refused, and every other answer costs a
provider's tokens.

The owner's decisions:

- **2026-10-20.** Answers come from a local model on the reader's own PC — the browser talks to
  127.0.0.1, not to the owner's PC and not to the server. Ollama and LM Studio now, LAMU later. A
  cloud model stays an option, any provider. Retrieval stays on the server: a person's scope is not
  synced to their laptop, because a grant revoked must stop reaching them at once.
- **2026-12-24.** "Why can't the model be local for each user? Does the user not have access to the
  documents they own? We could use Claude, but that's expensive over the long run."

The people KF serves are not technical. They use Windows and Edge, with KF installed as a web app
over the tailnet (`https://kf-vps-1.taildf1017.ts.net`). A phone has no local model.

What the browser allows, as of Chrome and Edge 142–145 (sources in §100.77):

- **Mixed content.** An https page may fetch `http://127.0.0.1` and `http://localhost`: a loopback
  URL is potentially trustworthy, so it is not blocked, and `upgrade-insecure-requests` does not
  rewrite it.
- **Local Network Access.** A page whose origin is outside the loopback asks the person, once per
  site, before it reaches the loopback. Tailscale's 100.64.0.0/10 addresses count as the local
  network. The request declares itself with `targetAddressSpace: 'loopback'`. A managed fleet can
  allow the site by policy (`LocalNetworkAccessAllowedForUrls`).
- **CORS.** The model server must allow the KF origin: Ollama through `OLLAMA_ORIGINS`, LM Studio
  through its "Enable CORS" server setting. Both speak the OpenAI-compatible API (`/v1/models`,
  `/v1/chat/completions`, streamed).

## Decision

1. **A third kind of answering model, `reader_device`.** It is a model on the computer the reader is
   using, reached by the reader's browser over the loopback and never by the server. Ask uses, in
   order: the reader's model, if one is saved on this device and answers; then the organization's
   path from ADR 0040 (LAMU on the host, or a provider within the organization's ceiling); then the
   records that match the question, cited and with the withheld count. A phone, or a computer with
   no model saved, starts at the second step. Every answer says which model wrote it, and the
   reader's model is named as "your computer (_model_)".

2. **The reader's model may be given whatever the reader may read.** ADR 0040 decision 8 and
   KF-SAS-RQ-271 govern models the organization runs or contracts: the host's model, and a provider's,
   which is a third party. The reader's own computer is neither. It is where the reader already
   reads these records: the page shows the same text on the same machine. The provider ceiling and
   the absolute limit (`mayLeaveHost`, KF-ROUTE-001 to 005) therefore do not apply to this kind, and
   a `confidential` or `restricted` record the reader may read can be answered there. What the
   reader may not read is never read for them (§64C), so their model never receives it.
   REQ-277 says so and scopes KF-SAS-RQ-271 accordingly. RQ-271's own statement keeps its migrated
   text until the specification takes a version of its own (§100.81).

3. **Retrieval stays on the server, one turn at a time.** For each question the web application
   reads the context as the person, under their current authority: `POST /context-source/retrieve`
   and `/read`. It then hands the browser this turn's prompt only: at most four passages of at most
   2,400 characters, the last six turns of the conversation, the question and the instructions. The
   corpus, the scope and the grants never go to the browser. A grant revoked between two questions
   stops reaching the next one, as for every read. Each read is a recorded disclosure (§64C), and
   the row now also says the text was for the reader's computer (`model_recipient = 'reader_device'`,
   migration `20261224204600`). The web application states this when it prepares the turn, before
   any model is asked. The database records the statement; it cannot see the reader's computer.

4. **Only the reader's own computer.** An address is the reader's computer only if its host is
   `127.0.0.1`, `localhost` or `[::1]`, its scheme is http or https, and it has no credentials, no
   path but `/v1`, no query and no fragment. Anything else is refused (KF-ROUTE-006) by the server
   before any record is read, and by the page before it is saved. The page's CSP lets `connect-src`
   reach the loopback names and nothing else. CSP cannot name `[::1]`, so the browser refuses an
   IPv6 loopback address even though the server accepts it.

5. **A turn token binds the answer to what was served.** Preparing a turn returns a token signed
   with HMAC-SHA-256 under a key derived from the web session key with its own label. The token
   names who it was prepared for (actor, organization, acting role and clearance, as one digest),
   a nonce, an expiry fifteen minutes on, the model, the question, and the sources (number, record,
   revision, title, classification). It also carries the turn's classification, the withheld count,
   the notes and the guide. It carries no record text. Finishing a turn verifies the token before
   anything else, and a token can be finished once: a forged, altered or expired token, or one
   prepared for someone else, is refused (KF-CHAT-003), and so is a second finish (KF-CHAT-004). An
   untrusted token's refusal shows no sources and no question, at the label `restricted`.

6. **The server checks the answer.** The browser returns the model's text. The server strips a
   leading `<think>` block (to the end, if it never closes), refuses an empty answer or one over
   32,000 characters (KF-CHAT-001), and checks every citation against the token's sources
   (KF-CHAT-002, as for every answer). The answer is shown under the token's question, not the
   page's. A reasoning model's thinking is never the answer, nor a citation: the page removes that
   block from the content as well, and never shows or returns what a server sends beside it
   (`reasoning_content`, `reasoning`).

   **The answer is sealed at the reader's ceiling, not at its sources' label.** The text came from
   the browser, so KF did not write it. A reader could return anything they can read, and the
   citation check cannot catch that: uncited text can sit beside valid citations. Sealed at the
   sources' label, KF's seal would vouch that such text was, say, public. A follow-up that fell
   back to a provider would then send it off the host under that false label. The one bound KF can
   stand behind is what this session could read: the ceiling the token is bound to. So the seal
   carries the higher of that ceiling and the sources' label. The sources' own label is kept
   beside it (`sourcesClassification`) for display, never for routing. Option (b) was to seal the
   backend kind and have the router refuse every `reader_device` turn to a provider. It was not
   chosen: it changes the seal format and the router for every answer, and holds back text a
   provider may take, from a reader whose ceiling is `internal`. If the
   model cannot be reached, stops, thinks until it runs out of room and writes no answer, or the
   saved address is refused, the page asks on the server path instead and says why, in the
   server's words, from a closed set of reasons.

7. **Words as they come are marked unchecked.** The page shows the model's text as it streams, under
   "_model_ is writing on this computer. Not yet checked against its sources." The checked answer,
   or the refusal, replaces it.

8. **Drafting stays on the server.** "Record that …" fills a form through the organization's path,
   as before. The reader's model answers questions only.

9. **The choice is the device's.** `/your-model` finds Ollama (port 11434) and LM Studio (port 1234)
   on the computer, lists their models, saves one and tests it. It gives the Windows steps in plain
   words, including the value for `OLLAMA_ORIGINS` with a copy button, and suggests small models.
   The choice is kept in the browser's storage for this device (`kf.readerModel.v1`: address, model,
   app). The server keeps nothing of it. It is read back with the server's own check, so an address
   edited to point elsewhere is no choice.

10. **Sized for a small model.** Ollama's default context can be 4,096 tokens, so the prompt is
    four passages of 2,400 characters. The model may write at most 2,048 tokens: 800 for the answer
    and about 1,250 for a reasoning model to think first, since its server counts the thinking
    against the same limit. This previously read "the answer is asked for in at most 800 tokens".
    That left a reasoning model no room: qwen3-4b in LM Studio thought for about 123 tokens before
    a one-word reply (2026-12-25), so the 16-token connection test saw no answer, and an answer
    could be all thinking. The connection test now allows 256 tokens and passes a model that is
    still thinking when they run out, because it tests that the model replies, not what it says.
    Retrieval, citation and refusal are the same as on the server path.

## Options rejected

- **Sync the reader's scope to their computer and retrieve there.** A revoked grant would keep
  reaching a copy the server cannot recall. The owner ruled this out on 2026-10-20.
- **The server calls the reader's model** (a tunnel or tailnet route to each PC). Every reader's
  computer would need to be reachable from the server, with its own network identity, and the
  model server would be exposed beyond the loopback. The browser is already on that computer.
- **Treat the reader's model as a provider under the ceiling.** It would refuse the confidential
  records the owner asked about, though the reader reads them on that same screen.
- **Trust the page's completion with no token.** Any script in the page could then show an answer
  citing records that were never served, or put one answer under another question. The token makes
  the server check the answer against what it actually served.
- **Keep each prepared turn in a server-side store.** It is a second store to bound and expire. The
  token is stateless; the only state kept is the set of used nonces until they expire.
- **A browser extension or a desktop helper to reach the model.** It means one more install for
  people who are not technical, and the page can reach the loopback itself.
- **A model inside the browser (WebGPU).** A multi-gigabyte download per site, uneven hardware
  support, and no reuse of a model the person already runs. Not now.

## How we will know

- **Unit tests, `packages/agent/src/reader-turn.test.ts`.** A restricted record reaches the
  reader's prompt, and the answer is cited and sealed at `restricted`. An answer over public
  sources whose text carries restricted words is sealed at the reader's ceiling: carried back as
  public, its seal fails. A follow-up with a provider and an on-host model goes on the host, and
  the provider receives nothing. Sealed at the sources' label instead, the same follow-up went to
  the provider. Every context-source call
  names `reader_device`; the server path names none. A follow-up that falls back to a provider is
  held by the seal (KF-ROUTE-004). A citation outside the sources, or an unknown record id, is
  refused (KF-CHAT-002). The token is refused when forged, altered, relabelled, signed under
  another key, prepared for another person or context, or expired (KF-CHAT-003), and when replayed
  (KF-CHAT-004). The replay guard fails closed when full. A non-loopback address (LAN, tailnet,
  cloud, look-alike host names, credentials, a path) is refused before any read. Seven defects
  were planted one at a time (no MAC check, no replay check, any host, no citation check, no
  recipient sent, no reader binding, no expiry, sealed at the sources' label), and each turned
  the suite red.
- **Database test, `tests/database/context-source.test.ts`.** Retrieval, reads and a refusal
  record `reader_device`, and a read that says nothing records null. Any other value is refused at
  the route (400) and at the seam.
- **Browser tests.** `apps/web/e2e/reader-model.test.mjs` uses a stand-in OpenAI-compatible model on
  127.0.0.1 with CORS. It covers the page finding and saving the model, an answer streamed from it
  and then cited, a refusal when it cites a record it was not given, and a fallback when it is
  stopped. `apps/web/e2e/reader-model-live.test.mjs` (`KF_READER_MODEL_LIVE=1`) runs the same
  against a running stack with the fixture corpus.
- **Owed measurements.** How good a 3-billion-parameter model's answers are on the fixture corpus,
  compared with a provider's, and how long one takes on a laptop without a graphics card. If most
  answers are refused for citations, or take over a minute, the prompt budget and the suggested
  models are wrong.

## Consequences

- A reader with a model on their computer can ask about every record they can read, at no cost per
  question, and with no record sent to a third party.
- One-time setup per computer: install the app, allow the site (`OLLAMA_ORIGINS`, or LM Studio's
  CORS switch), pull a model, and allow the browser's prompt.
- The limits are in SPEC §100.74 to §100.82: the replay set is per process; there is no
  organization switch to forbid reader models; KF cannot see which model answered; the model app
  may keep its own logs; `[::1]` is blocked by CSP; managed fleets need the Local Network Access
  policy; drafting stays on the server; KF-SAS-RQ-271 keeps its unqualified text until the
  specification takes a version of its own; and a question the person types carries no label, on
  either path.
- A reader's answer in the conversation holds a follow-up that falls back to a provider when the
  reader's ceiling is above the provider ceiling, even if its sources were public.

## What this does not decide

- **LAMU on the reader's computer.** It is this same kind once it serves the OpenAI-compatible API
  on the loopback and allows the KF origin. No other change is needed.
- **An organization's switch to forbid reader models,** or to limit them to some classifications.
  Recorded as an open question for the owner (§100.75).
- **Agents beyond Ask** (MCP clients, Claude Code) using a local model. They already run on the
  person's computer and are outside this ADR.
