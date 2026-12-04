---
format: openwarrant/1.0
profile: spec
part_of: doc:SPEC.md
summary: Institutional acts and federation, from docs/sas/KF_Software_Architecture_Specification.md.
---
# Institutional acts and federation

## 65. Identifier allocation

ADR 0018. **An enterprise identifier is allocated by the registry, in the act that asks, and
never proposed.**

`core.allocate_enterprise_id` takes a row lock on `registry.identifier_sequence`, skips numbers
already occupied by seeded identifiers, allocates the next, computes the Damm digit, and writes
a ledger row in `registry.identifier_allocation`. The allocation and the act that caused it are
the same transaction.

Three properties, each deliberate:

- **There is no field to put a suggestion in.** A caller cannot choose, suggest or fabricate an
  identifier, because the request type has nowhere to say one. This is the refusal by
  construction that the OpenWarrant SAS §12.4 requires, and validation would have been the
  weaker answer.
- **Numbers already occupied are skipped, never reissued.** 68 identifiers were seeded into the
  quality registry before the allocator existed. They keep their numbers by being skipped.
- **The result comes back on a receipt.** Allocation needed a channel for an act to return
  something the caller did not supply, so the dispatcher grew a receipt reader that reads from
  what the act durably wrote, and is re-read on replay.

An undeclared namespace is refused by name rather than allocated speculatively.

**KF-SAS-RQ-130.** Identifier allocation SHALL be atomic with the act that requests it, SHALL
skip occupied numbers rather than reissue them, and SHALL be refused for an undeclared
namespace.

**KF-SAS-RQ-131.** An act SHALL be able to return a value it computed, read back from durable
state, and a replay SHALL return the same value.

## 66. Warrants

ADR 0019. **A Warrant is an institutional record here and a source record in Git.**

This is the federation case that matters most, because it is the one where two systems both have
a legitimate claim. OpenWarrant's Git repository is the Source Holder: it owns the atoms, the
contract revisions, the digests and their history. KF is the institutional authority: it
allocates official identity, and it records the organizational fact that a Warrant exists, is
authorized, and reached a conclusion.

`work.warrant` uses the OpenWarrant UUIDv7 **as** the object id, so the two systems name the
same thing. The §24 state dimensions map on: phase to lifecycle state; condition, outcome,
currency and standing as columns, because they are orthogonal and collapsing them into one enum
would lose the orthogonality that made them worth separating.

`work.warrant_contract_revision` is append-only and records the digest, basis and canonical
intermediate representation **as OpenWarrant computed them**. KF does not recompute a digest and
assert its own answer; that would be becoming a second authority for a fact Git owns.

`@kf/warrants` owns every §67 action name, in four groups: contract, execution, evidence and
terminal acts. Every one of them now performs a typed
write; the list of names accepted and audited without one is empty, and it is kept as an empty
exported constant rather than deleted, so that adding a name without a typed effect is a visible
change rather than an absence. Authorization requires a contract digest. Blocking and pausing
are permitted only in the phases where they mean something.

**KF-SAS-RQ-132.** KF SHALL be the institutional authority for a federated record without
becoming its Source Holder, and SHALL record the source system's computed digests rather than
substituting its own.

**KF-SAS-RQ-133.** A federated record's identity in KF SHALL be the identity the Source Holder
uses.

## 67. Publication

ADR 0021. A publication crosses the institutional boundary, so both halves are strict.

The institutional half already existed: `publish_document_view` requires an accepted, qualified
compilation run, an effective controlled document at or above the view's classification, and a
registered publication target. The public route serves only an Ed25519-signed manifest.

The storage half is the addition. A store may be declared **public** — meaning bytes written
there are outside the product-instance boundary. A publication target may name one, and a
trigger refuses a target naming a store that is not public. The act then writes exactly one
`public_copy` and verifies what landed; a copy that does not verify refuses the publication.

The database enforces the "exactly one" in two directions: a `public_copy` recorded by any act
other than `publish_document_view`, or into any store not declared public, is refused. A target
naming a store this instance cannot reach refuses the publication by name rather than publishing
a manifest without the bytes.

**Unpublishing is not a delete.** When the controlled document leaves `effective` — withdrawn or
superseded, both institutional acts — a trigger marks every public copy with a recorded
verification failure saying so. The public route already refuses. The bytes stay as evidence of
what was public, and until when.

**KF-SAS-RQ-134.** Publication SHALL write exactly one public copy, verified, and the database
SHALL refuse a public copy written by any other act or into any non-public store.

**KF-SAS-RQ-135.** Unpublication SHALL be a recorded state change over the published copy, and
SHALL NOT delete it.

## 68. External source holders

ADR 0022, deciding ADR 0009's deferred design in its narrowest form.

A Google Drive file enters by the **same path a local file does** — fetched, hashed, stored,
attached by `attach_evidence` — so nothing downstream learns that Drive exists. What is recorded
in addition is exactly what a local file cannot have:

- the file id and the **exact revision the bytes were read at**, as an external locator with
  authority `authoritative`: Drive holds the source, KF holds a copy;
- the **exporter identity**, because a Google-native document has no bytes of its own and
  `files.export` is a converter. Two exporters can differ the way two pandocs do, so the
  exporter is part of the record and not a default;
- the source's own media type and modification time.

A native document is exported at its head revision only, and a request for an older revision is
refused rather than exporting the head under an older label. The adapter is read-only by
scope and the test asserts that the only non-GET request it makes is the token exchange.

What was deliberately **not** built is as important. No federated source row, no `SourceReader`,
no drift-checking seam — because a Drive file is admitted once, as a copy, and if it changes
somebody ingests it again. The question ADR 0009 could not settle, what replaces a commit SHA
for a non-Git source, is therefore not answered because it is no longer asked.

**KF-SAS-RQ-136.** External content admitted as a copy SHALL record the source system, the exact
revision read, and the identity of any converter that produced the bytes held.

**KF-SAS-RQ-137.** A conversion that cannot be performed at the cited revision SHALL be refused
rather than performed at a different one under the cited label.

## 69. Federation adapters

`@kf/integration` holds federation adapters and dispatcher-governed integration effects. The
rule they implement is Law 1: an adapter brings governed metadata, a digest and a versioned
locator into KF, and the external system stays canonical.

`tests/integration/federation.test.ts` asserts the negative directly: the QMS stays canonical,
and this system cannot become a second authority.

**KF-SAS-RQ-138.** A federation adapter SHALL import governed metadata and a digest, and SHALL
NOT create a writable local copy that could diverge from its authority.

## 70. What KF refuses to be a second authority for

**70.1 Source Holders.** Git for Warrants and code; the QMS for quality records; the finance
system for its ledger. KF records that they exist and what their digests were.

**70.2 The identifier registry — with a stated leak.** ADR 0006 draws the boundary: the
Knowledge Fabric is the product, an identifier registry is one deployment's policy, and the
registry directory is the seam. `KF_REGISTRY_DIR` selects it, and it defaults to
`registries/openhuman` because that is the only instance that exists, not because it is
privileged.

The leak is stated rather than glossed, and it has moved since it was first written. Earlier
revisions said a different registry compiles and is then rejected by the database. Measured, it is
the other way round: `tests/ontology/registry-separability.test.ts` loads and packs a genuinely
different registry (`AC-` prefix, a different namespace set) through the same compiler, and the
database accepts its identifiers once its namespaces are seeded
(`tests/database/instance-identifier-namespace.test.ts`). What refuses it is `registry-check`, for exactly one
reason: `ontology/meta.yaml` still pins an `OH-` enterprise identifier pattern. The test lists every
file that still pins `OH-` in something executable, exhaustively both ways — `meta.yaml`, the two
generated artifacts compiled from it, and `packages/ontology-compiler/src/damm.ts`, which is a code
coupling rather than a governance one and also makes `registry-check`'s reject-vector gate vacuous
for any second registry.

Attempting to un-pin it produced the most instructive refusal in this repository. The `OH-`
prefix is part of an approved, signed R01 pack, and the conformance suite's preservation rule is
that an approved semantic cannot be redefined by an extension, ever. So un-pinning it is a
specification amendment requiring the pack owner — a governance act, not a refactor. **The
system refusing a developer the ability to do it quietly is the control working, not a defect.**
The change was reverted.

**70.3 The domain specification.** `OH-DOC-000002-1` defines the graph. This software implements
it and does not redefine it.

**KF-SAS-RQ-139.** The product SHALL be separable from any one deployment's identifier registry,
and where that separation does not yet hold, the specific coupling SHALL be recorded.

**KF-SAS-RQ-192.** The deploying organization's identity SHALL be configuration, and SHALL NOT be
compiled into the product's source.

## 71. The ML registry

`ml` holds append-only, privacy-minimal lineage: runs, typed metrics, run seals and signed
promotions. It is privacy-minimal by construction — it records what a model run was and what it
measured, not the data it saw.

Promotion of a regulated model is a human-only act (§22).

**KF-SAS-RQ-140.** Model lineage SHALL be append-only and SHALL record measurements and
provenance without the underlying data.

## 72. Secure objects

`secure_object` holds capabilities, authority keys, safe purposes and erasure records for
content that needs a stricter regime than classification alone provides. Capability issue is one
of the three mechanisms ADR 0016 folded into the access-grant view.

**KF-SAS-RQ-141.** Access to a secure object SHALL be by an issued, recorded capability with a
declared purpose.

## 73. Work control

`work` holds the path from a captured initiative to a closed project: initiatives, projects,
work packages, contractor work orders, execution, acceptance — and, since ADR 0019, warrants.

`tests/end-to-end/reference-scenario.test.ts` walks that whole path **through public actions
only**. There is not one fixture insert into a work or finance table in that file, and the
restriction is the test: a scenario that seeds its own state proves the reader works, not that
the writer does.

Until `0.1.0-draft.8` three work-control types had typed tables and no act to create them, so the
scenario seeded its engagement with an owner insert. An engagement is now recorded by
`record_engagement`, a milestone planned by `plan_milestone` and a deliverable defined by
`define_deliverable`, and `tests/conformance/create-act-coverage.test.ts` maps every type to its
create act; only the counterparty organization is still a bootstrap insert. An engagement also has
the lifecycle R01 declared states for and no transitions — activate, suspend, resume, close,
terminate, through dispatched acts (`tests/database/engagement-lifecycle.test.ts`) — and
`work.deliverable` holds the fields the ontology declares for a deliverable rather than the older
columns it predated them with, which are kept per row in `work.deliverable_retired_attribute`
(`20260925130100`). An engagement cannot be closed or terminated while a work order that is not
terminal references it, and no work order can be issued under an ended engagement — rule
KF-ENG-001, checked as the transition's precondition and again by the database
(`20260925142100`, `tests/database/engagement-lifecycle.test.ts`).

**KF-SAS-RQ-142.** The full work-control path SHALL be reachable through declared actions alone,
and an end-to-end test SHALL exercise it without direct table writes.

## 74. Product configuration and quality

`product` holds products, configuration items and baselines. `quality` holds controlled
documents, corrective actions, suppliers and training records. `engineering` holds decisions,
changes, requirements, risks and tests.

The same restriction as §73 applies to their end-to-end test, for the same reason. Until
`0.1.0-draft.8` it had an exception it did not state: the R01 product and quality records —
product systems, requirements, risks, tests, baselines, releases — had declared, required fields
and no table or act, so the only way one came to exist was an owner-credential insert of a title
into `core.object`, which is the privileged path KF-SAS-RQ-143 forbids. Each now has a typed row
(`20260925030100`) and a create act that writes it.

**KF-SAS-RQ-143.** Product configuration, quality and engineering records SHALL be governed by
the same object, act and audit model as every other record, with no privileged path.

---
