---
format: openwarrant/1.0
profile: spec
part_of: doc:SPEC.md
summary: Governance, from docs/sas/KF_Software_Architecture_Specification.md.
---
# Governance

## 94. Governance of this specification

**94.1** This specification is a controlled document of the Knowledge Fabric program.

**94.2** Accepted revisions are immutable. A revision records SHA-256 over this document's exact
bytes together with a snapshot of §106, and acceptance is performed by a human. An agent may
propose a revision of the document that governs it, and may not accept one.

**94.3** A revision that changes an architectural meaning, an authority boundary, a required
semantic, a state model or a compatibility guarantee requires a decision record (§96).

**94.4** Typographical, formatting and clearly non-semantic corrections use ordinary revision
history and do not require a new decision record. They still produce a new digest, and therefore
a new proposed revision.

**94.5** The official document identifier is allocated through the OpenHuman Identifier Registry.
Until then this file has no official enterprise identity, and its file name is not an allocation.
The Fabric can now allocate its own identifiers (§65); doing so for this document is a human act
and is deliberately outstanding.

**94.6** After acceptance, the accepted revision is normative. Every export, mirror and generated
copy states the exact revision it was compiled from and that revision's digest, and whether that
revision is accepted is read from its record under `docs/sas/retired-revisions/`, never inferred from the
copy. Earlier wording said every copy states "the accepted revision", which the one generated copy
cannot honestly do: `docs/sas/generated/NORMATIVE.md` is compiled by `war compile` from the
document as it stands, which between a proposal and its acceptance is a proposed revision, and
`tests/deployment/normative-projection.test.ts` holds it to that document's digest and revision
record. KF-SAS-RQ-181 is clarified in place to say so. Where this document describes behaviour
the code does not have, the code is right and this document has drifted: the remedy is a new
revision, not an edit to the accepted one.

**KF-SAS-RQ-180.** This specification SHALL be governed by digest, its accepted revisions SHALL
be immutable, and acceptance SHALL be performed by a human actor.

**KF-SAS-RQ-181.** Every copy or export of this specification SHALL state the revision and digest
it reproduces, and SHALL NOT present a revision as accepted that its revision record does not
record as accepted.

## 95. Change procedure

1. Open a decision record stating the problem, the measurement and the options.
2. Propose a revision of this document; the proposal records the digest and the §106 diff.
3. Supersede or amend the Warrants the change affects.
4. Preserve the original requirement and its evidence history. A requirement that turned out to
   be wrong is superseded, never erased.

## 96. Decision records

The decision records in `docs/decisions/` — counted in
[`generated/measurements.md`](../../generated/measurements.md) — are the program's reasoning,
and this specification is downstream of them: where a section here states a rule, the ADR that
decided it says what was measured and what was rejected.

Every record is an OpenWarrant atom in `docs/decisions/atoms/`, named `KF-ADR-` and its number and
slug, whose frontmatter carries its status and decision date. Each earlier path in
`docs/decisions/`, the number and slug alone, is a symbolic link to its atom, so every citation
written before the move — this document's, and those inside signed responses — still resolves.

The supersession graph, which nothing else in the repository states in one place:

| Relation | Records |
|---|---|
| superseded | 0008 by 0011; 0009 by 0022 |
| partially superseded | 0004's licence half by 0005; the rest of 0004 stands |
| amended | 0011's identity key by 0013; 0004's seven-day floor, waived by 0032; 0015's read, which no longer compiles a stale master record, by 0033 |
| builds on | 0014→0013; 0015→0014; 0016→{0008, 0011, 0013}; 0017→{0004, 0006}; 0018→{0006, 0016}; 0019→0018; 0020→{0016, 0017}; 0021→{0006, 0016}; 0022→0009; 0027→{0011, 0016, 0025, 0026}; 0028→{0010, 0016, 0023, 0027}; 0029→{0016, 0024}; 0030→{0002, 0010, 0013, 0023, 0028}; 0034→{0024, 0031}; 0035→{0020, 0033}; 0036→{0016, 0020}; 0037→{0027, 0029} |
| supersedes a rationale rather than a record | 0028 supersedes the "no `pgvector`" reasoning in `database/migrations/20260811001800_search.sql`, on the condition that reasoning set |
| accepted by the owner on 2026-09-24 | 0034, 0035, 0036 and 0037, all implemented; until `0.1.0-draft.9` this row read "proposed, awaiting the owner" |
| proposed, awaiting the owner | 0038→{0016, 0019, 0020, 0027, 0033, 0036}, built (§24A); 0039→{0004, 0017, 0028}, built except the host it chooses (§85, §87, §88, §91); 0040→{0014, 0016, 0024, 0028, 0031, 0034, 0035, 0038}, built (§24B); 0046→{0028, 0037, 0040}, built (§24B, §64C), amending 0040's decision 8 for a model on the reader's own computer |

A superseded record is kept in full. ADR 0008 remains as the measured problem and the options
history even though its recommendation no longer applies, because deleting it would leave ADR
0011 asserting a fix to a defect nobody could read.

**KF-SAS-RQ-182.** Architectural decisions SHALL be recorded with their measurement and rejected
options, and a superseded record SHALL be retained in full.

## 97. The requirement ladder

**97.1** Each §106 row is one stable architectural requirement, referenced as
`sas://KF-SAS-RQ-<NNN>`.

**97.2** Identifiers are **append-only**. A row may be added and may be retitled. It may never be
removed or renumbered: a Warrant that implemented it would then reference nothing, and a
requirement that turned out to be wrong is evidence, not a mistake to be tidied away.

**97.3** Status is **derived**, never asserted here. What is satisfied is computed from the
Warrants and evidence that trace to each requirement. This document does not tick boxes, and the
absence of a status column in §106 is deliberate.

**97.4** Numbering leaves gaps between groups so a group can grow without renumbering.

**KF-SAS-RQ-183.** Requirement identifiers SHALL be append-only, and requirement status SHALL be
derived from evidence rather than recorded in this document.

## 98. Implementation phases

Eleven phases. Nine are delivered and two are not started, and the two that are not are the ones
that decide whether this is a system or a service.

Phases 0 through 6 correspond to the eight gates the repository has tracked since it was created;
phases 7 and 8 are the platform and institutional work of 2026-09; phases 9 and 10 are the v1.0
gate.

### Phase 0 — Repository, toolchain and local stack

Deliver:

- the pnpm workspace, TypeScript configuration and lint gate;
- a local PostgreSQL 18, object store and identity provider by compose;
- continuous integration running the same commands a developer runs.

Exit:

- a fresh clone reaches a running local stack and a green gate.

### Phase 1 — Ontology compiler and the R01 pack

Deliver:

- the YAML sources under `ontology/` as the canonical domain source;
- the compiler and its ten generated artifacts;
- the release pack, its manifest and its approval mechanism;
- R01 preservation with declared additions.

Exit:

- the ontology compiles, `generated/` reproduces byte-identically, and every approved R01
  definition is preserved.

### Phase 2 — The PostgreSQL authority kernel

Deliver:

- objects, actions, the audit chain and the outbox;
- row-level security on the object boundary, with policies scoped by organization and
  classification;
- the typed action dispatcher and its refusal codes;
- the registry mirror, so an undeclared token fails a key.

Exit:

- every planted violation in the kernel suite is refused, against a real PostgreSQL.

### Phase 3 — Evidence vault and preservation

Deliver:

- artifacts, versions and digest addressing;
- ingestion by copy or by reference;
- document parsing to atoms with recorded loss and parser identity;
- the preservation export, its closed inventory and its round trip.

Exit:

- an export imported into an empty database re-exports byte-identically.

### Phase 4 — Work control, product configuration and quality

Deliver:

- the path from a captured initiative to a closed project;
- products, configuration items and baselines;
- controlled documents, corrective actions, suppliers and training;
- separation of duty on the acts that judge other acts.

Exit:

- an end-to-end scenario walks initiative to closed project through declared actions only, with
  no direct table writes.

### Phase 5 — Search, federation and agent-safe interfaces

Deliver:

- one derived search index, filtered at read time;
- federation adapters that import metadata and digests without becoming an authority;
- eight agent read tools and one rollback-only rehearsal.

Exit:

- a federated record stays canonical in its own system, and an agent can determine what would
  happen without being able to make it happen.

### Phase 6 — Operational hardening

Deliver:

- the systemd units and timers, each under a distinct account;
- backup, off-site verification and the monthly restore drill;
- signed Merkle checkpoints from an isolated process;
- readiness checks and an alert path with its own heartbeat.

Exit:

- the shipped scripts restore a backup and prove it restored.

### Phase 7 — The corpus platform

Deliver:

- corpus identity for the master record, with truthful staleness;
- one projection engine, a closed grammar and pack-shipped definitions;
- Object Views for every object type from ontology metadata;
- access as a grant, with an explainable denial;
- storage locations, replication and verification.

Exit:

- a new object type added to the ontology is browsable with no presentation code, and a denial
  returns the path that caused it.

### Phase 8 — Institutional acts and external sources

Deliver:

- identifier allocation as an act, with a receipt channel;
- Warrants as institutional records while Git remains Source Holder;
- the act capability on institutional actions, and service actors barred from them;
- publication writing exactly one verified public copy;
- external Source Holders admitted per file with revision and exporter recorded.

Exit:

- the Fabric allocates a real enterprise identifier for a record whose bytes another system owns,
  and records the act.

### Phase 9 — A commissioned host and its operating evidence

Deliver:

- a production database and a migrator credential, created by a human decision;
- the release promoted byte-for-byte onto a host meeting §85;
- host preflight completed after a reboot, with evidence from that host;
- a real identity provider, TLS termination, key custody and an alert a person received.

Exit:

- the Fabric serves records from a commissioned host, and every control in the deployment
  contract has been exercised with evidence from it.

### Phase 10 — v1.0

Deliver:

- the parity window run to its declared floor on the commissioned host;
- an accepted cutover;
- a signed, approved schema pack in sync with the ontology it describes;
- a green continuous-integration run on the tagged commit.

Exit:

- every criterion in the v1.0 decision record is met, and the tag is cut.

## 99. System acceptance criteria

The Knowledge Fabric is acceptable when:

1. no controlled change can exist in a commit without a matching act and audit event;
2. an unbound connection reads nothing;
3. a caller cannot bind a classification ceiling higher than recorded clearance allows;
4. a person with clearance and no grant has an empty corpus;
5. every refusal carries a named code, and no refusal surfaces as an untyped error;
6. a retried act applies at most once, and its replayed receipt is re-read rather than rebuilt;
7. the audit chain verifies independently of the process that wrote it;
8. an institutional act is refused to a service actor whatever grants reach it;
9. an allocated identifier can never be named, suggested or influenced by its requester;
10. an unchanged corpus compiles to the same master record;
11. every reading of a corpus is a declared projection, its members a subset of that corpus;
12. every governed table carries an explicit master-record boundary classification;
13. an export imported into an empty database re-exports byte-identically;
14. a version's bytes are servable from a verified secondary copy when the primary fails;
15. a public copy exists only where a publication act put it, in a store declared public;
16. unpublishing, revocation and supersession leave the record in place;
17. every approved R01 definition is preserved byte-identically and every addition is declared;
18. `generated/` reproduces byte-identically from its source;
19. an external record's Source Holder is unchanged by KF recording it;
20. an external copy records the exact revision read and the converter that produced it;
21. every documented control cites an artifact, and every cited path resolves;
22. every host requirement is probed, on a minimal image;
23. restore is proven on a schedule using the shipped scripts;
24. an alert path is exercised independently of any failure;
25. every gate can be made to fail by a planted violation of the thing it checks;
26. a known gap is enumerable rather than an inline marker;
27. a human-only act cannot be performed by any automation in this repository;
28. this specification's accepted revision matches the bytes it governs.

## 100. Known gaps and accepted limits

Recorded here so that accepting this specification is an informed act, and so that §12's third
kind of claim has one home.

**100.1 The distributed validator checks three declared rules.** Narrowed in `0.1.0-draft.8`,
which first stated it as "six invariants exist only in prose". Every declared invariant is now
enforced in the database or the dispatcher, each with a planted test (§42,
`tests/database/rule-ledger.test.ts`). What remains is the R01 pack's `validate_graph.py`, frozen
byte-identical with the release, which checks KF-GRAPH-001, KF-FIN-001 and KF-FIN-003 and nothing
else; a consumer validating a graph offline with it gets no other rule, and it does not check
relation endpoint types either (§100.2). Changing it is a pack re-cut and a human signature. Bears
on KF-SAS-RQ-078.

**100.2 Relation types declare no source or target types — closed.** Closed in `0.1.0-draft.8`:
the ontology declares both ends of every relation, the compiler refuses one that omits either, and
the database refuses an edge of an undeclared shape (§35, `20260925030300`, KF-SAS-RQ-244). What
remains is §100.1's: the frozen `validate_graph.py` does not check endpoint types. Bears on
KF-SAS-RQ-070.

**100.3 The product/instance seam holds everywhere but one approved pin.** Narrowed in
`0.1.0-draft.8`, which found the old wording backwards (§70.2): a different registry compiles, and
the database accepts its identifiers once its namespaces are seeded; `registry-check` refuses it,
because `ontology/meta.yaml` pins `OH-` in an approved pack. The remaining pins are that file, the
two generated artifacts compiled from it, and `packages/ontology-compiler/src/damm.ts` — the last a
code coupling that can be fixed without the pack owner, the others not. Narrowed again in
`0.1.0-draft.9` (2026-10-07): `damm.ts` names no prefix and no namespace; `identifierGrammar`
compiles the validator from the registry's own `grammars.yaml`, and registry-check's reject-vector
gate is checked against the registry under test, so it is no longer vacuous for a second one
(`tests/ontology/registry-separability.test.ts` plants a valid second-registry identifier among its
reject vectors and requires the gate to name it). The remaining pins are `ontology/meta.yaml` and
the two artifacts compiled from it — the governance act of §70.2. Bears on KF-SAS-RQ-139,
and §70.2 explains why un-pinning `meta.yaml` is a governance act.

**100.4 Replication and verification are not scheduled anywhere.** The service and timer exist;
no host runs them. Bears on KF-SAS-RQ-097.

**100.5 Store addresses are bound by whoever presents them first.** Narrowed in
`0.1.0-draft.8`, which first recorded that the checkpoint runner and ingestion addressed the
working store directly. The checkpoint runner never did — its anchor bucket is not an artifact
store — and every process that holds a store now resolves it against its declared row and binds an
address through one seam that never rebinds (§50, `20260925160000`). Until then nothing but tests
had declared a `durable` store, so replication into one would have failed on a foreign key. What
remains: the first process to present a store's address binds it, and nothing checks that address
against an approved one; and the checkpoint anchor bucket is outside the registry by design. Bears
on KF-SAS-RQ-095 and RQ-249.

**100.6 Two schema packs are signed snapshots that no longer describe their source**, admitted
with reasons, and one registry pack is in the same state. Each is an admission that a re-cut and
a fresh human signature are owed. The `0.1.0-draft.8` ontology changes — observations, relation
endpoints, the product, quality and work-control create acts, the engagement lifecycle — widen the
first of those gaps; the re-cut is `pnpm ontology:pack 1.0.0-draft.5`, and the signature
(`pnpm ontology:approve release/knowledge-fabric-1.0.0-draft.5`) is the owner's. Milestones M2 to
M5 widen it again: the verification-policy, proposal, role-preset, overview, routing,
notification-preference, qualification and invitation acts; the `organization_overview`,
`qualification_pack` and `qualification_record` types; and the `requires_qualification`
declaration on an action type. The same re-cut and signature carry them.

**100.7 Three ML policy predicates are unmeasured — closed.** Closed in `0.1.0-draft.8`: measured
with rows by `tests/database/rls-read-cost.test.ts`, the figures in ADR 0007's dated section, none
near the 950 ms of their sibling (§39). Bears on KF-SAS-RQ-075.

**100.8 Delegation depth is unbounded — closed.** Closed in `0.1.0-draft.8`: the database
refuses a delegation of a delegated role assignment or access grant
([ADR 0036](../decisions/0036-delegation-is-one-level-and-assignments-expire.md), accepted
2026-09-24; §18, `20260925153600`). Bears on KF-SAS-RQ-039 and RQ-246.

**100.9 Role assignments and project memberships do not expire — closed.** Closed in
`0.1.0-draft.8`: every new one ends within 366 days, renewal being a new attributed assignment
(ADR 0036, §18, §76). What remains is what was made before the rule: those rows are grandfathered,
and readiness reports each as having no review date until it is renewed. Bears on KF-SAS-RQ-246.

**100.10 No host has ever been commissioned.** Phase 9 is not started. Four of the five v1.0
criteria queue behind it, and one carries a floor that cannot begin counting until it exists.
Narrowed in `0.1.0-draft.9` (2026-10-07): the install was rehearsed on a VM shaped like the first
host, with stand-ins for the tailnet and B2, through a signed and verified checkpoint, an off-site
backup and a verified restore drill, and an unwatched reboot; `kf-commissioning` satisfied 9 of 11
checks, and the two it did not are owner-supplied
(`docs/warrants/KF-WAR-0001/evidence/rehearsal-2026-10-07-commissioning-after-reboot.json`). A
rehearsal is not commissioning: the real host, its accounts and a person's alert and login remain.

**100.11 Continuous integration has never been green on a tagged commit**, which is a v1.0
criterion in its own right. The criterion now covers this document too: a `sas` job runs
`war check --generated` on every change, so `docs/sas/generated/NORMATIVE.md` drifting from a
fresh compile fails the build, and so does any error war reports.

**100.12 Cross-repository requirement resolution does not exist — closed.** Closed in
`0.1.0-draft.8`: `scripts/resolve-sas-citations.mjs` resolves every `KF-SAS-RQ-NNN` citation in
any tree against `docs/sas/generated/NORMATIVE.json`, reports one no revision has ever held as
unresolved and one a revision once held as retired, and refuses to report success when it found
no citation at all. A citation it has not been run over is still a claim; KF-SAS-RQ-184 stands.

**100.13 The release pack asserts its own manifest is unsigned** even after signing, because the
gap list is composed at build time and travels into the approval unchanged. Cosmetic, and
recorded rather than quietly corrected.

**100.14 This program's verification independence is nil.** All nine dimensions are recorded
`false` in `openwarrant.toml`. This repository is authored and verified by one person working
with one agent. Role separation by one person is not organizational independence, and an absent
field would read as unexamined where `false` reads as examined and absent.

**100.15 Forcing row-level security was decided, and is done.** Recorded here on 2026-09-04 as
seventy-three tables that enabled row-level security without forcing it, with the question left
open whether forcing should reach the domain tables. The 2026-09-23 red-team pass answered it:
the gap was the whole of what stood between a login inheriting the schema owner and every tenant's
rows. `20260924000200` forces every table that enables it and refuses to complete otherwise, and
`tests/database/row-security-forced.test.ts` gates the future; KF-SAS-RQ-239 states the rule. What
remains is a runtime measurement on a host after that migration, which none has had (§38).

**KF-SAS-RQ-184.** A requirement cited from another repository SHOULD be resolvable against this
document by a tool, and until it is, such a citation SHALL be treated as an unverified claim.

**100.16 The organization's legal name is compiled in, not configured — closed.** Closed in
`0.1.0-draft.8`: the dogfood bootstrap reads it from `KF_ORGANIZATION_LEGAL_NAME` and refuses to
start without it, and `apps/api/src/dogfood/legal-name.test.ts` refuses the name reappearing in
source. Bears on KF-SAS-RQ-192; §100.3 is what remains of the deployment's identity in the
product.

**100.17 The phase ladder is full against a hard cap.** §98 uses phases 0 through 10, and the
tooling that reads them caps a phase number at 10. A twelfth objective — a data-primitives phase,
for instance — cannot be added without restructuring the ladder. Recorded rather than worked
around, because renumbering objectives would break every reference to them. Since
`0.1.0-draft.9` the work after the ladder is scheduled by the roadmap, `docs/ROADMAP.md`, and the
Warrant it names for each milestone, not by a phase; §100.24 says why that is the workaround and
not a fix.

**100.18 Two of ADR 0024's latency bars are unmeasured, no bar has a commissioned host's figure,
and there is no chat integration.** Narrowed in `0.1.0-draft.8`, which first stated that none was
measured and that the cheap capture path and the web capture form did not exist. The capture path
exists — `observation`, `POST /capture/observation`, `kf note`, the web capture form, one act each
([ADR 0034](../decisions/0034-an-observation-is-captured-then-promoted.md), accepted 2026-09-24; §8A) — and
three of the five bars are measured by `scripts/latency-bars.mjs`, each within its bar on the
newest run (the object view only after its payload was read in one pass, §58). Still open:
recording an observation from intent to durable and attaching evidence are unmeasured, the first
because it includes a person; every recorded run is a workstation's; and there is no chat
integration. Bears on KF-SAS-RQ-200 through RQ-203.

**100.19 How an agent authenticates when acting for a named human is undecided — closed.** Closed
in `0.1.0-draft.8` by token exchange, the attestor's check of the `act` claim, declared agents and
`core.action.agent_participation` written by the database (§24,
[ADR 0035](../decisions/0035-an-agent-acts-for-a-named-human.md), `20260925100000`).
KF-SAS-RQ-204 is implemented, and the owner accepted the decision on 2026-09-24.

**100.21 The retrieval engine is built, and nobody independent has verified it.** Retitled in
`0.1.0-draft.9`, which found the engine's side built; `0.1.0-draft.8` titled it "built on the
Fabric's side and largely unbuilt on the engine's". First recorded as "specified and largely unbuilt, on both sides": seven items, counted
rather than described, so that a later reader could tell a specified capability from a shipped
one — in the engine, a mask predicate of tenancy rather than clearance, no entry point for an
externally supplied mask, no socket server, no encryption at rest, and no write path storing a
vector without its text; here, no band-bitmap builder and no embed-on-ingest path.

Narrowed in `0.1.0-draft.8`: the Fabric's two items are built. The band-bitmap builder derives
masks per query from live rows (`@kf/retrieval`, over the band version of `20260914000200` and its epoch,
§64A); embed-on-ingest queues every record an act touched and a worker pump hands its text to the
engine's vectors-only path outside any transaction (`20260925071000`); the compiler composes the
two rankings, re-checks every engine identifier under the caller's grants, refuses an answer
naming anything outside the mask, records the disclosure digest and counts what was withheld
(§64A, §64B). What remains is the engine's, restated against what the Fabric now calls: a socket
server; slot addressing; a `write_vector` path that stores no text; a mask entry point with a
`none` ceiling; a capability handshake; a ranking that names itself and returns a trace digest; an
engine-side embedder pin; and encryption at rest. Until they exist the composed answer is the
lexical ranking with a withholding-ledger entry saying semantic ranking was unavailable, which is
RQ-216 working.

Narrowed again in `0.1.0-draft.9`: every one of the engine's items is built, in LAMU, as
`lamu kf-retrieval serve` under LAMU-WAR-0016. A Unix socket admits a peer only by its user id —
the engine's own and each one it is told to allow. Slots are append-only, and a rewrite of a record
keeps its slot. `write_vector` stores a vector and an identifier and no text, and every message
type that would store text is refused by name. The mask entry point holds band bitmaps in memory
only, pads a short mask closed, refuses a long one, and takes a `none` ceiling under which only
explicitly allowed records are scorable. The handshake declares `vectors_only_write` among its
capabilities and reports the engine's slot count. The ranking names itself,
`lamu.kf.masked-cosine.v1`, and returns a domain-separated digest of its trace, which is not kept.
The embedder is pinned by identity and dimension, checked at startup and against the store's
header. The store is encrypted at rest with AES-256-GCM per frame. On the Véracier fixture (§93A)
the engine ranks over a local BAAI/bge-m3 (MIT) at a pinned revision.

What remains: the work is the performer's, and its Warrant records it as unverified — no
independent verifier has checked it, and the owner has not reviewed it. It sits on a LAMU branch,
not on LAMU's main line. The refusal of text-storing messages holds on the Fabric's socket only:
LAMU's own remembering path would still accept a controlled record offered to it (the Warrant's
OBL-011 is open), so RQ-225's refusal holds where the Fabric writes, not everywhere a record could
be sent. The pin is an identity string and a dimension: the model
revision is in the pin only because the fixture's embedder names it there, and the weights digest is
checked by the fixture, not the engine. And the key is not released by the Fabric (§100.39).

KF-SAS-RQ-218 is the exception and is noted as such: the engine refuses a non-local embedding
provider by default as of 2026-09-14, before this requirement was proposed. A requirement with a
conformant implementation already behind it is unusual here and worth marking, because the rest of
this section describes the opposite.

**100.22 Vectors are readable in the serving process.** Encryption at rest makes a stolen index
inert; it does not protect a running one. Anyone who can attach to the retrieval process or read a
core dump reconstructs a degraded version of everything embedded, and sentence embeddings invert
well enough for that to matter. This is the irreducible floor of performing compute outside the
kernel and no design removes it. Recorded as an accepted limit rather than left to be discovered.

**100.23 The demand aggregate is fed only by people replaying their own queries, and has a known
bias.** Narrowed in `0.1.0-draft.8`, which first stated that nothing recorded queries, expired them
or computed the aggregate. Queries are now recorded pseudonymously (`20260925070000`), every
transient table is swept at 90 days, and a person's replay of their own recorded query counts what
it recovers into `org.access_demand` (§64B), and somebody cleared higher replays other people's
queries server-side for the aggregate alone (`POST /search/demand/replay`, §100.31). The bias
stands: the aggregate measures demand only from people who searched for what they could
not find, so a quiet report is not evidence of no unmet demand. Bears on KF-SAS-RQ-220 through
RQ-222.

**100.24 No objective after v1.0 can be scheduled.** §98 numbers phases 0 through 10 and phase 10
is v1.0, while the roadmap reference grammar bounds a phase number at 10 — a constant derived from a
neighbouring program's own phase count and applied to every program that uses the scheme. So the
ladder is not merely full: nothing after v1.0 has a number, including the retrieval work in §64A.
Renumbering would cost every existing reference and buy one slot. Supersedes the narrower reading in
§100.17, which described this as a twelfth objective being unaddable. Accepted as a limit in
`0.1.0-draft.9`: work after v1.0, and the milestones that lead to it, is scheduled by the roadmap,
`docs/ROADMAP.md`, and its Warrants (KF-WAR-0002 onward), each Warrant's obligations citing the
requirements here. A Warrant needs no phase number, so nothing waits on the cap; what the ladder
loses is only a phase-level objective for that work, and the roadmap states the order instead.

**100.26 Verification is recorded, and labelled everywhere a record is shown; its basis is paced,
not proven.** Recorded first as "verification is not recorded anywhere", and before that as
"the draft lifecycle is a label", which `0.1.0-draft.6` corrected — `draft` is the initial state of
only some state machines, so lifecycle could never have carried this. Since `20260918000100`,
`core.object_verification` holds whether a record has been verified, by whom, by which act and on
which basis, beside the record rather than in it; absence is the unverified state. The master
record's rendering marks an unverified member, the preservation export carries verifications, and
since `20260920000100` an unverified record cannot be cited as evidence, however its id is wrapped.

Since `20260924000300` the basis is checked as well as recorded. `verified_at` is the database's
clock whatever the insert said; a second `reviewed_individually` by one verifier within
`core.individual_review_interval()` (one second) is refused; and `POST /verifications/bulk` stamps
`promoted_in_bulk` itself, so promoting many records has a supported path with no reason to
misdeclare. The pace makes a false claim of individual review slow and attributed, not impossible:
a script waiting more than a second between records can still make it.

The labelling half is resolved in `0.1.0-draft.8`, which first recorded it as outstanding:
`@kf/projections` carried no verification state, so a projection other than the master record's
own rendering did not label an unverified member. Every projection member now carries its
verification and the engine refuses one unlabelled as `unlabelled_member`, under
`kf-projection-result-v2` (§59); the Object View, every agent read and every search hit say the
same, read live; and a record whose verification the reader cannot see is labelled "no
verification is visible to this reader". What remains is the first paragraph's: a paced basis is
not a proven one. Bears on KF-SAS-RQ-229 and RQ-231.

**100.25 The fused ranking is measured on four fixture corpora, and nowhere else — narrowed.**
Retitled and narrowed in `0.1.0-draft.9`; `0.1.0-draft.8` titled it "The composed ranking is
unmeasured". §64A fuses a lexical ranking from this repository with a semantic ranking from an engine
tuned against a different lexical leg, on public corpora with no clearances, so the engine's
published numbers said nothing about how the combination behaves here. It is now measured: each of
the four fixture corpora's baselines scores the lexical, semantic and fused lists as served, under
each report's named askers' own clearances and grants (§93A,
[`veracier`](../../fixtures/veracier/reports/search-baseline.md),
[`enterprise-rag-bench`](../../fixtures/enterprise-rag-bench/reports/search-baseline.md),
[`drbench`](../../fixtures/drbench/reports/search-baseline.md),
[`theagentcompany`](../../fixtures/theagentcompany/reports/search-baseline.md)). What remains is
that four public corpora are not an organization's records, that each baseline is one run with no
variance stated, and that no fusion yet measured beats both of its sources everywhere (§100.45).
Bears on KF-SAS-RQ-224.

**100.27 Some digests are still not domain-separated as KF-SAS-RQ-016 requires.** Found while
reconciling §102 for `0.1.0-draft.8`, as two: the audit chain's link digest, with no format tag in
its preimage (`kf:audit-chain:v1`, which earlier revisions listed as its tag, is the key of the
advisory lock that serializes appends), and the access explanation's, tagged but taken over
`JSON.stringify` rather than RFC 8785. **Both are resolved in the same draft**: new links are
`kf-audit-link-v2`, the recorded ones labelled `-v1` and verified under it (§30), and the
explanation is `kf-access-explanation-v2` over RFC 8785.

Looking for the two found the rest. Production source now takes a digest through `taggedDigest`,
which puts the tag in the preimage, and `tests/conformance/digest-tags.test.ts` finds every other
way a SHA-256 is taken and requires each to be listed with its reason — raw bytes, self-tagged,
equality, a legacy format recorded rows are verified under, a protocol constant, a secret — so a
new untagged digest cannot land silently and the list can only shrink. Its `UNTAGGED` entries are
the work left, enumerated there and not here: the request digests of the owner-credential
administrative acts (hand-built strings, or `JSON.stringify` rather than RFC 8785); the AI
planner's instruction and content digests; the document compiler's protocol digests, which are
exchanged with the Liminal compiler and need a `kf-document-v1` protocol bump agreed with it; the
master record's corpus and permission line digests, reproduced in SQL; the master-record link
payload digest, over `JSON.stringify`; the ML registry's sub-digests inside its
`schemaVersion`-tagged receipts; and the ontology and registry source digests in the generated
packs. Each is a format change with a new tag where rows already record the old one.

Narrowed in `0.1.0-draft.9` (2026-10-07). The owner-credential administrative acts' request
digests, the master-record link payload digest and the ontology source digest are tagged
(`kf-<act>-request-v1` for the five acts, `kf-master-record-link-payload-v1`,
`kf-ontology-source-v1`); rows and artifacts recorded before keep their untagged values, which
nothing recomputes. The gate scanned only TypeScript, so its claim to find every other way a
SHA-256 is taken was false for the database, where §5 puts the authority: it now also scans
`database/migrations`, and both `UNTAGGED` lists are ratcheted (TypeScript 28, SQL 11). What remains
is enumerated there, and each needs a format version: the document-compiler protocol (agreed with
Liminal), the ML registry's sub-digests and the master-record corpus and permission digests (with
their SQL), the AI planner's item and instruction digests, the LamQuant manifest identity, the
ingest idempotency key, and the registry pack's source digest (with the registry pack's re-cut).
The three that need the owner are §100.65. Bears on KF-SAS-RQ-016 and RQ-158.

**100.28 The owner has not confirmed KF-SAS-RQ-038's reading.** `0.1.0-draft.8` clarifies it in
place from ADR 0011's rule — the effective ceiling is the minimum of the clearance and any
assignment ceiling — to what the code does under ADR 0027, accepted on 2026-09-11: the session
ceiling is the person's clearance, and an assignment ceiling caps only the read grant that
assignment confers (§17). The conformance audit recommended amending this document rather than the
code, because ADR 0027 is the later accepted decision and nothing widens under it. But the
requirement is the owner's, and a clarification that changes which of two rules a requirement
states is a decision, not a correction. Until the owner confirms it — by accepting this revision,
or by saying otherwise, in which case the code changes — this reading is the author's. Bears on
KF-SAS-RQ-038.

**100.29 A restore can bring back an earlier band version.** The band version is an (epoch, counter)
pair so a lost row can never reissue a version (§64A), but `retrieval.band_version` is included in
a backup, and a restore from one, or a point-in-time recovery, brings back an earlier row with its
epoch. The counter then climbs back through values issued after the backup under the same epoch,
and a bitmap cached at one of them in a process that outlived the restore becomes valid again.
Masks are memory-only (RQ-223), so restarting every process that holds one is the remedy, and the
restore procedure does not yet say so or force it. Bears on KF-SAS-RQ-214 and RQ-223.

**100.30 A key rotation splits one asker into two.** The demand aggregate tells many people from
one person by the pseudonym `asker_key` (§64B), and the key rotates with the 90-day window. A
person whose queries straddle a rotation is two askers to the aggregate, so a record's
distinct-person count can overstate its demand by the number of people who asked across a
rotation. Accepted as the cost of a pseudonym that expires; bears on KF-SAS-RQ-221.

**100.31 Nobody can replay another person's query — closed.** Closed in `0.1.0-draft.8` by the
aggregate-only replay (§64B, `POST /search/demand/replay`, ADR 0029 amended 2026-09-24): the
server re-runs lower-cleared queries at the caller's ceiling and returns records and distinct-person
counts, never a query or its asker. Listing another person's queries is deliberately not built,
and ADR 0029's "its own act requiring its own grant" for an attributed read is met only by the
owner credential. Bears on KF-SAS-RQ-221, RQ-222 and RQ-247.

**100.32 An archive exported before `20260925130100` is not shown to restore — closed.**
Narrowed in `0.1.0-draft.8`: an archive carrying `work.deliverable`'s old columns is converted on
import as the migration converted it, and a format-2 archive written before any of the forty-one
sections `section-eras.ts` names — every section added since the format went to 2 (bffc6739,
2026-08-15) — restores (`tests/round-trip/deliverable-upconversion.test.ts`, §56). Each name is
checked against the migration that created its table, and every such table was created in the commit
that added its section; none was renamed from an earlier section. For thirty-eight the migration
created the table empty and seeded nothing, so absence means no rows (access grants included:
`20260902000100` presents role assignments through a view and copies none). For
`deliverable-retired-attributes` the rows come from the old `deliverables`, above; for
`artifact-stores` and `artifact-locations` absence does not mean none either: `20260902000200`
declared the `working` store and recorded every addressed version's working location, and the
importer does the same from the archive's `artifact-versions`; the store's `declared_at` is the
restoring database's, because the archive predates the row. A section's absence is accepted only
together with the sections that arrived in its commit and every section after it. A format-1 archive
is not refused outright, as this entry said: the verifier requires `allowUnsignedLegacyV1` with a
warning, deliberately, because a format-1 manifest has no signature, and with it the importer's
format-1 path runs (`tests/round-trip/export.test.ts`). A role a later migration seeded is kept
when the archive predates it — `20260911000100`'s `customer_contact` and `partner_contact` — because
the restore adds back any seeded role the archive's roles lack. What remains: the tests cut an old
archive from a current one by removing sections and rewriting `deliverables`; they do not revert the
columns later migrations added to sections that already existed. Closed in `0.1.0-draft.9`
(2026-10-07): `tests/round-trip/reverted-columns.test.ts` enumerates every column a migration added
to an exported section since the format went to 2, requires each classified by what an archive
without it restores as, and restores an archive with them removed. It found that an archive
predating `master-records.corpus_digest` failed to restore (the importer now derives it as
`20260901000100` did) and that `people.person_kind`, `organizations.retired_at` and `succeeded_by`
were never exported. They are now; an archive written before restores them as `human`, null and
null and cannot say otherwise (`docs/backup-and-restore/README.md`). Bears on KF-SAS-RQ-104 and
RQ-248.

**100.33 Agent declarations do not travel in the export.** `org.declared_agent` is left out of
the canonical export by design — a restore target has its own realm and its owner declares its own
agents — and the participation each act recorded does travel, in `actions.json`. The consequence
is operational rather than evidential: after an import, no agent can act until the owner declares
it again. Recorded so that a restore runbook does not discover it. The backup, which restores this
host rather than seeding another, does carry them (`20260925135000`). Bears on KF-SAS-RQ-103 and
RQ-204.

**100.34 Closing an engagement does not check its work — closed.** Closed in `0.1.0-draft.8`
by rule KF-ENG-001: an engagement cannot close or terminate while a non-terminal work order
references it, and no work order is issued under an ended engagement — a precondition, and a
database trigger behind it (§73, `20260925142100`). The domain decision the entry named is the
author's and is the owner's to confirm with this revision. Bears on KF-SAS-RQ-142.

**100.35 Compilation is checked for reproduction, not proven deterministic — closed.** A requalified
compiler's run that fails to reproduce an earlier run over the same sources is refused (§54), but
nothing re-runs the compiler on a schedule to test determinism, so a nondeterministic compiler is
caught only when something happens to compile the same sources again; and the views a refused run
materialized stay in the store, unreferenced. Closed in `0.1.0-draft.9` (2026-10-07):
`kf-compiler-determinism.timer` re-runs the newest recorded successes weekly, read-only, under the
worker's sandbox, and fails to an alert when a run digest differs
(`apps/worker/src/compiler-runtime/determinism.ts`, `20261007600000`). It samples, so a compiler
nondeterministic only on unsampled sources is still caught only when they are compiled again. The
unreferenced views are §100.64. Bears on KF-SAS-RQ-102.

**100.36 A history read still pays the audit policy per event.** The ledger lookup is by index
(§61, `20260925142200`); the audit events it leads to are read under `core.audit_event`'s row
security, whose object check grows with the corpus, and no commissioned host has measured it.
Bears on KF-SAS-RQ-117.

**100.37 A token linked to nobody can add identification refusals under any organization —
closed.** Opened and closed in `0.1.0-draft.9`: as first built (`20260926200200`), a holder of a
valid token whose subject was linked to no person, or a person naming an organization not theirs,
could add refusal rows under any existing organization's id. The owner required it closed before
accepting the change to the INT-07 evidence. Since `20260927000100` a refusal is recorded only for
a person who belongs to the organization named, enforced in the recording function; an unlinked
subject or a person naming another organization writes nothing. Falsified in
`tests/permissions/attestor.test.ts`, and shown live against the Véracier stack: the same probes
wrote a row before the change and none after
(`fixtures/veracier/evidence/int-07/2026-09-27-refusal-fix/`). Bears on KF-SAS-RQ-220.

**100.38 A record moved to another organization is answered "no longer permitted".** A context
read of a record one of the reader's own master records included, and which has since moved to
another organization, is answered 403 `KF-CTX-002`, not the uniform 404 (§64C): the answer rests on
what the reader was once shown, and cannot tell them apart without asking about a record outside
their organization, which the decision never does. It tells the reader that the record still
exists, somewhere. Bears on KF-SAS-RQ-252.

**100.39 The retrieval engine's key is not released by the Fabric.** ADR 0028 says the index is
encrypted under a key the Fabric releases at startup. As built, the engine reads its key from a
file owned by its own service account and readable by nobody else, refusing one that is a symbolic
link, owned by another account or readable by group or others; the key is never taken from the
command line or the environment. A service-manager credential is the intended source on a host,
documented and not yet run. The Fabric releases nothing, so whoever controls the engine's account
controls the key. Whether custody should move to the Fabric, as ADR 0028 decided, or ADR 0028 should
record the engine's own custody, is the owner's decision (§22, item 8). Bears on KF-SAS-RQ-213 and
§100.22.

**100.40 A clean machine cannot start the object store — closed.** Opened and closed in
`0.1.0-draft.9`. MinIO archived its community edition and every registry deleted its images, so
the development stack and the fixture stacks named images nothing could pull. Closed by
[ADR 0039](../decisions/atoms/KF-ADR-0039-the-first-host-is-a-vps-on-a-tailnet-with-seaweedfs-and-b2.md),
proposed 2026-10-03: the development stack, both fixture stacks, CI and the host run SeaweedFS
4.48, pinned by image digest in `docker-compose.yml` and by tarball and binary sha256 in
`deploy/object-store/seaweedfs.release` (§85, §87), and nothing builds or runs MinIO. What
remains is §100.54. Bears on KF-SAS-RQ-161.

**100.41 Qualification is specified and not built — closed.** Opened and closed in
`0.1.0-draft.9`. Qualification is built as §24A specifies (migration `20261007400000`,
`@kf/qualification`). Packs and records are typed records with their acts. A credit carries its
requirement's mode, needs the authority the requirement names, and is never an agent's or
self-made. A record closes only complete, by the act that credits its last requirement. An action
that declares `requires_qualification` is refused at the moment of the act, after act-grant
coverage, naming the missing requirement (`KF-QUAL-001`). Start Here is generated from the record
with its own digest. Each row of ADR 0038's "How we will know" table is a planted case in
`tests/database/qualification.test.ts`, and each guard is falsified there by dropping it. ADR 0038 itself awaits the owner's acceptance, the pack
re-cut is §100.6's, and what the web does not yet offer is §100.62, and the envelope is §100.63. Bears on
KF-SAS-RQ-254 to RQ-261.

**100.42 After any write in an organization, an Object View falls back to recounting — closed.**
Closed in `0.1.0-draft.9` (`20261011300000`). A write to a table whose effect on every
permitted-set reading is confined to the records its rows name now records those records in
`content.master_record_input_write` (an artifact version resolved to the records holding it when
read); which tables are confined is derived from the catalog by `content.master_record_input_plan`
and pinned in `tests/database/master-record-delta.test.ts`. A reclassification, a key change, a
write to a role assignment's envelope, an organization-wide grant, the grant coverage's sources, a
parent a policy reads without a foreign key or inside a function, and TRUNCATE still name nothing.
A reader whose compilation missed only naming writes re-checks those records, at most 1 000, live
under their own row security, grants, exclusions and holds, against the claim's item digests, and
recounts otherwise; the record of writes decides how much is read again, never what is visible.
Measured over 50 000 synthetic records on a loaded workstation, a view after another person's
write went from a median of 5.0–8.6 s, some answered 500, to 197–493 ms, and a view whose corpus
moved answers 409 in 245–335 ms instead of 6.9–14.6 s
(`tests/deployment/latency-bars-at-scale.test.ts`). What the refresh then costs is §100.70.
Bears on KF-SAS-RQ-112 and RQ-201.

**100.43 The master-record reads other than the Object View still read the whole manifest —
narrowed.** Narrowed in `0.1.0-draft.9`. `latestClaim` reads the stored format header
(`20261001000100`), and `GET /master-record` and the projection routes no longer enumerate the
permitted set after naming writes (§100.42). What remains is what their contracts require:
`GET /master-record` reads and returns the whole manifest and every item's payload (164 MB and
5–35 s over 50 000 records), and a whole-corpus projection reads every member (`master_sections`
4–9 s at that size). Paging either is a wire change. The master document (§24B, ADR 0045) now reads
every member of its claim to place it, bounded by the outline's member budget of 10 000; above it,
it reads one kind at a time by the claim's own item index, as before. Bears on KF-SAS-RQ-110 and
RQ-201.

**100.44 The embedding pump sends one request at a time — closed.** Opened and closed in
`0.1.0-draft.9`. The worker claimed a batch of the embedding queue and handed each record's text to
the engine in turn, so a large ingest became findable by meaning at the speed of one embedding
after another. The pump now keeps up to `KF_EMBEDDING_CONCURRENCY` engine requests in flight (1 to
16; default 1, the size of the host this ships to), each consumer claiming one record, and drains
the queue to empty before it sleeps (`apps/worker/src/embedding.ts`, `20261007500000`). A claim is
a lease of at least twice the engine timeout; a record edited while it is being embedded is
embedded again after the first answer, never beside it; a failure waits 15 s · 2^(n−1), capped at
an hour, and after eight attempts is recorded as given up, not retried forever. On the Véracier
fixture's GPU embedder the drain went from 877 and 604 records a minute to 2 911 and 2 811 at four
in flight; on four CPU cores more than one in flight did not go faster
(`docs/agents/in-app-agent.md`, "The embedding pump"). Bears on KF-SAS-RQ-201.

**100.45 Weak word matches pull the fused list below its sources — narrowed.** Retitled and
narrowed in `0.1.0-draft.9`, which first titled it "Weak word matches pull the fused list below the
semantic list alone". Reciprocal rank fusion trusted both lists' places equally, so where the
query's words and the records' words overlap poorly the few word matches that remained — records
holding half of the question, not the ones it is about — took places that semantic ranking alone
would have given to better records. A word match now votes for how far its share of the question
lies above the lexical floor, (coverage − 0.5) / 0.5, as `kf.fused.rrf.v2` (§64A), a rule chosen
on one half of the questions by a criterion fixed before the other half was read
(`packages/search/AUTHORITY.md`). Under it the fused list is at or above the semantic list on
Véracier in both query forms and on TheAgentCompany's questions as written, and below it on
TheAgentCompany's keyword form; and it loses recall that `v1` had on EnterpriseRAG-Bench and
DRBench, where EnterpriseRAG-Bench's keyword form falls below the lexical list alone. The four
reports carry both runs (§93A). No fusion measured beats both of its sources on all four corpora.
Whether to serve `v1`, which is better where word matches are strong, or `v2`, which is better
where they are weak, is the owner's choice and stays open. Bears on KF-SAS-RQ-224 and RQ-201.

**100.46 No agent can write through the Fabric except over the HTTP API — closed.** Opened and
closed in `0.1.0-draft.9`. The KF MCP server, `kf-mcp` (`apps/mcp`), serves nine tools over the
HTTP API on the person's delegated token, through the attestor (§24), with no database login and
no authority of its own (§82). Writes are the closed list `AGENT_ACTS` in `@kf/domain`, each entry
the fields a person would fill: a `submit` act is performed for the person and lands unverified;
an institutional act is only proposed, and waits in the person's Needs you. The database refuses
an agent performing an institutional act (`KF-AGENT-001`) and an agent verifying a record or
answering a proposal (`KF-AGENT-002`), whatever grants reach its person, by a trigger on
`core.action`, so the refusal holds around the API too (`20261007100000`). §82's earlier description, eight reads and one rehearsal, is superseded for an
agent. Bears on KF-SAS-RQ-263 and RQ-265; what M2 decided without the owner is §100.56.

**100.47 Verification has no policy and no queue — closed.** Opened and closed in
`0.1.0-draft.9`. `core.verification_policy` holds, per organization, record kind, writing act and
declared agent, `required` — the default, and what no row means — or `verified_on_submit`,
written only by the institutional act `set_verification_policy`; the database refuses
`verified_on_submit` for an institutional act type (`KF-VPOL-001`) and for an agent that is not a
live declared one (`KF-VPOL-002`), and a policy row written any other way (`KF-VPOL-004`). A record
verified under a policy carries the third basis, `verified_by_policy`, naming the policy (§48A).
`GET /needs-you` lists what an agent wrote that the caller may verify, what the caller's own agents
wrote and is waiting for someone else, and the institutional acts those agents proposed; a proposal
becomes an act only by its person performing exactly the act proposed (`KF-AGENT-005`). Bears on
KF-SAS-RQ-263 to RQ-266.

**100.48 Roles are a flat list of names — closed.** Opened and closed in `0.1.0-draft.9`. A role
is a composable preset of scope (`20261007200000`): `org.role_preset_grant` holds what holding a
role in an organization grants, and `org.role_inclusion` what other roles it includes, a graph the
database keeps acyclic by refusing the inclusion that would close a cycle, naming it. Both reach
nothing but `org.effective_access_grant`, as its fifth source, `role_preset`, with the `role_path`
by which a grant arrived, recomputed on read rather than materialized (ADR 0016's dated note of
2026-10-07, which the owner has not accepted); an explanation of access names that path. Defining
and retiring a template and including and excluding a role are four institutional acts. A person
reads every role on the Roles page, in words: what each grants, read or act, on which record by its
title (`GET /roles` names a scope only where the reader may read it), up to which classification,
and the roles it includes; the People page shows the reader's own role the same way. What remains:
a role's name is added to the vocabulary on the owner credential (`kf define-role`), and that
records no decider. Bears on KF-SAS-RQ-269 and RQ-270.

**100.49 There is no organization overview and no master-document page — closed.** Opened and
closed in `0.1.0-draft.9`. The living organization overview is an ordinary record,
`organization_overview`, one active per organization (`20261007200100`), granted like any other;
what it says is generated per reader by its projection over that reader's corpus, and never
stored. `GET /master-document` and its page serve the reader's scope compiled, the overview first
when it is in scope. Bears on KF-SAS-RQ-267 and RQ-268.

**100.50 There is no dashboard, no density setting, and no designed phone layout — closed.**
Opened and closed in `0.1.0-draft.9`. `GET /dashboard` serves the six panels §24B names in one
layout, a constant, each evaluated under the reader's grants, with Needs you as a slot its own
route fills; since M5 a seventh, Start Here, comes first and is empty, and collapses, for anyone
whose qualification is not open. `tests/conformance/no-role-branch.test.ts` refuses a role or title
literal in the dashboard's code. The density setting is a cookie read into presentation and nothing
else, and `apps/web/e2e/experience.test.mjs` reads the dashboard, the master document and a record
and captures at phone width (390 × 844). What remains is §100.60. Bears on KF-SAS-RQ-262, RQ-273
and RQ-276.

**100.51 There is no in-app agent and no backend chosen by classification — closed.** Opened and
closed in `0.1.0-draft.9`. The web application's agent (`/agent`, and a dock on the home page) acts on
the person's token exchanged for its declared web-agent client, so everything it writes is the
person's act with its participation (§24). It answers from the record, citing what it drew on,
counting what was withheld and naming its backend (KF-SAS-RQ-272). It drafts a form from
`AGENT_ACTS` that the person commits with one gesture, and an institutional act it can only
propose (KF-SAS-RQ-266). `core.model_routing_policy`, written only by the institutional act
`set_model_routing_policy` (`KF-ROUTE-002`), names per organization the highest classification
that may leave the host, and the database refuses `confidential` or `restricted` in every session
(`KF-ROUTE-001`). A turn whose context is above that ceiling is answered only by LAMU on the host,
and refused when there is none (`KF-ROUTE-004`); a turn with no model configured is refused
(`KF-ROUTE-005`); and the provider adapter re-checks every record it is about to send and refuses
controlled content by name (`KF-ROUTE-003`). Nothing of a conversation is stored
(`20261007300000`). What remains is §100.58 and §100.59. Bears on KF-SAS-RQ-266, RQ-271 and
RQ-272.

**100.52 Nothing notifies a person that something needs them — closed.** Opened and closed in
`0.1.0-draft.9`. `kf-notify@digest` e-mails each person their Needs you daily, from
`core.needs_you_digest()`, which applies that person's grants and clearance and gives a title only
for an item at or below its organization's provider ceiling; everything else is a count and a
link. `kf-notify@urgent` pushed one fixed line, naming nothing, through the operational alert path
(`scripts/alert-dispatch.sh`, with the event `urgent`, §87) when something urgent waits; since
§100.57 it pushes each person at their own destination from `core.urgent_pushes`, which replaced
`core.urgent_notifications`. Its login executes those functions and reads no table. A person's notification setting is their own and never an agent's
(`KF-NOTIFY-001`). The urgent boundary is a time and an item, at the database's microsecond
precision (`20261007500100`); an item whose transaction began before a run and committed after it
is still behind that run's boundary, and the digest lists it. A person turns the daily email and
the urgent push on or off on `/settings/notifications`. The email's relay is `kf-notify`'s alone,
so the API cannot see whether one is configured; `KF_EMAIL_DIGEST=connected` in the API's
environment says so, and until it does the page says plainly that email is not connected yet.
The email goes at 07:00 (`kf-notify-digest.timer`); its time is the host's, and a time of the
person's own choosing is not built. Bears on KF-SAS-RQ-274.

**100.53 There is no invitation and no Start Here — closed.** Opened and closed in
`0.1.0-draft.9`. Joining is `kf invite`, an owner-credential run (KF-SAS-RQ-236) that creates the
person, with `--keycloak` their identity-provider account, the identity link, a role assignment
ending within 366 days, the clearance, with `--pack` the qualification record, and an invitation
holding only its token's digest (`KF-QUAL-040` refuses one written any other way). The link leads
through sign-in to Start Here, the dashboard's first panel while the person's qualification is
open. `tests/database/joining.test.ts` and `apps/web/e2e/joining.test.mjs` walk it to a qualified
record. Evidence is named by searching the person's own records and picking one, never by typing
its id. Who sent an invitation and the contact it names read it as well as the person invited
(`20261224100000`), and the People page shows each one's state in words (`GET /invitations`);
inviting stays the owner credential's. What remains is §100.62 and §100.63. Bears on
KF-SAS-RQ-275.

**100.54 The object store's identities are a file of secrets on disk — closed.** Opened and closed
in `0.1.0-draft.9`. `kf-objects.service` receives each identity's secret from the service manager
(`LoadCredential=` from that identity's own file, with an empty `SetCredential=` fallback for a
service routed at another store) and renders its identities at every start
(`deploy/object-store/render-identities.mjs`, `ExecStartPre`) into its runtime directory,
`/run/kf-objects`, which is removed when the store stops. `provision-host.sh` writes only the
non-secret manifest `/etc/kf/objects/store.json` and removes the assembled file earlier releases
left. Commissioning's `secret_posture` no longer counts a unit that receives a path only from the
service manager as entitled to it (`docs/gates/kf.host.commissioning@1.0.0.yaml`, 2026-10-11).
What remains: while the store runs, the rendered copy is in tmpfs readable by `kf-objects`; a
secret a person supplies for a service routed at another store is still handed to `kf-objects`,
though never rendered; and on a host whose application secrets are in workstation custody
(`/run/kf-workstation-*`) the store refuses to start, naming the empty credential, until its paths
are pointed there.

**100.55 Nothing sets or checks object-lock retention on the backup copy.** ADR 0039 decision 4
sends the encrypted backup to "a B2 bucket with object lock". The off-site transport writes and
reads back a version of a versioned bucket and sets no retention on it, and nothing checks that the
bucket carries a default retention (`packages/export/src/internal/offsite/b2.ts`). Whether to add
retention to the transport, to require and check it as the bucket's default, or to amend ADR 0039's
wording, is the owner's decision. Bears on KF-SAS-RQ-165.

**100.56 Four readings M2 made the owner has not confirmed.** Each is what the code does, and each
is a decision rather than a correction. A person cannot verify a record their own agent wrote for
them, because an act that judges another is refused to the actor who performed it (KF-SAS-RQ-047),
so it waits for another verifier or a policy. A proposal goes only to the agent's own person. Over MCP the gesture RQ-266 requires is
the client's approval of the `submit_act` call, which the Fabric cannot see. And a verification is
of the record, not of a revision, so an edit after verification keeps it. Bears on KF-SAS-RQ-263,
RQ-265 and RQ-266.

**100.57 The urgent push has one destination — closed.** Opened and closed in `0.1.0-draft.9`
(`20261011500000`). A person sets their own ntfy topic with `PUT /notification-destination`, which
checks it against the servers `KF_NOTIFY_PUSH_SERVERS` names and seals it to `kf-notify`'s X25519
key, bound to that person and organization, before dispatching `set_push_destination`. The
ledger, `core.push_destination` and the backup hold only the sealed value, and the database
refuses a URL in every session (`KF-NOTIFY-004`). Only the person reads it, only its act writes it
(`KF-NOTIFY-003`), and never an agent (`KF-NOTIFY-001`); it is not in the preservation export,
since it opens only under the deployment's key. `core.urgent_pushes` gives each urgent item to
each person who may read every record it names at send time, with a title only at or below the
provider ceiling. `kf-notify@urgent` pushes it once per item and person and retries a failed
person alone; anyone without a destination is told by the digest, and `KF_NOTIFY_PUSH_PERSON`
keeps the alert path (`tests/database/push-destination.test.ts`). The web page for setting it,
`/settings/notifications`, sends one fixed test message first (`POST
/notification-destination/test`, the same sender `kf-notify` uses, recorded nowhere, once per
person in fifteen seconds and never for an agent) and saves the address only once that test is
accepted; the page never shows the address back (`apps/web/e2e/notifications.test.mjs`). What
remains is §100.69. Bears on KF-SAS-RQ-274.

**100.58 What a person types is not classified.** The router classifies what the Fabric put in a
turn's context; text a person types or pastes into a question can reach a provider when that
context allows one (KF-WAR-0006 RR-001). Drafting prefers LAMU for that reason. Bears on
KF-SAS-RQ-271.

**100.59 LAMU's own forwarding is outside the Fabric's sight.** LAMU can be configured to forward
to a cloud gateway (`LAMU_GATEWAY_URL`). The Fabric cannot see that from outside, so "answered on
the host" holds only while the host keeps it unset, which commissioning must check. Bears on
KF-SAS-RQ-218 and RQ-271.

**100.60 A phone cannot capture a photo or a voice note — closed.** Opened and closed in
`0.1.0-draft.9`. At phone width `/capture` takes a photo and a voice note recorded in the page,
each stored through `POST /ingest` as evidence (`attach_evidence`) and named by the observation it
accompanies. Neither is transcribed or analysed: no transcription route exists under
`core.model_routing_policy`, and `tests/conformance/capture-media-stays-on-host.test.ts` refuses
browser speech recognition and any request from the capture code to anything but the Fabric's API.
The web's nginx block allows the microphone to its own origin only. The content scan runs over the
media's bytes as over any upload, so a rare false refusal is possible. Bears on KF-SAS-RQ-273.

**100.61 The in-app agent is not yet the Start Here guide — closed.** Opened and closed in
`0.1.0-draft.9`. While a person's own qualification record is open, every turn and every draft of
the in-app agent reads `GET /start-here/guide` (`kf-agent-guide-context-v1`) as one cited context
item, classified no lower than `confidential` whatever the record envelope's classification
(`guideClassification` in `packages/qualification/src/agent-guide.ts`, and again `guideLabel` in
`packages/agent/src/guide.ts`), so it is answered only by a model on the host or refused
(`KF-ROUTE-004`, KF-SAS-RQ-271). The guide drafts nothing but `submit_qualification_evidence` for
that person's own record; crediting, accepting, assigning, withdrawing and superseding stay off
`AGENT_ACTS`. With no open record the turn is unchanged. `packages/agent/src/guide.test.ts` and
`tests/database/joining.test.ts` test each rule, and each floor is falsified by removing it. What
remains is §100.63. Bears on KF-SAS-RQ-275.

**100.62 Some qualification acts have no web gesture — narrowed.** Opened and narrowed in
`0.1.0-draft.9`, narrowed again on 2026-12-24. `/qualification/packs/new` drafts a pack by
choosing: the web builds the closed `kf-qualification-pack-v1` document from roles chosen in words,
records found in the reader's own search and referenced at the revision
`GET /qualification/packs/references` reads for them, and ticked gated acts and prerequisites, and
checks it with `@kf/qualification`'s own `validatePackDocument` against
`GET /qualification/packs/drafting` before sending `draft_qualification_pack`, which the API
validates again. `/qualification/packs` (in the navigation) lists the packs; a pack's page offers
`approve_qualification_pack` to another person than its drafter (§24A, §100.95) and, once approved,
`assign_qualification`. `/qualification/<id>` offers `withdraw_qualification`,
`supersede_qualification` and, for a pack that closes on acceptance, `accept_qualification`, each
only where `GET /qualification/records/:id/gestures` offers it, which is the dispatcher's own
preflight for the reader (KF-SAS-RQ-061) and the state machine's transition, never a role
(`tests/database/qualification-gestures.test.ts`, `tests/database/qualification-packs.test.ts`,
`apps/web/e2e/gestures-capture.test.mjs`, `apps/web/e2e/qualification-packs.test.mjs`,
`apps/web/e2e/qualification-live.test.mjs`). What remains: retiring and superseding a pack are
dispatched only through the API. Bears on KF-SAS-RQ-254 and RQ-275.

**100.63 A qualification record's envelope is `internal`.** ADR 0038 decision 12 and §24A call a
qualification record confidential, but `assign_qualification` and `kf invite` create its envelope at
the kind's default, `internal` (`tests/database/joining.test.ts` asserts it). Record visibility is
enforced by its own policy, and the agent's guide is floored at `confidential` (§100.61), so neither
leaks. Raising the envelope would hide scope and eligibility from people ADR 0038 lets see them;
whether to raise it is the owner's decision. A deployment without an on-host model answers a
qualifying person's chat with nothing; their Start Here page is unaffected. Bears on
KF-SAS-RQ-254 and RQ-271.

**100.64 The views a refused compilation materialized stay in the store, unreferenced — closed.**
Opened in `0.1.0-draft.9` (2026-10-07), split from §100.35 when that entry closed, and closed in
the same revision (`20261011210000`). `kf-storage --collect-orphans` also collects a key under
`compiled-views/sha256/` that no artifact version or location in any organization references once
it is older than the grace period, and records each removal in `content.orphan_collection` with the
digest its key names. The reference check is a definer that answers only a bound service actor,
yes or no, because a view's key is shared by every organization that compiles the same bytes. The
sweep and the compiler runtime take one lock per key, and the runtime re-reads its views under it
before recording a run, so a view collected while a run that adopted it was compiling is not
recorded and the run is retried (`tests/database/compiled-view-collection.test.ts`). As with the
evidence sweep, one database per working bucket is assumed. Bears on KF-SAS-RQ-094 and RQ-102.

**100.65 Three digest formats wait on the owner.** Opened in `0.1.0-draft.9` (2026-10-07) by the
closing pass on §100.27. The registry pack's `policy_source_digest` is not tagged, because the
signed `openhuman-registry-1.0.0-draft.2` still matches its source and tagging it would break that;
it is tagged with a registry re-cut the owner signs. The document compiler's protocol digests need
a `kf-document-v1` protocol bump agreed with the Liminal compiler. The ML registry's sub-digests and
the master record's corpus and permission digests need a format bump with migrations, or the owner
accepts each as a limit with its reason. Bears on KF-SAS-RQ-016 and RQ-158.

**100.66 Semantic search has no installer — narrowed.** Opened and narrowed in `0.1.0-draft.9`.
`provision-host.sh` installs semantic search (`scripts/deploy/provision-retrieval.sh`): the LAMU
engine pinned by sha256 in `deploy/retrieval/retrieval.release`, from a person-supplied copy and
only after it lists every option the startup passes; a closed Python 3.13 runtime from hash-locked
CPU wheels, fetched as `kf-embedding`; bge-m3 converted from the pinned Hub files and accepted only
at the manifest digest `model.py` pins; then `/etc/kf/retrieval-key-release.json` and
`/etc/kf/retrieval-runtime.json`, the second only when every piece verifies. Every fetch is at
installation and refused on mismatch, and the index key stays in workstation custody (§100.39)
(`docs/deployment/retrieval-installation.md`). The engine is pinned at LAMU `20fb9c89` (sha256
`588cfc89…fd3c88`), the first build with both KF's current retrieval protocol and the key-release
client; its `kf-retrieval serve --help` lists every option the startup passes and KF's real-engine
suite passed against it 11 of 11 on 2026-12-05. `provision-host.sh --only retrieval` runs these
steps, with semantic search's own accounts, directories and units, and nothing else, for a host
that must not be re-provisioned whole; `--only` takes one scope, and the other, `--only mcp`, does
the same for the hosted MCP server's host pieces (`docs/agents/mcp.md`). What remains: a host installation, the real key release,
restart and reboot, none of which has been observed. Bears on KF-SAS-RQ-218.

**100.67 Two facts about the anchor bucket are unsettled.** Checkpoint anchors are keyed by
checkpoint, not by database, so a reinstalled host writing to the same bucket is refused on every
run; and the rehearsal's object store refused the anchor's conditional create to a write-only key,
so the anchor key needs read as well, which B2 has not been shown to require or not. Whether to
namespace anchors per database, and what the B2 anchor key needs, are the owner's decisions. Bears
on KF-SAS-RQ-167.

**100.68 Records an owner command writes are not indexed until a rebuild — closed.** Opened and
closed in `0.1.0-draft.9` (`20261011200000`). An act's audit link emits its `kf.<action_type>`
outbox row in the database (`audit_event_emits_outbox`), so an act the owner's commands record by
hand is delivered as a dispatched one is, and the dispatcher no longer writes the row itself. A
record written under an act and not among the targets of an outbox row its transaction emitted
gets a `kf.record_written` row at commit (`written_record_is_indexed`) — the founding role
assignment, a compiled view recorded under a request's act
(`tests/database/owner-commands-are-indexed.test.ts`). A transaction that records no act and binds
none — a migration, an owner-credential load outside the ledger — is still indexed only by
`select search.rebuild();`. Bears on KF-SAS-RQ-121.

**100.69 A push destination is an ntfy topic with no access token.** Opened in `0.1.0-draft.9`. A
free topic is public to whoever learns its name (KF-WAR-0006 RR-002), which is why a push names an
item only at or below the provider ceiling; whether a push title should have a stricter ceiling of
its own is the owner's decision. Destinations are limited to the servers the deployment names, and
servers that require a token are not supported. A new notifier key leaves every earlier
destination unopenable, and the notifier key is a 0600 file on the host, not yet in workstation
custody (§100.39). Bears on KF-SAS-RQ-274.

**100.70 Refreshing a master record compiles the whole corpus.** Opened in `0.1.0-draft.9`. Since
§100.42 a reader is told quickly that their corpus moved, but the refresh still compiles every
member: 26–159 s over 50 000 records on a loaded workstation, beyond the API's 30 s statement
timeout. A lasting fix needs a decision on claim storage — claims as deltas, or immutable full
manifests compiled off the request path. Bears on KF-SAS-RQ-201.

**100.71 A corpus that returns to an earlier state leaves the newer claim latest — closed.** Opened
in `0.1.0-draft.9`, closed 2026-12-25 (`20261225065821`). After a reader's corpus went A → B → A,
the refresh reused claim A, but the latest claim was chosen by `compiled_at`, so B stayed latest
and the reader was told stale on every view, and refreshing did not clear it. The master document
read the same latest claim, so in that state it showed B's members, each re-read live. A
compilation that reuses a claim which is not the person's latest now records the reuse, and the
latest claim is the newest compilation's, inserted or reused (§58); what that left is §100.98,
closed.
Bears on KF-SAS-RQ-112.

**100.72 An assigner who cannot read the record they assign has the act rolled back — closed.**
Opened in `0.1.0-draft.9`, closed on 2026-12-24. `assign_qualification`'s receipt read the new
record under the assigner's row security, so an assigner who was neither its contact nor a reviewer
of its pack failed at the receipt and the whole act rolled back. The receipt now names the record
from the act's own row when the assigner cannot read it, and the record stays unread by them
(decision 12; `tests/database/qualification-packs.test.ts`). Bears on KF-SAS-RQ-254.

**100.73 There is no packaged installer.** Opened in `0.1.0-draft.9` (2026-10-18). The one-click
workspace (§24B) needs a Linux workstation with Node, pnpm and Docker and one install step from a
checkout. A person on Windows or macOS has no installer: that needs a bundled runtime and pre-built
applications, PostgreSQL, the object store and the identity provider without a user-installed
container runtime, the launcher as a per-user service, and a signed package. For people at an
organization the path is the hosted host (§100.10), reached by its address. Bears on KF-SAS-RQ-161.

**100.74 A turn token is single-use only within one web process.** Opened 2026-12-24 (ADR 0046).
The set of finished turn tokens is kept in the memory of the web process, until each token expires
(fifteen minutes). KF runs one web process (`deploy/systemd/kf-web.service`), so a token is finished
once. Two processes behind one address would each accept it once, and a restart forgets the set:
for the rest of its fifteen minutes, a token already finished could be finished again, by the same
reader. The answer would still have to cite only the token's sources, and nothing is written. A
shared store (the database, keyed by nonce until expiry) closes this. Bears on REQ-278.

**100.75 An organization cannot forbid models on its readers' computers.** Opened 2026-12-24 (ADR
0046). Any reader with a model on their computer can use it for every record they may read. No
routing policy turns that off or limits it to some classifications, as `set_model_routing_policy`
limits a provider. Whether there should be one, and who sets it, is the owner's decision. Bears on
KF-SAS-RQ-271 and REQ-277.

**100.76 KF cannot see which model answered on the reader's computer.** Opened 2026-12-24 (ADR
0046). The model's name in the answer ("your computer (*model*)") is what the browser asked for. The
server cannot check which program on the loopback port answered, or whether one did. What it
checks is the answer: every citation must name a source the turn served (REQ-278). A reader
who points their browser at another program gets whatever it writes, checked the same way. Bears
on KF-SAS-RQ-272.

**100.77 Reaching the reader's computer depends on the browser.** Opened 2026-12-24 (ADR 0046). The
page relies on three browser behaviours as of Chrome and Edge 142–145. Loopback URLs are exempt
from mixed-content blocking and from `upgrade-insecure-requests`. Local Network Access asks the
person once per site before a page reaches the loopback; a managed fleet can allow the site with
the `LocalNetworkAccessAllowedForUrls` policy. And the model server must allow the KF origin
(Ollama's `OLLAMA_ORIGINS`, LM Studio's "Enable CORS"). A person who declines the prompt, or a
browser that changes these rules, falls back to the organization's model or to search. Firefox and
Safari are not tested. Bears on REQ-279.

**100.78 An IPv6 loopback address is accepted and then blocked.** Opened 2026-12-24 (ADR 0046). The
server accepts `[::1]` as the reader's computer, but a CSP source cannot name an IPv6 literal, so
the page's `connect-src` names only `127.0.0.1` and `localhost`, and the browser refuses `[::1]`.
The settings page offers and finds only `127.0.0.1`. Bears on REQ-277.

**100.79 The reader's model app keeps its own logs.** Opened 2026-12-24 (ADR 0046). The prompt the
reader's model receives holds the text of records the reader may read. Ollama, LM Studio and others
may keep request logs or chat history on that computer, beyond KF's control and its retention
rules, as a browser's cache may keep a page. `/your-model` says so. Bears on REQ-277.

**100.80 The reader's model answers; it does not draft.** Opened 2026-12-24 (ADR 0046). "Record
that …" still fills its form through the organization's model (§24B). With no organization model,
that drafting is refused as before, even where the reader's own model could fill the form. Bears
on KF-SAS-RQ-266.

**100.81 KF-SAS-RQ-271 still reads unqualified.** Opened 2026-12-24 (ADR 0046). REQ-271's
statement is still the SAS revision's text, because this specification still states that
revision as its version (`0.1.0-draft.9`), and while it does, every migrated record keeps its text
byte for byte (`tests/conformance/specification.test.ts`). So RQ-271 still says confidential
content is never sent off the host, and REQ-277 says a model on the reader's own computer is not
off the host in that sense. Qualifying RQ-271's own words waits for the specification to take a
version of its own, which is the owner's step. Bears on KF-SAS-RQ-271 and REQ-277.

**100.82 What a reader types carries no label.** Opened 2026-12-24 (ADR 0046). A reader's answer
is sealed at the reader's ceiling because the server did not write its text (REQ-278). A question
the person types is not labelled at all: it is the person's own words, and the router ranks a turn
by its sources and its agent turns only. So a person who pastes restricted text into a question
can have it sent to a provider, on the server path as on the reader's. This predates ADR 0046; no
seal can close it, because the server cannot know what the person knows. Bears on KF-SAS-RQ-271.

**100.83 A PDF's text is read only from its text layer; there is no OCR.** Accepted limit, opened
2026-12-24. Since §52.5 poppler's `pdftotext` reads a PDF's words into search, but nothing
recognises text in an image: a scanned PDF with no text layer, a photographed page or a PDF whose
text is drawn as outlines yields no words. It is kept, found by its title alone, and `POST /ingest`
answers `text: 'unreadable'` rather than refusing it; its words reach search only when a person
attaches a text derived outside the Fabric (§48, `derived_from`). OCR would need a model on the
host or a provider, a decision on which classifications may reach it (§24B keeps `confidential`
and `restricted` content from providers) and a way to record recognition confidence as conversion
loss; none is taken here. Bears on KF-SAS-RQ-100.

**100.84 Signing in from the installed iPhone app is not proven to return into it.** Opened in
`0.1.0-draft.9` (2026-12-24). The identity provider answers on another port of the host
(`:8444`), which is another origin, so it is outside the installed app's scope. An iPhone opens
such a page in a Safari sheet over the app, and a Home Screen app keeps its cookies apart from
Safari's (Apple, WWDC23 session 10120). Whether the sign-in's return to `/auth/callback` closes the
sheet and lands in the app with the sign-in's state cookie is not documented by Apple, and one
public report describes it landing without it. Nobody has run it on a device. The fix that makes
the question moot is to serve the identity provider under the web application's own origin
(`https://HOST/realms/…` behind the reverse proxy). The device checks are in `docs/workspace.md`
("Signing in from the iPhone app"). Bears on KF-SAS-RQ-161.

**100.85 The master document places a record only by the links it declares.** Opened 2026-12-24
(ADR 0045). A record goes under a product or project only when one of `MASTER_DOCUMENT_SUBJECTS`'
typed fields or relations leads there. Records whose kind has no such field, and that no edge
joins to a product or project, read under the company: in the Véracier sample that is every
requirement, risk and test, because the sample draws no `verifies`, `mitigates` or `implements`
edge to a product. People per project are only the role assignments scoped to it. Bears on
KF-SAS-RQ-267.

**100.86 The master document's outline is computed on every view and bounded at 10 000 members.**
Opened 2026-12-24 (ADR 0045). The outline re-reads and places every member of the reader's claim
each time the page or an export is read; it has not been timed above the Véracier sample. Above
the `master_document` member budget the outline is refused and the document is read by kind. A
claim is immutable, so the placement could be kept with it once compiled. Bears on KF-SAS-RQ-201
and RQ-267.

**100.87 "Since you last read" misses writes that leave a record's row alone, and stays on one
browser.** Opened 2026-12-24 (ADR 0045). A record is marked changed when its `updated_at` moved after
the reader's cursor, or when the latest claim holds other content for it than the claim at the
cursor; an act that writes only a side table (a verification, a relation) and is not yet compiled
is not marked until a refresh compiles it. The cursor is a cookie, so another browser or device
starts its own, and clearing cookies starts it again. "Left your view" counts what the claim at
the cursor held that the reader cannot read now, which includes a record that was already
unreadable at the cursor but still in that claim. Bears on KF-SAS-RQ-267.

**100.88 A PDF of the master document is made in the API's own process tree.** Opened 2026-12-24
(ADR 0045). pandoc and pdflatex run under `prlimit` (3 GiB address space, processor time to the
deadline, 64 MiB per file), pandoc's heap is capped at 512 MiB, and the group is killed whole at
60 s, at most one per person and two per API process; the unit's MemoryMax and TasksMax bound
the rest. The address space is not the memory used: GHC's runtime reserves two-thirds of the
limit for its heap at start, and under 1 GiB a render had 25 MiB left and failed now and then.
A larger organization's document may need more than that heap or 60 s, and is then refused, not
cut short; the Markdown download has no such limit. Bears on KF-SAS-RQ-267.

**100.89 A connected assistant lasts a week at most, and renewing needs a recent sign-in.** Opened
2026-12-24 with [ADR 0047](../decisions/atoms/KF-ADR-0047-an-assistant-connects-from-the-app.md).
A connection's delegation is an offline grant, so it lapses on the realm's offline-session limits:
on the committed realm after 3 days unused and 7 days after the browser sign-in that made it.
Renewing keeps every token, but Keycloak 26.4 refuses a grant from a browser session older than
the offline maximum (measured: a 500 at the code's redemption), while a remembered device keeps its
browser session up to 30 days; such a person must sign out and in before renewing. Raising
`offlineSessionMaxLifespan` to 30 days would match the remembered device, and is the owner's call.
Bears on KF-SAS-RQ-204.

**100.90 The ledger names the assistant client, not the connection.** Opened 2026-12-24. Every
connection acts as the declared agent `knowledge-fabric-mcp`, so `agent_participation` says an
assistant connected from the app acted, not which connection or which assistant; the hosted
server's log names the connection by id. Bears on KF-SAS-RQ-204.

**100.91 The hosted MCP server's rate limits are per process.** Opened 2026-12-24. Its limits on
failed attempts per address, on calls per connection and on management calls per person are held
in memory: a restart clears them and a second process would not share them. nginx's per-address
limit on `/mcp` stands in front of the first two. Bears on KF-SAS-RQ-150.

**100.92 Nothing checks a host's assistant setup but its use.** Opened 2026-12-24. A host installed
before ADR 0047 needs the owner's three steps once — register `knowledge-fabric-mcp` on the
running realm, declare it, enable `kf-mcp` — and kf-commissioning checks none of them: a host that
skipped one shows the page as off, or refuses every call `undeclared_agent`. The realm policy
check does read the committed client's shape.

**100.93 Claude Desktop's bridge and the Windows steps are not exercised by any test.** Opened
2026-12-24. The live browser test drives the official MCP client over Streamable HTTP with the
bearer, which is what Claude Code sends; Claude Desktop reaches the server through `mcp-remote`
(pinned `0.18.4`), which no test starts, and the Windows steps in `docs/agents/mcp.md` were
checked against primary sources, not walked on a Windows PC.

**100.94 Three reads are not yet held to the one read rule.** Opened 2026-12-24. Since §18 every
read surface subtracts a reader's exclusions and every hold, but three were left as they were. A
pending proposal in Needs you still lists its target ids and payload after the person is excluded
from a target or a target is held; the digest and push built from it already apply the rule, so
the page and the e-mail disagree. The machine-learning run routes and the qualification pages
read under row security alone, by their own models (ADR 0038 for qualification), and were not
reviewed against the grant or the subtractions. And whether the retrieval engine honours the
`deny` list is not proven against the engine itself: the API's re-check refuses a whole ranking
that holds a subtracted id, so the failure is a search without its semantic half, never a
disclosure. Bears on KF-SAS-RQ-039 and RQ-042.

**100.95 A pack's approval is another person's; two consequences are the owner's.** Opened in
`0.1.0-draft.9` (2026-12-24, `20261225022923`). ADR 0038 decision 3 makes approving a pack an
institutional act, and decision 13 names the technical authority its approver "until the
organization appoints otherwise".
This specification reads KF-SAS-RQ-047 as covering it, as §100.56 read it for verifying one's own
agent's record: approving judges the drafting, so the drafter of a revision is refused its approval
(`separation_of_duty`, `KF-QUAL-005`), and the web offers it only to someone else. Two
consequences are decisions, not corrections. An organization of one person cannot approve a pack,
because nobody else holds the act; ADR 0004 records a one-person founding as "not achieved", and
decision 13 could instead be read as letting the technical authority approve what they drafted,
recorded as self-approval. And `supersede_qualification_pack` still writes a revision approved in
the same act by the person who wrote it, so a later revision has one reader; splitting it into a
draft and another person's approval would close that. Bears on KF-SAS-RQ-047 and RQ-254.

**100.96 What the author's read grant does not cover.** Opened 2026-12-24 (REQ-280, REQ-281).
It is made only on observations and artifacts. Every other record a person adds is read by them
through their reach or `grant_access`, as before: most are made by acts that need act authority on
the work, whose holders usually read it already, and some gather other records (a composition, a
pack, an overview), where a grant could show their author what their own grants withhold. Adding a
type to the grant needs its create act to make the record in its materializer: `issue_acceptance`
and `amend_work_order` make theirs in their effect, which the dispatcher does not see, and
`tests/conformance/create-act-coverage.test.ts` names both and fails on a third. The grant is
recorded when the record is made, so an author whose reach covered the record then and is narrowed
later loses it with the rest of what that reach gave.
A capture carries no classification and is `internal`, so a person cleared only to `public` cannot
capture at all; they are told so. The database binds the grant to the act that created its record
by the record's own creation time, the transaction's start, which no act may set or change: two
acts share a transaction only when one dispatcher call composes them, by one person, and then the
second may grant that person read on what the first created for them. Bears on REQ-280 and REQ-281.

**100.98 What a recorded reuse does not tell — closed.** Opened 2026-12-25 with `20261225065821`,
which closes §100.71; closed 2026-12-25 (`20261225135824`). It named two things. The master
document's header and the dashboard said when the latest claim was first compiled, not when a
compilation last reused it: they, the document's Markdown and PDF, and `GET /master-record` now
say the time of the person's newest compilation, inserted or reused, which
`content.latest_master_compilation` chooses with the claim, and the claim's `compiled_at` keeps
its meaning (§58). And nothing was backfilled, so a person whose latest claim was already stale
stays so until their next compilation. That needs no backfill, and none is made: which claim an
earlier compilation reused was never recorded (the act's ledger row does not name it), and such a
person's latest claim is the one compiled in between, whose corpus is no longer theirs. They are
where anyone is whose corpus moved after their latest claim: the dashboard and the master
document say "Not known — records may have changed since", the Object View and
`GET /master-record` answer `409 master_record_stale` and offer the refresh (the MCP `read_record`
tool takes it itself), the context source declines a record the claim does not hold at its
revision, and the next compilation — a refresh, Refresh on the master document,
`POST /master-record/compile` — records the reuse. The time they are told until then is that
claim's own. Two other ways were rejected. A release-time recompilation of every person's record
would make a person's act without them, which the Object View refuses to do on a GET for the same
reason. Rows built from the currency rows would be partial — those rows are swept after 7 days and
written only for a person's own compilation — and would put a reuse under an act that never wrote
one. `tests/database/master-record-corpus-returns.test.ts` holds both. What stays as decided, and
is not a gap: the reuse counts at the compilation's time, which is the act's effective time, as a
claim's `compiled_at` is, so a backdated act ranks where it says it happened; whether a claim is
"already the latest" is judged under the compiler's ceiling, so a reuse at one ceiling of a claim
that is latest there records nothing, and a reader at a higher ceiling keeps the latest claim they
see, checked for currency like any other; two compilations of different corpora that run at once
leave latest whichever compiled later, and currency decides whether the reader is told stale.
Bears on KF-SAS-RQ-111 and RQ-112.

**KF-SAS-RQ-186.** The set of tables forced under row-level security SHALL be derivable from the
migrations, and any difference between that set and the running database SHALL be reconciled.

## 101. Refusal vocabulary

The named refusals a caller may encounter, gathered so that "what can this system say no with" is
answerable in one place. The dispatcher's thirteen codes are in §28. Beyond them:

| Refusal | Raised by |
|---|---|
| `unknown_subject` | an authenticated identity not linked to a person |
| `not_attested` (HTTP 401) | `core.bind_principal`, on a read or a write, when no current attestation from `kf-attestor` matches the principal (§24) |
| `attestor_unavailable` (HTTP 503) | the API, on every bearer request, when `kf-attestor` cannot be reached, does not answer in time or answers 5xx; nobody is bound and nothing falls back (§24) |
| `undeclared_agent` (HTTP 401) | `kf-attestor` and `core.issue_attestation`, on a delegated token naming a client that is not a live declared agent, or a declared agent's token carrying no `act` (§24) |
| a write under no recorded act | the act write guard, on every table the application or the worker can write (§25) |
| a change to a closed record's identity, or a decided decision's words | the object guards (§41) |
| an edge whose source or target type its relation does not declare | the relation-endpoint trigger, for every session (§35) |
| `budget_exceeded`, `unbounded_definition`, `unlabelled_member` | the projection engine (§59, §60) |
| a bind that is not a principal, or widens one | `core.bind_principal` and `core.set_access_context`, to an application session (§17) |
| a forged ledger row, audit digest, interval reopening or identity link | the database's context checks (§17, §20, §30, §33) |
| `effective_at_out_of_bounds` (HTTP 400) | the action route, before dispatch (§13) |
| `master_record_stale` (HTTP 409) | `GET /objects/:id` and the master-record reads, which never compile (§61) |
| `KF-CTX-001` (404) to `KF-CTX-007` (503) | the context source, each recorded in `search.context_disclosure` before it is answered; `KF-CTX-001` is one byte-identical body whatever the reason (§64C) |
| `local_transport_required` (HTTP 403) | the context source, to any caller that is not a direct loopback connection, before anybody is identified (§64C) |
| `content_refused` | `POST /ingest` and `POST /documents`, on content that must never enter (§48); the `kf ingest` and sync planners refuse the same content before they plan |
| `document_refused` (HTTP 422) | the pandoc parser, on a source that hits a time, memory or output bound; never the PDF reader, which keeps a PDF it cannot read unread (§52.5) |
| a second `reviewed_individually` within the pace | `object_verification_paced`, surfaced by the dispatcher as `precondition_failed` (§100.26) |
| an unclassified boundary table | the master-record boundary check, before compilation |
| a coverage or subset violation | the projection engine |
| an undeclared namespace | identifier allocation |
| a non-public store, or a non-publication act | the public-copy triggers |
| a non-head revision of a native document | the external-source adapter |
| an unstated ingestion mode | the ingestion planner, before any side effect |
| an undeclared ontology addition | R01 preservation |
| a removed requirement identifier | this document's revision check |
| `KF-AGENT-001` to `KF-AGENT-006` | the database, on an agent's act (`20261007100000`, §24B): an institutional act performed by an agent (`-001`); a verification, or a proposal's answer, by an agent (`-002`); a proposal of an act that is not institutional, said first by the authorization package (`-003`); a proposal made without an agent (`-004`); a resolution that is not the person's own, agent-free act of the proposed type and request digest (`-005`); a proposal or resolution written other than by its act (`-006`) |
| `KF-VPOL-001` to `KF-VPOL-004` | the database, on a verification policy (§48A): `verified_on_submit` for an institutional act type (`-001`) or for an agent that is not a live declared one (`-002`); a `verified_by_policy` row no policy in force wrote (`-003`); a policy written other than by `set_verification_policy` (`-004`) |
| `KF-ROUTE-001` to `KF-ROUTE-005` | a provider ceiling of `confidential` or `restricted`, by the database in every session (`-001`); a routing policy written other than by `set_model_routing_policy` (`-002`); controlled content about to leave the host, by the provider adapter, naming the records (`-003`); a turn above the ceiling with no model on the host (`-004`); a turn with no model configured (`-005`) — the last three by the in-app agent (§24B) |
| `KF-ROUTE-006` | a model address that is not the reader's own computer (a host other than `127.0.0.1`, `localhost` or `[::1]`, credentials, a path, a query), by the web application before anything is read and by the page before it is saved (ADR 0046, §24B) |
| `KF-CHAT-001` to `KF-CHAT-004` | the in-app agent, on an answer: no answer from the model (`-001`); a citation of a record the turn was not given (`-002`); for an answer written on the reader's computer, a turn token forged, altered, expired, or prepared for another reader or context (`-003`), or already finished (`-004`) (ADR 0046, §24B) |
| `KF-NOTIFY-001` to `KF-NOTIFY-004` | the database, on a notification preference or push destination: set by an agent for its person (`-001`), a preference written other than by `set_notification_preference` (`-002`), a destination written other than by `set_push_destination` (`-003`), or a destination that is not a sealed envelope, in every session (`-004`) (§100.57) |
| `KF-QUAL-001` | the database, at the moment of an act whose type declares `requires_qualification`, after act-grant coverage, naming the requirement the actor lacks a current credit for (§24A) |
| `KF-QUAL-002` to `KF-QUAL-050` | qualification's other rules (`20261007400000`, `@kf/qualification`): pack and record rows written only by their acts, gaps answered only for the bound actor, a requirement revision defined once, and pack rows retired or approved only by their acts (`-002` to `-004`); a pack revision approved by the person who drafted it (`-005`, `20261225022923`); a credit written only by its act, never by an agent, which also never accepts a record, on a record the creditor may read, against a requirement of the record's pack in force, by the authority it names, never of the creditor's own work or record, on evidence the creditor can see that is accepted work (`-010` to `-017`); a record closed while mandatory requirements lack current evidence, or accepted by someone who may not (`-020`, `-021`); a record assigned an unapproved pack or a non-member, and evidence submitted by anyone but the record's own person or their agent (`-030`, `-031`); an invitation written other than by the owner credential (`-040`); a pack document that does not validate (`-050`) |

## 102. Digest and canonicalization conventions

Everything digested is canonicalized by RFC 8785 and domain-separated by a format tag that is
part of the preimage. Digests are SHA-256. Signatures are Ed25519.

Reconciled with the code for `0.1.0-draft.8`; earlier revisions listed tags that were not
digest tags and omitted most that were. Production source takes a digest through `taggedDigest`,
which places the tag in the preimage as a `format` property; a digest that is stored and later
re-verified records its format per row or per manifest, so a new format is added beside the old
rather than reinterpreting it, and a chain or sequence never moves back to an older one.

- **Tags versioning a digested or signed structure:** `kf-action-request-v1` (the idempotency
  digest), `kf-action-state-v1` (an act's before and after target states), `kf-audit-link-v2` (an
  audit-chain link since `20260924001100`), `kf-projection-result-v2`, `kf-publication-v1`,
  `kf-master-record-v1`, `kf-master-record-v2` and `kf-master-record-v3`,
  `kf-master-record-member-v1` and `-v2`, `kf-master-record-payload-v1` and `-v2`,
  `kf-document-compilation-run-v2`, `kf-compilation-dependencies-v1`, `kf-document-parse-v2` with
  its `kf-document-atom-v1`, `kf-document-loss-source-v1`, `kf-document-conversion-loss-v1` and
  `kf-document-projection-v1`, `kf-citation-excerpt-v1`, `kf-citation-briefing-v1`,
  `kf-ai-proposal-context-v2`, `kf-access-explanation-v2`,
  `kf-preservation-manifest-signature-v1`, `kf-backup-manifest-v1`,
  `kf-backup-manifest-signature-v1`, `kf-overview-v1`, `kf-context-source-references-v1` (the
  reference list a context retrieval served, as `search.context_disclosure` records it, §64C),
  `kf-warrant-runtime-manifest-v1` (the manifest of the export Warrant runtime evidence is read
  from, `packages/export/src/warrant-runtime-evidence.ts`); since milestones M3 to M5,
  `kf-organization-overview-scope-v1` (the reader's corpus an overview reading read),
  `kf-qualification-pack-v1` and `kf-qualification-requirement-v1` (a pack revision's document and
  a requirement's definition), `kf-start-here-v1` (a generated Start Here),
  `kf-invitation-token-v1` (the only form of an invitation's token the database holds) and
  `kf-invite-request-v1` (a `kf invite` run's request); since ADR 0045, `kf-outline-result-v1`
  (which subject and part each member of a master document reads in); and this document's revision schema
  `oh.war/sas-revision/v1`.
- **Recorded labels for formats that carried no tag, kept so what was recorded still verifies:**
  `kf-audit-link-v1` (every link before `20260924001100`), `kf-document-parse-v1` (every parse
  receipt before `20260925114000`), and `kf-ai-proposal-context-v1` (the untagged context digest,
  still accepted for stored proposals). A label names what those bytes always were; it is not in their preimage,
  and no new row is written under one.
- **Tags versioning a protocol or envelope, not a digest:** `kf-document-v1` (the compiler
  protocol), `kf-liminal-runtime-closure-v1`, `kf-migration-rollback-rehearsal-v3`,
  `kf-migration-028-state-v1`, and the web's cookie envelopes `kf-web-session-v1`,
  `kf-oidc-transaction-v1` and `kf-id-token-hint-v1`; and `kf-agent-turn-seal-v1`, the domain of
  the HMAC the in-app agent seals each answer's text and classification with, under a key the
  browser never sees.
- **Schema names of what the context source serves (§64C), not digest tags:**
  `kf.context-source-record/v1`, the record a read returns; and `kf.context-facts/v2`, the canonical
  facts served as a non-text record's text, whose SHA-256 is the reference's digest, so the name is
  inside the bytes digested. `kf.context-facts/v1`, which carried the whole master-record payload,
  grant reasons included, is no longer served.
- **Names of rankings, not digest tags** (§64A; each is returned with the list it names, and none
  is in a digest's preimage): `kf.lexical.idf_coverage(floor=0.5)+phrase+partial_identifier.v2`, the
  lexical ranking since `20260926100000`, which replaces `kf.lexical.full_text+partial_identifier.v1`;
  `kf.fused.rrf.v2(k=60; lexical vote=(coverage-0.5)/0.5; …)`, the fused list, whose parentheses
  carry its constant, its word-match vote and the names of the rankings it fused, and which replaces
  `kf.fused.rrf.v1(k=60; …)`, under which every word match voted fully (§100.45); and
  `kf.near-miss.rank-window.v1(…)`, the near-miss window's scoring
  function (RQ-217). The engine's own ranking names itself (`lamu.kf.masked-cosine.v1`).
- **Listed before, and not digest tags:** `kf:audit-chain:v1` and `kf-action-idempotency-lock-v1`
  key advisory locks; `kf-master-record-boundary-v1` labels
  `docs/architecture/master-record-boundary.json` and no code reads it.

§100.27's two digests are resolved: the audit link by `kf-audit-link-v2`, the access explanation
by `kf-access-explanation-v2` over RFC 8785. The digests that remain untagged are enumerated, with
where each lives, by `tests/conformance/digest-tags.test.ts`, which fails on one it does not list;
§100.27 names their kinds.

## 103. Document conventions and provenance

**103.1** Section numbers are stable. A section may be added at the end of a part; existing
numbers are not reused for different content.

**103.2** Requirement identifiers are append-only (§97.2) and are the only stable reference this
document offers to outside work. Cite a requirement, not a section number, from another
repository.

**103.3 Counts.** Two kinds exist and they answer different questions. A **source count** is
derived from the repository — migrations, statements, declared types — and moves when the source
moves. A **runtime count** is measured against a running database and appears only where the
runtime is the subject, as in §38 and §40, carrying its measurement date and host.

**This document states no source count.** It cites
[`generated/measurements.md`](../../generated/measurements.md), which is derived from the checkout
and gated on drift. The earlier revisions wrote the figures into prose with a disclaimer saying
they were perishable, and they duly rotted: this document claimed 88 migrations against 91, 168
tables against 174 and 438 policies against 463, and those same wrong figures had been copied into
the dogfood host document and into a Warrant's compilation basis, where each rotted separately. The
disclaimer prevented none of it; it only meant nobody was surprised.

Transclusion — substituting the number at build time — is the obvious repair and is the wrong one
here. §94.2 digests this document's exact bytes and acceptance freezes that digest, so a
build-time substitution would break an accepted revision every time a migration landed. A signed
artifact cannot also be a generated one. Citing a generated file keeps this document's bytes stable
and makes a wrong number fail the build, which is what the disclaimer could never do.

The database source counts are derived by taking each migration's up-section only — everything
before its `-- migrate:down` marker — with SQL comments removed, and counting literal statements
across the concatenation. Comments are removed because the migrations explain themselves at
length and name what they explain: until `0.1.0-draft.8` the `SECURITY DEFINER` count included
the comment lines saying why a function was or was not one. The
per-file truncation matters: every `drop table` statement in this repository is in a
down-section, so a count that reads whole files reports a schema that is created and then
destroyed. Truncating the concatenation instead of each file is worse and quieter: the
first down-marker ends the stream, and every count after it reads zero, which looks like a
finding rather than a mistake.

**103.4** File paths cited in this document resolve in this repository, and a gate asserts it
(§92).

**103.5** This document was drafted by an agent under direction, and accepted by a human. §100.14
records what that means for independence.

## 104. Neighbouring programs

Each is a separate program with its own specification, its own requirement prefix and its own
Warrants. None of them traces to this document, and this document does not trace to any of them.

**104.1 OpenWarrant** owns the work primitive: how a bounded intervention is authorized, executed,
verified and resolved. It defines the document class this specification belongs to. KF is its
institutional authority — allocating identity and recording the organizational fact — while its
Git repository remains Source Holder (§66). Its SAS §67 action names are implemented here as
typed actions.

**104.2 Liminal** is the document and context substrate. ADR 0010 defers the Liminal-backed
compiler; v1.0 ships the native one.

**104.3 Katana** is the agent runtime. KF duplicates none of its authority.

**104.4 BLUT** is the typed computational runtime. KF duplicates none of its authority.

The rule across all four is Law 1. Where a neighbour owns a fact, KF records metadata, a digest
and a locator, and says whose it is.

**KF-SAS-RQ-185.** KF SHALL NOT duplicate the authority of a neighbouring program, and SHALL
record which program owns each federated fact.

## 105. Amendment history

| Revision | Date | Change |
|---|---|---|
| `0.1.0-draft.9` | 2026-09-26 | Records the owner's decisions since `draft.8` and what was built under them, and corrects one statement `draft.8` got wrong. ADRs 0034 to 0037 were accepted on 2026-09-24, and every place this document called them proposed now says so (§8A, §18, §24, §64B, §96, §100); every ADR is now an OpenWarrant atom, its old path a link to it (§96). The correction: §17 and ADR 0033 said a requested ceiling above the person's clearance is clamped to it, and it is refused — `org.resolve_effective_classification` raises and the attestor answers 401 `classification_not_granted` — so both now say so, ADR 0033 with a dated note, the decision unchanged. §64C states the context source LAMU's compiler reads — retrieve, read and revision, loopback only, current authority on every call, refusals `KF-CTX-001` to `-007` with one byte-identical not-found, and every answer and decision's refusal recorded in `search.context_disclosure`, bound to the reader's master-record corpus — and INT-07, the source-policy proof over it, which the owner accepted on 2026-09-26; a non-text record is served as its content alone, `kf.context-facts/v2`. §64B records identification refusals made before anyone is bound, the owner's 2026-09-25 decision that a retrieval's query text is kept as every search's is, and that `draft.8`'s retention claim was incomplete because the API's request log kept query URLs. §52 records a NUL as conversion loss and indexes a file's parsed text; §48 refuses a title outside 1 to 240 characters, takes a file up to its download limit, and lets a derived text name its source; §8A answers an observation about an unseen record 404; §64A states the client's stale-bitmap fix. §93A states the fixture corpora, their licences, the ordered-pair isolation test and where their baselines live. §24A specifies qualification as [ADR 0038](../decisions/atoms/KF-ADR-0038-qualification-is-evidence-against-a-versioned-pack.md) proposes it, marked specified and not built. §102 gains the context source's digest tag and schema names and the Warrant runtime manifest's tag. Amended before acceptance with the search-and-scale work merged on 2026-09-26. Search serves one list fused from the lexical and semantic rankings by reciprocal rank fusion, `kf.fused.rrf.v1(k=60; …)`, beside the exhaustive lexical list and the semantic list, every fused result naming where each ranking placed it (§64A); `draft.8`'s requirement that the rankings be composed rather than merged is superseded, because the composed answer the web showed lexical first lost to the semantic list alone. Lexical search matches a record holding at least half of the query's IDF-weighted information, ranked by that share, then phrase, then `ts_rank`, as `kf.lexical.idf_coverage(floor=0.5)+phrase+partial_identifier.v2`; each record is indexed in its detected languages (English, French, German, Italian, Spanish, Portuguese, Dutch, a second kept when strong), and a query term matches every language's stem and its simple form; quotes, `-term` and `or` are no longer operators, a behaviour change; the floor, IDF, language rule and fusion constant are stated defaults, not tuned (§64, `20260926100000`, `20260926100300`). `search.rebuild()` runs in batches, resumably, deleting nothing first (§36, `20260926100100`). The band version moves once per transaction, at its commit, by a deferred trigger, in both organizations of an organization change (§64A, `20260926100200`). The context picker lists every live assignment the token's own person holds, in every organization, under its legal name (§24, `20260926120000`). An Object View reads one neighbourhood with its claim's size and yields the whole claim's Result, its member budget bounding what it evaluates, so a reader of more than 5 000 records is served rather than refused 413; its claim's currency is shown from the database's record of input writes since the compilation's snapshot — `content.master_record_input_write`, `content.master_record_currency`, a statement trigger on every governed input table — before any recount; and a claim's items are checked against its manifest once per statement (§58, §61, `20260926110000` to `110200`). §93A's baselines are fused and keep the numbers they replace; §102 lists the ranking names. §100 narrows and retitles .21 — the retrieval engine is built in LAMU and unverified by anyone independent — and .25, the fused ranking now measured on four corpora, and appends .37–.45: an unlinked token's identification refusals (opened and closed in this draft, `20260927000100`), a moved record answered 403, the engine's key not released by the Fabric, object-store images that no longer exist, qualification unbuilt, an Object View recounting after any write in its organization, the other master-record reads still reading the whole manifest, an embedding pump one request at a time, and weak word matches pulling the fused list below the semantic list alone. Amended again before acceptance on 2026-10-07 with the experience the owner decided on 2026-10-06: §24B states it as [ADR 0040](../decisions/atoms/KF-ADR-0040-the-experience-scope-is-the-product.md) proposes it, marked specified and not built — one dashboard layout scoped by grants; a master record that is scope compiled, the organization overview and handbooks being ordinary records; roles as composable presets of scope, acyclic and projected into the one grant view; agent submissions recorded on the person's behalf and unverified until a person with authority, or a configurable policy that defaults to requiring one, verifies them, institutional acts never; `confidential` and `restricted` content never sent to a provider's model, every answer naming its backend; a phone that reads, verifies and captures; a digest and an urgent push, quiet by default; joining through Start Here and qualification. §82 records the KF MCP server as the authority change it said a write tool would be; §96 adds ADR 0040's relations; §100 appends .46–.53, each unbuilt part named against its milestone (M2 to M5), schedules .41 for M5, and records under .17 and .24 that the work after the ladder is scheduled by the roadmap and its Warrants. Twenty-seven requirements appended (KF-SAS-RQ-250 to RQ-276: four for the context source, eight for qualification, fifteen for the experience); two retitled in place, each keeping its identifier — RQ-224 from composing to fusing, and RQ-112 to admit the database's record of writes beside comparison as a way of showing a claim current, never asserted by the writer; none removed. Amended a third time before acceptance on 2026-10-07, closing milestones M0 to M5 as built: §24A, §24B and §82 say what was built and where (the KF MCP server, the verification policy and Needs you; role presets, the organization overview, the master-document page and the dashboard; the in-app agent routed by classification and the notifications; qualification, `kf invite` and Start Here); §48A gains the third verification basis, `verified_by_policy`; §64A, §93A and §102 record the fused ranking's `v2`, whose word matches vote by their share of the question above the floor; §85, §87, §88 and §91 record ADR 0039's SeaweedFS store, tailnet certificate and Backblaze B2 off-site copy, and the notification units; §96 adds ADR 0039; §101 adds the `KF-AGENT`, `KF-VPOL`, `KF-ROUTE`, `KF-NOTIFY` and `KF-QUAL` refusals; §102 adds the new digest tags. §100 closes .40, .41, .44 and .46–.53, narrows .45 (the choice of fusion is the owner's), widens .6 by the ontology changes the pack re-cut must carry, and appends .54–.62: the object store's identities file, object-lock retention on the backup copy (the owner's decision), four readings of M2 the owner has not confirmed, one urgent-push destination, typed text unclassified, LAMU's own forwarding, photo and voice capture, the Start Here guide, and the qualification acts with no web gesture. The build pass of 2026-10-11 closes .42, .54, .57, .60, .64 and .68, narrows .43, .62 and .66, appends .69–.72 (push topics, refresh cost at scale, a returning corpus, an assigner who cannot read); on 2026-10-18 §24B gains the non-technical reader (one assignment proposed and confirmed, names not identifiers, Home's ask-or-search box, search cards, adding any file) and the one-click workstation, §18 says the API validates a proposed context too, and §100.73 (no packaged installer) is appended, lets RQ-112 also be satisfied by re-checking the records unseen writes named, and adds §85 item 12, three §87 rows and `KF-NOTIFY-003`/`-004`. No requirement added, retitled or removed. Architecture-changing under §94.3, carrying ADRs 0038, 0039 and 0040, all proposed. |
| `0.1.0-draft.8` | 2026-09-24 | Brings this document in line with the security hardening of 2026-09-23/24 and with everything built on it before acceptance. The hardening began with a red-team pass run as `kf_app`, which showed that row-level security held against a buggy API and not a hostile one: every `kf.*` setting the policies read was the application's to write, and the ledger, the audit chain, role assignments, identity links and verifications all accepted rows no act had made. §17 now states that the database binds the principal — a sealed context, `core.bind_principal` deriving organization and ceiling from a live assignment and clearance, the application only narrowing — and §24 the attestation boundary: `kf-attestor` verifies RS256 and the database binds a person for the API's login only on its current attestation, the replay window being the token's life, which commissioning now caps at 300 s, and an attestor that cannot be asked is a 503 outage with no fallback. The database also recomputes audit digests (§30), checks act authority on the ledger row (§20), forces row security on every table that enables it and reconciles a running database against the migrations' declared set (§38), so KF-SAS-RQ-073 is met and §100.15 is closed; refuses a domain write that belongs to no recorded act (§25); fixes a closed record's identity and a decided decision's words (§41); and refuses an edge whose endpoint types its relation does not declare (§35). Authority rows are minted only by the owner credential, and an identity link is withdrawn only there, as `kf:revoke-identity`'s recorded act (§33, §76). An agent acts for a named person on an exchanged token, its participation written into the ledger by the database (§24, ADR 0035). An observation is captured in one gesture on three surfaces (§8A, ADR 0034); three of ADR 0024's five latency bars are measured (§8A). Every projection, Object View, agent read and search hit labels an unverified record (§59, `kf-projection-result-v2`); agent reads and the AI planner ask the read grant and consume the reader's `agent_context` projection (§32, §59); the projection grammar is closed and bounded in depth, size and runtime (§60). The retrieval index's Fabric half is built — per-query masks, a band version that never repeats, embed-on-ingest, composed rankings, a withheld count within the asker's ceiling (§64A, §64B, ADR 0037) — and queries are recorded under an expiring pseudonym and replayable by their asker. §43, §45 and §86 state the install and migration scripts, correcting a false claim that a test pinned the seeded ontology's digest; §88 the backup login that until then could not take a backup. §13 and §29 state the database clock and the caller's `effectiveAt` bounds; §48–§49 the ingest order and the recorded orphan sweep; §61 ADR 0033's amendment of ADR 0015. §28 gains `not_attested`, HTTP 401, as a thirteenth code. Every remaining source count is removed in favour of [`generated/measurements.md`](../../generated/measurements.md), which gains schemas, triggers, views, indexes, foreign keys, checks, group roles, forward-only migrations, packages and systemd units, and excludes SQL comments. §102's format tags are reconciled with the code, and §100.27's two untagged digests are resolved in the same draft, the remaining untagged ones enumerated by a gate. Delegation is one level deep and every new assignment ends within a year (§18, ADR 0036); every process resolves its stores against their declared, bound address (§50); a requalified compiler must reproduce the run before it (§54); an archive from an earlier exporter imports (§56); another person's recorded queries are replayed only as the aggregate (§64B); an object's history is read by index (§61); and an engagement cannot close over live work (§73). §100 closes .2, .7, .8, .9, .12, .15, .16, .19, .31 and .34 and the labelling half of .26; narrows .1, .3, .5, .18, .21, .23, .27 and .32; and appends .28–.36, the first of which records that the owner has not confirmed KF-SAS-RQ-038's clarified reading. Seventeen requirements appended (KF-SAS-RQ-233 to RQ-249); six retitled in place (RQ-038 to ADR 0027's session ceiling, RQ-042, RQ-044, RQ-150, RQ-181 and RQ-222), because the earlier wording was wrong about the design or narrower than what was built, and each keeps its identifier; none removed. Architecture-changing under §94.3, carrying [ADR 0033](../decisions/0033-the-database-binds-the-principal.md), and citing ADRs 0034 to 0037, which are proposed and await the owner. |
| `0.1.0-draft.7` | 2026-09-20 | Records the owner's waiver of ADR 0004's seven-day floor on compiler cutover ([ADR 0032](../decisions/0032-the-seven-day-floor-is-waived.md)). The other three conditions stand: twice-compiled byte-identical output, five action paths exercised, zero unexplained drift. §93.1 restated, because it asserted a floor that no longer applies. No requirement added, removed or retitled; not architecture-changing under §94.3 — the waived condition was a procedural floor rather than an architectural rule, and what it gave up is recorded in the ADR rather than in a requirement. |
| `0.1.0-draft.6` | 2026-09-18 | Corrects a conflation in `draft.5`. §48A used "draft" and "unverified" interchangeably, and they are not the same: `draft` is the initial state of 8 of the 24 state machines in `ontology/state-machines.yaml`, while the rest begin at `planned`, `proposed`, `active`, `open`, `captured`, `prospective`, `in_service` or `received`. A work order that begins at `planned` was never a draft, so the previous wording's rules did not reach it — and "any initial state" is wrong in the other direction, since equipment beginning at `in_service` is not unverified. Verification is therefore orthogonal to lifecycle: a record may be `active` and unverified, or `draft` and verified. KF-SAS-RQ-228 is retitled from "a draft" to "an unverified record", RQ-232 is appended stating the orthogonality, §48A's prose and title are corrected, and §100.26 is restated — it had recorded the same error. One requirement appended, one retitled, none removed; architecture-changing under §94.3, carrying [ADR 0031](../decisions/0031-a-draft-is-a-record-that-says-so.md), corrected in place while proposed. |
| `0.1.0-draft.5` | 2026-09-14 | Adds §48A, which settles whether a low-friction capture path is compatible with KF-SAS-RQ-021's refusal to admit a container. It is, under one rule: a gesture may produce many acts, never zero and never one covering many. Records what an unverified record is — a record under Law 6, exported marked, a labelled member of a master record rather than a silent omission, and not citable as evidence — and requires a promotion act to say whether it was reviewed individually or promoted in bulk, so that "verified" keeps its meaning. Adds §100.26: the draft state is presently a label that nothing filters on, which inverts the build order, because a capture path filling a store whose rules do not exist puts unverified material into master records and into the permanent export. Five requirements appended, none removed or retitled; architecture-changing under §94.3, carrying [ADR 0031](../decisions/0031-a-draft-is-a-record-that-says-so.md). |
| `0.1.0-draft.4` | 2026-09-14 | States the architecture in one place for the first time: §8B names the three layers and pins the invariants that hold across them ([ADR 0030](../decisions/0030-three-layers.md)), after the observation that a reader had to assemble the structure from five documents and a README, and that the README had consequently outrun this document on a structural claim. Adds §64A, the retrieval index — inside the trust boundary, outside the authority boundary, holding a vector and an identifier and no authorization input, with authorization computed per query and applied during scoring ([ADR 0028](../decisions/0028-the-retrieval-index-is-masked-not-copied.md)); this supersedes the reasoning that refused embeddings in `database/migrations/20260811001800_search.sql`, on the condition that reasoning itself set. Adds §64B, transient observations, a third category of stored thing that is neither authoritative nor rebuildable, with the four exclusions that make an expiry mean anything ([ADR 0029](../decisions/0029-transient-observations-are-a-third-category.md)). Removes every source count from this document in favour of a generated, gated measurement file, after four figures here were found stale and had been copied into two other documents and a Warrant basis; §103.3 records why transclusion was rejected. Five gaps appended, including that revocation in the search index is asynchronous and unmeasured, and that no objective after v1.0 can be scheduled. Seventeen requirements appended, none removed or retitled. One defect found and closed in the same revision: `search.document`'s read policy decided visibility from a denormalised classification refreshed by a worker documented as permitted to be late, so a reclassification did not take effect until the drain ran; `20260914000100` makes the policy defer to `core.object`, and a test reproduces the window by reclassifying without reindexing; architecture-changing under §94.3, carrying ADRs 0028, 0029 and 0030. |
| `0.1.0-draft.3` | 2026-09-04 | Corrects §38's row-level security figures against the first ever install of this schema on a host — 143 enabled, 70 forced, the 73 unforced reconciling exactly with the migrations, and the previously cited 113 of 139 wrong in both halves. Adds §8A and five requirements making speed of capture and retrieval architectural rather than product polish, after the observation that a records system engineers skip records nothing ([ADR 0024](../decisions/0024-friction-is-an-architectural-property.md)). Records that capture is cheap and governance applies at promotion, that several surfaces share one act model, and that an agent may act for a named human. Five requirements appended, none removed or retitled; architecture-changing, carrying ADR 0024. |
| `0.1.0-draft.2` | 2026-09-04 | Records two scope decisions that pull in opposite directions and were made together: business logic is an application above the Fabric (§8.10), and dataset, transform and lineage capability, if ever built, belongs in the core rather than above it (§8.11). Adds the organization-as-configuration requirement. Three requirements appended, none removed or retitled. Architecture-changing under §94.3 and carrying [ADR 0023](../decisions/0023-business-logic-above-data-primitives-within.md): the draft asserted it was not, and `war sas propose` derived otherwise from the §106 diff and required a decision record. The tool was right. |
| `0.1.0-draft.1` | 2026-09-03 | First revision. Establishes the Knowledge Fabric as a program with its own specification, 132 requirements and an eleven-phase ladder. No predecessor. |

## 106. Architecture requirements index

The stable identifiers implementation Warrants reference. Append-only (§97.2). Status is derived
from evidence, never recorded here (§97.3).

### Purpose and thesis

| ID | Requirement |
|---|---|
| KF-SAS-RQ-001 | One coherent typed graph over records whose authorities remain distinct |
| KF-SAS-RQ-002 | Visibility, immutability and integrity enforced in the database |
| KF-SAS-RQ-003 | An unbound access context reads nothing |

### Design laws

| ID | Requirement |
|---|---|
| KF-SAS-RQ-010 | Every record names its authority; a mirror is distinguishable from the original |
| KF-SAS-RQ-011 | Every controlled write is an attributed act in the transaction that applies it |
| KF-SAS-RQ-012 | Every refusal carries a named code and a detail object |
| KF-SAS-RQ-013 | Where a check cannot be performed, refuse; a gate that compared nothing fails |
| KF-SAS-RQ-014 | An allocated identifier is never reissued; a retired namespace stays resolvable |
| KF-SAS-RQ-015 | Withdrawal, supersession, revocation and unpublication are state changes, not deletes |
| KF-SAS-RQ-016 | Every digest is over an RFC 8785 canonical form under a named format tag |
| KF-SAS-RQ-017 | A generated artifact is reproducible, and a difference fails the build |
| KF-SAS-RQ-018 | A known gap is recorded somewhere enumerable, never as an inline marker |
| KF-SAS-RQ-019 | The human-only acts are refused to a service actor by name |
| KF-SAS-RQ-020 | No generic authenticated write path accepting a caller-supplied action type |
| KF-SAS-RQ-021 | External content is admitted one named item at a time, never by container sync |
| KF-SAS-RQ-022 | The ontology preserves every approved R01 definition and declares every addition |
| KF-SAS-RQ-023 | One package opens connections; one package provides the controlled write path |

### Identity, authority and access

| ID | Requirement |
|---|---|
| KF-SAS-RQ-030 | Every governed record has exactly one object row carrying its governed fields |
| KF-SAS-RQ-031 | Event time and record time are separate, and record time is server-assigned |
| KF-SAS-RQ-032 | An enterprise identifier is opaque and carries an error-detecting check character |
| KF-SAS-RQ-033 | The allocation request has no field for a caller-supplied identifier |
| KF-SAS-RQ-034 | Every act names a live acting role assignment, verified first |
| KF-SAS-RQ-035 | Only a human person carries an external authentication identity |
| KF-SAS-RQ-036 | Classification is a closed, totally ordered set compared by rank |
| KF-SAS-RQ-037 | A requested ceiling is resolved against recorded clearance before it is bound |
| KF-SAS-RQ-038 | Clearance is organization-scoped and effective-dated; the session ceiling is at most the clearance, and an assignment ceiling caps only its role's grant |
| KF-SAS-RQ-039 | Read authorization is row visibility intersected with live grant coverage |
| KF-SAS-RQ-040 | Live grants for one principal, scope and capability do not overlap in time |
| KF-SAS-RQ-041 | The read path and the write path consult the same grant view |
| KF-SAS-RQ-042 | Any access decision is explainable as a path to the deciding grant, exclusion, principal-kind bar or separation-of-duty rule |
| KF-SAS-RQ-043 | An institutional act requires an act grant reaching every locked target |
| KF-SAS-RQ-044 | Which actions are institutional is declared in the ontology and consulted by the database, not encoded in control flow |
| KF-SAS-RQ-045 | Automated work acts as a declared service actor through the same write path |
| KF-SAS-RQ-046 | A service actor is refused every institutional act, whatever grants reach it |
| KF-SAS-RQ-047 | An act that judges another act is refused to the actor who performed it |
| KF-SAS-RQ-048 | Authentication establishes only the subject; authorization comes from the database |
| KF-SAS-RQ-049 | A fixed-identity profile is unreachable by configuration from a serving profile |

### The write path

| ID | Requirement |
|---|---|
| KF-SAS-RQ-050 | All controlled writes pass one dispatcher, one transaction per act |
| KF-SAS-RQ-051 | Authority resolves before materialization; coverage is asserted after locking |
| KF-SAS-RQ-052 | Targets lock in canonical order; an invisible target is refused |
| KF-SAS-RQ-053 | A stale expected row version is refused |
| KF-SAS-RQ-054 | A refused act raises; the result type cannot represent a refusal |
| KF-SAS-RQ-055 | A retried act applies at most once; the replayed result is re-read from state |
| KF-SAS-RQ-056 | The idempotency digest covers semantics only, excluding transport and read scope |
| KF-SAS-RQ-057 | A replay re-verifies the prior act's audit receipt before returning it |
| KF-SAS-RQ-058 | Every act appends one audit event, by one implementation, in the same transaction |
| KF-SAS-RQ-059 | The audit chain is independently verifiable |
| KF-SAS-RQ-060 | External side effects are driven from a durable record written inside the act |
| KF-SAS-RQ-061 | A rehearsal uses the real write path in a transaction that cannot commit |
| KF-SAS-RQ-062 | A bootstrap act still extends the audit chain, and is enumerable |

### The database as the authority

| ID | Requirement |
|---|---|
| KF-SAS-RQ-070 | An undeclared type, state or action token fails a referential constraint |
| KF-SAS-RQ-071 | Each schema names one authority; a derived schema is reconstructible |
| KF-SAS-RQ-072 | One role may change schema, and it is not the application role |
| KF-SAS-RQ-073 | Row-level security is forced, not merely enabled, on governed tables |
| KF-SAS-RQ-074 | A table brought under row-level security is statically discoverable |
| KF-SAS-RQ-075 | A predicate refactored for plan shape preserves visibility and uses invoker rights |
| KF-SAS-RQ-076 | Load-bearing planner settings are identical across environments, and gated |
| KF-SAS-RQ-077 | A record asserting an event is immutable but for later verification fields |
| KF-SAS-RQ-078 | Every declared invariant is enforced, and the mapping is asserted by a test |
| KF-SAS-RQ-079 | Schema changes are ordered and applied from one declared sequence |
| KF-SAS-RQ-080 | An irreversible migration is identified as such and offers no false safe path |
| KF-SAS-RQ-081 | A fresh install verifies the seeded ontology by digest and refuses a mismatch |

### Content and preservation

| ID | Requirement |
|---|---|
| KF-SAS-RQ-090 | An artifact version is immutable; a change produces a new version |
| KF-SAS-RQ-091 | Content is addressed by digest, and the producing toolchain is recorded |
| KF-SAS-RQ-092 | Ingestion requires an explicit copy-or-reference intent |
| KF-SAS-RQ-093 | An external artifact can be recorded by digest and locator without its bytes |
| KF-SAS-RQ-094 | Object writes are create-only; a failed act leaves no unreferenced content |
| KF-SAS-RQ-095 | A version's bytes may exist in several stores, each with role and verification |
| KF-SAS-RQ-096 | A fallback read serves only a copy whose digest has been verified |
| KF-SAS-RQ-097 | Replication and verification are recorded acts; a failure is recorded |
| KF-SAS-RQ-098 | A parse records the executable identity of its tool, not only the data format |
| KF-SAS-RQ-099 | A cross-host golden is frozen only over measured agreement |
| KF-SAS-RQ-100 | Conversion loss is enumerated and recorded with the parse |
| KF-SAS-RQ-101 | A controlled document's effective state changes only by institutional act |
| KF-SAS-RQ-102 | Compilation is deterministic and addressed by digest |
| KF-SAS-RQ-103 | The preservation inventory is closed; an omitted governed table fails a gate |
| KF-SAS-RQ-104 | An export imported into an empty database re-exports byte-identically |
| KF-SAS-RQ-105 | Restore is exercised on a schedule using the shipped scripts |

### Corpus and disclosure

| ID | Requirement |
|---|---|
| KF-SAS-RQ-110 | A person can obtain the complete set of records about them they may see |
| KF-SAS-RQ-111 | A master record's identity is its corpus; an unchanged corpus replays |
| KF-SAS-RQ-112 | Staleness is computed by comparing the corpus, or shown absent by the database's record of input writes since the compilation's snapshot, never asserted by the writer |
| KF-SAS-RQ-113 | Every reading is a declared projection whose members subset the corpus |
| KF-SAS-RQ-114 | Projection sections cover the corpus with an explicit remainder |
| KF-SAS-RQ-115 | Agent context is a projection under the same invariants as a human reading |
| KF-SAS-RQ-116 | The projection grammar is closed, non-executable and statically bounded |
| KF-SAS-RQ-117 | Every object type has a read view derived from ontology metadata |
| KF-SAS-RQ-118 | Every governed table carries a boundary classification; unclassified fails |
| KF-SAS-RQ-119 | No external system is resolved live into a master record |
| KF-SAS-RQ-120 | A compiled record enumerates what was withheld and on what basis |
| KF-SAS-RQ-121 | One search index for all audiences, filtered by the same context at read time |

### Institutional acts and federation

| ID | Requirement |
|---|---|
| KF-SAS-RQ-130 | Allocation is atomic with its act, skips occupied numbers, refuses unknown namespaces |
| KF-SAS-RQ-131 | An act can return a computed value read back from durable state, stable on replay |
| KF-SAS-RQ-132 | KF is institutional authority without becoming Source Holder, and records their digests |
| KF-SAS-RQ-133 | A federated record's identity here is the identity its Source Holder uses |
| KF-SAS-RQ-134 | Publication writes exactly one verified public copy; the database refuses others |
| KF-SAS-RQ-135 | Unpublication is a recorded state change over the copy, never a delete |
| KF-SAS-RQ-136 | An external copy records the source, the exact revision, and any converter |
| KF-SAS-RQ-137 | A conversion impossible at the cited revision is refused, not relabelled |
| KF-SAS-RQ-138 | A federation adapter creates no writable local copy that could diverge |
| KF-SAS-RQ-139 | The product is separable from one deployment's registry; couplings are recorded |
| KF-SAS-RQ-140 | Model lineage is append-only and holds measurements, not underlying data |
| KF-SAS-RQ-141 | Secure-object access is by issued, recorded capability with a declared purpose |
| KF-SAS-RQ-142 | The work-control path is reachable through declared actions alone |
| KF-SAS-RQ-143 | Product, quality and engineering records use the same model, with no privileged path |

### Interfaces

| ID | Requirement |
|---|---|
| KF-SAS-RQ-150 | The HTTP layer holds no authority and permits nothing the write path refuses; its own refusals are admission checks that grant nothing |
| KF-SAS-RQ-151 | Operator commands take secrets by file only, refusing an inline secret by name |
| KF-SAS-RQ-152 | A release package carries its gaps, and an approval commits to them |
| KF-SAS-RQ-153 | A manifest does not contain its own digest; verifying it is a distinct act |
| KF-SAS-RQ-154 | Approved definitions preserved, additions declared, divergences exhaustive |
| KF-SAS-RQ-155 | A rule that cannot be machine-enforced is recorded as such |
| KF-SAS-RQ-156 | Generated artifacts contain nothing non-deterministic and are verified by rebuild |
| KF-SAS-RQ-157 | The presentation layer contains no authority decision or business rule |
| KF-SAS-RQ-158 | Every canonical format carries a version tag inside its digest preimage |

### Operations

| ID | Requirement |
|---|---|
| KF-SAS-RQ-160 | One declared platform contract, stated rather than implied |
| KF-SAS-RQ-161 | Every host requirement is stated and probed, on a minimal image |
| KF-SAS-RQ-162 | The artifact tested is the artifact deployed; installation is atomic and reversible |
| KF-SAS-RQ-163 | Each service runs under a distinct unprivileged account |
| KF-SAS-RQ-164 | The alert path is exercised on a schedule and its delivery evidenced |
| KF-SAS-RQ-165 | A backup is verified at its destination and restore proven on a schedule |
| KF-SAS-RQ-166 | An archiving command fails on a write it did not perform |
| KF-SAS-RQ-167 | Checkpoint signing runs where the serving application cannot reach the key |
| KF-SAS-RQ-168 | Commissioning requires host evidence; availability is not authorisation |
| KF-SAS-RQ-169 | Controls no automated check covers are enumerated as such |
| KF-SAS-RQ-170 | Every documented control cites an artifact, and a gate verifies the path resolves |
| KF-SAS-RQ-171 | Claims needing host, provider or human evidence are outstanding until it exists |

### Governance

| ID | Requirement |
|---|---|
| KF-SAS-RQ-180 | This specification is governed by digest; accepted revisions are immutable |
| KF-SAS-RQ-181 | Every copy states the revision and digest it reproduces, and presents no revision as accepted that its record does not |
| KF-SAS-RQ-182 | Decisions record measurement and rejected options; superseded records are retained |
| KF-SAS-RQ-183 | Requirement identifiers are append-only; status is derived from evidence |
| KF-SAS-RQ-184 | A cross-repository requirement citation is unverified until a tool resolves it |
| KF-SAS-RQ-185 | KF duplicates no neighbouring program's authority and records who owns each fact |
| KF-SAS-RQ-186 | The forced-RLS set is derivable from migrations and reconciled with the database |

### Scope decisions of 2026-09-04

| ID | Requirement |
|---|---|
| KF-SAS-RQ-190 | Business logic is computed by callers and reaches the Fabric only as acts |
| KF-SAS-RQ-191 | Dataset, transform and lineage capability, if built, is a core primitive |
| KF-SAS-RQ-192 | The deploying organization's identity is configuration, not compiled in |

### Friction and use, 2026-09-04 (ADR 0024)

| ID | Requirement |
|---|---|
| KF-SAS-RQ-200 | Recording an observation asks the actor for no authority, concurrency or idempotency detail |
| KF-SAS-RQ-201 | Capture and retrieval latency are stated as bars, measured, and architectural |
| KF-SAS-RQ-202 | An observation is recordable as a draft, attributed from the first moment; promotion is a separate act |
| KF-SAS-RQ-203 | Every capture surface dispatches the same acts through the same seam |
| KF-SAS-RQ-204 | An agent can act on behalf of a named human, attributed to them, with its participation recorded |

### The three layers, 2026-09-14 (ADR 0030)

| ID | Requirement |
|---|---|
| KF-SAS-RQ-210 | A kernel holds the rules, consumers project, callers reach records only through acts; no layer above the kernel can widen what a reader sees |
| KF-SAS-RQ-211 | A layer above the kernel writes only as an attributed act, never to storage directly |
| KF-SAS-RQ-212 | Each layer reads only what the layer below authorised, and is replaceable without changing the layers below |

### Retrieval, 2026-09-14 (ADR 0028)

| ID | Requirement |
|---|---|
| KF-SAS-RQ-213 | The retrieval index holds a vector and an identifier, no authorization input, and every hit passes the same grant check as every other read |
| KF-SAS-RQ-214 | Retrieval authorization is computed from live records and applied during scoring; no derived copy of an authorization input is stored |
| KF-SAS-RQ-215 | A short mask excludes the unaddressed slots; a long mask is refused |
| KF-SAS-RQ-216 | A retrieval engine that cannot serve refuses, and a result without semantic ranking says so in the withholding ledger |
| KF-SAS-RQ-217 | Near misses are returned only on request, separately labelled, naming the scoring function |
| KF-SAS-RQ-218 | Controlled content never leaves the host to be embedded; a non-local provider is refused, and the embedder binding is registered once |
| KF-SAS-RQ-219 | The retrieval trace is derived and disposable; the kernel holds the record of what was disclosed as its digest |
| KF-SAS-RQ-223 | A band bitmap or derived scope tag lives only for the life of its process and never reaches durable storage |
| KF-SAS-RQ-224 | One list fused from the lexical and semantic rankings by a named, stated method, served beside the exhaustive lexical ranking and the semantic one, each fused result naming where each ranking placed it |
| KF-SAS-RQ-225 | Text may transit to an on-host embedder and is never persisted there; a controlled record offered to a persisting path is refused |
| KF-SAS-RQ-226 | A derived index never decides visibility from a denormalised copy; the decision is taken against the record in the same statement |

### Capture and verification, 2026-09-14 (ADR 0031)

| ID | Requirement |
|---|---|
| KF-SAS-RQ-227 | One gesture may dispatch many acts; at least one per item, never one covering several |
| KF-SAS-RQ-228 | An unverified record is a record under Law 6, attributed from the first moment, exported marked unverified |
| KF-SAS-RQ-229 | A projection labels an unverified member and never omits it silently |
| KF-SAS-RQ-230 | An unverified record is not citable as evidence |
| KF-SAS-RQ-231 | A promotion act records whether the item was reviewed individually or in bulk |
| KF-SAS-RQ-232 | Verification is recorded independently of lifecycle state, never inferred from it |

### Transient observations, 2026-09-14 (ADR 0029)

| ID | Requirement |
|---|---|
| KF-SAS-RQ-220 | A stored thing that is neither authoritative nor rebuildable is a transient observation with a stated expiry, excluded from the export, the boundary, checkpoints and long backups |
| KF-SAS-RQ-221 | Recorded queries are transient observations; the durable demand aggregate names records and counts of distinct persons, never which persons |
| KF-SAS-RQ-222 | What a query withheld is computed on demand at the asking person's ceiling, never persisted, and disclosed to them only as one count within their ceiling |

### The database binds the principal, 2026-09-24 (ADR 0033)

| ID | Requirement |
|---|---|
| KF-SAS-RQ-233 | The transaction context is written only by the database's binding functions, sealed, and readable only as sealed |
| KF-SAS-RQ-234 | The application binds only a principal derived from a live assignment and recorded clearance, and may then only narrow |
| KF-SAS-RQ-235 | An application bind requires a current attestation from a separate process that verified the person's token |
| KF-SAS-RQ-236 | People, role assignments and identity links are created only through the owner credential; an identity link is revoked only there, as a recorded act with its reason |
| KF-SAS-RQ-237 | The database recomputes each audit event's digest and refuses a mismatch |
| KF-SAS-RQ-238 | The database refuses a ledger row for an institutional act no live act grant covers, or by a service actor |
| KF-SAS-RQ-239 | Every table that enables row-level security forces it, and a gate fails on one that does not |

### What the principal binding left open, 2026-09-24 (ADR 0033)

| ID | Requirement |
|---|---|
| KF-SAS-RQ-240 | An unreachable attestor refuses a bearer request as unavailable, binds nobody, and has no in-process fallback outside development |
| KF-SAS-RQ-241 | Commissioning refuses an access-token lifetime, realm-wide or per client, above the attestation replay bound |
| KF-SAS-RQ-242 | The database refuses an application or service write that belongs to no act recorded by the sealed actor; exemptions are declared with reasons |
| KF-SAS-RQ-243 | A closed record's identity-bearing fields are immutable for every session, the owner's included |
| KF-SAS-RQ-244 | Every relation declares its endpoint types, and the database refuses an edge of an undeclared shape |
| KF-SAS-RQ-245 | A backup is taken by a backup-only login, holds every row it claims, and its restore is proven from that login's backup |
| KF-SAS-RQ-246 | Delegation goes one level deep, and every new role assignment and project membership ends within 366 days |
| KF-SAS-RQ-247 | A recorded query is disclosed only to its asker; another person's replay returns only the aggregate |
| KF-SAS-RQ-248 | An export from an earlier exporter of the same format imports, converted as its migrations converted |
| KF-SAS-RQ-249 | A process addresses a store only at its declared, bound address, which never changes and carries no credential |

### The context source, 2026-09-26

| ID | Requirement |
|---|---|
| KF-SAS-RQ-250 | A context read is recorded as a disclosure bound to the corpus of the master record that included it at the revision served, or it is not made |
| KF-SAS-RQ-251 | Every refusal of a context read is recorded, and one for a record the reader was never shown names no record |
| KF-SAS-RQ-252 | "No longer permitted" only for a record the reader's own master record included; every other refusal is one identical not-found |
| KF-SAS-RQ-253 | A context source re-checks current authority on every call, refuses a moved record, and serves only a direct loopback caller |

### Qualification, 2026-09-26 (ADR 0038, built for M5)

| ID | Requirement |
|---|---|
| KF-SAS-RQ-254 | One qualification protocol for every person; roles differ only in their pack, and nothing branches on a role or title |
| KF-SAS-RQ-255 | A requirement states an outcome and the evidence that counts; opening a document establishes nothing unless acknowledgement is the outcome |
| KF-SAS-RQ-256 | Evidence is acknowledged, located or demonstrated, and a mode is never upgraded |
| KF-SAS-RQ-257 | The reviewer who accepts the work credits its evidence in the same act; no duplicate approval |
| KF-SAS-RQ-258 | Qualification grants nothing and a permission implies none; the database enforces one only where an action declares it |
| KF-SAS-RQ-259 | Only a behavioural revision of a requirement creates a gap, and only for the scope it touches |
| KF-SAS-RQ-260 | A mandatory requirement names what becomes unsafe, unauthorized or unreliable without it |
| KF-SAS-RQ-261 | An unavailable resource or reviewer is the organization's blocker, never the person's failure |

### The experience, 2026-10-07 (ADR 0040, built for M2 to M5)

| ID | Requirement |
|---|---|
| KF-SAS-RQ-262 | One dashboard layout for everyone, each panel scoped by the viewer's grants; nothing branches on a role or title |
| KF-SAS-RQ-263 | A record written with an agent's participation is the person's act and is unverified until authority or a policy in force verifies it |
| KF-SAS-RQ-264 | Verification policy is per organization, kind and agent, set by an attributed act, requires a person by default, and is named on what it verifies |
| KF-SAS-RQ-265 | An agent performs no institutional act without the authority holder's explicit confirmation, and no policy verifies one |
| KF-SAS-RQ-266 | An agent's draft shows the fields a person would fill and is written only by that person's gesture or setting, never for an institutional act |
| KF-SAS-RQ-267 | A master document is scope compiled; an overview or handbook reaches it only as an ordinary record through grants |
| KF-SAS-RQ-268 | A generated overview links every statement to its source and is evaluated over its reader's corpus, withholding and counting the rest |
| KF-SAS-RQ-269 | A role is a preset of scope that may include roles, acyclic by the database, projected into the one effective grant view |
| KF-SAS-RQ-270 | An explanation of access names the role path by which a grant arrived |
| KF-SAS-RQ-271 | Confidential and restricted content is never sent to a model off the host; with no on-host model the request is refused |
| KF-SAS-RQ-272 | Every agent answer names its backend, cites its records and counts what was withheld |
| KF-SAS-RQ-273 | Reading, verifying from Needs you and capturing work at phone width |
| KF-SAS-RQ-274 | Notifications are a digest plus an urgent-only push, carrying no content a provider model may not receive |
| KF-SAS-RQ-275 | An invited person reaches Start Here from their qualification record; joining needs nothing beyond grants and qualification |
| KF-SAS-RQ-276 | Density changes presentation only, and every view is usable at its most compact |

### Ask on the reader's own computer, 2026-12-24 (ADR 0046; native records, no `legacy.id`)

| ID | Requirement |
|---|---|
| REQ-277 | A model on the reader's own computer is reached only by their browser at a loopback address, is given one turn's prompt from records the reader may read now, every read a disclosure naming it; it is not a model off the host under RQ-271 |
| REQ-278 | An answer from the reader's computer is accepted only with an unexpired, unused turn token signed for that reader, citing only the token's sources, and is sealed at the reader's ceiling, not its sources' label |
| REQ-279 | Where the reader's own model cannot answer, Ask answers through the organization's model or with the matching records, and says so |

### A person reads what they added, 2026-12-24 (native records, no `legacy.id`)

| ID | Requirement |
|---|---|
| REQ-280 | A person reads the note or file they add: its creating act grants them read at its classification when nothing else reaches it; a record above them is refused in words |
| REQ-281 | The database refuses a grant recorded by any act but grant_access, except a creating act's grant to its actor on the record it created; who created a record never changes |

## REQ-001 · requirement — One coherent typed graph over records whose authorities remain distinct
statement: One coherent typed graph over records whose authorities remain distinct
legacy.id: KF-SAS-RQ-001

## REQ-002 · requirement — Visibility, immutability and integrity enforced in the database
statement: Visibility, immutability and integrity enforced in the database
legacy.id: KF-SAS-RQ-002

## REQ-003 · requirement — An unbound access context reads nothing
statement: An unbound access context reads nothing
legacy.id: KF-SAS-RQ-003

## REQ-010 · requirement — Every record names its authority; a mirror is distinguishable from the original
statement: Every record names its authority; a mirror is distinguishable from the original
legacy.id: KF-SAS-RQ-010

## REQ-011 · requirement — Every controlled write is an attributed act in the transaction that applies it
statement: Every controlled write is an attributed act in the transaction that applies it
legacy.id: KF-SAS-RQ-011

## REQ-012 · requirement — Every refusal carries a named code and a detail object
statement: Every refusal carries a named code and a detail object
legacy.id: KF-SAS-RQ-012

## REQ-013 · requirement — Where a check cannot be performed, refuse; a gate that compared nothing fails
statement: Where a check cannot be performed, refuse; a gate that compared nothing fails
legacy.id: KF-SAS-RQ-013

## REQ-014 · requirement — An allocated identifier is never reissued; a retired namespace stays resolvable
statement: An allocated identifier is never reissued; a retired namespace stays resolvable
legacy.id: KF-SAS-RQ-014

## REQ-015 · requirement — Withdrawal, supersession, revocation and unpublication are state changes, not deletes
statement: Withdrawal, supersession, revocation and unpublication are state changes, not deletes
legacy.id: KF-SAS-RQ-015

## REQ-016 · requirement — Every digest is over an RFC 8785 canonical form under a named format tag
statement: Every digest is over an RFC 8785 canonical form under a named format tag
legacy.id: KF-SAS-RQ-016

## REQ-017 · requirement — A generated artifact is reproducible, and a difference fails the build
statement: A generated artifact is reproducible, and a difference fails the build
legacy.id: KF-SAS-RQ-017

## REQ-018 · requirement — A known gap is recorded somewhere enumerable, never as an inline marker
statement: A known gap is recorded somewhere enumerable, never as an inline marker
legacy.id: KF-SAS-RQ-018

## REQ-019 · requirement — The human-only acts are refused to a service actor by name
statement: The human-only acts are refused to a service actor by name
legacy.id: KF-SAS-RQ-019

## REQ-020 · requirement — No generic authenticated write path accepting a caller-supplied action type
statement: No generic authenticated write path accepting a caller-supplied action type
legacy.id: KF-SAS-RQ-020

## REQ-021 · requirement — External content is admitted one named item at a time, never by container sync
statement: External content is admitted one named item at a time, never by container sync
legacy.id: KF-SAS-RQ-021

## REQ-022 · requirement — The ontology preserves every approved R01 definition and declares every addition
statement: The ontology preserves every approved R01 definition and declares every addition
legacy.id: KF-SAS-RQ-022

## REQ-023 · requirement — One package opens connections; one package provides the controlled write path
statement: One package opens connections; one package provides the controlled write path
legacy.id: KF-SAS-RQ-023

## REQ-030 · requirement — Every governed record has exactly one object row carrying its governed fields
statement: Every governed record has exactly one object row carrying its governed fields
legacy.id: KF-SAS-RQ-030

## REQ-031 · requirement — Event time and record time are separate, and record time is server-assigned
statement: Event time and record time are separate, and record time is server-assigned
legacy.id: KF-SAS-RQ-031

## REQ-032 · requirement — An enterprise identifier is opaque and carries an error-detecting check character
statement: An enterprise identifier is opaque and carries an error-detecting check character
legacy.id: KF-SAS-RQ-032

## REQ-033 · requirement — The allocation request has no field for a caller-supplied identifier
statement: The allocation request has no field for a caller-supplied identifier
legacy.id: KF-SAS-RQ-033

## REQ-034 · requirement — Every act names a live acting role assignment, verified first
statement: Every act names a live acting role assignment, verified first
legacy.id: KF-SAS-RQ-034

## REQ-035 · requirement — Only a human person carries an external authentication identity
statement: Only a human person carries an external authentication identity
legacy.id: KF-SAS-RQ-035

## REQ-036 · requirement — Classification is a closed, totally ordered set compared by rank
statement: Classification is a closed, totally ordered set compared by rank
legacy.id: KF-SAS-RQ-036

## REQ-037 · requirement — A requested ceiling is resolved against recorded clearance before it is bound
statement: A requested ceiling is resolved against recorded clearance before it is bound
legacy.id: KF-SAS-RQ-037

## REQ-038 · requirement — Clearance is organization-scoped and effective-dated; the session ceiling is at most the clearance, and an assignment...
statement: Clearance is organization-scoped and effective-dated; the session ceiling is at most the clearance, and an assignment ceiling caps only its role's grant
legacy.id: KF-SAS-RQ-038

## REQ-039 · requirement — Read authorization is row visibility intersected with live grant coverage
statement: Read authorization is row visibility intersected with live grant coverage
legacy.id: KF-SAS-RQ-039

## REQ-040 · requirement — Live grants for one principal, scope and capability do not overlap in time
statement: Live grants for one principal, scope and capability do not overlap in time
legacy.id: KF-SAS-RQ-040

## REQ-041 · requirement — The read path and the write path consult the same grant view
statement: The read path and the write path consult the same grant view
legacy.id: KF-SAS-RQ-041

## REQ-042 · requirement — Any access decision is explainable as a path to the deciding grant, exclusion, principal-kind bar or separation-of-du...
statement: Any access decision is explainable as a path to the deciding grant, exclusion, principal-kind bar or separation-of-duty rule
legacy.id: KF-SAS-RQ-042

## REQ-043 · requirement — An institutional act requires an act grant reaching every locked target
statement: An institutional act requires an act grant reaching every locked target
legacy.id: KF-SAS-RQ-043

## REQ-044 · requirement — Which actions are institutional is declared in the ontology and consulted by the database, not encoded in control flow
statement: Which actions are institutional is declared in the ontology and consulted by the database, not encoded in control flow
legacy.id: KF-SAS-RQ-044

## REQ-045 · requirement — Automated work acts as a declared service actor through the same write path
statement: Automated work acts as a declared service actor through the same write path
legacy.id: KF-SAS-RQ-045

## REQ-046 · requirement — A service actor is refused every institutional act, whatever grants reach it
statement: A service actor is refused every institutional act, whatever grants reach it
legacy.id: KF-SAS-RQ-046

## REQ-047 · requirement — An act that judges another act is refused to the actor who performed it
statement: An act that judges another act is refused to the actor who performed it
legacy.id: KF-SAS-RQ-047

## REQ-048 · requirement — Authentication establishes only the subject; authorization comes from the database
statement: Authentication establishes only the subject; authorization comes from the database
legacy.id: KF-SAS-RQ-048

## REQ-049 · requirement — A fixed-identity profile is unreachable by configuration from a serving profile
statement: A fixed-identity profile is unreachable by configuration from a serving profile
legacy.id: KF-SAS-RQ-049

## REQ-050 · requirement — All controlled writes pass one dispatcher, one transaction per act
statement: All controlled writes pass one dispatcher, one transaction per act
legacy.id: KF-SAS-RQ-050

## REQ-051 · requirement — Authority resolves before materialization; coverage is asserted after locking
statement: Authority resolves before materialization; coverage is asserted after locking
legacy.id: KF-SAS-RQ-051

## REQ-052 · requirement — Targets lock in canonical order; an invisible target is refused
statement: Targets lock in canonical order; an invisible target is refused
legacy.id: KF-SAS-RQ-052

## REQ-053 · requirement — A stale expected row version is refused
statement: A stale expected row version is refused
legacy.id: KF-SAS-RQ-053

## REQ-054 · requirement — A refused act raises; the result type cannot represent a refusal
statement: A refused act raises; the result type cannot represent a refusal
legacy.id: KF-SAS-RQ-054

## REQ-055 · requirement — A retried act applies at most once; the replayed result is re-read from state
statement: A retried act applies at most once; the replayed result is re-read from state
legacy.id: KF-SAS-RQ-055

## REQ-056 · requirement — The idempotency digest covers semantics only, excluding transport and read scope
statement: The idempotency digest covers semantics only, excluding transport and read scope
legacy.id: KF-SAS-RQ-056

## REQ-057 · requirement — A replay re-verifies the prior act's audit receipt before returning it
statement: A replay re-verifies the prior act's audit receipt before returning it
legacy.id: KF-SAS-RQ-057

## REQ-058 · requirement — Every act appends one audit event, by one implementation, in the same transaction
statement: Every act appends one audit event, by one implementation, in the same transaction
legacy.id: KF-SAS-RQ-058

## REQ-059 · requirement — The audit chain is independently verifiable
statement: The audit chain is independently verifiable
legacy.id: KF-SAS-RQ-059

## REQ-060 · requirement — External side effects are driven from a durable record written inside the act
statement: External side effects are driven from a durable record written inside the act
legacy.id: KF-SAS-RQ-060

## REQ-061 · requirement — A rehearsal uses the real write path in a transaction that cannot commit
statement: A rehearsal uses the real write path in a transaction that cannot commit
legacy.id: KF-SAS-RQ-061

## REQ-062 · requirement — A bootstrap act still extends the audit chain, and is enumerable
statement: A bootstrap act still extends the audit chain, and is enumerable
legacy.id: KF-SAS-RQ-062

## REQ-070 · requirement — An undeclared type, state or action token fails a referential constraint
statement: An undeclared type, state or action token fails a referential constraint
legacy.id: KF-SAS-RQ-070

## REQ-071 · requirement — Each schema names one authority; a derived schema is reconstructible
statement: Each schema names one authority; a derived schema is reconstructible
legacy.id: KF-SAS-RQ-071

## REQ-072 · requirement — One role may change schema, and it is not the application role
statement: One role may change schema, and it is not the application role
legacy.id: KF-SAS-RQ-072

## REQ-073 · requirement — Row-level security is forced, not merely enabled, on governed tables
statement: Row-level security is forced, not merely enabled, on governed tables
legacy.id: KF-SAS-RQ-073

## REQ-074 · requirement — A table brought under row-level security is statically discoverable
statement: A table brought under row-level security is statically discoverable
legacy.id: KF-SAS-RQ-074

## REQ-075 · requirement — A predicate refactored for plan shape preserves visibility and uses invoker rights
statement: A predicate refactored for plan shape preserves visibility and uses invoker rights
legacy.id: KF-SAS-RQ-075

## REQ-076 · requirement — Load-bearing planner settings are identical across environments, and gated
statement: Load-bearing planner settings are identical across environments, and gated
legacy.id: KF-SAS-RQ-076

## REQ-077 · requirement — A record asserting an event is immutable but for later verification fields
statement: A record asserting an event is immutable but for later verification fields
legacy.id: KF-SAS-RQ-077

## REQ-078 · requirement — Every declared invariant is enforced, and the mapping is asserted by a test
statement: Every declared invariant is enforced, and the mapping is asserted by a test
legacy.id: KF-SAS-RQ-078

## REQ-079 · requirement — Schema changes are ordered and applied from one declared sequence
statement: Schema changes are ordered and applied from one declared sequence
legacy.id: KF-SAS-RQ-079

## REQ-080 · requirement — An irreversible migration is identified as such and offers no false safe path
statement: An irreversible migration is identified as such and offers no false safe path
legacy.id: KF-SAS-RQ-080

## REQ-081 · requirement — A fresh install verifies the seeded ontology by digest and refuses a mismatch
statement: A fresh install verifies the seeded ontology by digest and refuses a mismatch
legacy.id: KF-SAS-RQ-081

## REQ-090 · requirement — An artifact version is immutable; a change produces a new version
statement: An artifact version is immutable; a change produces a new version
legacy.id: KF-SAS-RQ-090

## REQ-091 · requirement — Content is addressed by digest, and the producing toolchain is recorded
statement: Content is addressed by digest, and the producing toolchain is recorded
legacy.id: KF-SAS-RQ-091

## REQ-092 · requirement — Ingestion requires an explicit copy-or-reference intent
statement: Ingestion requires an explicit copy-or-reference intent
legacy.id: KF-SAS-RQ-092

## REQ-093 · requirement — An external artifact can be recorded by digest and locator without its bytes
statement: An external artifact can be recorded by digest and locator without its bytes
legacy.id: KF-SAS-RQ-093

## REQ-094 · requirement — Object writes are create-only; a failed act leaves no unreferenced content
statement: Object writes are create-only; a failed act leaves no unreferenced content
legacy.id: KF-SAS-RQ-094

## REQ-095 · requirement — A version's bytes may exist in several stores, each with role and verification
statement: A version's bytes may exist in several stores, each with role and verification
legacy.id: KF-SAS-RQ-095

## REQ-096 · requirement — A fallback read serves only a copy whose digest has been verified
statement: A fallback read serves only a copy whose digest has been verified
legacy.id: KF-SAS-RQ-096

## REQ-097 · requirement — Replication and verification are recorded acts; a failure is recorded
statement: Replication and verification are recorded acts; a failure is recorded
legacy.id: KF-SAS-RQ-097

## REQ-098 · requirement — A parse records the executable identity of its tool, not only the data format
statement: A parse records the executable identity of its tool, not only the data format
legacy.id: KF-SAS-RQ-098

## REQ-099 · requirement — A cross-host golden is frozen only over measured agreement
statement: A cross-host golden is frozen only over measured agreement
legacy.id: KF-SAS-RQ-099

## REQ-100 · requirement — Conversion loss is enumerated and recorded with the parse
statement: Conversion loss is enumerated and recorded with the parse
legacy.id: KF-SAS-RQ-100

## REQ-101 · requirement — A controlled document's effective state changes only by institutional act
statement: A controlled document's effective state changes only by institutional act
legacy.id: KF-SAS-RQ-101

## REQ-102 · requirement — Compilation is deterministic and addressed by digest
statement: Compilation is deterministic and addressed by digest
legacy.id: KF-SAS-RQ-102

## REQ-103 · requirement — The preservation inventory is closed; an omitted governed table fails a gate
statement: The preservation inventory is closed; an omitted governed table fails a gate
legacy.id: KF-SAS-RQ-103

## REQ-104 · requirement — An export imported into an empty database re-exports byte-identically
statement: An export imported into an empty database re-exports byte-identically
legacy.id: KF-SAS-RQ-104

## REQ-105 · requirement — Restore is exercised on a schedule using the shipped scripts
statement: Restore is exercised on a schedule using the shipped scripts
legacy.id: KF-SAS-RQ-105

## REQ-110 · requirement — A person can obtain the complete set of records about them they may see
statement: A person can obtain the complete set of records about them they may see
legacy.id: KF-SAS-RQ-110

## REQ-111 · requirement — A master record's identity is its corpus; an unchanged corpus replays
statement: A master record's identity is its corpus; an unchanged corpus replays
legacy.id: KF-SAS-RQ-111

## REQ-112 · requirement — Staleness is computed by comparing the corpus, or shown absent by the database's record of input writes since the com...
statement: Staleness is computed by comparing the corpus, or shown absent by the database's record of input writes since the compilation's snapshot, never asserted by the writer
legacy.id: KF-SAS-RQ-112

## REQ-113 · requirement — Every reading is a declared projection whose members subset the corpus
statement: Every reading is a declared projection whose members subset the corpus
legacy.id: KF-SAS-RQ-113

## REQ-114 · requirement — Projection sections cover the corpus with an explicit remainder
statement: Projection sections cover the corpus with an explicit remainder
legacy.id: KF-SAS-RQ-114

## REQ-115 · requirement — Agent context is a projection under the same invariants as a human reading
statement: Agent context is a projection under the same invariants as a human reading
legacy.id: KF-SAS-RQ-115

## REQ-116 · requirement — The projection grammar is closed, non-executable and statically bounded
statement: The projection grammar is closed, non-executable and statically bounded
legacy.id: KF-SAS-RQ-116

## REQ-117 · requirement — Every object type has a read view derived from ontology metadata
statement: Every object type has a read view derived from ontology metadata
legacy.id: KF-SAS-RQ-117

## REQ-118 · requirement — Every governed table carries a boundary classification; unclassified fails
statement: Every governed table carries a boundary classification; unclassified fails
legacy.id: KF-SAS-RQ-118

## REQ-119 · requirement — No external system is resolved live into a master record
statement: No external system is resolved live into a master record
legacy.id: KF-SAS-RQ-119

## REQ-120 · requirement — A compiled record enumerates what was withheld and on what basis
statement: A compiled record enumerates what was withheld and on what basis
legacy.id: KF-SAS-RQ-120

## REQ-121 · requirement — One search index for all audiences, filtered by the same context at read time
statement: One search index for all audiences, filtered by the same context at read time
legacy.id: KF-SAS-RQ-121

## REQ-130 · requirement — Allocation is atomic with its act, skips occupied numbers, refuses unknown namespaces
statement: Allocation is atomic with its act, skips occupied numbers, refuses unknown namespaces
legacy.id: KF-SAS-RQ-130

## REQ-131 · requirement — An act can return a computed value read back from durable state, stable on replay
statement: An act can return a computed value read back from durable state, stable on replay
legacy.id: KF-SAS-RQ-131

## REQ-132 · requirement — KF is institutional authority without becoming Source Holder, and records their digests
statement: KF is institutional authority without becoming Source Holder, and records their digests
legacy.id: KF-SAS-RQ-132

## REQ-133 · requirement — A federated record's identity here is the identity its Source Holder uses
statement: A federated record's identity here is the identity its Source Holder uses
legacy.id: KF-SAS-RQ-133

## REQ-134 · requirement — Publication writes exactly one verified public copy; the database refuses others
statement: Publication writes exactly one verified public copy; the database refuses others
legacy.id: KF-SAS-RQ-134

## REQ-135 · requirement — Unpublication is a recorded state change over the copy, never a delete
statement: Unpublication is a recorded state change over the copy, never a delete
legacy.id: KF-SAS-RQ-135

## REQ-136 · requirement — An external copy records the source, the exact revision, and any converter
statement: An external copy records the source, the exact revision, and any converter
legacy.id: KF-SAS-RQ-136

## REQ-137 · requirement — A conversion impossible at the cited revision is refused, not relabelled
statement: A conversion impossible at the cited revision is refused, not relabelled
legacy.id: KF-SAS-RQ-137

## REQ-138 · requirement — A federation adapter creates no writable local copy that could diverge
statement: A federation adapter creates no writable local copy that could diverge
legacy.id: KF-SAS-RQ-138

## REQ-139 · requirement — The product is separable from one deployment's registry; couplings are recorded
statement: The product is separable from one deployment's registry; couplings are recorded
legacy.id: KF-SAS-RQ-139

## REQ-140 · requirement — Model lineage is append-only and holds measurements, not underlying data
statement: Model lineage is append-only and holds measurements, not underlying data
legacy.id: KF-SAS-RQ-140

## REQ-141 · requirement — Secure-object access is by issued, recorded capability with a declared purpose
statement: Secure-object access is by issued, recorded capability with a declared purpose
legacy.id: KF-SAS-RQ-141

## REQ-142 · requirement — The work-control path is reachable through declared actions alone
statement: The work-control path is reachable through declared actions alone
legacy.id: KF-SAS-RQ-142

## REQ-143 · requirement — Product, quality and engineering records use the same model, with no privileged path
statement: Product, quality and engineering records use the same model, with no privileged path
legacy.id: KF-SAS-RQ-143

## REQ-150 · requirement — The HTTP layer holds no authority and permits nothing the write path refuses; its own refusals are admission checks t...
statement: The HTTP layer holds no authority and permits nothing the write path refuses; its own refusals are admission checks that grant nothing
legacy.id: KF-SAS-RQ-150

## REQ-151 · requirement — Operator commands take secrets by file only, refusing an inline secret by name
statement: Operator commands take secrets by file only, refusing an inline secret by name
legacy.id: KF-SAS-RQ-151

## REQ-152 · requirement — A release package carries its gaps, and an approval commits to them
statement: A release package carries its gaps, and an approval commits to them
legacy.id: KF-SAS-RQ-152

## REQ-153 · requirement — A manifest does not contain its own digest; verifying it is a distinct act
statement: A manifest does not contain its own digest; verifying it is a distinct act
legacy.id: KF-SAS-RQ-153

## REQ-154 · requirement — Approved definitions preserved, additions declared, divergences exhaustive
statement: Approved definitions preserved, additions declared, divergences exhaustive
legacy.id: KF-SAS-RQ-154

## REQ-155 · requirement — A rule that cannot be machine-enforced is recorded as such
statement: A rule that cannot be machine-enforced is recorded as such
legacy.id: KF-SAS-RQ-155

## REQ-156 · requirement — Generated artifacts contain nothing non-deterministic and are verified by rebuild
statement: Generated artifacts contain nothing non-deterministic and are verified by rebuild
legacy.id: KF-SAS-RQ-156

## REQ-157 · requirement — The presentation layer contains no authority decision or business rule
statement: The presentation layer contains no authority decision or business rule
legacy.id: KF-SAS-RQ-157

## REQ-158 · requirement — Every canonical format carries a version tag inside its digest preimage
statement: Every canonical format carries a version tag inside its digest preimage
legacy.id: KF-SAS-RQ-158

## REQ-160 · requirement — One declared platform contract, stated rather than implied
statement: One declared platform contract, stated rather than implied
legacy.id: KF-SAS-RQ-160

## REQ-161 · requirement — Every host requirement is stated and probed, on a minimal image
statement: Every host requirement is stated and probed, on a minimal image
legacy.id: KF-SAS-RQ-161

## REQ-162 · requirement — The artifact tested is the artifact deployed; installation is atomic and reversible
statement: The artifact tested is the artifact deployed; installation is atomic and reversible
legacy.id: KF-SAS-RQ-162

## REQ-163 · requirement — Each service runs under a distinct unprivileged account
statement: Each service runs under a distinct unprivileged account
legacy.id: KF-SAS-RQ-163

## REQ-164 · requirement — The alert path is exercised on a schedule and its delivery evidenced
statement: The alert path is exercised on a schedule and its delivery evidenced
legacy.id: KF-SAS-RQ-164

## REQ-165 · requirement — A backup is verified at its destination and restore proven on a schedule
statement: A backup is verified at its destination and restore proven on a schedule
legacy.id: KF-SAS-RQ-165

## REQ-166 · requirement — An archiving command fails on a write it did not perform
statement: An archiving command fails on a write it did not perform
legacy.id: KF-SAS-RQ-166

## REQ-167 · requirement — Checkpoint signing runs where the serving application cannot reach the key
statement: Checkpoint signing runs where the serving application cannot reach the key
legacy.id: KF-SAS-RQ-167

## REQ-168 · requirement — Commissioning requires host evidence; availability is not authorisation
statement: Commissioning requires host evidence; availability is not authorisation
legacy.id: KF-SAS-RQ-168

## REQ-169 · requirement — Controls no automated check covers are enumerated as such
statement: Controls no automated check covers are enumerated as such
legacy.id: KF-SAS-RQ-169

## REQ-170 · requirement — Every documented control cites an artifact, and a gate verifies the path resolves
statement: Every documented control cites an artifact, and a gate verifies the path resolves
legacy.id: KF-SAS-RQ-170

## REQ-171 · requirement — Claims needing host, provider or human evidence are outstanding until it exists
statement: Claims needing host, provider or human evidence are outstanding until it exists
legacy.id: KF-SAS-RQ-171

## REQ-180 · requirement — This specification is governed by digest; accepted revisions are immutable
statement: This specification is governed by digest; accepted revisions are immutable
legacy.id: KF-SAS-RQ-180

## REQ-181 · requirement — Every copy states the revision and digest it reproduces, and presents no revision as accepted that its record does not
statement: Every copy states the revision and digest it reproduces, and presents no revision as accepted that its record does not
legacy.id: KF-SAS-RQ-181

## REQ-182 · requirement — Decisions record measurement and rejected options; superseded records are retained
statement: Decisions record measurement and rejected options; superseded records are retained
legacy.id: KF-SAS-RQ-182

## REQ-183 · requirement — Requirement identifiers are append-only; status is derived from evidence
statement: Requirement identifiers are append-only; status is derived from evidence
legacy.id: KF-SAS-RQ-183

## REQ-184 · requirement — A cross-repository requirement citation is unverified until a tool resolves it
statement: A cross-repository requirement citation is unverified until a tool resolves it
legacy.id: KF-SAS-RQ-184

## REQ-185 · requirement — KF duplicates no neighbouring program's authority and records who owns each fact
statement: KF duplicates no neighbouring program's authority and records who owns each fact
legacy.id: KF-SAS-RQ-185

## REQ-186 · requirement — The forced-RLS set is derivable from migrations and reconciled with the database
statement: The forced-RLS set is derivable from migrations and reconciled with the database
legacy.id: KF-SAS-RQ-186

## REQ-190 · requirement — Business logic is computed by callers and reaches the Fabric only as acts
statement: Business logic is computed by callers and reaches the Fabric only as acts
legacy.id: KF-SAS-RQ-190

## REQ-191 · requirement — Dataset, transform and lineage capability, if built, is a core primitive
statement: Dataset, transform and lineage capability, if built, is a core primitive
legacy.id: KF-SAS-RQ-191

## REQ-192 · requirement — The deploying organization's identity is configuration, not compiled in
statement: The deploying organization's identity is configuration, not compiled in
legacy.id: KF-SAS-RQ-192

## REQ-200 · requirement — Recording an observation asks the actor for no authority, concurrency or idempotency detail
statement: Recording an observation asks the actor for no authority, concurrency or idempotency detail
legacy.id: KF-SAS-RQ-200

## REQ-201 · requirement — Capture and retrieval latency are stated as bars, measured, and architectural
statement: Capture and retrieval latency are stated as bars, measured, and architectural
legacy.id: KF-SAS-RQ-201

## REQ-202 · requirement — An observation is recordable as a draft, attributed from the first moment; promotion is a separate act
statement: An observation is recordable as a draft, attributed from the first moment; promotion is a separate act
legacy.id: KF-SAS-RQ-202

## REQ-203 · requirement — Every capture surface dispatches the same acts through the same seam
statement: Every capture surface dispatches the same acts through the same seam
legacy.id: KF-SAS-RQ-203

## REQ-204 · requirement — An agent can act on behalf of a named human, attributed to them, with its participation recorded
statement: An agent can act on behalf of a named human, attributed to them, with its participation recorded
legacy.id: KF-SAS-RQ-204

## REQ-210 · requirement — A kernel holds the rules, consumers project, callers reach records only through acts; no layer above the kernel can w...
statement: A kernel holds the rules, consumers project, callers reach records only through acts; no layer above the kernel can widen what a reader sees
legacy.id: KF-SAS-RQ-210

## REQ-211 · requirement — A layer above the kernel writes only as an attributed act, never to storage directly
statement: A layer above the kernel writes only as an attributed act, never to storage directly
legacy.id: KF-SAS-RQ-211

## REQ-212 · requirement — Each layer reads only what the layer below authorised, and is replaceable without changing the layers below
statement: Each layer reads only what the layer below authorised, and is replaceable without changing the layers below
legacy.id: KF-SAS-RQ-212

## REQ-213 · requirement — The retrieval index holds a vector and an identifier, no authorization input, and every hit passes the same grant che...
statement: The retrieval index holds a vector and an identifier, no authorization input, and every hit passes the same grant check as every other read
legacy.id: KF-SAS-RQ-213

## REQ-214 · requirement — Retrieval authorization is computed from live records and applied during scoring; no derived copy of an authorization...
statement: Retrieval authorization is computed from live records and applied during scoring; no derived copy of an authorization input is stored
legacy.id: KF-SAS-RQ-214

## REQ-215 · requirement — A short mask excludes the unaddressed slots; a long mask is refused
statement: A short mask excludes the unaddressed slots; a long mask is refused
legacy.id: KF-SAS-RQ-215

## REQ-216 · requirement — A retrieval engine that cannot serve refuses, and a result without semantic ranking says so in the withholding ledger
statement: A retrieval engine that cannot serve refuses, and a result without semantic ranking says so in the withholding ledger
legacy.id: KF-SAS-RQ-216

## REQ-217 · requirement — Near misses are returned only on request, separately labelled, naming the scoring function
statement: Near misses are returned only on request, separately labelled, naming the scoring function
legacy.id: KF-SAS-RQ-217

## REQ-218 · requirement — Controlled content never leaves the host to be embedded; a non-local provider is refused, and the embedder binding is...
statement: Controlled content never leaves the host to be embedded; a non-local provider is refused, and the embedder binding is registered once
legacy.id: KF-SAS-RQ-218

## REQ-219 · requirement — The retrieval trace is derived and disposable; the kernel holds the record of what was disclosed as its digest
statement: The retrieval trace is derived and disposable; the kernel holds the record of what was disclosed as its digest
legacy.id: KF-SAS-RQ-219

## REQ-220 · requirement — A stored thing that is neither authoritative nor rebuildable is a transient observation with a stated expiry, exclude...
statement: A stored thing that is neither authoritative nor rebuildable is a transient observation with a stated expiry, excluded from the export, the boundary, checkpoints and long backups
legacy.id: KF-SAS-RQ-220

## REQ-221 · requirement — Recorded queries are transient observations; the durable demand aggregate names records and counts of distinct person...
statement: Recorded queries are transient observations; the durable demand aggregate names records and counts of distinct persons, never which persons
legacy.id: KF-SAS-RQ-221

## REQ-222 · requirement — What a query withheld is computed on demand at the asking person's ceiling, never persisted, and disclosed to them on...
statement: What a query withheld is computed on demand at the asking person's ceiling, never persisted, and disclosed to them only as one count within their ceiling
legacy.id: KF-SAS-RQ-222

## REQ-223 · requirement — A band bitmap or derived scope tag lives only for the life of its process and never reaches durable storage
statement: A band bitmap or derived scope tag lives only for the life of its process and never reaches durable storage
legacy.id: KF-SAS-RQ-223

## REQ-224 · requirement — One list fused from the lexical and semantic rankings by a named, stated method, served beside the exhaustive lexical...
statement: One list fused from the lexical and semantic rankings by a named, stated method, served beside the exhaustive lexical ranking and the semantic one, each fused result naming where each ranking placed it
legacy.id: KF-SAS-RQ-224

## REQ-225 · requirement — Text may transit to an on-host embedder and is never persisted there; a controlled record offered to a persisting pat...
statement: Text may transit to an on-host embedder and is never persisted there; a controlled record offered to a persisting path is refused
legacy.id: KF-SAS-RQ-225

## REQ-226 · requirement — A derived index never decides visibility from a denormalised copy; the decision is taken against the record in the sa...
statement: A derived index never decides visibility from a denormalised copy; the decision is taken against the record in the same statement
legacy.id: KF-SAS-RQ-226

## REQ-227 · requirement — One gesture may dispatch many acts; at least one per item, never one covering several
statement: One gesture may dispatch many acts; at least one per item, never one covering several
legacy.id: KF-SAS-RQ-227

## REQ-228 · requirement — An unverified record is a record under Law 6, attributed from the first moment, exported marked unverified
statement: An unverified record is a record under Law 6, attributed from the first moment, exported marked unverified
legacy.id: KF-SAS-RQ-228

## REQ-229 · requirement — A projection labels an unverified member and never omits it silently
statement: A projection labels an unverified member and never omits it silently
legacy.id: KF-SAS-RQ-229

## REQ-230 · requirement — An unverified record is not citable as evidence
statement: An unverified record is not citable as evidence
legacy.id: KF-SAS-RQ-230

## REQ-231 · requirement — A promotion act records whether the item was reviewed individually or in bulk
statement: A promotion act records whether the item was reviewed individually or in bulk
legacy.id: KF-SAS-RQ-231

## REQ-232 · requirement — Verification is recorded independently of lifecycle state, never inferred from it
statement: Verification is recorded independently of lifecycle state, never inferred from it
legacy.id: KF-SAS-RQ-232

## REQ-233 · requirement — The transaction context is written only by the database's binding functions, sealed, and readable only as sealed
statement: The transaction context is written only by the database's binding functions, sealed, and readable only as sealed
legacy.id: KF-SAS-RQ-233

## REQ-234 · requirement — The application binds only a principal derived from a live assignment and recorded clearance, and may then only narrow
statement: The application binds only a principal derived from a live assignment and recorded clearance, and may then only narrow
legacy.id: KF-SAS-RQ-234

## REQ-235 · requirement — An application bind requires a current attestation from a separate process that verified the person's token
statement: An application bind requires a current attestation from a separate process that verified the person's token
legacy.id: KF-SAS-RQ-235

## REQ-236 · requirement — People, role assignments and identity links are created only through the owner credential; an identity link is revoke...
statement: People, role assignments and identity links are created only through the owner credential; an identity link is revoked only there, as a recorded act with its reason
legacy.id: KF-SAS-RQ-236

## REQ-237 · requirement — The database recomputes each audit event's digest and refuses a mismatch
statement: The database recomputes each audit event's digest and refuses a mismatch
legacy.id: KF-SAS-RQ-237

## REQ-238 · requirement — The database refuses a ledger row for an institutional act no live act grant covers, or by a service actor
statement: The database refuses a ledger row for an institutional act no live act grant covers, or by a service actor
legacy.id: KF-SAS-RQ-238

## REQ-239 · requirement — Every table that enables row-level security forces it, and a gate fails on one that does not
statement: Every table that enables row-level security forces it, and a gate fails on one that does not
legacy.id: KF-SAS-RQ-239

## REQ-240 · requirement — An unreachable attestor refuses a bearer request as unavailable, binds nobody, and has no in-process fallback outside...
statement: An unreachable attestor refuses a bearer request as unavailable, binds nobody, and has no in-process fallback outside development
legacy.id: KF-SAS-RQ-240

## REQ-241 · requirement — Commissioning refuses an access-token lifetime, realm-wide or per client, above the attestation replay bound
statement: Commissioning refuses an access-token lifetime, realm-wide or per client, above the attestation replay bound
legacy.id: KF-SAS-RQ-241

## REQ-242 · requirement — The database refuses an application or service write that belongs to no act recorded by the sealed actor; exemptions...
statement: The database refuses an application or service write that belongs to no act recorded by the sealed actor; exemptions are declared with reasons
legacy.id: KF-SAS-RQ-242

## REQ-243 · requirement — A closed record's identity-bearing fields are immutable for every session, the owner's included
statement: A closed record's identity-bearing fields are immutable for every session, the owner's included
legacy.id: KF-SAS-RQ-243

## REQ-244 · requirement — Every relation declares its endpoint types, and the database refuses an edge of an undeclared shape
statement: Every relation declares its endpoint types, and the database refuses an edge of an undeclared shape
legacy.id: KF-SAS-RQ-244

## REQ-245 · requirement — A backup is taken by a backup-only login, holds every row it claims, and its restore is proven from that login's backup
statement: A backup is taken by a backup-only login, holds every row it claims, and its restore is proven from that login's backup
legacy.id: KF-SAS-RQ-245

## REQ-246 · requirement — Delegation goes one level deep, and every new role assignment and project membership ends within 366 days
statement: Delegation goes one level deep, and every new role assignment and project membership ends within 366 days
legacy.id: KF-SAS-RQ-246

## REQ-247 · requirement — A recorded query is disclosed only to its asker; another person's replay returns only the aggregate
statement: A recorded query is disclosed only to its asker; another person's replay returns only the aggregate
legacy.id: KF-SAS-RQ-247

## REQ-248 · requirement — An export from an earlier exporter of the same format imports, converted as its migrations converted
statement: An export from an earlier exporter of the same format imports, converted as its migrations converted
legacy.id: KF-SAS-RQ-248

## REQ-249 · requirement — A process addresses a store only at its declared, bound address, which never changes and carries no credential
statement: A process addresses a store only at its declared, bound address, which never changes and carries no credential
legacy.id: KF-SAS-RQ-249

## REQ-250 · requirement — A context read is recorded as a disclosure bound to the corpus of the master record that included it at the revision...
statement: A context read is recorded as a disclosure bound to the corpus of the master record that included it at the revision served, or it is not made
legacy.id: KF-SAS-RQ-250

## REQ-251 · requirement — Every refusal of a context read is recorded, and one for a record the reader was never shown names no record
statement: Every refusal of a context read is recorded, and one for a record the reader was never shown names no record
legacy.id: KF-SAS-RQ-251

## REQ-252 · requirement — "No longer permitted" only for a record the reader's own master record included; every other refusal is one identical...
statement: "No longer permitted" only for a record the reader's own master record included; every other refusal is one identical not-found
legacy.id: KF-SAS-RQ-252

## REQ-253 · requirement — A context source re-checks current authority on every call, refuses a moved record, and serves only a direct loopback...
statement: A context source re-checks current authority on every call, refuses a moved record, and serves only a direct loopback caller
legacy.id: KF-SAS-RQ-253

## REQ-254 · requirement — One qualification protocol for every person; roles differ only in their pack, and nothing branches on a role or title
statement: One qualification protocol for every person; roles differ only in their pack, and nothing branches on a role or title
legacy.id: KF-SAS-RQ-254

## REQ-255 · requirement — A requirement states an outcome and the evidence that counts; opening a document establishes nothing unless acknowled...
statement: A requirement states an outcome and the evidence that counts; opening a document establishes nothing unless acknowledgement is the outcome
legacy.id: KF-SAS-RQ-255

## REQ-256 · requirement — Evidence is acknowledged, located or demonstrated, and a mode is never upgraded
statement: Evidence is acknowledged, located or demonstrated, and a mode is never upgraded
legacy.id: KF-SAS-RQ-256

## REQ-257 · requirement — The reviewer who accepts the work credits its evidence in the same act; no duplicate approval
statement: The reviewer who accepts the work credits its evidence in the same act; no duplicate approval
legacy.id: KF-SAS-RQ-257

## REQ-258 · requirement — Qualification grants nothing and a permission implies none; the database enforces one only where an action declares it
statement: Qualification grants nothing and a permission implies none; the database enforces one only where an action declares it
legacy.id: KF-SAS-RQ-258

## REQ-259 · requirement — Only a behavioural revision of a requirement creates a gap, and only for the scope it touches
statement: Only a behavioural revision of a requirement creates a gap, and only for the scope it touches
legacy.id: KF-SAS-RQ-259

## REQ-260 · requirement — A mandatory requirement names what becomes unsafe, unauthorized or unreliable without it
statement: A mandatory requirement names what becomes unsafe, unauthorized or unreliable without it
legacy.id: KF-SAS-RQ-260

## REQ-261 · requirement — An unavailable resource or reviewer is the organization's blocker, never the person's failure
statement: An unavailable resource or reviewer is the organization's blocker, never the person's failure
legacy.id: KF-SAS-RQ-261

## REQ-262 · requirement — One dashboard layout for everyone, each panel scoped by the viewer's grants; nothing branches on a role or title
statement: One dashboard layout for everyone, each panel scoped by the viewer's grants; nothing branches on a role or title
legacy.id: KF-SAS-RQ-262

## REQ-263 · requirement — A record written with an agent's participation is the person's act and is unverified until authority or a policy in f...
statement: A record written with an agent's participation is the person's act and is unverified until authority or a policy in force verifies it
legacy.id: KF-SAS-RQ-263

## REQ-264 · requirement — Verification policy is per organization, kind and agent, set by an attributed act, requires a person by default, and...
statement: Verification policy is per organization, kind and agent, set by an attributed act, requires a person by default, and is named on what it verifies
legacy.id: KF-SAS-RQ-264

## REQ-265 · requirement — An agent performs no institutional act without the authority holder's explicit confirmation, and no policy verifies one
statement: An agent performs no institutional act without the authority holder's explicit confirmation, and no policy verifies one
legacy.id: KF-SAS-RQ-265

## REQ-266 · requirement — An agent's draft shows the fields a person would fill and is written only by that person's gesture or setting, never...
statement: An agent's draft shows the fields a person would fill and is written only by that person's gesture or setting, never for an institutional act
legacy.id: KF-SAS-RQ-266

## REQ-267 · requirement — A master document is scope compiled; an overview or handbook reaches it only as an ordinary record through grants
statement: A master document is scope compiled; an overview or handbook reaches it only as an ordinary record through grants
legacy.id: KF-SAS-RQ-267

## REQ-268 · requirement — A generated overview links every statement to its source and is evaluated over its reader's corpus, withholding and c...
statement: A generated overview links every statement to its source and is evaluated over its reader's corpus, withholding and counting the rest
legacy.id: KF-SAS-RQ-268

## REQ-269 · requirement — A role is a preset of scope that may include roles, acyclic by the database, projected into the one effective grant view
statement: A role is a preset of scope that may include roles, acyclic by the database, projected into the one effective grant view
legacy.id: KF-SAS-RQ-269

## REQ-270 · requirement — An explanation of access names the role path by which a grant arrived
statement: An explanation of access names the role path by which a grant arrived
legacy.id: KF-SAS-RQ-270

## REQ-271 · requirement — Confidential and restricted content is never sent to a model off the host; with no on-host model the request is refused
statement: Confidential and restricted content is never sent to a model off the host; with no on-host model the request is refused
legacy.id: KF-SAS-RQ-271

## REQ-272 · requirement — Every agent answer names its backend, cites its records and counts what was withheld
statement: Every agent answer names its backend, cites its records and counts what was withheld
legacy.id: KF-SAS-RQ-272

## REQ-273 · requirement — Reading, verifying from Needs you and capturing work at phone width
statement: Reading, verifying from Needs you and capturing work at phone width
legacy.id: KF-SAS-RQ-273

## REQ-274 · requirement — Notifications are a digest plus an urgent-only push, carrying no content a provider model may not receive
statement: Notifications are a digest plus an urgent-only push, carrying no content a provider model may not receive
legacy.id: KF-SAS-RQ-274

## REQ-275 · requirement — An invited person reaches Start Here from their qualification record; joining needs nothing beyond grants and qualifi...
statement: An invited person reaches Start Here from their qualification record; joining needs nothing beyond grants and qualification
legacy.id: KF-SAS-RQ-275

## REQ-276 · requirement — Density changes presentation only, and every view is usable at its most compact
statement: Density changes presentation only, and every view is usable at its most compact
legacy.id: KF-SAS-RQ-276

## REQ-277 · requirement — A model on the reader's own computer is reached only by their browser at a loopback address, is given one turn's prom...
statement: A model on the reader's own computer is reached only by their browser at a loopback address, is given one turn's prompt from records the reader may read now, every read a disclosure naming it; it is not a model off the host under RQ-271

## REQ-278 · requirement — An answer from the reader's computer is accepted only with an unexpired, unused turn token signed for that reader, ci...
statement: An answer from the reader's computer is accepted only with an unexpired, unused turn token signed for that reader, citing only the token's sources, and is sealed at the reader's ceiling, not its sources' label

## REQ-279 · requirement — Where the reader's own model cannot answer, Ask answers through the organization's model or with the matching records...
statement: Where the reader's own model cannot answer, Ask answers through the organization's model or with the matching records, and says so

## REQ-280 · requirement — A person reads the note or file they add: its creating act grants them read at its classification when nothing else r...
statement: A person reads the note or file they add: its creating act grants them read at its classification when nothing else reaches it; a record above them is refused in words

## REQ-281 · requirement — The database refuses a grant recorded by any act but grant_access, except a creating act's grant to its actor on the ...
statement: The database refuses a grant recorded by any act but grant_access, except a creating act's grant to its actor on the record it created; who created a record never changes
