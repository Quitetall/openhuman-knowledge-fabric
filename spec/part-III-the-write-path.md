---
format: openwarrant/1.0
profile: spec
part_of: doc:SPEC.md
summary: The write path, from docs/sas/KF_Software_Architecture_Specification.md.
---
# The write path

## 25. The dispatcher is the only write seam

Every controlled state change crosses one seam, in one transaction: authority resolves, targets
lock, preconditions run, typed writes apply, audit appends, and the outbox emits.

The property that makes it a seam rather than a convention: **a commit cannot contain a
controlled change without a matching action and audit record.** Not because the application is
careful, but because the typed writes happen inside the same transaction that inserts the act
and appends the audit event, and a failure anywhere rolls all of it back.

There is no second path. There is no generic write endpoint, no `act()` tool, no admin escape.
The one documented exception is bootstrap (§33), and it is an exception that still extends the
same audit chain with the same arithmetic.

**The database holds the seam too** (`20260925011000`). Until then the ledger and the chain agreed
with the sealed context, and the domain tables did not have to: `kf_app` held column updates on
CAPAs, nonconformities and controlled documents and inserts across work, engineering, product,
content and finance, each guarded only by an envelope-visible policy, so a compromised API with a
bound principal could rewrite a CAPA's root cause and nothing in the ledger would say anyone had.
Every table the application or the worker can write now carries two triggers: one refusing a row
written while the sealed context names no action, and one deferred to commit requiring that
action to be in `core.action`, performed by the sealed actor in the bound organization, and — for
an application session — recorded in the same transaction, so an old act cannot license new
writes. A service session may complete an act already recorded, as the document compiler does
from the outbox. Tables exempt from the guard are declared, each with its reason, in
`core.write_guard_exemption`. `tests/database/write-guards.test.ts` plants the writes.

**KF-SAS-RQ-050.** All controlled writes SHALL pass through one dispatcher, in one transaction
per act, and no other path SHALL be able to apply a controlled change.

**KF-SAS-RQ-242.** The database SHALL refuse a row written by the application or a service login
to a governed table unless that row belongs to an act recorded in the ledger by the sealed actor —
for the application, in the same transaction — and the tables exempt from that rule SHALL be
declared, each with its reason.

## 26. The action lifecycle

`createTransactionalDispatcher` runs these steps in this order. The order is load-bearing and
each step is named here because a reordering is an authority change; a capture of the statements
one dispatch issues pins it as positions (`packages/actions/src/dispatcher-order.test.ts`), so a
reordering fails a test rather than a review.

1. **The action type is available.** A dispatcher-level allowlist, refused as `unknown_action`.
   Registry presence does not prove the owning module was loaded into this process.
2. **The effective time is canonical.** A non-canonical RFC 3339 millisecond instant is refused
   rather than normalised, because normalising a time silently is deciding what somebody meant.
3. **The request is digested** into a semantic digest (§29).
4. **The idempotency key is locked** with a transaction-scoped advisory lock, so equivalent
   retries serialize before either can materialize anything.
5. **The definition is loaded** from `registry.action_type` and `registry.state_transition`.
6. **The role is held.** Checked through a `SECURITY DEFINER` helper so it is independent of the
   ceiling bound in the next step.
7. **The principal is bound** (§17). `core.bind_principal` derives the organization and ceiling
   from the live assignment and clearance, and for the application's login requires a current
   attestation (§24). The caller's requested ceiling is untrusted and never reaches RLS
   directly; it can only narrow what the database resolved.
8. **A reason is present** where the action type requires one.
9. **A prior action is replayed** if this key was already used (§29). Replay happens after
   clearance is resolved, so an idempotency retry cannot bypass the authority boundary.
10. **The action id is minted** and the effective time settled, both from the database: the id
    by `uuidv7()`, and an omitted effective time as the database clock rounded up to the
    millisecond (§13).
11. **Prepare** — materialize, lock, validate, digest (§27).
12. **Act coverage is asserted** (§20), after the targets are locked.
13. **Apply** — insert the act, apply the transitions, run the typed effect.
14. **Finalize** — append the audit event, emit the outbox row.
15. **The receipt is read back** from what the act durably wrote.

**KF-SAS-RQ-051.** Authority SHALL be resolved before any state is materialized, and target
coverage SHALL be asserted after targets are locked.

## 27. Materializers and effects

The split exists because two different things happen at two different moments, and conflating
them produced a class of bug worth naming.

A **materializer** creates records before target locking. The transaction context is bound, but
`core.action` does not exist yet. So a materializer inserts, and nothing else: lifecycle
movement and action references belong in the effect, because neither can name an act that has
not been recorded.

An **effect** applies typed writes after the act exists and transitions are applied. An effect
failure rolls back the whole action transaction.

`prepareActionState` sits between them and does the work that makes an act safe:

- refuses an action with no targets, when the type requires them;
- takes `select … for update` on every target, in canonical id order, so two concurrent acts on
  overlapping targets cannot deadlock by ordering — the statement itself says `order by id`, since
  `0.1.0-draft.8`; before, the rows were sorted in TypeScript afterwards, which ordered the digest
  and not the locks, since `for update` locks rows in the order the plan emits them;
- refuses a target that is missing or invisible under the bound context, as
  `object_not_visible` — the same refusal for both, because telling a caller that a record
  exists but is invisible is itself a disclosure;
- refuses a stale `expectedVersion` as `version_conflict`;
- resolves the lifecycle transition, refusing an illegal one as `illegal_transition` and an
  ambiguous one as `precondition_failed`;
- asserts separation of duty (§23);
- runs the action's own precondition check;
- digests the before and after target states.

**KF-SAS-RQ-052.** Targets SHALL be locked in a canonical order, and an act SHALL refuse a
target that is not visible under the bound access context.

**KF-SAS-RQ-053.** An act SHALL refuse a stale expected row version rather than applying a
change over a read the caller did not make.

## 28. Refusal codes

Thirteen, closed, each distinct so a caller can respond rather than only log:

| Code | Meaning |
|---|---|
| `unknown_action` | the action type is not available in this process |
| `actor_not_authorized` | the actor may not perform this act |
| `classification_not_granted` | the requested ceiling exceeds resolved clearance |
| `role_not_held` | the acting role assignment is not live for this actor |
| `not_attested` | no current attestation that the actor is present (§24); HTTP 401, so the caller identifies again |
| `act_not_granted` | no live act grant reaches the targets (§20), or the actor is a service (§21) |
| `object_not_visible` | a target is missing, or invisible under the bound context |
| `version_conflict` | the expected row version is stale |
| `illegal_transition` | the lifecycle does not permit this transition |
| `precondition_failed` | an action-specific precondition did not hold |
| `idempotency_conflict` | this key was used for different act semantics |
| `separation_of_duty` | the actor performed the act this one judges |
| `reason_required` | this action type requires a stated reason |

`not_attested` is the thirteenth, added 2026-09-24 with the attestor. Every other code answers
403, 404, 409, 422 or 400; this one answers 401, because the remedy is to present a token again,
not to ask for more authority.

Refusals are **thrown**, as `ActionRejected` carrying the code and a detail object.
`ActionResult.status` has exactly one value, `'applied'`. There is no success object that means
failure, and no caller can forget to check a status field.

`tests/conformance/rule-implementation.test.ts` maps refusal codes to the declared invariants
they implement, so "which rule does this refusal enforce" is answerable.

**KF-SAS-RQ-054.** A refused act SHALL raise, and the result type SHALL NOT be able to represent
a refusal.

## 29. Idempotency and replay

A network timeout is not a decision to apply an act twice.

Every request carries an idempotency key, stable across retries of one logical attempt. The
lookup key is the triple `(organization_id, action_type, idempotency_key)`, backed by a global
unique index.

Alongside it, a **semantic** request digest under the format tag `kf-action-request-v1`, over
the organization, action type, actor, acting role, **sorted** target ids, payload, reason,
expected version and effective time. What is deliberately excluded is as important as what is
included: `requestId` is transport correlation and `maxClassification` is read scope, and
neither changes mutation semantics. Target order is non-semantic because authority and audit
operate over a set. An omitted event time stays null in the digest, so the database clock that
supplies it (§13) cannot make two otherwise identical retries differ.

On replay the system does not simply return the old result. It re-verifies it:

- a different actor or role on the prior act is `actor_not_authorized`;
- a different request digest under the same key is `idempotency_conflict` — the key was used for
  different semantics;
- the audit receipt is **recomputed**. The chain digest is recalculated from the recorded event
  and compared to what was stored, along with the result status, the event count, the target
  ids, and every attributed field. A mismatch is `precondition_failed` with a message saying the
  action or audit receipt is inconsistent;
- the receipt is re-read from durable state, because a replay that carried a different receipt
  would be a different act.

**KF-SAS-RQ-055.** A retried act SHALL apply at most once, and the replayed result SHALL be
re-read from durable state rather than reconstructed.

**KF-SAS-RQ-056.** The idempotency digest SHALL cover exactly the fields that determine mutation
semantics, and SHALL exclude transport and read-scope fields.

**KF-SAS-RQ-057.** A replay SHALL re-verify the integrity of the prior act's audit receipt
before returning it.

## 30. The audit chain

One append-only hash chain over every act. Each event digests the previous digest together with
the RFC 8785 canonical form of the act's attributed fields, and records the format it was computed
under in `link_format` (`20260924001100`). Every link appended since that migration is
`kf-audit-link-v2`, whose preimage carries the tag as a `format` property beside the fields, as
KF-SAS-RQ-016 requires. Earlier links stay `kf-audit-link-v1` — the untagged preimage, a label for
what they already were — and verify under it, because the chain is append-only and signed
checkpoints and backups already hold their bytes; re-hashing them would break every link after.
A format never regresses: a v1 link after a v2 one is refused by the database and by every
verifier outside it. §100.27's audit-chain half is closed.

Three properties are enforced structurally:

- **One writer of the chain.** `appendAuditEvent` is the only place that appends an event and
  computes `prev_digest`. Two hand-written appends would be two chances to compute it
  differently, and a chain that disagrees with itself is indistinguishable from a tampered one.
- **The database recomputes every link** (`20260923000200`). Until then the insert trigger
  checked an event's link to its predecessor and never its digest, so a writer could make a digest
  nobody computed the chain head. `core.audit_event_digest` now recomputes it from the event's own
  fields and its action's targets, exactly as `auditChainDigest` does, under the event's recorded
  format (`20260924001100`), refusing a new link that is not `kf-audit-link-v2`; readiness counts a
  format regression as a break, beside a link that does not link; and
  `core.enforce_audit_chain_head` refuses a mismatch, an event that misdescribes its action, and —
  outside an administrator session — an event for any action but the one the sealed context names.
  The second computation is a check, not a second writer: where the two disagree, nothing is
  stored.
- **The chain lock is taken as late as possible.** It serializes every act in the system, so it
  is held for the shortest interval the arithmetic allows.

`tests/audit-verification/ledger.test.ts` verifies the ledger against a real database,
including from the position of someone who can write to the audit table.

Above the chain sit signed Merkle checkpoints (§89), produced by a separate process.

**KF-SAS-RQ-058.** Every act SHALL append exactly one event to an append-only chain, computed by
one implementation, in the same transaction as the act.

**KF-SAS-RQ-059.** The audit chain SHALL be independently verifiable from its recorded events
without trusting the process that wrote them.

**KF-SAS-RQ-237.** The database SHALL recompute each audit event's digest from the recorded fields
it commits to, and SHALL refuse an event whose stated digest differs or which does not describe
the act the sealed context names.

## 31. The outbox

Effects that reach outside the transaction do not run inside it. `core.outbox` takes one row per
act, topic `kf.<action_type>`, with a partial index over undelivered rows. A worker polls it.

There is no `LISTEN`/`NOTIFY` anywhere in the system. The choice is stated in the test that
governs it: delivery may be **late**, and may not be **lossy**. A notification is neither
transactional nor durable; a row in the same transaction as the act is both.

**KF-SAS-RQ-060.** Side effects outside the act's transaction SHALL be driven from a durable
record written inside it, and delivery SHALL be at-least-once rather than best-effort.

## 32. Preflight and rehearsal

An agent, or a person, may want to know what an act *would* do. `TransactionalActionPreflight`
is a read-only rehearsal seam, and its contract is stated where it is defined: a successful
preflight never grants write authority.

The agent tool surface is eight reads and one rehearsal, and the rehearsal runs a real
dispatcher action inside a rollback-only transaction. So an agent can find out what would happen
and cannot make it happen. There is still no general-purpose `act()` tool.

Every agent read asks the same read grant the API asks (KF-SAS-RQ-039, RQ-041): an ungranted
object is absent from `read_record`, `read_history`, `available_actions` and the rest, a search
drops ungranted hits, and `trace_relations` shows an edge only when a grant reaches both ends.
Until `0.1.0-draft.8` they answered on row-level security alone, so a person with clearance and no
grant could learn a record's title and history through an agent.

**KF-SAS-RQ-061.** A rehearsal SHALL exercise the real write path inside a transaction that
cannot commit, and SHALL NOT confer authority on any subsequent request.

## 33. Bootstrap acts

There are exceptions to §25, they are enumerated, and each is documented where it is exported
rather than hidden.

Dispatch binds authoritative clearance before effects run. So the **first** clearance in an
organization cannot be granted through the dispatcher: there is no clearance yet to bind. That
grant happens outside it — and it still has to extend the same audit chain, with the same
arithmetic, or the chain disagrees with itself. `appendAuditEvent` is exported for exactly this,
with that reasoning attached.

Since ADR 0033 the exception is wider and deliberate. **Authority is minted only by the owner
credential**: `kf_app` has no INSERT on `org.person` or `org.role_assignment`, and neither INSERT
nor UPDATE on `org.external_identity` (`20260923000200`), because that grant was the whole of what
a compromised API needed to make itself somebody. So five administrative commands run on the
owner connection, outside the dispatcher, and each still appends through `appendAuditEvent`:
`apps/api/src/admin/bootstrap-organization.ts`, `grant-authority.ts`,
`declare-service-actor.ts`, `retire-organization.ts` and `revoke-identity.ts`. A sixth,
`declare-agent.ts`, records an agent declaration as a row carrying its own decider and reason
rather than as an act, for the reason §24 gives. Since `20260925010000` the application cannot
change a person either — who is human or service, and which organization they belong to — and a
trigger refuses anyone but an administrator session creating a person or changing a person's id,
kind or organization. What the application keeps is narrower
than creation: it may end-date a role assignment or a clearance and nothing else about it — a
trigger refuses reopening, retargeting or extending an interval — and it may grant a clearance
only by a dispatched act, never to the act's own actor.

**KF-SAS-RQ-062.** Any act that cannot pass through the dispatcher SHALL still extend the audit
chain using the same implementation, and SHALL be enumerable.

**KF-SAS-RQ-236.** People, role assignments and external identity links SHALL be created only
through the owner credential, each creation as a recorded act; an external identity link SHALL be
revoked only through the owner credential, as a recorded act naming its decider and reason, and
never deleted; the application role SHALL be able at most to end-date an assignment or clearance,
and SHALL NOT grant clearance to the actor granting it.

## 34. What the dispatcher does not do

Stated so that its guarantees are not read as broader than they are.

**34.1 It does not decide what an action means.** The action's materializer and effect own the
typed writes. The dispatcher owns authority, ordering, atomicity and recording.

**34.2 It does not validate payload shape beyond what an action's own code requires.** There is
no schema layer between the caller and the effect; each action reads what it needs and refuses
what it cannot use.

**34.3 It does not enforce row visibility.** PostgreSQL does. The dispatcher names the principal;
the database binds it (§17) and the policies decide. This is the point of §5, and it is why a dispatcher bug cannot widen a
read.

**34.4 It does not know about HTTP.** The API is a caller like any other, and holds no authority
of its own.

**34.5 It does not retry.** A refused act stays refused. Whether to retry is the caller's
decision, and the idempotency key is what makes that decision safe.

---
