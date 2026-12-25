---
format: openwarrant/1.0
profile: spec
part_of: doc:SPEC.md
summary: The corpus and disclosure, from docs/sas/KF_Software_Architecture_Specification.md.
---
# The corpus and disclosure

## 57. The master record

A master record is one person's authorized corpus in one organization, compiled, sectioned,
sealed and delivered. It answers "what does this system hold about me, that I am authorized to
see".

It is compiled by an act, `compile_master_record`, and it carries a claim, a permission digest,
a staleness answer, its items, and a withholding ledger.

**KF-SAS-RQ-110.** A person SHALL be able to obtain the complete set of records about them that
they are authorized to see, as one compiled, sealed artifact.

## 58. Corpus identity

ADR 0013, and the correction is instructive enough to state in full.

The identity key was `(person, organization, permission_digest)`, and `permission_digest` hashed
object ids, types and content digests — a **corpus digest under the wrong name**. Sectioning
lived outside that digest. So recompiling after a relevance-only change returned `500` on a
unique violation, while the read endpoint cheerfully reported `stale: false`.

The fix follows from asking what a master record *is*. Its identity is its **corpus**: the
sorted set of `(object_id, object_type, content_digest, classification, item_state)`. Sections,
relevance and compilation time are excluded, because they are readings of the corpus and not the
corpus.

So: an unchanged corpus compiles to the same record and replays, returning 200 rather than
failing. `permission_digest` became a smaller hash over object ids and the effective ceiling,
which answers a different and useful question — *why* the corpus changed. And `stale` compares
the current corpus digest to the stored one, so it tells the truth.

The migration is a forward-only floor.

Each member's content digest is taken over its payload — the object, its typed rows, its
relations and the artifact versions it references — so what the payload reads is part of the
corpus identity, and it is named. `content.master_record_payloads(uuid[])` reads the payload for
the whole permitted set in one statement (`20260925121500`) rather than once per member, which had
made every Object View cost linear in the organization's size; it is `SECURITY INVOKER`, so it
widens nothing, and `tests/database/master-record-payloads.test.ts` holds it byte-equal to the
one-object form. `20260925121600` then found that every implementation since the first had read
an artifact relationship as its `relationship` column rather than its row, recording
`["supersedes"]` without which versions it linked. The bytes under recorded claims could not
change without making every one of them stale, so the reading is versioned rather than fixed in
place: `kf-master-record-payload-v1` is the reading as recorded, defect included, under
`kf-master-record-member-v1` and manifests `kf-master-record-v1`/`-v2`; `-payload-v2` reads every
row whole, under `kf-master-record-member-v2` and `kf-master-record-v3`. Both functions take the
format and have no default, so no caller reads one believing it is the other.

**KF-SAS-RQ-111.** A master record's identity SHALL be its corpus, and an unchanged corpus SHALL
compile to the same record rather than a conflict.

**The latest claim is the newest compilation's, whether it inserted the claim or reused it**
(`20261225065821`). A person's latest master record — what the Object View, `GET /master-record`,
the master document, the dashboard and the context source read, and what the context source's
recording seam binds a disclosure to — is chosen by `content.latest_master_record`, one function
for every reader. A compilation that reuses a claim which is not then the person's latest records
the reuse in `content.master_record_reuse`: the claim, the person and organization (held to the
claim's own by a foreign key), the compilation's time, and who recorded it under which act. It is
written under the act like the claim itself, by the same insert rule, at most once per act; it is
append-only, visible exactly where its claim is, and exported, restored and backed up like the
claim. Reusing the claim that is already latest records nothing. Before it the latest claim was
chosen by `compiled_at` alone, so a corpus that returned to an earlier state — an exclusion or a
hold released — reused the earlier claim and left the one compiled in between latest, stale on
every view and through every refresh (§100.71). The currency rows below are deliberately not what
decides it: they are transient, swept and dropped on restore, and which claim is latest must not
change when the sweep runs. What a recorded reuse does not tell is §100.98.

**A reader is told when their master record was last put together** (`20261225135824`). The
master document's header, the dashboard's panel, the document's Markdown and PDF, and
`GET /master-record` (`lastCompiledAt`, which the MCP `master_record` tool returns) say the time of
the person's newest compilation, which inserted the latest claim or reused it.
`content.latest_master_compilation` chooses that compilation, its claim and its time, and
`content.latest_master_record` is its claim, so which claim is latest and when it was put together
cannot disagree. A claim's `compiled_at` keeps its meaning: when that claim was compiled, as its
manifest and record digest hold it; it ranks claims, and the readings carry it as `compiledAt`
beside the time the reader is told. A compilation that reuses the claim already latest records
nothing, so it does not move the time: nothing the document holds changed, and the page says that
nothing had changed since it was last put together. `POST /master-record/compile` says which case
it was (`unchanged`).

**Currency is known without recounting the corpus** (`20260926110100`). Comparing the current corpus
to the recorded one means enumerating the whole permitted set with every member's payload, and an
Object View asked that on every read, so reading one record cost reading all of them. The database
now records enough to answer "nothing has moved" without it:

- `content.master_record_input_write` — one row per writing transaction and organization, written
  by a statement-level trigger (`zz_master_record_input_written`) on every table of the governed
  schemas the permitted set is read from, except those `content.master_record_input_exemption` lists
  with a reason each. The organization is the one the writer's sealed context is bound to; an
  administrator or unbound writer counts as writing for every organization.
  `tests/database/object-view-scoped.test.ts` refuses a table with neither the trigger nor an
  exemption, pins the list, and proves that no row-security policy of a noted table, nor any function one calls,
  reads an exempt one. The exemption list is itself under row security (`20260926110200`).
- `content.master_record_currency` — one row per compilation a person makes of their own record:
  the claim, the snapshot taken before the compilation read anything, the context it read under
  (organization, acting assignment, classification rank), a fingerprint of the catalog the reading
  depends on, and the next moment a grant or role assignment reaching that organization starts or
  stops. The database takes all of it from the sealed context and the catalog, and refuses a
  snapshot later than the present one; the caller supplies only which claim and which earlier
  snapshot, and an earlier snapshot can only make the answer "unknown" more often.

`content.master_record_current_format` answers "current" only when such a row matches the caller's
bound context, is unexpired, its boundary has not passed, its catalog fingerprint is today's, and no
transaction the snapshot did not see has written an input in the caller's organization or in all of
them. It never answers "stale": when it cannot show currency the reader enumerates and compares
exactly as before. Both tables are transient observations (§64B), swept, and kept out of the export
and of backup data, because a snapshot names transactions of one server; the sweep keeps every write
row a live currency row still needs.

**KF-SAS-RQ-112.** Staleness SHALL be computed by comparing the current corpus to the recorded
one, or shown absent by the database's record that no input of the reading has been written since
the compilation's snapshot, or that the records such writes named are, re-checked against the
current corpus, unchanged, and SHALL NOT be asserted by the writer.

RQ-112 is retitled in place in `0.1.0-draft.9`, not clarified. Its `0.1.0-draft.8` wording admitted
one way of knowing — comparison — and the database's record of writes is a second, which reads no
corpus; so what satisfies the requirement changed, though what it protects did not: staleness is
still never the writer's assertion, and the record can only ever show a claim current.

## 59. Projections

ADR 0014. **Master is the exact authorized corpus; everything else is a projection over it.**

`@kf/projections` is one engine. `project(master, definition, params)` returns a canonical
`kf-projection-result-v2` — members, sections, provenance, digests — and `render(result,
format)` turns that into Markdown, HTML, PDF, DOCX or JSON. The web application renders results
generically, so a new definition needs no UI code.

Every member carries its verification (§48A), in the master record's own words, and the engine
refuses a member without it, or whose label its facts do not produce, as `unlabelled_member` — so
no result can show an unverified member unlabelled, and KF-SAS-RQ-229 holds for every projection
rather than only the master record's rendering. A member whose verification the reader cannot see
is labelled "no verification is visible to this reader", and its facts are not repeated. Because
what a reader is shown changed, the projection digest now covers each member's verification, and
the format moved to `-v2`. Moving it also corrected a claim: earlier revisions said the
`kf-projection-result-v1` digest carried its tag in the preimage, and it never did; `-v2`'s does.

Two invariants hold over every result, and both are planted against:

- **⊆-corpus.** Every member of a projection is a member of the master corpus. A definition that
  reaches outside it fails.
- **Coverage.** Sections partition the corpus; a Raw Corpus remainder is always appended, so a
  definition that omits a member fails rather than hiding it.

Core definitions are pack-shipped in `ontology/projections.yaml`, so they are
compiled, R01-gated and signed with the pack. Organization-authored custom definitions are
controlled database records referencing the pack-declared grammar.

`agent_context` is a projection definition, not a format. That is the point: a reading for an
agent is subject to the same two invariants as a reading for a person. The AI proposal planner
consumes exactly that reading: it takes the reader's `agent_context` result, refuses one that is
not `agent_context`, is not that reader's, or whose projection digest does not recompute from its
own sections, uses only its members — anything else is omitted as `outside_projection` before it
reaches the authorizer or the model — and the proposal's recorded model provenance names that
reading (definition, version, corpus digest and projection digest) inside a context claim digested
as `kf-ai-proposal-context-v2`.

**KF-SAS-RQ-113.** Every reading of a corpus SHALL be a declared, versioned projection, and its
members SHALL be a subset of the corpus.

**KF-SAS-RQ-114.** A projection's sections SHALL cover its corpus, with an explicit remainder,
so that no member is silently omitted.

**KF-SAS-RQ-115.** Context assembled for an agent SHALL be a projection subject to the same
invariants as a projection rendered for a person.

## 60. The projection grammar

A closed algebra over existing primitives. No expressions, no SQL, no user-supplied predicate:

- **filter** on object type, lifecycle state, classification (at or below), item state;
- **traverse** from an anchor along named relation types, bounded depth, declared direction,
  reusing the relation propagation classes;
- **group and sort** on declared fields;
- **sections** as ordered filter groups, under the coverage invariant;
- **typed parameters** declared in the ontology.

Budgets are part of the grammar, not an operational afterthought: maximum depth, maximum rows,
maximum runtime. A projection that cannot be bounded cannot be declared.

Enforced, since `0.1.0-draft.8`, at three points. The loader refuses any key the grammar does not
name, at every level, because a misspelt `max_detph` used to be dropped and leave an unbounded
definition reading as bounded. The compiler refuses a definition above the grammar's own limits
— depth 8, 100 000 members, 30 000 ms — as ONT-018, and requires a runtime budget on every
definition. And the engine turns that budget into a deadline checked per node walked and per
member placed, refusing an overrun as `budget_exceeded` rather than truncating it, and refuses a
definition that is not statically bounded, whatever produced it.

**KF-SAS-RQ-116.** The projection grammar SHALL be closed and non-executable, and every
definition SHALL be statically bounded in depth, size and runtime.

## 61. Object Views

ADR 0015. An Object View is a projection anchored at one object, over the reader's own corpus.

The family is generated from ontology metadata, so **every** object type is browsable with no
per-type code: overview, relationships at depth one in both directions — which yields backlinks
for free — provenance, history from audit events, documents, and the actions the ontology
declares for that type.

`GET /objects/:id` is the read. Adding a new object type to the ontology makes it browsable
without a UI change, and that is the acceptance test for the design — now a test in fact:
`tests/database/object-view-every-type.test.ts` creates a record of every declared type and reads
its view. The view labels an unverified record as every projection does (§59), and reads the
verification live rather than from the compiled record.

History is read by index. An object's history is every audit event naming it and every event of an
act that targeted it; the second leg used to walk the whole ledger, because `@>` on arrays is not
leakproof and row security therefore refused the index. `core.actions_targeting` answers the
lookup under the policy's own organization predicate and returns act ids only, the events being
read under the caller's row security, and the index no longer defers its entries to a pending list
every reader would scan (`20260925142200`, `tests/database/history-plan.test.ts`). The residual is
§100.36.

**Reading has no side effects** ([ADR 0033](../decisions/0033-the-database-binds-the-principal.md),
amending ADR 0015). A view is over the reader's master record, and when that record was absent or
stale the GET used to compile it — an audited act, which a cross-site link carrying the viewer's
cookie could trigger. `GET /objects/:id` now answers `409 master_record_stale`, and
`POST /objects/:id/refresh` compiles as an act, as the reader, and serves the view. The web
application issues that POST itself when the browser reports the navigation as the person's own
— same-origin, or typed and bookmarked, by `Sec-Fetch-Site`, and never a prefetch — and asks for a
click otherwise.

**A view reads one neighbourhood, and knows its claim is current without recounting it.** The view
is evaluated over the anchor's neighbourhood with the claim's size, and yields the Result the whole
claim yields; its member budget bounds the members it evaluates. `projectNeighbourhood`
(`@kf/projections`) accepts only a definition whose declared filter admits nothing the walk did not
reach, so every member outside the neighbourhood would be excluded — counted, never placed — and it
is given the claim's size so that what it never loaded is still counted;
`tests/database/object-view-scoped.test.ts` holds the two paths byte-identical over every record of
a fixture neighbourhood. Whether the claim is current is asked first of the database's record of
writes (§58, `20260926110100`), and only when that cannot show it is the permitted set enumerated
and compared. The refresh also recompiles a claim that is current but could be shown so only by
enumerating, which the compilation reuses (ADR 0013) and records, so the next views are answered
from the record again. Compiling at that size was made possible by `20260926110000`: a claim's items
are written in one statement from the stored manifest, and a statement-level trigger checks every
new item against its manifest in one set difference, where the insert policy had expanded the
manifest once per item.

**One difference is deliberate.** The member budget bounded the corpus, so a reader of more than
5 000 records — `object_view`'s declared `max_members` — was refused 413 however small the
neighbourhood. It now bounds the members a reading evaluates, so such a reader is served; a
neighbourhood larger than the budget is still refused 413, by counting, never truncated. ADR 0015
carries the change.

**KF-SAS-RQ-117.** Every object type SHALL have a read view derived from ontology metadata,
requiring no type-specific presentation code.

## 62. The master-record boundary

The invariant: `permission(O, C)` contains **only** rows materialized into KF-governed tables
and admitted by the active organization and classification context. No table is resolved live
from an external system.

`docs/architecture/master-record-boundary.json` is the machine-readable registry, and
`assertMasterRecordBoundaryComplete` runs it against every RLS-enabled table discovered from the
migrations. It refuses an **unclassified, stale, or multiply classified** table, so adding a
governed table without a boundary decision fails before compilation rather than quietly
enlarging or shrinking what a master record claims to cover.

Federated and object-store systems remain **source boundaries, not hidden members**. External
bytes enter a claim only after ingestion creates an RLS-governed artifact and version row and
the claim records that digest. A missing mirror is therefore not silently treated as complete.

`search.document` is classified separately, as a derived projection, and its exclusion is
explicit rather than incidental. Transient observations (§64B) are a third class in the same
registry, `transientTables`, each with its expiry, and
`tests/conformance/transient-observations.test.ts` holds every one of them out of the four places
KF-SAS-RQ-220 names.

**KF-SAS-RQ-118.** Every governed table SHALL carry an explicit master-record boundary
classification, and an unclassified table SHALL fail the build.

**KF-SAS-RQ-119.** No external system SHALL be resolved live into a master record; external
content SHALL enter only as a governed row recording its digest.

## 63. The withholding ledger

A master record states what was withheld and why, as a ledger rather than an absence. A record
that omits without saying it omitted is a record that cannot be reasoned about, and it is the
difference between "you have seen everything about you" and "you have seen everything you are
cleared for, and here is the shape of what you have not".

**KF-SAS-RQ-120.** A compiled record SHALL enumerate what was withheld from it and on what
basis.

## 64. Search

One index, many audiences. The alternative — an index per clearance — is several copies of the
records with several ways to drift.

So `search.document` is a derived projection, filtered at read time by the same context that
filters everything else, and rebuildable in full from authoritative rows. It is deliberately
outside the master-record boundary, and §62 states that exclusion explicitly.

**Visibility defers to the record, and once did not.** `search.document` denormalises
`organization_id` and `classification` so a hit can be filtered and rendered without joining back
for every row. Until `20260914000100` the read policy also *decided* on that copy — and the copy is
refreshed through the outbox, which states plainly that delivery "is allowed to be late". Late is
exactly what broke it: between a reclassification committing and the drain running, the index
evaluated the old level over `search.document.body`, which holds the assembled plaintext of every
controlled document. Nothing bounded that window and nothing measured it.

The repair is not a faster drain. A shorter window is still a window, and one measured in seconds
is harder to reason about than one that cannot exist. The policy now asks whether the record itself
is visible and lets `core.object`'s own row security answer, live, in the same statement. The
denormalised columns stay and no longer decide, so a stale copy can only make the index
under-inclusive — costing a caller a result until the next drain, and disclosing nothing. The
failure direction is safe by construction rather than by punctuality.

Found while specifying §64A, which avoids the same failure by holding no authorization input at
all, and fixed in the same revision that found it.

**How a query matches** (`20260926100000`). Until then a query was read as web-search syntax over
English stems: every word had to match, so a question typed as a sentence found almost nothing, and
every record was stemmed as English, though most of Véracier's are French. The fixture reports
(§93A) keep the numbers from before.

- **Each record in its own languages.** `search.detect_languages` counts, in the first 5 000
  characters of a record's text, the function words (the configuration's stopwords) of each of
  English, French, German, Italian, Spanish, Portuguese and Dutch. The language whose function words
  the text uses most is its language; a second is kept when its own function words, not also the
  first's, number at least half the first's, because the corpora hold bilingual documents. A text
  with fewer than three function words is no evidence and stays English, as every record was before.
  The record's vector is one vector per detected language, concatenated, and
  `search.document.languages` records which.
- **Every term in every language.** A query's terms are its words less the function words of its own
  language, at most 64, and each term matches every supported language's stem of it and its
  unstemmed (`simple`) form, so a French question finds an English record through the English stem.
- **A record matches when it holds at least half of what the query says.** Its share is the sum of
  the BM25 inverse document frequencies of the terms it matches over the sum for all the query's
  terms, the frequencies counted over the records within the caller's ceiling in the scope searched.
  A word every record holds says almost nothing and a word no record holds says the most, so a
  question whose subject is absent matches little rather than everything that shares a word with it.
- **Ranked by that share, then phrase, then `ts_rank`.** Ties in the share go to a record holding the
  whole query as a phrase in one of its languages, then to PostgreSQL's `ts_rank`, which weighs a
  title above a body. A partial identifier (`CNB-22` of `CNB-2201`, by trigram) is looked for only
  when full text cannot answer — a query of at most three words and 64 characters with a term no
  record holds as a word, or with no term — and scores below every full-text match. The ranking is
  named `kf.lexical.idf_coverage(floor=0.5)+phrase+partial_identifier.v2`; it was
  `kf.lexical.full_text+partial_identifier.v1`.
- **Stated defaults, not tuned.** The one-half floor, BM25's inverse document frequency, the language
  rule and the fusion constant of §64A are stated defaults. None was fitted to an evaluation set,
  the fixture corpora's included.

It is still exhaustive within its rule: every record the caller can read that holds half of the
query is counted in the answer's total and reachable by paging, and a query of one term matches every
record holding it.

**A behaviour change: the query has no operators.** Quotes, a leading `-` and `or` were web-search
syntax, and are not interpreted now: every word is a term, and "or" is an English function word. A
caller who quoted a phrase to require it gets the phrase ranked higher, not required, and one who
wrote `-term` to exclude a word no longer excludes it.

**Terms are matched once per record, not once per term per record** (`20260926100300`). Row security
on `search.document` evaluated its read policy for every row of every term's index scan, so a long
question cost seconds at an organization's size. `search.term_hits` finds each term's records by the
index within the caller's own bound organization and ceiling, read from the sealed context and never
from an argument, with `core.object`'s read predicate written as a join; it is `SECURITY DEFINER`
only so that the join and not the per-row policy does that filtering, names no organization, raises
no ceiling, returns identifiers and term numbers only, and returns nothing to a session with no
context bound. `search.lexical_matches` stays `SECURITY INVOKER` and keeps only the records row
security admits through `search.document`, so the policy still decides, once per matching record.

**KF-SAS-RQ-121.** Search SHALL use one index for all audiences, filtered at read time by the
same authorization context as every other read.

**KF-SAS-RQ-226.** A derived index SHALL NOT decide visibility from a denormalised copy of an
authorization input; the decision SHALL be taken against the authoritative record in the same
statement that reads the index.

### 64A. The retrieval index

A second derived index beside `search.document`, and the same bargain §64 already struck: one
index, many audiences, filtered at read time. [ADR 0028](../decisions/0028-the-retrieval-index-is-masked-not-copied.md).

The migration that built canonical search refused embeddings with reasons and named the condition
for revisiting — canonical search first, because an auditor asking for every record citing a
document needs an answer that is exhaustive and explicable rather than usually about right. That
condition is met. This section is that revisiting, not a reversal of it.

**Inside the trust boundary, outside the authority boundary.** An embedding index over restricted
records is itself restricted, so it cannot live where the kernel's rules do not reach. It is also
derived, disposable and rebuildable in full from authoritative rows, so it is never authoritative
for anything — KF-SAS-RQ-010 already says so and this section adds no exception. It is not a
neighbouring program under §104 and Law 1 does not apply to it.

**The role is named here; the implementation is not.** A specification that names an engine cannot
change engines without a revision.

**The index holds no record text and no authorization input.** No body, no title, no
classification, no metadata.

"Text" rather than "content", deliberately: §100.22 records that a vector is itself a degraded
reconstruction of what it was made from, so a prohibition on holding "content" would, read
strictly, forbid the index from holding the one thing an index is for.

**Holds, not sees — and the difference is not a quibble.** A vector is made from text, only the
engine has an embedder, and the Fabric holds the text. So record text necessarily *transits* to the
engine to be embedded. It is never persisted there, which is what RQ-213 forbids and what the word
"hold" means. The two are easy to conflate and the wrong one is the memorable one: "the engine
never sees our records" is false, and a later reader who carries that phrase away will reason from
it to a conclusion this document does not support.

**What makes that transit lawful is RQ-218, and the two requirements are incomplete alone.**
Controlled text may reach the embedder because the embedder is on the host and cannot be a remote
service. Without that guarantee this design would route controlled text to a component able to
forward it onward on the presence of an ambient credential, and every other control here would sit
downstream of that. RQ-213 governs what is kept; RQ-218 governs where it may go; neither is
sufficient by itself.

**Text supplied for embedding is not persisted, and the ordinary path is refused.** An engine
built to remember things will have a write path that stores the text it was given — that is what
such a path is for. Admitting controlled records through it would persist the text by default and
populate a lexical index the Fabric does not want populated, without anyone deciding to. The
Fabric therefore writes through a path that persists no text, and a controlled record offered to
the remembering path is refused rather than quietly stored. It holds what an index needs to rank — vectors, the identifiers they
belong to, and whatever positional bookkeeping the engine's own structure requires — and nothing
that would let a stale copy answer a question the kernel should have answered. Every hit is
resolved through the same grant check every other read surface performs (§27, ADR 0027) before it
reaches a person or an agent. An engine answer naming any record outside the mask, or naming a
record twice, is refused whole rather than shortened: a list with the bad identifier quietly
removed is a short list, which is what RQ-216 forbids.

Stated as two prohibitions rather than as a list of permitted fields, deliberately. An exhaustive
list makes a conformant engine non-conformant for a structural reason unrelated to authorization —
a slot-parallel array that the index needs to score positionally is not an authorization input, and
a specification that a correct implementation fails is worse than none.

**Where the version lives, and why the bitmaps do not.** The database holds one row per
organization recording a band version, moved, once per transaction and at its commit, by a
deferred trigger on every insert, reclassification, organization change (both organizations) and
deletion of a record (`20260926100200`). It had moved at the first write, and the row lock that
took was held for the rest of the transaction, so two parallel ingests into one organization ran one
at a time. At commit, the version still moves in the same transaction as the band change, two
committing transactions still serialize on the row, and a bitmap is still valid only at the version
it was built at; a session that sets its constraints immediate gets the old locking and is no less
correct. That row is a derived table, excluded from the
master-record boundary alongside `search.document`, and it is the only durable
authorization-related thing this design adds. The bitmaps themselves are built from it and from
the live records, per process, and are never written anywhere. Two other things the design stores
are not authorization inputs: `retrieval.embed_pending`, the derived queue of records awaiting
embedding (rebuilt by enqueueing every object again; a lost row delays one embedding and discloses
nothing, because the mask pads an unembedded record closed), and `retrieval.disclosure`, the
digests of what semantic answers disclosed (RQ-219), a transient observation under §64B.

**The version never repeats** (`20260925064100`). A derived row can be lost — a restore that
leaves it out, an operator who truncates it — and the next write recreated it at version 1, so the
counter climbed back through values it had issued, and a bitmap cached at one of them became valid
again over records reclassified since. The version is now the pair (epoch, counter): the epoch is
a fresh `uuidv7()` whenever the row is created and is never changed by a bump, so a recreated row
can issue no token equal to one issued before. A restore that brings back an *earlier* row, epoch
included, is the one way left to repeat a version; §100.29 records it.

**The band bitmap is memory-only.** It is a derived copy of an authorization input, and the only
thing that makes it safe is that it never outlives the process holding it and is re-derived per
query against a version token. Stating it separately (RQ-223) rather than leaving it to rest on
what "stored" means: a memory-mapped cache is both stored and not, and that argument should not be
available to anyone.

**These requirements bind the Fabric, not the engine.** Every requirement in this section is one
the Fabric must satisfy; where an engine's behaviour is what satisfies it, choosing and configuring
that engine is how the Fabric complies. No requirement here reaches into a peer program's
implementation, and none may.

**Authorization is computed per query from live rows and applied during scoring.** The kernel
derives band-membership bitmaps from the live records, versioned against both the classification
state and the index's own slot ordering, and the engine scores only unmasked slots. Masked records
are never scored rather than filtered afterwards, so a caller cleared for a small part of the
corpus receives a full result set rather than a silently short one. Because no authorization input
is stored, a reclassification takes effect on the next query: there is no refresh to schedule and
no window to bound.

**This is the property `search.document` does not have**, and the difference is the reason this
section exists rather than extending §64. That index carries a denormalised classification refreshed
by a worker that is permitted to be late (§100.20).

**A stale or mismatched mask fails closed, asymmetrically.** Slots are append-only and positional,
so a mask shorter than the index means the newest records are not yet authorized, and those slots
are excluded. A mask *longer* than the index is refused outright: that is not a stale bitmap but one
built against a different index, and scoring by a foreign ordering is not a degraded answer but a
wrong one. Treating both the same way and calling it safe is the failure this formulation exists to
prevent.

Padding closed is safe and can still be wrong, and the Fabric's client was once wrong that way. It
cached the bitmaps it had pushed per organization, keyed on the band version alone; the version
moves in the act's transaction and the vector lands later, from the embedding worker, so the cached
bitmaps covered one slot fewer than the engine held and a newly embedded record stayed unfindable
by meaning until something else moved the version. Since `0.1.0-draft.9` the client compares the
slot count the engine's handshake reports with the count its cached bitmaps cover, and rebuilds and
pushes them again when the two differ, before the query is sent
(`packages/retrieval/src/engine.test.ts`).

**Row-level security cannot substitute for the mask**, and this is worth stating because it is
counter-intuitive. Row policies filter rows; they cannot filter inside a precomputed approximate
index, whose structure is built over a fixed row set. Any design placing an approximate index
behind a row policy needs masked scoring or accepts silent recall collapse for the least-cleared
reader. That holds regardless of where the index runs.

**The Fabric fuses rankings; it does not delegate retrieval wholesale.** Two ways to find a
record, and they fail differently. Lexical search answers "every record naming `SOP-QMS-012`" and
its answer is exhaustive within its rule (§64) — that is the property §64 exists for, and an
auditor's question is not answered by a ranking that is usually about right. Semantic search
answers "records about this", including ones that use none of the caller's words, and cannot be
exhaustive by construction.

So the lexical index stays here (§64), the semantic ranking comes from the engine, and the answer
serves three lists (`composeSearch`, `packages/search/src/compose.ts`). First, `ranked`: one list
fused from the lexical page and the re-checked semantic list by reciprocal rank fusion (Cormack,
Clarke and Büttcher, SIGIR 2009) with its published constant, k = 60 — each record's score is the
sum, over the lists it is in, of its vote there divided by (60 + its place there), which needs no
comparison between the lexical score and the engine's. A semantic place and a partial-identifier
match vote 1; a word match votes for how far its share of the query lies above the lexical floor,
(coverage − 0.5) / 0.5, so a record holding half of the question barely votes (§100.45). It is
named `kf.fused.rrf.v2(k=60; lexical vote=(coverage-0.5)/0.5; …)`, which replaced `v1`, under which
every word match voted 1: the method, its constant, its weights and the names of the rankings it
fused. Every fused result names where each ranking placed it — the
web shows "Word match #3 · Related by meaning #1" — so a merely similar record never reads as a match on the
words. Fusion adds no record and drops none it has room for; ties go to the better single place,
then the lexical place, then the identifier. Beside it, the two source lists, each under its own
ranking's name: `lexical`, the exhaustive answer with its total, and `semantic`, the engine's order.
Without a semantic list the fused list is the lexical page in its own order, and its name says so.

**`0.1.0-draft.8`'s wording is superseded, and why.** It required the rankings to be composed
rather than merged, on the argument that a merged list cannot show which results are the complete
lexical answer. Built that way, the web showed the lexical list first and the semantic list after
it, and that composed answer lost to the semantic list alone on Véracier (the numbers are in its
report, §93A): the lexical list took the first places whether or not its records were the better
ones, and people read the first places. The argument's premise no longer holds either — a fused
result names where each ranking placed it, and the exhaustive lexical list is still served beside
the fused one — so the requirement now asks for fusion by a named, stated method, the exhaustive
lexical ranking and the semantic ranking beside it, and every fused result's places. KF-SAS-RQ-224
is retitled in place and keeps its identifier.

This also settles what the Fabric takes from a retrieval engine. Such an engine is a full suite,
and the Fabric uses the part of it the boundary permits and the Fabric lacks: semantic ranking over
vectors it holds. A lexical leg inside the engine would need a copy of the record text, which
RQ-213 forbids, so that leg stays here where the text already lawfully lives.

**A degraded engine refuses.** It never returns a short result set. Where the system falls back to
lexical search, the response records that semantic ranking was unavailable as a withholding-ledger
entry (§63) rather than a separate flag, because a ledger entry carries its basis and a boolean does
not, and an agent that cannot distinguish a degraded answer from a complete one acts on it as
complete.

**Near misses are a labelled, opt-in set.** This is an obligation on the projection the compiler
produces (§59, §60), not on how an engine ranks: an engine returns a ranked result and the
compiler decides what part of it, if any, is offered as adjacent rather than requested. Records
near a question but not asked for are returned only when the caller asks, are never merged into the requested result, and the scoring function that
selected them is named in the projection that used it — so changing how nearness is computed is a
visible event. The withholding ledger does not apply to them: an unauthorized record is never a
candidate, so nothing was withheld. Reporting a count of withheld near misses would disclose the
shape of a semantic neighbourhood that is unbounded and steerable by choice of query, which is a
materially worse bargain than §63's fixed-corpus disclosure.

**No controlled content leaves the host to be embedded.** The embedder is local, a non-local
provider resolving is a refusal rather than a fallback, and the binding is evidenced at
commissioning (§91).

**KF-SAS-RQ-213.** The retrieval index SHALL hold no record text and no authorization input, and
every hit SHALL be resolved through the same grant check as every other read before it reaches a
caller.

**KF-SAS-RQ-214.** Authorization for a retrieval query SHALL be computed from live records and
applied during scoring, and no derived copy of an authorization input SHALL be stored.

**KF-SAS-RQ-215.** A mask shorter than the index SHALL exclude the unaddressed slots; a mask longer
than the index SHALL be refused.

**KF-SAS-RQ-216.** A retrieval engine that cannot serve SHALL refuse, and a result produced without
semantic ranking SHALL record that in the withholding ledger.

**KF-SAS-RQ-217.** Near misses SHALL be returned only on request, as a separately labelled set,
naming the scoring function that selected them.

**KF-SAS-RQ-218.** Controlled content SHALL NOT leave the host to be embedded, a non-local
embedding provider SHALL be refused rather than used as a fallback, and the embedder binding SHALL
NOT be replaced by a differing identity while the process runs.

**KF-SAS-RQ-219.** The retrieval engine's trace SHALL be derived and disposable, and the record of
what was disclosed SHALL be held by the kernel as a digest of that trace.

**KF-SAS-RQ-223.** A band bitmap, ceiling, coverage set or derived scope tag supplied to the
retrieval engine SHALL exist only for the life of the process holding it, and SHALL NOT be written
to durable storage of any kind.

**KF-SAS-RQ-224.** The Fabric SHALL serve one list fused from the lexical and semantic rankings by
a named, stated method, SHALL serve the exhaustive lexical ranking and the semantic ranking beside
it, and every fused result SHALL name where each ranking placed it.

**KF-SAS-RQ-225.** Record text MAY transit to an embedder on the same host and SHALL NOT be
persisted by it; the Fabric SHALL write controlled records only through a path that persists no
text, and a controlled record offered to a path that would persist it SHALL be refused.

### 64B. Transient observations

Not every stored thing is a record or a rebuildable projection. A query log observes something that
happened once: it is not authoritative, and unlike `search.document` or the retrieval index it
cannot be recomputed from anything. Without a name for that category a later reader infers that
whatever sits outside the records is rebuildable, writes a restore procedure on that assumption, and
silently loses what was never recoverable. [ADR 0029](../decisions/0029-transient-observations-are-a-third-category.md).

| | Authoritative | Rebuildable | On loss |
| --- | --- | --- | --- |
| Record | yes | — | Law 6; never deleted |
| Derived projection | no | yes | rebuild it |
| Transient observation | no | no | expected |

Raw queries are transient observations rather than records, which is why Law 6 is untouched: a
query was never a record. They expire on a stated window, and **expiry means nothing unless every
copy expires** — so a transient observation is excluded from the preservation export, whose
retention is unbounded and would otherwise keep every search anyone ever ran; from the
master-record boundary; from checkpoint coverage, which signs state and would pin it
cryptographically; and from any backup retained past the window. Missing one of the four makes the
guarantee false.

What managers need from the log is an aggregate — which records recur in higher-clearance replays
of lower-clearance queries — and that aggregate is a durable record carrying a count of distinct
persons and never which persons. The log itself carries identity while it lives, because otherwise
the aggregate cannot distinguish many people wanting a record from one person wanting it many
times, and those mean opposite things. Reading the log with attribution is its own act requiring its
own grant.

The replay is structurally necessary rather than convenient: under §64A a masked record is never
scored, so the original query genuinely cannot know whether a withheld record would have ranked.
Only an unmasked run can, and only somebody cleared for those records may perform one. What was
withheld is computed at the replayer's ceiling and never persisted, because written down it becomes
a classified fact about records at whatever classification the writer guessed.

The signal is biased and the requirement says so. It measures demand from people who searched for
what they could not find; people who have learned the system will not help them stop searching, so
it decays toward zero exactly where the access problem is worst. A quiet report is not evidence of
no unmet demand.

**As built** (`20260925070000`, `20260925130200`). A query is recorded by a definer seam that takes
the organization, ceiling and person from the sealed context, and no application role writes any
table here. "Carries identity" is met by a keyed pseudonym rather than a person column: `asker_key`
is an HMAC of the person under a key in `search.asker_key`, which no application role can read,
and which rotates with the 90-day window and is swept like the log. Turning a key back into a
person needs the owner credential and a list of candidates — the "own act with its own grant" this
section asks for, in its narrowest form — and after the key is swept not even that. Every table is
swept at 90 days. The owner decided on 2026-09-25 that this retention covers the query text of every
search, a retrieval for an agent's context (§64C) included: 90 days in `search.recorded_query`, and
nowhere else.

Query text is kept nowhere else. The API's request log records a request by the route it matched,
the UUIDs among its parameters and the names, never the values, of its query parameters, and omits
the fields in which PostgreSQL quotes row contents; the web server's development request, fetch and
server-function logging is off (`apps/api/src/request-log.test.ts`). `0.1.0-draft.8`'s retention
claim was incomplete: until this change `api.log` kept the full URL of every `GET /search?q=…`, and
so its query text, outside the sweep, beside a master-record link's capability and, for a
constraint violation, the row PostgreSQL quoted.

A person lists and replays **their own** recorded queries
(`GET /search/recorded-queries`, `POST /search/recorded-queries/:id/replay`) through a seam that
recomputes the bound principal's key under every live key and takes no person argument; a replay
runs at their ceiling now, returns what the original ceiling withheld without storing it, and
counts each such record they may read once, for that pseudonym, into `org.access_demand`.

The replay by *somebody else* — somebody cleared higher re-running lower-cleared people's queries,
which produces the aggregate's strongest signal — is built as the aggregate alone
(`POST /search/demand/replay`; ADR 0029, amended 2026-09-24). The server re-runs the organization's
recorded queries asked below the caller's ceiling, at the caller's ceiling and grants, and counts
what each original ceiling withheld; the caller receives records they may read, each with its
count of distinct persons, and how many queries were replayed — never a query's text, its
recorded-query id or time, or its asker. Other people's recorded queries are never listed to
anyone, and no attributed read of the log is built: "its own act requiring its own grant" is met
only by the owner credential and a list of candidates, as above. §100.30 records the rotation's
cost: a person whose key rotated between two queries counts as two askers.

**A refusal before anyone is bound is an observation too** (`20260926200200`). The recorded queries
and the context disclosures (§64C) take who and where from the sealed context, so a request
`kf-attestor` refused — a ceiling above the person's clearance, an undeclared agent, a role not
held — bound nobody and left one `attestor.log` line, attributable to no one and outside these
rules. A context-source or search request that `kf-attestor` refuses after verifying the token is
now recorded by the attestor, and only by it, in `search.identification_refusal`: the organization
asked for; the surface; the failure; the agent client the token named; the rank of the
classification asked for; and the asker as that person's keyed pseudonym. A row is written only
when the token's subject is linked to a person who belongs to the organization named — theirs, or
through an assignment, live or past, scoped to it or its records — and the recording function
itself enforces it (`20260927000100`), so an attestor bypassed or impersonated writes nothing
more. Anything else, an unlinked subject or a person naming another organization, leaves only the
attestor's log line. It is a transient observation like its siblings. Token defects, and a request
naming no role, are refused before a subject is verified, so there is nobody to attribute them
to, and they are not recorded (`tests/permissions/attestor.test.ts`).

**KF-SAS-RQ-220.** A stored thing that is neither authoritative nor rebuildable SHALL be declared a
transient observation, SHALL carry a stated expiry, and SHALL be excluded from the preservation
export, the master-record boundary, checkpoint coverage and any backup retained beyond its window.

**KF-SAS-RQ-221.** Recorded queries SHALL be transient observations rather than records, and a
durable demand aggregate over them SHALL identify records and counts of distinct persons, never
which persons.

**KF-SAS-RQ-247.** A recorded query SHALL NOT be disclosed to anyone but its asker; a replay by
another person SHALL return only the aggregate.

How much of that may be told to the person who asked is [ADR 0037](../decisions/0037-what-a-query-withheld-is-a-count-within-your-ceiling.md)'s
answer, accepted 2026-09-24 and implemented: one count, `withheldCount`, of matching records at or below
their clearance that no grant reaches — something they could ask for — computed with the answer and
stored nowhere. Nothing above their clearance is counted, because a count above the ceiling proves
that such records exist and match; and no title, identifier or type of anything withheld is given.

**KF-SAS-RQ-222.** What a query withheld from a caller SHALL be computed on demand at the ceiling of
the person asking, and SHALL NOT be persisted; what remains withheld from that person SHALL be
disclosed to them only as one count of matching records at or below their ceiling that no grant
reaches.

### 64C. The context source

An agent assembles its context from records, and until `20260926000300` it could do so only through
the agent tools (§82) or a master record fetched whole. LAMU's context compiler reads the Fabric as a
source instead, record by record, and every one of those reads puts record text in front of an agent
acting for a person. So the source is built as a disclosure path under the same rules as every
other read, and each disclosure is recorded.

The routes are in `apps/api/src/routes/context-source.ts`:

- `POST /context-source/retrieve {query, limit}` answers a list of source references: the caller's
  semantic ranking from composed search (§64A), re-checked under their row security and grants as
  every search hit is, and kept to the members of their `agent_context` projection (§59) — the
  records their latest master record included, at the revision it included them. A reference names
  the record, its revision (the master-record member digest) and the SHA-256 of the exact text a
  read returns. There is no lexical fallback: without the retrieval engine it refuses.
- `POST /context-source/read` answers one reference with a `kf.context-source-record/v1`: the text,
  the classification, and `trust: untrusted`, `localOnly: true`, `retention: ephemeral`. A record
  whose source is text is its verified bytes. Any other record is served as its facts,
  `kf.context-facts/v2`: what the record says — the envelope's title, type, classification, state,
  identifier and times, its own typed rows, and each file version's number, label, media type, size,
  digest and time — and never the grants that reach it or their reasons, the rows of other records
  that reference it, bookkeeping, or identity links. Version 1 served the whole master-record
  payload, grant reasons included; INT-07 observed it. The revision still covers the grants, so a
  grant change moves the revision and not the text.
- `POST /context-source/revision` answers the same decision as `read` with `{revision, digest}` and
  no text, for the consumer's recheck.

**Current authority on every call.** Each route identifies the caller through `kf-attestor`, binds
the principal in every transaction and decides from live rows, never from what an earlier call
returned. A read or revision check is answered only when the caller may read the record now, at
the revision and text digest asked for, and their latest master record included it at that
revision. Otherwise:

- `403 KF-CTX-002` — no longer readable, and one of the caller's own master records once included
  it; given only then, because only then does it confirm nothing the Fabric had not already told
  them;
- `409 KF-CTX-003` — readable, but its revision or its text moved;
- `409 KF-CTX-004` and `KF-CTX-005` — readable and unchanged, but not in the caller's latest master
  record at that revision, or they have no master record: there is nothing to bind the disclosure
  to, and the remedy is to compile;
- `503 KF-CTX-006` and `KF-CTX-007` — no semantic ranking to retrieve with, or text that cannot be
  served (not UTF-8, or larger than the consumer accepts);
- `404 KF-CTX-001` — everything else: absent, another organization's, above the ceiling, never
  granted, or not an identifier the Fabric issues. One body, byte for byte, whatever the reason.

**Local only.** A read's record says `localOnly: true`, so the routes answer only a direct
loopback connection carrying no forwarding header, and refuse anything else `403
local_transport_required` before identifying anybody. A reverse proxy in front of them would make
the label false and is not a supported deployment.

**Every answer and every decision's refusal is recorded** in `search.context_disclosure`, a
transient observation (§64B), in the transaction that decides it, and the answer is sent only after
that commits: a disclosure that could not be recorded is not made. An answer is bound to the corpus
digest of the caller's latest master record, and the recording seam refuses one bound to any other
corpus, or a read of a record that corpus did not include at the revision served. A row holds no
text, no query and no person column: the asker is the pseudonymous `asker_key` of §64B, and the
declared agent (ADR 0035) is copied from the sealed attestation, never from the application. A
`KF-CTX-001` row names no record, and the seam refuses to write one that does, so the log cannot
confirm that a guessed identifier exists. What is not a decision is not a disclosure and is not
recorded there: a refusal of transport (`local_transport_required`), an unconfigured store, or a
failure answered `503 source_unavailable`; an identification refusal is recorded by the attestor
instead (§64B). `tests/database/context-source.test.ts` plants each case.

**A disclosure can say who the text was for.** A request may say its context is for a model on the
reader's own computer, `modelRecipient: "reader_device"` (ADR 0046, §24B). The web application says
so when it prepares an Ask turn its browser will send to that model. Every row the request writes,
answers and refusals alike, then records `model_recipient = 'reader_device'` (migration
`20261224204600`). Nothing else changes: the same decision, the same text and the same refusals.
The column is a closed value, and the seam refuses any other, so the row still names nobody, holds
no text and names no model or address. Null means the request did not say: LAMU's compiler, and the
in-app agent's server-side turn, whose model is chosen after the reads. The row records the web
application's statement. The database cannot see the reader's computer.

INT-07, the Fabric's source-policy proof for LAMU 0.7, ran this path end to end — a compile and an
execute over the Fabric's context source, under a clearance above and below the control record's, a
forged and a random reference, a revision moved and a grant revoked mid-run, a planted needle, and
a delegated token for an undeclared and a declared agent — and the owner accepted it on 2026-09-26,
relayed rather than signed (`fixtures/veracier/evidence/int-07/2026-09-25-clean/`). The
observations it recorded on the Fabric's side are each resolved in this revision: query text in the request log
(§64B), grant reasons in a record's facts (above), and identification refusals that left no row
(§64B). §100.38 records what remains.

**KF-SAS-RQ-250.** A context read SHALL be recorded as a disclosure bound to the corpus digest of
the reader's master record that included the record at the revision served, and a disclosure that
cannot be so recorded SHALL NOT be made.

**KF-SAS-RQ-251.** Every refusal of a context read SHALL be recorded, and a refusal for a record the
reader was never shown SHALL NOT name that record, in the answer or in the record of it.

**KF-SAS-RQ-252.** A context read SHALL answer that a record is no longer permitted only for a record
one of the reader's own master records included; every other unreadable record SHALL receive one
byte-identical not-found answer, whatever the reason.

**KF-SAS-RQ-253.** A context source SHALL re-check the reader's current authority on every
retrieval, read and revision check, SHALL refuse a record whose revision or text moved, and SHALL
serve only a direct loopback caller while its records claim local-only transport.

---
