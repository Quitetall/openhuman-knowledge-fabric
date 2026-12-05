---
format: openwarrant/1.0
profile: spec
part_of: doc:SPEC.md
summary: The database as the authority, from docs/sas/KF_Software_Architecture_Specification.md.
---
# The database as the authority

## 35. The authority thesis, in SQL

§5 states the thesis. This part states what it means concretely, because "the database is the
authority" is a slogan until somebody says which construct enforces which rule.

| Rule | Enforced by |
|---|---|
| what a reader may see | row-level security policies on `core.object`, over a bound context |
| what may reference what | foreign keys |
| what values are legal | check constraints |
| who is acting, where, at what ceiling | a sealed context bound by `core.bind_principal` (§17) |
| what may never change again | triggers that refuse `update` and `delete` on immutable rows |
| what may not overlap | exclusion constraints over validity intervals |
| that an unknown token is unknown | foreign keys into `registry.*`, so an unknown state or action fails a key rather than an application check |

That last row is the pattern worth naming. The ontology is **mirrored into the database**, so a
typed row referencing a lifecycle state or an action type references a registry row. An
application that invents a state token gets a foreign key violation, not a silently accepted
value that fails somewhere else later.

The same holds for the shape of an edge (`20260925030300`). R01 declared no source or target types
for its relations, so `settles` from a risk to a supplier was as storable as `settles` from a
payment to an invoice. The ontology now declares both ends of every relation, the compiler refuses
a relation that omits either (ONT-012, an error from `0.1.0-draft.8`), the seed mirrors them into
`registry.relation_type_endpoint`, and a trigger refuses an edge whose source or target type is not
declared for its end — for administrator sessions too, because a restore that writes an edge of
the wrong shape is writing a corrupt graph. The trigger is `SECURITY DEFINER` so a writer who
cannot see the target is still refused a wrongly shaped edge rather than let through by row
security hiding its type. `tests/database/relation-endpoints.test.ts` plants both ends.

**KF-SAS-RQ-070.** The declared ontology SHALL be mirrored into the database such that an
undeclared type, state or action token fails a referential constraint.

**KF-SAS-RQ-244.** Every relation type SHALL declare the object types each of its ends may
connect, and the database SHALL refuse an edge whose source or target type its relation does not
declare, whoever writes it.

## 36. Schemas as authority boundaries

The schemas are authority boundaries, not folders: each names the domain that owns the facts
inside it, so "which system may write this" is answerable from the table name. How many there are
is in [`generated/measurements.md`](../../generated/measurements.md); what each owns is here.

| Schema | Owns |
|---|---|
| `registry` | the ontology, mirrored from the YAML sources under `ontology/` |
| `core` | object identity, typed relations, actions, approvals, snapshots, audit, outbox, verification, the context seal and attestations, and the declared exemptions from the act write guard (§25) |
| `org` | people, organizations, engagements, roles, clearance, grants, declared agents (§24), and the access-demand aggregate (§64B) |
| `product` | products, configuration items, baselines |
| `work` | projects, work packages, work orders, execution, warrants |
| `engineering` | decisions, changes, requirements, risks, tests |
| `content` | artifacts, versions, locations, documents, publications, orphan collection |
| `finance` | invoices, payments, allocations |
| `quality` | controlled documents, CAPA, suppliers, training |
| `ops` | backup runs and copies, recovery objectives, restore drills, readiness evidence |
| `search` | a derived, disposable index; and, as transient observations that expire (§64B), recorded queries, their pseudonym key, the demand contributions counted from them, the context-source disclosures (§64C) and the identification refusals made before anyone was bound |
| `retrieval` | the retrieval index's band version and its embedding queue, both derived and excluded from the boundary (§64A); and the digests of what semantic answers disclosed, as transient observations |
| `ml` | append-only ML lineage, typed metrics, run seals, signed promotions |
| `secure_object` | secure-object capabilities, authority keys, erasure |

`search` carries its own statement of what it is not: nothing there is a source of truth, and
`search.rebuild()` reconstructs every row from `core.object` and the typed tables, in batches
(`search.rebuild_batch`), resumably, deleting nothing first (`20260926100100`). `@kf/search`'s
`rebuild` runs each batch as its own short transaction and resumes from the last record it indexed;
a row is replaced in place, never deleted first, so a rebuild stopped half way leaves every row
either rebuilt or as it was, never missing. Until then the rebuild was one statement that deleted
the index and outlasted the statement budget on the multi-organization fixture (§93A), so the
function that keeps the index disposable could not run where it was most needed. A derived index
that could not be rebuilt would be a second authority by accident.

The database says the same (`20260925020000`): every schema carries a comment opening with the
domain this table gives it, or saying it is derived and not an authority, and
`tests/database/catalog-authority.test.ts` holds the running schema set to this table's, so a
schema added without a row here fails.

**KF-SAS-RQ-071.** Each schema SHALL name exactly one authority domain, and a derived schema
SHALL be reconstructible from authoritative rows.

## 37. Roles and DDL

Group roles, all `NOLOGIN`, so a role is a set of privileges rather than an account:
`kf_owner_role`, `kf_migrator`, `kf_app`, `kf_worker`, `kf_checkpoint`, `kf_readonly`,
`kf_auditor`, `kf_backup`, `kf_ml_promoter`, and since `20260924001000` `kf_attestor`, the only
application-side role that may vouch a person is present (§24), and `kf_service_actor`, an
application login whose principal must be a declared service actor (§21). `kf_api` is not among
them and never was: it is the example login role, inheriting `kf_app`, in the comment that
explains the pattern. The list is counted in
[`generated/measurements.md`](../../generated/measurements.md).

`kf_migrator` owns structure and is **the only role permitted DDL**. `kf_app` is the API: it
reads, and writes domain rows through actions only. The separation means a compromised
application role cannot alter a policy, drop a constraint or add a table outside the boundary
registry.

The deployment gives each service a distinct unprivileged system account. Backup and restore
drill used to share one, on the reasoning that they needed the same secrets; the 2026-09-23
hardening found that they do not. The backup writes and signs an archive encrypted to a public
key, and only the drill needs the secret half, so the drill runs as `kf-drill`, the one unit that
can decrypt, and the backup user never can. The off-site copy runs as `kf-offsite`, the attestor
as `kf-attestor` in the `kf-attest` group it shares only with the API's socket, and the daily
checkpoint verification as `kf-audit-verify`, which holds no signing key. The one remaining
shared account is `kf-alert`, used by the alert unit and its heartbeat, which need the same
webhook and nothing else.

**KF-SAS-RQ-072.** Exactly one database role SHALL be permitted schema changes, and the
application role SHALL NOT hold it.

## 38. Row-level security

**Every table that enables row-level security forces it**, since `20260924000200`. The migration
forces each table that only enabled it and then refuses to complete if any remains, and
`tests/database/row-security-forced.test.ts` fails on a table added later that enables without
forcing. KF-SAS-RQ-073 is met as stated.

The history is kept because it is instructive. On 2026-09-04, against the first install of this
schema on a host, 143 tables enabled row-level security and 70 forced it; the 73 that did not
reconciled exactly with the migrations, and the "113 of 139" `deploy/postgres/planner.conf` had
claimed was wrong in both halves, having come from a workstation database that had accumulated
state. By 2026-09-24 the migrations left 76 unforced — the domain tables in work, quality,
engineering, product and finance, and parts of core, org and content. No host has been measured
since the forcing migration; that runtime count is owed.

What forcing changes is narrower than it sounds, and the reason is worth stating. ENABLE binds
every role but a table's owner, and PostgreSQL treats any login that **inherits** the owner role
as the owner. Before `20260924000200`, such a login read every tenant at every classification with
no context bound, and the only thing in the way was the API's refusal to start as one — a check in
one program, not a property of the tables. FORCE binds the owner too. The owner itself still reads
everything, by its `BYPASSRLS` attribute (ADR 0026), which is not inherited; every `SECURITY
DEFINER` seam depends on that, and readiness refuses a host whose owner lacks it.

Tables that do not enable row-level security at all — `ops.*`, `registry.*` reference data,
`org.role`, the chain head and checkpoints, the seal key, leases and migration bookkeeping — name
no organization and hold no record content, so there is no row a policy could scope. They are
guarded by grants and append-only triggers.

Two kinds of count appear in this document because two things are being counted: statements in
migrations, and tables in a running database. §103.3 says which to cite for what.

The policies scope every read to the bound organization and classification rank. ADR 0003
records how the typed tables came to carry policies of their own, keyed on the visibility of
their envelope (§13). Since `20260923000300` every policy asks for the sealed context once per
query rather than once per row: verifying the seal made each accessor a call the planner cannot
inline, and a policy-governed read of 12 000 rows went from 17 ms to 296 ms before the rewrite and
5.9 ms after it, measured by `tests/database/rls-read-cost.test.ts`.

A caution that is part of the architecture, not an accident: the boundary registry
(`docs/architecture/master-record-boundary.json`) is built by reading `alter table … enable row
level security` statements **literally** from the migrations. A table brought under RLS by a
`DO` loop is invisible to that scan. That is why §62 requires new RLS statements to be literal.
The one loop there was — over `ml.run_lineage_input`, `_output` and `_parent_model` — is now
restated literally (`20260925020000`), and `tests/database/catalog-authority.test.ts` asserts that
the statically discovered set equals the running one.

**A running database is held to the migrations, not only a test database**
(`20260925040000`). `core.readiness_unforced_row_security()` names every table that carries no
row security, or enables it without forcing it, and is not declared, with its reason, by
`core.readiness_row_security_exemptions()`; readiness reports each as a `row_security_reconciled`
failure. A table created by hand on a host, or an `alter table … no force row level security`
typed to make one query work, is therefore caught where the data is. The exemption list lives in
a migration because "derivable from the migrations" is KF-SAS-RQ-186's requirement, and a change
to it is a new migration saying why. The cost is a merge rule: a branch adding a table without
row security must redefine that function to declare it, and a sibling branch that did not know of
the table will not — which has happened once, repaired by `20260925045000`. The backup login's
reach (§88) carries the same rule and has been missed the same way (`20260925135000`).

**KF-SAS-RQ-073.** Row-level security SHALL be forced, not merely enabled, on every table
holding governed records.

**KF-SAS-RQ-074.** A table brought under row-level security SHALL be declared in a form the
boundary registry can discover statically.

**KF-SAS-RQ-239.** Every table that enables row-level security SHALL force it, and a table that
enables it without forcing it SHALL fail a gate.

## 39. Policy predicates and plan shape

A policy predicate is not only a security statement; it is an input to the query planner, and
the wrong shape is a performance defect that looks like a security feature.

ADR 0007 records the case. `content.composition_input`'s policy was a `CASE` over six branches,
each an `exists` against a *different* RLS-protected table. PostgreSQL inlined all of it, and
counting three rows cost about 950 milliseconds.

The fix was to move the predicate **verbatim** into a PL/pgSQL `stable` **`SECURITY INVOKER`**
function. Invoker rights keep every referenced table enforcing its own RLS, so this is a
plan-shape change and not a visibility change — which is the property that made it acceptable at
all.

A census found a handful of other policies with three or more `EXISTS` clauses. Three siblings
in `ml.*` were long unmeasured because their tables were empty, where the hashed subplans never
run; `tests/database/rls-read-cost.test.ts` (opt-in, behind `KF_MEASURE_RLS`) now seeds them with
rows whose references all exist and times each policy against the same count unfiltered, and ADR
0007's dated section records the figures. None approaches the cost that prompted the ADR.
§100.7 is closed.

**KF-SAS-RQ-075.** A policy predicate refactored for plan shape SHALL preserve visibility
exactly, and SHALL run with invoker rights so that referenced tables continue to enforce their
own policies.

## 40. The JIT finding

The single largest performance finding in this system, and it follows directly from §5.

Row-level security wraps almost every table. RLS subplans inflate the planner's **cost
estimate** by roughly a hundredfold — 2 222 440 estimated for a query that executes in 16
milliseconds. PostgreSQL's just-in-time compilation triggers on that estimate. So it compiled
for 122 milliseconds in order to run 16 milliseconds of work.

Measured both ways with the repository's own harness:

| Query | JIT on | JIT off |
|---|---|---|
| `training_requirement` · policy | 294.9 ms | 21.3 ms |
| `controlled_document` · policy | 160.8 ms | 18.5 ms |
| full scan count | 161.3 ms | 18.2 ms |
| `training_requirement` · plain join | 180.6 ms | 60.1 ms |

The plain join improved too, so it was never only an RLS problem. And the policy is now
**faster than the join it replaces**, which answers ADR 0003's open cost question in favour of
the boundary.

`jit=off` therefore lives in three places, held in agreement by
`tests/deployment/postgres-settings-parity.test.ts`: `docker-compose.yml`, the test harness, and
`deploy/postgres/planner.conf`. That file states its own status plainly: unlike the
point-in-time-recovery fragment, it is not optional and not posture-dependent. A private host
that omits it is the only place still running the configuration measured to be 8 to 14 times
slower — and it no longer omits it silently: readiness's `planner_settings` check reads the live
server's `jit` and fails a host where it is on (`tests/database/readiness.test.ts`).

**KF-SAS-RQ-076.** Planner settings that a measurement showed to be load-bearing SHALL be
applied identically in development, test and production, and a gate SHALL assert they agree.

## 41. Triggers and immutability

The triggers, counted in [`generated/measurements.md`](../../generated/measurements.md),
implement Law 6 first: a record that states something happened cannot be edited to state that it
happened differently.

An artifact version is a statement that a specific set of bytes existed and was used, so it is
append-only. An audit event cannot be updated. A location may be updated only to record
verification. A public copy may be written only by a publication act and only into a store
declared public, and unpublishing marks it rather than removing it.

Triggers are used where a `CHECK` cannot reach, because a check constraint cannot read another
table. That is a deliberate and repeated pattern, and it is why the count is high. Since the
2026-09-23 hardening they also hold writes to the sealed context: an audit event's digest (§30),
an act's authority (§20), an interval that may only close (§33), a revocation dated by the
database's clock, and a verification whose basis is paced (§100.26).

The draft.8 work added four more, each binding the owner too, because a trigger has to be dropped
deliberately where a privilege can be re-granted by accident:

- **A verification is append-only** (`20260925020000`). `core.object_verification` was guarded
  only by granting the application no update or delete; it now carries the same refusal every
  other event record in `core` does. A withdrawn verification is another record, not an edit.
- **Every write belongs to a recorded act** — the act write guard of §25 (`20260925011000`).
- **A decided decision is frozen** (`20260925030000`, KF-DEC-001). The state machine already kept a
  decided record from moving anywhere but supersession; nothing kept its words. Once past
  `proposed`, a decision's title is fixed and its alternatives are closed.
- **A closed record keeps its identity** (`20260925064200`). Once a record is in a state the
  ontology declares terminal — or is a decision in `accepted`, which KF-DEC-001 names immutable —
  its title, type, organization, authority domain and creation facts are fixed for every session.
  Its lifecycle, classification and retention are not: supersession is the way out of `accepted`,
  and a closed record is still reclassified and still runs its retention.
  `tests/database/closed-identity.test.ts` plants each.

Two structural keys belong with them. A typed row is bound to its type by a composite key
`(id, object_type)`, which `work.warrant` and `ml.promotion_authority_decision` had lacked
(`20260925012000`); and a record's `authority_domain` must be the one the ontology gives its type
(`20260925013000`) — five materializers had been filing records under the wrong domain, so the key
is validated wherever no existing row breaks it and the runbook finishes the job where one does.

**KF-SAS-RQ-077.** A record asserting that an event occurred SHALL be immutable after it is
written, except for fields that record subsequent verification of it.

**KF-SAS-RQ-243.** Once a record reaches a closed state, the fields that say what it is — its
title, type, organization, authority domain and creation facts — SHALL be immutable for every
session, including the owner's.

## 42. Check constraints and invariants

`ontology/rules.yaml` declares the invariants. Ten came from R01 and are asserted byte-identical
and in order; the rest are declared additions.

Every declared invariant is enforced by a database constraint, a trigger or a dispatcher
precondition. `tests/conformance/rule-implementation.test.ts` maps each refusal code to the
invariant it implements, exhaustively in both directions, and `tests/database/rule-ledger.test.ts`
records every rule as live, each citing the test that plants its violation against a real
database — none pending. The last to close was KF-DEC-001's content half, which the ledger had
recorded as unenforced until `20260925030000` froze a decided decision's words (§41).

What remains is the distributed validator, and it is stated exactly rather than as a fraction.
The R01 pack shipped a `validate_graph.py` that is frozen byte-identical with the release
(§78), and it checks three of the declared rules — KF-GRAPH-001's dangling edges, KF-FIN-001's
accepted value within the ceiling, and KF-FIN-003's allocations — beside schema validity and an
invoice line-total check no rule declares. The others are enforced in the database and not by a
consumer who validates a graph offline with that script; the specification's own §27.1 calls
prose-only rules nonconforming, and for such a consumer they still are. The database side is
unchanged by that: the script is frozen, not the enforcement. §100.1 carries the remainder.

**KF-SAS-RQ-078.** Every declared invariant SHALL be enforced by a database constraint or an
action precondition, and the mapping from invariant to enforcement SHALL be asserted by a test.

## 43. Migrations

Forward migrations, counted in [`generated/measurements.md`](../../generated/measurements.md),
each with a `migrate:down` section. Structure lives only in
`database/migrations/`; the sibling directories for constraints, functions, row security,
triggers and seeds are empty by design, because DDL split across directories is DDL applied in
an order nobody declared.

A migration is promoted, never re-run in place. The deployment installs an immutable release,
verifies its checksum manifest, and switches a symlink atomically, retaining the previous
release for rollback. Both halves are scripts, not prose: `scripts/deploy/migrate-release.sh`
applies one verified migration set with `dbmate up --strict`, which refuses a migration whose
version is older than one already applied — the one-declared-sequence property KF-SAS-RQ-079
states, which dbmate's default would let a late-merged branch violate — and
`scripts/deploy/install-release.sh` switches the release (§86), tested by
`tests/deployment/install-release.test.ts`.

**KF-SAS-RQ-079.** Schema changes SHALL be ordered, forward-only in application, and applied
from one declared sequence.

## 44. Reversibility

Some migrations are not reversible, and that is declared rather than discovered during an
incident. Each carries `-- kf:forward-only <reason>` in its down-section; rollback runs down to the
highest such migration and the rehearsal asserts it stopped there, by version.
`tests/deployment/migration-reversibility.test.ts` plants an empty down-section without the
declaration and requires the verifier to name it, and the number that declare it is in
[`generated/measurements.md`](../../generated/measurements.md).

Irreversibility is acceptable when it is known. A `down` section that silently loses data is
worse than no `down` section, because it invites a rollback that cannot be undone.

**KF-SAS-RQ-080.** A migration that cannot be reversed without loss SHALL be identified as such
by a test, and SHALL NOT present a `down` path that appears safe.

## 45. The registry mirror

`registry` holds the ontology as rows: object types, relation types, action types, state
machines, transitions, and the `requires_capability` column that makes §20 mechanical.

It is seeded from `generated/sql-registry/001-ontology-seed.sql`, which the compiler produces
from the YAML sources under `ontology/`, and which names its own source digest in its header.

Earlier revisions said `tests/database/fresh-install.test.ts` pinned that digest so a mismatch
was caught at install. It did not, and no install checked it: the claim was false until
`0.1.0-draft.8`. The digest is now compared where it matters, three times and against the running
database rather than a literal in a test. `migrate-release.sh` compares the seed's declared digest
with `registry.schema_release`'s current row **after** seeding, because the seed is what writes
that row; readiness's `schema_release` check compares them on every run; and the API compares them
at startup and refuses to serve outside the `development` profile, where a developer mid-rebase
gets a warning instead. `tests/deployment/private-host.test.ts`, `tests/database/readiness.test.ts`
and `tests/permissions/ontology-startup.test.ts` plant a mismatch at each.

The lesson the old wording carried still holds, and is the reason the check moved: a pinned
constant has to be re-pinned on every ontology change, one was once stale in a way that made its
assertion a no-op, and a pinned constant nobody updates is a test that stops testing. Comparing
the seed with the database needs no constant.

**KF-SAS-RQ-081.** A fresh installation SHALL verify that the seeded ontology matches the
compiled source by digest, and SHALL refuse to proceed on a mismatch.

---
