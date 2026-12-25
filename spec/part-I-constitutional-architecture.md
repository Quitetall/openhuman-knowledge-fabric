---
format: openwarrant/1.0
profile: spec
part_of: doc:SPEC.md
summary: Constitutional architecture, from docs/sas/KF_Software_Architecture_Specification.md.
---
# Constitutional architecture

## 1. Purpose

An organisation's records are usually spread across systems that each believe they are
authoritative. A project tracker, a document store, a finance ledger, a quality system and a
version control repository all hold a version of the same fact, and none of them can say which
version is the record. When somebody asks "what is the state of this work", the answer is
assembled by hand, from several screens, by a person who knows which system to disbelieve.

The Knowledge Fabric exists to make that question answerable from one place without collapsing
the authorities that produce the answer. It holds:

- one coherent, machine-readable view of products, projects, work packages, contractor work
  orders, work execution, artifacts, decisions, configuration changes, requirements, risks,
  tests, acceptance, invoices, payments, controlled documents, people and provenance;
- while keeping project management, engineering configuration, contractor authorization,
  quality management and finance as **separate authorities linked by typed identities**.

The second half is the hard half. A system that unifies records by absorbing them destroys the
authority that made them trustworthy. This one links them and records where each came from.

**KF-SAS-RQ-001.** The Fabric SHALL present one coherent typed graph over records whose
authorities remain distinct, and SHALL record for every record which authority owns it.

## 2. Scope

This specification governs the software: its architecture, invariants, capabilities,
boundaries, interfaces, requirements, non-goals and correctness conditions. It is the contract
for the Knowledge Fabric **program**, and every Warrant written against this program traces to
a requirement identifier in §106.

In scope:

- the authority model — identity, roles, clearance, grants, and the acts that change them;
- the write path — the typed action dispatcher and everything it enforces;
- the storage authority — PostgreSQL schemas, policies, triggers and constraints;
- content — artifacts, versions, documents, atoms, and where their bytes live;
- the corpus and its projections — what a person may see and how a reading is declared;
- institutional acts — identifier allocation, Warrant registration, publication;
- interfaces — HTTP, command line, the schema pack, the preservation export, OIDC;
- operations — the platform contract, host requirements, services, backup and commissioning;
- governance of this document.

Out of scope, and owned elsewhere:

- **the domain model** — which object types exist, what edges connect them, what lifecycle each
  follows. That is `OH-DOC-000002-1-R01`, the Organizational Graph and Work Control
  Specification. This document specifies the software that implements it (§9.1);
- **the identifier registry** — namespaces, grammars, check digits and allocation rules. That is
  `OH-DOC-000001-3-R01`. One transcription of it lives at `registries/openhuman/`, and it is
  one deployment's policy, not part of the product (§9.2);
- **the work primitive** — how a bounded intervention is authorized, executed and resolved.
  That is the OpenWarrant program (§104.1).

## 3. What this document is, and what governs it

This is a Software Architecture Specification in the sense the OpenWarrant WAR SAS §6.2 defines:
it states what the software is and shall become, with stable requirement identifiers so that
Warrants can reference them.

Under WAR SAS §6.10 a SAS and a Warrant are the same class of artifact at two levels of
importance. Each is a controlled contract with an intent, a basis, deliverables, acceptance
obligations, gates and immutable revisions. They differ in scope and in what traces to them,
not in kind. A program has exactly one SAS. This is the Knowledge Fabric's.

Consequences that bind this file:

- **Accepted revisions are immutable** (§94.2). A revision records SHA-256 over this document's
  exact bytes; changing a byte after acceptance produces drift that `war check` reports, not a
  quiet correction.
- **Requirement identifiers are append-only** (§97.2). A §106 row may be added and may be
  retitled. It may never be removed or renumbered, because a Warrant that implemented it would
  then reference nothing.
- **Requirement status is derived, never asserted here** (§97.3). This document does not tick
  completion boxes. What is satisfied is computed from the Warrants and evidence that trace to
  each requirement.
- **This file is excluded from the repository's formatter** (`.prettierignore`), because a tool
  that silently rewrites the bytes of a digest-pinned normative document would make the digest a
  statement about the formatter rather than about the document.

## 4. Definitions

The terms below are used with exactly these meanings throughout.

| Term | Meaning |
|---|---|
| **Object** | A row in `core.object`: an identity, a type, a lifecycle state, an organization, a classification and a row version. Every governed record is one. |
| **Act** / **action** | One recorded, attributed state change. A row in `core.action`, produced by the dispatcher, referenced by everything it changed. |
| **Actor** | The person or service on whose behalf an act is recorded. Always a row in `org.person`. |
| **Acting role** | The role assignment under which an actor performed an act. Authority is held by role, never by person alone. |
| **Classification** | One of exactly four values — `public`, `internal`, `confidential`, `restricted` — ordered, and compared as a rank. |
| **Ceiling** | The highest classification a reader may see in a given context. Resolved at point of use, never accepted from the caller. |
| **Grant** | A recorded, effective-dated permission for a principal over a scope, with its own classification ceiling. |
| **Corpus** | The exact set of objects a person is authorized to see in an organization at a moment. The master record's identity. |
| **Projection** | A declared, versioned reading over a corpus. Sections, object views and agent context are all projections. |
| **Artifact** | A logical piece of content. Its bytes live in one or more versions. |
| **Artifact version** | An immutable statement that a specific set of bytes existed and was used, addressed by SHA-256. |
| **Location** | Where one version's bytes are held in one store, with a role and its own verification state. |
| **Source Holder** | The system that owns a record's bytes and their history. KF may hold a copy without becoming the Source Holder. |
| **Institutional authority** | The system that allocates official identity and records the organizational fact. KF is this for the OpenHuman instance. |
| **Refusal** | A named, typed failure. Refusals are a feature; an unnamed error is a defect. |
| **Human-only act** | An act no automation performs, listed in §22. |
| **Gate** | A registered check with an argv, a fault model and declared blind spots. |

## 5. Architectural thesis

**The authority is in PostgreSQL's C core. It is not in TypeScript, and it is not in Rust.**

This is the single decision from which most of the rest follows. Stated precisely:

TypeScript opens one transaction and dispatches into it. Within that transaction, what a reader
may see, what a writer may change, what may reference what, and what may never change again are
decided by row-level security policies, triggers, check constraints and foreign keys. The
application does not implement those rules a second time. It cannot relax them, and a defect in
it cannot widen them.

The shape of that authority is measured from the migrations in `database/migrations/` and stated
in [`generated/measurements.md`](../../generated/measurements.md) rather than here (§103.3): the
schemas, tables, row-level security policies, triggers, `SECURITY DEFINER` declarations,
foreign-key references, check constraints, indexes, views — none materialized — and group roles,
every one `NOLOGIN`. The file is derived from the checkout and the build fails when it drifts.

Against that, the TypeScript's job is orchestration, action dispatch and HTTP. The ratio is the
thesis. **Performance work in this system is database work**, and §40
records what that cost when it was first measured.

Three corollaries that the rest of this document depends on:

1. **A read is authorized by the same predicate that authorizes a write.** There is no
   application-side filter that a second code path could forget.
2. **An unbound context sees nothing.** `core.current_classification_rank()` defaults to `-1`,
   below `public`, so a connection that has not bound an access context reads an empty database
   rather than an unfiltered one.
3. **The application is not a second way in.** The HTTP surface permits nothing the dispatcher
   refuses, and `tests/permissions/api-actions.test.ts` asserts that against a real database.
   Since 2026-09-23 the application is not trusted to say who is acting either: the database
   binds the principal (§17) and checks every authority row against it (ADR 0033).

**KF-SAS-RQ-002.** Visibility, immutability and referential integrity SHALL be enforced in the
database, and the application layer SHALL NOT be the sole enforcement point for any of them.

**KF-SAS-RQ-003.** An access context that has not been bound SHALL read nothing, and the default
classification rank SHALL be below the lowest classification.

## 6. System hierarchy

The levels below are named kinds of object. Each is defined here so no reader has to infer one
from a diagram.

| Level | Object | What it is | Written by | Read by |
|---|---|---|---|---|
| **Program** | this SAS, at an accepted revision | the contract for the whole Knowledge Fabric: what it is and shall become, with stable requirement ids (§106) and phased objectives (§98) | a person or agent proposes; a human accepts (§94.2) | `war sas`, this document's readers |
| **Objective** | a §98 phase, `roadmap://KF-PHASE-<N>` | a stage with an Exit sentence, achieved when its exit condition is evidenced | this SAS | §98 |
| **Requirement** | a §106 row, `sas://KF-SAS-RQ-<NNN>` | one stable, append-only architectural requirement | this SAS | §97, §106 |
| **Decision** | an ADR in `docs/decisions/` | one recorded architectural decision, its measurement, its options and what it forecloses | a person or agent drafts; a human accepts | §96 |
| **Organization** | `org.organization` | the authority boundary every object belongs to | bootstrap and typed acts | Part II |
| **Object** | `core.object` | one governed record with identity, type, state, organization, classification and version | a materializer, inside an act | Parts II–VII |
| **Act** | `core.action` | one attributed state change over a set of targets | the dispatcher, and nothing else | Part III |
| **Audit event** | `core.audit_event` | one link in an append-only hash chain over acts | `appendAuditEvent`, once per act | §30 |
| **Artifact version** | `content.artifact_version` | immutable bytes with a digest | `attach_evidence` and its siblings | Part V |
| **Location** | `content.artifact_location` | where one version's bytes are, in one store, with a role | storage acts | §50 |
| **Master record** | `content.master_record` | one person's authorized corpus in one organization, compiled and sealed | `compile_master_record` | Part VI |
| **Projection result** | computed, not stored | one declared reading of a corpus | `@kf/projections` | §59 |

## 7. Design laws

These are the rules the system is built to, stated so that a change that breaks one is visible
as a change to the architecture rather than as a refactor.

### Law 1 — One canonical authority per fact

Every fact has exactly one owner. Where a fact originates elsewhere, KF holds governed metadata,
an immutable digest and a versioned locator, and records the external system as the authority.
A mirror is never presentable as the authoritative copy. `tests/integration/federation.test.ts`
asserts that KF cannot become a second authority for a federated record.

**KF-SAS-RQ-010.** Every record SHALL name its authority, and a mirrored record SHALL be
distinguishable from an authoritative one by a recorded field, not by convention.

### Law 2 — Every controlled write is an attributed act

There is no anonymous mutation. A commit cannot contain a controlled change without a matching
action row and audit event. The dispatcher is the only seam, and §25 states what that means
precisely.

**KF-SAS-RQ-011.** A controlled state change SHALL be recorded as an act naming its actor,
acting role and targets, in the same transaction that applies it.

### Law 3 — A refusal is a feature

Every refusal has a name. The dispatcher's refusal codes are a closed set (§28), each distinct so
that a caller can respond rather than only log. A system that fails with a generic error teaches its operators
to ignore failures.

**KF-SAS-RQ-012.** Every refusal the dispatcher makes SHALL carry one of the named failure codes
and a detail object, and SHALL NOT surface as an untyped error.

### Law 4 — Fail closed

A missing measurement is a failure, not a pass. An unbound context reads nothing. An unknown
action type is refused. An unclassified table fails the boundary check before compilation. A
gate with nothing to compare fails rather than reporting success.

**KF-SAS-RQ-013.** Where a check cannot be performed, the system SHALL refuse rather than
proceed, and a gate that compared nothing SHALL NOT report success.

### Law 5 — Identity never changes meaning

An enterprise identifier is opaque, carries a check digit, and is allocated exactly once. A
retired namespace stays permanently resolvable. An identifier is never reissued, and a
number skipped because it was already occupied stays skipped.

**KF-SAS-RQ-014.** An allocated identifier SHALL never be reissued or re-meant, and a retired
namespace SHALL remain resolvable.

### Law 6 — Retire by sequester, never delete

A superseded record stays as honest history. Unpublishing is a recorded verification failure,
not a delete. A revocation is an update naming the act that revoked, never a row removal. A
corrected record keeps the original and the correction.

**KF-SAS-RQ-015.** Withdrawal, supersession, revocation and unpublication SHALL be recorded
state changes, and SHALL NOT be implemented as deletion.

### Law 7 — Canonical before hashed

Everything digested is canonicalized first, by RFC 8785, and every digest is domain-separated by
a format tag. Two structures that mean the same thing hash the same; two that mean different
things cannot collide across domains.

**KF-SAS-RQ-016.** Every digest SHALL be computed over an RFC 8785 canonical form under a named
format tag, and the tag SHALL be part of the preimage.

### Law 8 — Generated artifacts are never hand-edited

the YAML sources under `ontology/` are canonical. Everything under `generated/` is compiled from it, and CI
regenerates and fails on any difference, because a hand-edited generated file is an ontology
change nobody reviewed. The same rule governs composed documents and the pack.

**KF-SAS-RQ-017.** A generated artifact SHALL be reproducible from its source, and a difference
between the committed artifact and a fresh build SHALL fail the build.

### Law 9 — Gaps are recorded, never marked

There is not one `TODO`, `FIXME`, `XXX` or `HACK` in this repository. A gap is recorded as an
ADR, as a pack `known_gaps` entry, as a checker warning with an identifier, or as a
`KNOWN_DRIFT` admission with a reason — somewhere a reader will find it and a gate can count it.
An inline marker is invisible to everything except the person already reading that line.

Held, not only observed: ESLint's `no-warning-comments` refuses the markers in code at error, and
`tests/conformance/no-inline-markers.test.ts` scans every file ESLint does not read — SQL, shell,
units, configuration, YAML — with a planted self-test. Markdown is exempt because it must be able
to name the markers to state this rule.

**KF-SAS-RQ-018.** A known gap SHALL be recorded in an enumerable place, and SHALL NOT be
recorded only as an inline source comment.

### Law 10 — Some acts are not the software's to perform

Approving a schema pack, allocating an identifier, accepting a document, transferring a Source
Holder, releasing a regulated model, accepting cutover: these are human acts. A change that
makes one of them automatic is a change to the authority model, not a convenience. §22 is the
full list and §21 is the mechanism that enforces part of it.

**KF-SAS-RQ-019.** The acts listed in §22 SHALL be performable only by a human actor, and the
system SHALL refuse them to a service actor by name.

## 8. Non-goals

Stated so that a reader does not have to infer them from silence, and so that a future proposal
to add one is recognisable as an architectural change.

**8.1 It is not a wiki.** There is no free-form page that anybody may edit. Content enters as an
artifact with a digest, is parsed into addressable atoms, and changes only through acts.

**8.2 It is not a document store.** Holding bytes is a means. The record is the typed object and
its provenance; the bytes are one attachment to it.

**8.3 It is not a replacement for the systems it links.** Not for a PLM, a QMS, a finance ledger
or version control. Law 1 forbids it becoming a second authority for a fact another system owns.

**8.4 It is not a replacement for OpenWarrant, Liminal, Katana or BLUT.** §104 states what each
of those owns and what KF does for it.

**8.5 It does not accept protected health information.** No PHI enters the Fabric in any form.
This is not a configuration setting; it is a boundary condition on what may be ingested.

**8.6 It does not store bank details, tax identifiers or payroll secrets.**

**8.7 It is not a general-purpose write API.** There is no `act()` tool, no generic write
endpoint, and no path that constructs an action type at runtime from caller input. Agents get
eight read tools and one rehearsal that runs inside a rollback-only transaction.

**8.8 It does not synchronise folders.** External sources are admitted one file at a time, as
decisions. A recursive sync would make the boundary depend on what somebody dropped in a folder,
which is not a control. A folder import is not a sync: a person chooses the folder, in that run
(`/add`'s "Choose a folder", `kf ingest <folder>`), and it is admitted as §48A allows — one act per
file, each accepted or refused on its own, under the limits §48 states. Nothing watches the folder
afterwards, nothing is removed when a file leaves it, and no act admits "the folder".

**8.9 It is not portable to arbitrary platforms.** §84 states the single platform contract.
Portability was traded for the ability to say precisely what a host must provide.

**8.10 Business logic is an application above the Fabric, not a part of it.** Decided 2026-09-04.
Invoicing arithmetic, stock movement, scheduling, order-to-cash, payroll: these are computed by
callers, and they reach the Fabric the same way every other writer does, through the dispatcher,
as attributed acts. The Fabric holds what happened and who authorised it. It does not decide
what a total should be.

This is stated positively rather than only as a non-goal because the negative form invites the
reading that such a capability is merely absent and could be added by anyone in a hurry. It is
absent by decision: an accounting engine inside the authority boundary would make the boundary
answerable for arithmetic, and the first defect in that arithmetic would be a defect in the
record rather than in an application over it.

**8.11 Datasets, transforms and lineage are NOT an application, and are not built.** Also decided
2026-09-04, and it points the other way from §8.10, which is why both are recorded together.

If the Fabric ever gains the ability to hold a dataset, derive another from it, and answer what
produced what, that capability belongs in the **core**, under the same act, audit, access and
provenance model as every other record — not in an application above it, and not on a side path
that reaches storage directly. The reason is Law 1: a derivation is a fact with an authority, and
a derived dataset whose provenance lives outside the act model would be a second authority for
its own history.

None of it is built today. `ml.run_lineage`, with its input, output and parent-model tables, is
the closest thing that exists and is the natural seed. This section exists so that a reader of
§8's non-goals does not conclude the direction is foreclosed, and so that a near-term choice does
not foreclose it by accident.

**KF-SAS-RQ-190.** Business logic SHALL be computed by callers and SHALL reach the Fabric only as
attributed acts through the dispatcher.

**KF-SAS-RQ-191.** If dataset, transform or lineage capability is built, it SHALL be a core
primitive governed by the same act, audit, access and provenance model as every other record, and
SHALL NOT reach storage outside that model.

### 8A. Friction, and why it is in this part of the document

§8 lists what the Fabric is not. This section says what it must not become, which is a system
people work around.

Every write here is an attributed act, and that is friction by design. Given only a web form, a
system built this way loses to a chat window every time, and then holds a well-governed record of
the small fraction of work somebody had the patience to enter. **A record that is expensive to
write is a record that is not written, and an authority nobody writes to is not an authority.**

So speed of capture and speed of retrieval are architectural requirements here, ranking with
correctness rather than sitting below it as product polish (ADR 0024). Three consequences follow.

**The friction is in the API contract, not in the experience.** Nothing in the act model requires
a person to see an idempotency key. One gesture may dispatch a fully formed act.

**Capture is cheap; governance is on promotion.** Recording that something happened is not an
institutional act and must not cost like one. An observation enters as an ordinary object in a
draft lifecycle state, attributed and audited from the first moment, and becomes a controlled
record only when somebody makes it so. Approval, effective state, identifiers and act grants
apply at promotion, which is rare — not at capture, which is constant. A draft is early, not
second class: same row-level security, same corpus membership, same audit.

**Several capture surfaces, one act model behind all of them.** An agent in natural language and
a chat integration are first class; a command line and a web form are conventionally useful and
included. Every one dispatches the same typed acts through the same seam. None gets a private
path to storage and none gets its own record shape, because a corpus with four shapes for one
kind of fact is the drift this system exists to prevent. §8.7's refusal of a general-purpose
write path is unaffected.

Retrieval carries equal weight. A record nobody reads back does not repay the cost of writing it.

The bars are stated in ADR 0024 as numbers, because "fast" cannot fail and therefore is not a
requirement. Three of the five — the act itself, finding prior work by text, and reading an object
view — are measured against a running stack by `scripts/latency-bars.mjs`, which writes dated
runs to [`generated/latency-bars.md`](../../generated/latency-bars.md) and judges each on its p95.
Recording an observation from intent to durable, which includes a person, and attaching evidence
are not measured, and every recorded run is a workstation run rather than a commissioned host's;
§100.18 records both.

The capture path exists (ADR 0034, accepted 2026-09-24). An `observation` is captured by
`record_observation` — any live assignment in the organization, no act grant — and the server
forms what KF-SAS-RQ-200 says the actor never supplies: the acting assignment (the person's only
live one, or a refusal listing them; `20260925090000`), the idempotency key (gesture id and body
digest), the target. `POST /capture/observation`, `kf note` and the web capture form all dispatch
that one act, and `promote_observation`, which requires `act`, is the separate act RQ-202 asks for.
An observation naming a record the actor cannot see — another organization's, or one that exists
nowhere — is refused `object_not_visible`, HTTP 404, the same answer for both. Until
`0.1.0-draft.9` it answered 500: the act drew its `concerns` edge straight into `core.relation`,
whose policy refused it as an unhandled violation. Nothing was written either way, but the answer
was wrong, and the multi-organization fixture (§93A) found it
(`tests/permissions/capture-observation.test.ts`).

**KF-SAS-RQ-200.** Recording an observation SHALL be achievable without the actor supplying
authority, concurrency or idempotency detail, and the system SHALL form those on their behalf.

**KF-SAS-RQ-201.** Capture and retrieval latency SHALL be stated as measurable bars, measured,
and treated as architectural requirements rather than product quality.

**KF-SAS-RQ-202.** An observation SHALL be recordable as a draft object, attributed and audited
from the moment it is written, and promotion to a controlled record SHALL be a separate act.

**KF-SAS-RQ-203.** Every capture surface SHALL dispatch the same typed acts through the same
seam, and SHALL NOT define its own record shape or reach storage directly.

**KF-SAS-RQ-204.** An agent SHALL be able to form and dispatch an act on behalf of a named human,
with the act attributed to that human and the agent's participation recorded.

**KF-SAS-RQ-020.** The system SHALL NOT provide a generic authenticated write path that accepts
a caller-supplied action type outside the declared set.

**KF-SAS-RQ-021.** Ingestion SHALL admit external content one named item at a time, and SHALL
NOT provide recursive synchronisation of an external container.

### 8B. The three layers

Recorded here because a reader had to assemble this from ADRs 0002, 0010 and 0013 for the
compiler, §8.10 and KF-SAS-RQ-190 for business logic, ADR 0023 for the scope boundary, and a
README for the shape holding them together. Every piece was written down; the structure they form
was not, anywhere, with an identifier. That is the failure a specification exists to prevent, and
the predictable consequence arrived: the README's account outran this document on a structural
claim, because an unstated architecture leaves the informal description as the only description
and nothing gates it. [ADR 0030](../decisions/0030-three-layers.md).

**Layer 1 — the kernel.** PostgreSQL holds the rules. Row-level security, triggers, check
constraints and foreign keys decide what a caller may see and change; one dispatcher is the only
way to write. A defect anywhere above cannot widen what a reader sees, which is KF-SAS-RQ-002
stated as a property of the structure rather than of one mechanism.

**Layer 2 — the compiler.** Reads the kernel and writes nothing to it. Produces the master
record — exactly the set of records one person may see at one moment — and projections over it: a
page for a person, a context bundle for an agent, a view of one object and its neighbours. The
retrieval index sits inside this boundary (§64A), derived and never authoritative.

**Layer 3 — workflows.** Business rules, integrations, and every surface through which a person
or an agent reaches the Fabric: invoicing arithmetic, scheduling, CRM, the web application, the
command line, chat, agents. All dispatch the same acts through the same seam and none touches
storage directly. This is §8.10 stated positively rather than only as a non-goal.

**The vocabulary above is explanatory; the requirements below are not.** A later revision may
rewrite how these layers are described — the framing has already been refined more than once, and
will be again. The invariants have not moved, and §97.2 makes an appended identifier permanent, so
what is pinned is the part that should not move.

**KF-SAS-RQ-210.** The system SHALL be organised as a kernel that holds the rules, consumers that
read and project, and callers that reach records only through acts; and no layer above the kernel
SHALL be able to widen what a reader may see.

**KF-SAS-RQ-211.** A layer above the kernel SHALL write only as an attributed act through the
dispatcher, and SHALL NOT reach storage directly.

**KF-SAS-RQ-212.** Each layer SHALL read only what the layer below it authorised, and SHALL be
replaceable without change to the layers below it.

## 9. Relationship to the specifications this implements

### 9.1 `OH-DOC-000002-1-R01` — the domain specification

The Organizational Graph and Work Control Specification defines the domain: which object types
exist, which typed relations connect them, which lifecycles they follow, and which invariants
must hold. This software implements it. The specification document itself is not in this
repository; what is here is its machine-readable expression in `ontology/` and the compiled
schema pack built from it.

The relationship is versioned and gated, not informal. §78 states the preservation rule: every
type, edge, action and definition that R01 approved still exists, byte-identical, and every
addition beyond R01 is declared by name. An approved semantic cannot be redefined by an
extension, ever.

**KF-SAS-RQ-022.** The ontology SHALL preserve every approved R01 definition byte-identically,
and SHALL declare every addition beyond R01 by name.

### 9.2 `OH-DOC-000001-3-R01` — the identifier registry

The registry defines namespaces, grammars, check digits, lifecycle rules and allocation
procedure for enterprise identifiers. It is **one deployment's policy, not part of the
product**. `registries/openhuman/` is a transcription of the OpenHuman instance's registry, and
`KF_REGISTRY_DIR` selects a different one.

That boundary is **partly enforced and partly aspirational**, and §70.2 states exactly where it
holds and where it leaks rather than claiming a separation that has never been exercised.

### 9.3 The precedence order

Where this document and a specification it implements appear to disagree, the domain
specification governs the domain and this document governs the software. Where this document
describes behaviour the code does not have, the code is right and this document has drifted;
§94.6 says what to do about that.

## 10. Implementation basis

The choices below are architectural, in the sense that changing one is a change to this
specification rather than a change of dependency.

**10.1 PostgreSQL 18 is the authority.** Not a datastore behind an ORM. §5 states why. The
version is exact: the client tooling refuses a directory whose `psql`, `pg_dump`, `pg_dumpall`
and `pg_restore` do not all report PostgreSQL 18.

**10.2 TypeScript, strict, on Node.js.** One language for orchestration, one runtime, no
polyglot service mesh. Node `>=24.18.1 <25` as the real executable at `/usr/bin/node`.

**10.3 A pnpm workspace, built as a composed monolith.** Libraries under `packages/` and
executables under `apps/`, counted in [`generated/measurements.md`](../../generated/measurements.md).
The composition root is `@kf/orchestrator`. The
packages are authority boundaries in the same sense the schemas are: `@kf/database` is the only
package permitted to open a connection, `@kf/actions` is the only path for controlled writes,
`@kf/ui` holds no business rules.

**10.4 Workspace dependencies are copied, not symlinked.** `injectWorkspacePackages` is on, so a
package sees exactly what it declares.

**10.5 Testcontainers against a real PostgreSQL.** The database tests run against the real
engine, not a mock and not an in-memory substitute, because every rule this system relies on is
one the real engine enforces and a substitute would not.

**10.6 RFC 8785 canonical JSON for every digest and export.**

**10.7 Ed25519 for checkpoint signatures and pack approvals**, with the signing key held by a
separate process precisely so it is not reachable from the API.

**10.8 pandoc for document parsing, deliberately unpinned.** §52.3 records the measurement that
justifies not pinning it, and the trap that measurement exposed.

**KF-SAS-RQ-023.** Exactly one package SHALL be permitted to open a database connection, and
exactly one package SHALL provide the controlled write path.

## 11. Conformance language

**SHALL** states a requirement. **SHALL NOT** states a prohibition. **SHOULD** states a strong
recommendation whose exceptions must be recorded. **MAY** states an option.

A statement in the present indicative — "the dispatcher refuses an unknown action type" — is a
statement about the software as it stands at this revision, and is verifiable by reading the
cited code. Where the software does not yet do what a requirement states, the requirement stands
and §100 records the gap. The two are deliberately different registers, and §12 says how to tell
them apart.

## 12. How to read the state claims in this document

Every claim here is one of three kinds, and each is written so the kind is unambiguous:

1. **Present indicative with a citation** — this is true now, and the cited file makes it true.
   `packages/actions/src/internal/dispatcher.ts` is a claim you can check.
2. **SHALL** — this is a requirement of the architecture. It may or may not be met today. What
   is met is derived from the Warrants that trace to it (§97), never asserted here.
3. **An explicit statement of absence** — "no host has been commissioned", "cross-repository SAS
   resolution does not exist". These are claims too, and they are as load-bearing as the others.

A count is the most perishable kind of claim. This document states no source count and cites
[`generated/measurements.md`](../../generated/measurements.md), which is gated on drift; a runtime
count appears only where the runtime is the subject, with its date and host (§103.3).

---
