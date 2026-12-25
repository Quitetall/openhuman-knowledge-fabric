---
format: openwarrant/1.0
profile: spec
part_of: doc:SPEC.md
summary: Identity, authority and access, from docs/sas/KF_Software_Architecture_Specification.md.
---
# Identity, authority and access

## 13. Objects and identity

Every governed record is a row in `core.object`. The row carries the identity, the type, the
lifecycle state, the owning organization, the classification and a row version. The typed table
that holds the record's own fields references it.

ADR 0003 first stopped row-level security at `core.object`, on the reasoning that a typed row is
reachable only through its object. That held for the application's joins and not for a role
reading a typed table directly, so since 2026-08-16 the typed tables carry policies of their own
whose predicate is that the owning envelope is visible (`20260816000300`, `20260816000500`); the
tables still excluded are an exact set, each with a reason, asserted by
`tests/database/typed-table-visibility.test.ts`. The object remains the one place the two axes are
decided, and `tests/database/classification-predicate-equivalence.test.ts` asserts the predicate
has exactly one meaning however it is written.

Identity is a UUIDv7. The ordering property is used; the timestamp inside it is not treated as
an authoritative time. `effective_at` on the act is the time the event happened, which can
differ from the time it was recorded, and both are kept. Absent, it is the database clock at
dispatch, rounded up to the millisecond so an act never takes effect before the transaction that
recorded it began. A caller-supplied value is bounded at the HTTP surface — at most five minutes
ahead, and no further back than `KF_EFFECTIVE_AT_BACKDATE_DAYS` (default 30) unless the action type
is listed as backdatable — and refused otherwise as `effective_at_out_of_bounds`, because an
unbounded event time lets anyone date an approval before the review it depended on.

**KF-SAS-RQ-030.** Every governed record SHALL have exactly one `core.object` row carrying its
identity, type, lifecycle state, organization, classification and row version.

**KF-SAS-RQ-031.** The time an event occurred and the time it was recorded SHALL be separately
recorded, and the recorded time SHALL be assigned by the server.

## 14. Enterprise identifiers

An enterprise identifier is the name a record carries outside the system. It is opaque —
`OH-<NAMESPACE>-<NNNNNN>-<C>` — and the check character is a Damm digit, which detects every
single-digit error and every adjacent transposition.

Opacity is a design decision with a cost and a reason. A speaking identifier that encodes a
year, a project or a department is readable until the thing it encodes changes, at which point
either the identifier lies or the record has to be renumbered. Law 5 forbids both.

Allocation is an act, not a proposal, and §65 states the mechanism. The property that matters
here: **there is no field in which a caller can put a suggested identifier.** That is the
refusal by construction rather than by validation.

The registry has 21 namespaces after the 2026-09-02 pack revision added `WAR` and `CONF`.
`registries/openhuman/` holds the transcription: `namespaces.yaml`, `grammars.yaml`,
`damm.yaml`, `codes.yaml`, `lifecycle.yaml`, `rules.yaml`.

**KF-SAS-RQ-032.** An enterprise identifier SHALL be opaque and SHALL carry a check character
that detects single-character and adjacent-transposition errors.

**KF-SAS-RQ-033.** The request that allocates an identifier SHALL have no field in which a
caller can name, suggest or influence the identifier allocated.

## 15. Organizations, people and roles

`org.organization` is the authority boundary. Every object belongs to exactly one, and the
organization is part of every access context.

`org.person` is the actor. A person has a kind — `human` or `service` — and §21 states what that
distinction buys. External identities link to a person; a trigger enforces that only a human
person may carry one, because a service actor authenticates by holding a key on a host, not by
signing in.

**Authority is held by role, never by person.** Every act names both an actor and an acting role
assignment, and the dispatcher checks the assignment is live before anything else happens. The
check runs through `org.holds_role`, which is `SECURITY DEFINER`, so role ownership is
established independently of the reader ceiling that is bound later — an authority fact is not
itself a classified record.

**KF-SAS-RQ-034.** Every act SHALL name an acting role assignment, and the system SHALL verify
that assignment is live before applying any change.

**KF-SAS-RQ-035.** Only a human person SHALL carry an external authentication identity.

## 16. Classification

Four values, closed, ordered: `public`, `internal`, `confidential`, `restricted`. They are
compared as a rank, and the rank of an unbound context is `-1`.

The set is closed on purpose. A configurable classification lattice is a lattice somebody will
configure wrongly, and every policy in the database would have to be written against a shape
that can change under it.

**KF-SAS-RQ-036.** Classification SHALL be a closed, totally ordered set, and comparison SHALL
be by rank.

## 17. Clearance and the effective ceiling

The rule: **a caller may request a ceiling; the database decides what it gets.**

ADR 0008 recorded the defect that made this necessary. A caller whose token verified, whose
identity was linked, and who held a valid role could name any ceiling up to `restricted`, and
the database honoured it. The token proved who; nothing proved what they were cleared for.

ADR 0011 replaced it. Clearance is organization-scoped and effective-dated, resolved at point of
use by `org.resolve_effective_classification`, and the resolved value — never the requested one
— is what is bound into the row-level security context. A request may narrow; it can never
widen.

A role assignment may carry its own ceiling, and what that ceiling caps changed with
[ADR 0027](../decisions/0027-access-is-a-grant-on-every-read.md). ADR 0011 took the minimum of the
clearance and the assignment ceiling as the session's ceiling. ADR 0027 made **the session ceiling
the person's clearance**, and gave the assignment ceiling the meaning `org.effective_access_grant`
already gave it: the cap on the organization-wide read grant that the assignment is. Nothing
widens — a record above the assignment ceiling is still unreadable through that role unless
another grant reaches it — but the ceiling bound into the session is not lowered by it.
KF-SAS-RQ-038 said "the minimum of the clearance and any assignment ceiling", which is ADR 0011's
rule; it is clarified in place below to ADR 0027's, which is what the code does, and §100.28
records that the owner must confirm that reading.

**Since 2026-09-23 the database enforces this, not the application** ([ADR 0033](../decisions/0033-the-database-binds-the-principal.md)).
A red-team pass run as `kf_app` showed that every `kf.*` setting the policies read was the
application's to write: any tenant could be bound at `restricted` with nobody behind it. The
TypeScript seam was correct and was the only thing in the way.

- **The context is sealed** (`20260923000100`). Each `kf.*` setting is written with an HMAC over
  its name, value, backend and transaction start, under a key no role with write grants can read.
  A raw `set_config` is not refused; it is simply not believed, and reads as the unset context —
  no organization, rank `-1`, no actor. No function but the seal's own reads or writes a `kf.*`
  setting.
- **The application binds a principal, not an organization.** `core.bind_principal` takes a
  person, their role assignment, the organization and a requested ceiling; it checks the
  assignment is live and refuses a requested ceiling above the person's clearance.
  `core.set_access_context` then refuses the application anything but narrowing that ceiling in
  that organization — or `public` with no principal bound, the one level that is anyone's to read.

Corrected in `0.1.0-draft.9`: the bullet above, and ADR 0033's own decision, said the ceiling is
*clamped* to the clearance. It is not, and never was: `org.resolve_effective_classification`
raises "requested classification … exceeds clearance …" (`20260923000100`), `core.bind_principal`
binds nobody, and `kf-attestor`, which resolves the same function before it attests, answers 401
`classification_not_granted`. A request at or below the clearance binds the requested level; one
above it is refused, not lowered. The decision is unchanged — a request may narrow and can never
widen — and ADR 0033 carries a dated note correcting its description.
- **Administrator and service logins keep their credential as their authority** — the owner and
  migrator, the worker, readiness, backup, checkpoint — and a service login's actor must still
  hold the assignment it names.

`setResolvedAccessContext` in `@kf/database` is now a caller of `core.bind_principal`. A refusal
surfaces as `classification_not_granted`, `role_not_held`, or `not_attested` (§24).
`tests/database/principal-binding.test.ts` plants the forgeries the red team succeeded with.

**KF-SAS-RQ-037.** A caller-supplied classification ceiling SHALL be resolved against recorded
clearance before it is bound, and the resolved value SHALL be the one enforced.

**KF-SAS-RQ-038.** A clearance SHALL be organization-scoped and effective-dated; the session
ceiling SHALL be at most the person's live clearance, and an assignment ceiling SHALL cap the read
grant that assignment confers rather than the session.

**KF-SAS-RQ-233.** The transaction's access and actor context SHALL be written only by the
database's own binding functions, sealed so that a value written any other way reads as unset, and
readable only through accessors that verify the seal.

**KF-SAS-RQ-234.** Above `public`, an application session SHALL bind a reader only as a principal
whose organization and ceiling the database derives from a live role assignment and recorded
clearance, and SHALL thereafter be able only to narrow that ceiling in that organization.

## 18. Access is a grant

ADR 0016 replaced three overlapping mechanisms — role assignment, project membership and secure
object capability issue — with one primitive that all three now project into.

`org.access_grant` records a principal, a principal kind, a capability, a scope object, a
classification ceiling, a validity interval, who granted it, the act that granted it, what it
was delegated from, and its revocation. Overlapping live grants for the same principal, scope
and capability are refused by an exclusion constraint over the validity interval.

`org.effective_access_grant` is the view every reader and every writer consults, so a refusal
and an explanation cannot disagree.

The permitted set is the **intersection**: a record is in a person's corpus when row-level
security admits it *and* a live grant reaches it. The consequence is deliberate and was tested
for: a person with a valid clearance and no role has an **empty** corpus. Clearance says how
high; a grant says over what.

**Every read surface applies one rule, subtractions included.** From the permitted set ADR 0016
subtracts two things whatever the grants say: the person's own unreleased entitlement exclusions
(`content.person_entitlement_exclusion`) and every unreleased retention hold (`core.retention_hold`).
A held record is withheld from reading everywhere, not only from the master record and exports:
the explanation walks both steps (§19), and a surface that read a held record would disagree with
it. Row-level security applies neither, so the application applies both, from one definition
(`@kf/authorization`'s `readPermittedSubtractions`, carried in the coverage `readCoverage` returns
and asked by `reaches`, `readGranted` and `readGrantedSubset`). Every surface that returns a
record's content, title, identifier, a count of records or a citation asks it: the record and its
history, search (lexical, semantic and the agent's re-check, whose engine is also sent the
subtracted ids to deny), the dashboard's lists and totals, work lists and their counts, Needs you
and the digest and push built from it (`core.notification_person_reads`), the master document's
live re-read, the identifier receipt, the context source and the in-app agent's tools. A query that
filters in SQL subtracts in the query and checks each row again. Where a surface counts what it
withholds (search's `withheldCount`, the master document's no-longer-in-scope count), a subtracted
record is counted there as withheld, never named, and nothing says which subtraction applied. Until
2026-12-24 only the master record and the master document, the overview and the explanation
subtracted; §100.94 records what is still open.

The three legacy tables could not become views. `org.role_assignment` is itself a `core.object`
and a foreign-key target from `ml.*`, so it stays a table and projects into the view.

Both sources that project into the view are bounded ([ADR 0036](../decisions/0036-delegation-is-one-level-and-assignments-expire.md),
accepted 2026-09-24 and implemented; `20260925153600`). Delegation goes one level deep: the database refuses a
role assignment whose `delegated_by` holds the role only by delegation, and an access grant whose
`delegated_from` is itself delegated, so "who can act" is answerable from two rows. And every new
role assignment and project membership ends within 366 days of its start; renewal is a new,
attributed assignment, so the review is the act. Rows made before the rule are grandfathered and
reported by readiness (`assignment_review_dates`) until renewed. The one exception is the
bootstrap write — an administrator session acting as the bootstrap identity
(`org.is_bootstrap_write()`) — and it is excepted from the end date only, never from the depth.

**KF-SAS-RQ-039.** Read authorization SHALL be the intersection of row-level visibility and live
grant coverage, and a principal with no grant SHALL have an empty corpus.

**KF-SAS-RQ-040.** Two live grants for the same principal, scope and capability SHALL NOT
overlap in time.

**KF-SAS-RQ-041.** The read path and the write path SHALL consult the same grant view.

**KF-SAS-RQ-246.** A delegated role assignment or access grant SHALL NOT be delegated again, and
every new role assignment and project membership SHALL end within 366 days of its start.

**A person reads what they added** (2026-12-24). New records default to `internal`, and a
person's grants may reach only `public` ones: Véracier's entity-scoped staff read `public`
organization-wide and their entity's records by grant, and on a host whose roles carry no preset
grants every member but the owner reads little more. Such a person captured a note or uploaded a
file and was then told it did not exist. Now the act that creates an observation or an artifact
also records a read grant on it to its author, when no grant already reaches it at its
classification. The grant goes
to the act's actor and nobody else; it is `read` and never `act`; it is capped at the record's
classification and open-ended; and its reason says the author reads what they added. It is a row in
`org.access_grant` granted by the creating act, so it is on the audit chain with that act, the
record's history shows the act, and `revoke_access` revokes it like any grant. It is an input to
the one read rule above, not a second path beside it: every reader sees it through
`org.effective_access_grant` as it sees any direct grant (the read gate, search and its withheld
count, the master document, Ask, the dashboard and the explanation), and the rule's subtractions
apply to it as to any grant, so an unreleased exclusion of the author from the record, or a hold on
it, withholds it from its author too until it is released. The dispatcher writes it once, for every act, over the records the act's materializer created
(`createdRecords`, composed in `@kf/orchestrator`), so a create path added later is covered without
being wired. `tests/conformance/create-act-coverage.test.ts` names the two acts whose records their
effect creates, which it does not cover (§100.96).

The grant is made only on what holds nothing but its author's own content: a note, a photo, a file
(`AUTHOR_READ_TYPES`). A record that gathers other records — a document composition renders its
inputs, and its act checks their classification but not that its author may read each one; a
qualification pack, an organization overview or a baseline gathers the same way — is read by its
author as by anyone else, through their reach or `grant_access`. A grant on it could let its author
read through it what their own grants withhold. The list is closed, so a type added later is not
granted until it is named, in the code and in the database's check.

Three other designs were weighed. A standing rule in the coverage, that an author reads their own
records, is simpler but implicit: there is no row to revoke when the organization decides an author
should no longer read something they added, and every reader that applies coverage in SQL (the
notification digest, the dashboard's candidate query) would need the clause as well. When an author
leaves, the two end alike, because a revoked identity link reads nothing. Granting every time,
covered or not, adds a row for every record anyone adds. Classifying a new record down to what its
author's grants reach widens who reads it: a note moved from `internal` to `public` is read by every
member.

A person never adds a record above what they may read. The insert policy already refused it, as a
row-security violation that reached a person capturing a note as a 500. The refusal now comes first,
in words, before anything is recorded: `classification_not_granted` (403), "A record classified
internal is above what you may read (public), so it was not added." The record is refused rather
than classified down, for the reason above.

The database checks the shape of every grant an act records (`20261225055509`). `grant_access`
makes any grant on its targets, its authority decided on the ledger row (§20). `create_work_list`
makes its creator's read and act on the list it created (KF-ADR-0044). Any other act makes only its
actor's read on an observation or artifact it created, capped at that record's classification.
Before this, any act's transaction could write any grant, to anyone: a caller that bypassed the
dispatcher could record a note and grant itself organization-wide `act` beside it. "It created" is
read from the record: it was created by this actor in this act's transaction. So that this cannot be
forged, the facts it rests on are permanent on the application's logins: a record is created at its
transaction's start, and its `created_by`, `created_at`, `object_type` and `organization_id` never
change. Until now an act could rewrite `created_by` on any record it could see. A later act, or one
that rewrote who created a record, is refused; only `grant_access` grants an author read again once
it is revoked.

**REQ-280.** When a person's act creates an observation or an artifact that no grant of theirs
reaches at its classification, the same act SHALL record a read grant on that record to that person,
capped at the record's classification and revocable like any grant; it SHALL NOT record one on a
record that gathers other records. A person SHALL NOT create a record above what they may read, and
SHALL be told so in words.

**REQ-281.** The database SHALL refuse an access grant recorded by an act other than `grant_access`,
except the creating act's grant to its own actor on the record it created in that act: read at the
record's classification on an observation or artifact, or read and act on a work list. On the
application's logins, who created a record, when, as what type and in which organization SHALL NOT
change.

## 19. Explaining a denial

A denial that cannot be explained is indistinguishable from a bug, and it teaches people to ask
an administrator rather than to understand the model.

`explainAccess` returns the policy path: which grants were considered, which reached, and where
the chain ended. It is exposed at `GET /objects/:id/access?person=&capability=&action=` and it
answers "why can't this person see this" with the exclusion that caused it rather than with a
boolean. The path walks the same steps the permitted set applies, in the same order —
organization membership, the principal-kind bar (a service actor asking for `act` is denied by
`service_actor`, §21), clearance, classification, grant coverage, exclusions, holds — and, given
`action=`, the separation-of-duty rule for that action (§23). The caller must be able to see the
object; otherwise the answer is not found, so asking about a colleague reveals nothing the asker
could not already read.

**KF-SAS-RQ-042.** The system SHALL be able to explain any access decision as a path ending in
the specific grant, exclusion, principal-kind bar or separation-of-duty rule that determined it.

## 20. Institutional acts and the act capability

Not every action is equal. Some change what the organization asserts: authorize, approve, grant,
revoke, allocate, issue, publish, supersede, deprecate, annul, make-effective, resolve.

An action type may declare `requires: act` in the ontology, carried into
`registry.action_type.requires_capability`. Which do is `ontology/action-types.yaml`'s to say, and
how many there are in all is in [`generated/measurements.md`](../../generated/measurements.md);
this document counts neither (§103.3), having stated a figure for the first until `0.1.0-draft.8`
that the ontology had long outgrown. For those,
the dispatcher requires a live `act` grant reaching every target — or the organization — before
the act is applied, through `org.act_grant_reaches`, over the same view the read side uses.
A refusal is `act_not_granted`, surfaced as HTTP 403.

**The database asks the same question on the ledger row** (`20260924000100`). Once an action row
had to name the sealed principal (§17), a compromised API could still write one crediting its
principal with an act that principal had no authority to perform. The trigger
`action_requires_act_authority` on `core.action` refuses it, through the same
`org.act_grant_reaches`, over the row's own `target_ids`, as the invoker, so row-level security on
every grant source applies exactly as it did to the dispatcher a moment earlier. It is the same
decision taken twice, not a second implementation that could disagree. The dispatcher's check
still runs first, because its refusal carries a message a person can act on; the trigger is for a
caller that did not go through it. `tests/database/act-authority.test.ts` plants both refusals.

The check runs **after the targets are locked**, because a check against a target set that could
still change is a check against nothing.

Other actions remain role-only. The distinction is what makes "institutional act" a mechanised
category rather than a description.

**KF-SAS-RQ-043.** An institutional act SHALL require a live act grant reaching every target or
the organization, checked after targets are locked.

**KF-SAS-RQ-044.** Which actions are institutional SHALL be declared in the ontology and carried
into the database, not encoded in application control flow; the database consults that
declaration itself, and does not rely on the application to have done so.

**KF-SAS-RQ-238.** The database SHALL refuse a ledger row for an institutional act that no live
act grant covers, or whose actor is a service actor, using the same coverage function the
dispatcher uses.

## 21. Service actors

Scheduled work has to act as somebody. The alternatives are worse than the problem: a shared
human account destroys attribution, and a path around the dispatcher destroys everything.

ADR 0020 declares a service actor as a person of kind `service`, with an organization-scoped
role and a clearance ceiling, created by a recorded act. It authenticates by holding a
permission-checked key file on the host. It goes through the same dispatcher as everybody else.

And it is barred from institutional acts. Whatever grants reach it, the dispatcher refuses any
action declaring `requires: act` to an actor whose `person_kind` is `service`, by name and with
a message that says why, and since `20260924000100` the database refuses the ledger row as well
(§20). A service actor does routine work under authority somebody granted; it
never authorizes, approves, grants, allocates or resolves.

`person_kind` is a database column and deliberately **not** an ontology field, because `person`
is an R01-preserved type and adding a field to it would be redefining an approved semantic.

**KF-SAS-RQ-045.** Scheduled and automated work SHALL act as a declared service actor through
the same write path as a human, and SHALL NOT have a privileged path around it.

**KF-SAS-RQ-046.** A service actor SHALL be refused every institutional act, regardless of the
grants that reach it.

## 22. Human-only acts

No automation performs these. They are listed here because a list in one place is auditable and
a convention is not.

1. Approving and signing a schema pack.
2. Allocating an identifier.
3. Accepting a document, transferring a Source Holder, releasing a regulated model.
4. Accepting cutover.
5. Accepting an architecture decision record.
6. Resolving a schema-pack defect.
7. Approving restricted-data use.
8. Changing key custody or a provider allowlist.
9. Authorizing PHI admission — which, per §8.5, is a decision to refuse.
10. Accepting a revision of this specification (§94.2).

Two of these are mechanised today: the service-actor bar (§21) enforces the institutional-act
class in the database, and the pack-drift conformance test states in its own source that signing
is human-only and cannot be discharged by any automation in it. The rest are enforced by the
authority model and by review.

The link between this list and the action vocabulary is asserted rather than assumed:
`tests/conformance/human-only-acts.test.ts` maps every item to the action types that perform it,
or says why none does, exhaustively against this section, and requires every one of those action
types to declare `requires: act` — so each is refused to a service actor by the dispatcher and by
the database. Until `0.1.0-draft.8` one did not: `change_document_source_holder`, item 3's
transfer of a Source Holder, was role-only.

A change that makes one of them automatic is a change to the authority model, not a convenience.

## 23. Separation of duty

Some acts must not be performed by whoever performed the act they judge. The dispatcher enforces
a declared map: issuing an acceptance is separated from the work execution it accepts, accepting
a work package from the work package, approving an invoice from the invoice, approving a
qualification pack from the drafting of the revision it approves (§24A). A violation is refused as
`separation_of_duty`.

**KF-SAS-RQ-047.** Where an act judges the product of another act, the system SHALL refuse it to
the actor who performed the act being judged.

## 24. Identity at the edge

**The provider says who. The database says what.**

An OpenID Connect provider authenticates the person and issues a token. The token's audience is
checked. The subject is then looked up: an identity not linked to a person in this system is
refused as `unknown_subject`, which is the refusal working, not a fault. Everything after that
— which roles, which clearance, which grants, which acts — is answered by PostgreSQL.

**Presence is attested by a separate process** (`20260924001000`). PostgreSQL cannot verify an
RS256 token — pgcrypto has no RSA — so until then `core.bind_principal` believed any real person
the API named, and a fully compromised API could act as anyone with their real authority.
`apps/attestor` (`kf-attestor`) now verifies the bearer token exactly as the API did — issuer,
audience, RS256 only, expiry, keys over TLS — resolves the subject, and calls
`core.issue_attestation` under the `kf_attestor` login, which the API does not hold. The database
stores a digest of a random secret against the person, assignment, organization and ceiling,
expiring at the earlier of the token's own expiry and sixty seconds; the API carries the secret for
the request and presents it to every `core.bind_principal`. An application bind without a current
matching attestation is refused as `not_attested`, answered HTTP 401. Where a person named no
acting assignment — a capture gesture (§8A) — the API asks the attestor to derive it, and the
attestor, which has just verified that person's token, looks up their live assignments through
functions only its login may call (`20260925090000`): their only one, or a refusal listing them.
The web application's context picker is answered the same way: `GET /session/contexts` asks the
attestor, with the bearer token alone, for every live assignment the token's own person holds in any
organization (`20260926120000`), grouped by organization under its legal name, never naming an
organization they hold nothing in. Any `x-kf-*` header the request carries is dropped, so nothing in
it can name another person or organization; each organization is then described under the person's
own bound context there, and one that cannot be — its clearance or assignment refused — is listed
with the refusal and no assignments. The route chooses nothing; the API validates every context the
web application keeps, whether the person selected it or the web application proposed the only one
they hold (§24B).
Both processes run from the same installed release under `/opt/kf`, so the protocol between them
is promoted as one artifact (§86).

The attestation is reusable within its life rather than consumed, and the reason is stated so it is
not mistaken for an oversight: a compromised API sees every token passing through it and can have a
fresh attestation issued for any of them until that token expires, so the replay window is the
token's lifetime either way. What the attestor closes is the step that mattered — the API can no
longer bind a person who has not presented a valid token to it within one token lifetime. That
lifetime is at most 300 s, and not merely by the shipped realm's default: commissioning's
`identity_provider_policy` check refuses a realm whose access-token lifespan, or any client's
`access.token.lifespan` override, exceeds `MAX_ACCESS_TOKEN_LIFESPAN_SECONDS`, because that
lifespan is the replay bound. The database still trusts the attestor's verification; an attacker
holding both processes is back to the earlier position, and threat model open item 6 records that.

**An attestor that cannot be asked is an outage, not a refusal.** When `kf-attestor`'s socket is
absent or refuses, when it does not answer within five seconds, or when it answers 5xx, every
bearer request is answered HTTP 503 `attestor_unavailable` and binds nobody. There is no
in-process fallback outside the `development` profile — a fallback would be the API attesting to
people itself, the separation this exists to keep — and a token the attestor did refuse is still
401. `apps/api/src/app.test.ts` and `tests/permissions/attestor.test.ts` plant both.

**An agent acts for a named human on a delegated token** ([ADR 0035](../decisions/0035-an-agent-acts-for-a-named-human.md),
accepted 2026-09-24; `20260925100000`). The agent obtains a token by OAuth 2.0 token exchange whose `sub` is
the person and whose `azp` is the agent's client; because Keycloak 26.4 emits no `act` claim of
its own, the realm's mapper on the agent client stamps `act.client_id`, and the attestor requires
it to equal `azp`, one level deep. `core.issue_attestation` accepts only a client that is a live
row of `org.declared_agent` — written only over the owner credential, by `kf declare-agent` — and
refuses a declared agent's token that carries no `act`, so an agent whose mapper was removed
cannot pass as the person; either is `undeclared_agent`, HTTP 401. The bind seals the agent, and
a trigger writes `core.action.agent_participation` from the seal over whatever the application
supplied. The act stays the person's: actor, role, clearance and grants are theirs. An agent never
passes step-up: an exchanged token carries no `auth_time`, and step-up fails closed without one.
Commissioning limits token exchange to clients that stamp their own `act`. KF-SAS-RQ-204 is
implemented by this; §100.19 is closed.

A declaration is a row, not a chained act, and that is the owner's judgement recorded rather than
an oversight: declaring an agent targets no record and belongs to no organization, so there is
nothing for a ledger row to target. The row carries its own decider, reason, login and time;
rows are never deleted, and a withdrawal is the one change a row accepts. The canonical export
leaves declarations out, so they are re-declared after an import (§100.33).

The web boundary has two identity profiles and they never fall back into each other. A
`development` profile may explicitly enable a fixed non-authoritative identity. The `dogfood`
profile refuses that path entirely and requires verified OIDC identity plus a database-backed
role assignment; `KF_ALLOW_FIXED_IDENTITY=1` cannot enable it there. Locally, `pnpm dev:dogfood`
runs the `dogfood` profile — the attestor first, then the API and the web application, each on its
own database login — with no owner SQL typed by hand, once `pnpm dogfood:logins` has written those
logins' connection strings owner-only; so the profile that serves records is the one exercised in
development too.

**KF-SAS-RQ-048.** Authentication SHALL establish only the subject, and every authorization
question SHALL be answered from recorded state in the database.

**KF-SAS-RQ-049.** A deployment profile that permits fixed non-authoritative identity SHALL be
distinct from every profile that serves records, and SHALL NOT be reachable from one by
configuration.

**KF-SAS-RQ-235.** The database SHALL bind a person for the application's login only on a current
attestation, issued through a login the application does not hold by a separate process that
verified that person's token, and valid no longer than that token.

**KF-SAS-RQ-240.** Where the attesting process cannot be reached or cannot answer, a request
bearing a token SHALL be refused as unavailable and bind nobody, and outside a development profile
the application SHALL NOT attest a person itself as a fallback.

**KF-SAS-RQ-241.** Commissioning SHALL refuse an identity provider whose access-token lifetime,
realm-wide or for any client, exceeds the attestation replay bound.

### 24A. Qualification

**Built for milestone M5, and the decision is still proposed.** This section states the design
[ADR 0038](../decisions/atoms/KF-ADR-0038-qualification-is-evidence-against-a-versioned-pack.md)
proposes. It was specified before it was built so that the design could be reviewed first, and it
was then built ahead of hosting, as ADR 0040 resequenced it: two record types and their acts in the
ontology, `20261007400000` in the database, and `@kf/qualification` (§100.41, closed). ADR 0038
awaits the owner's acceptance.

The Fabric can say what a person *may* do — engagements, role assignments, grants, clearance. It
cannot say what a person has shown they are *ready* to do, against which requirements, on what
evidence, or what they are missing after a procedure changes. The only qualification it records
is a supplier's. Bringing a person in so that they contribute correctly and within bounds is the
reason the Fabric exists, and nothing in it models that.

**The protocol is one, and roles are data.** Every person, in every role, follows the same five
stages: Read-In (what have I joined), Role Read-In (what is my place in it), References (where
authoritative truth lives), Execution (how work moves here) and First Contribution (bounded,
useful work through the normal system). Stages are sections, not waiting rooms; only a genuine
prerequisite orders them. No evaluator, route, view or policy branches on a role or a job title. A
role differs only in its pack.

**Qualification is the primitive, and onboarding its first use.** The same mechanism serves a new
hire, a promotion or transfer (the missing requirements only), a procedure change (the affected
people, for the changed requirement only), a return after absence and a narrow contractor scope.
There is no separate onboarding workflow.

**Two record types, as designed, and nothing else new.** A *qualification pack* is a controlled,
versioned declaration of requirements for a scope, composed by an explicit list from a common part,
a role part and any scope part, a requirement shared between parts being satisfied once. It
references resources by identifier and revision and copies none, and approving one is an
institutional act (§20). A *qualification record* holds one person's qualification for one scope:
the exact pack revision assigned, the evidence credited against each requirement and who credited
it, the acceptance decision, and its supersession or withdrawal, under a state machine in the
pattern of the supplier's. People, engagements, assignments, grants, documents, artifacts, test
executions, decisions and warrants are referenced, never duplicated.

**What is checked is a requirement, not a document.** A requirement states the outcome that must
be true, its scope, the resources that help, the evidence that counts and who may accept it. A
document is a resource: opening it establishes nothing unless the requirement names
acknowledgement as its outcome. Evidence is credited in one of three modes — **acknowledge**
(received and reviewed), **locate** (knows where the authority is and when to use it) and
**demonstrate** (an accepted artifact or observed action shows it can be done) — and a mode is
never upgraded: acknowledged is not demonstrated, and one task does not imply an unrelated one.

**The test is real work.** Execution and First Contribution are normally one bounded Warrant
(§66), or another existing record where that is the work. Not a work order: a work order authorizes
an external party under an engagement and carries commercial acceptance, and qualification must not
invent a contractor to reuse it. The reviewer who accepts the work, holding the authority the
requirement names, credits the evidence in the same act; when every requirement is evidenced the
record closes under the pack's standing rule, and a separate approval exists only where it
authorizes something different. Evidence already accepted elsewhere is credited against an
equivalent requirement. A title or a résumé is not evidence.

**Qualified, authorized and operational are separate facts.** Employment and appointment remain
engagements and role assignments; authority remains grants (§18); qualification is evidence of
readiness and grants nothing. An action that genuinely needs a qualification declares it, and the
database checks it at the moment of the act, beside act-grant coverage, as it checks authority
(§20); an action that declares none is not checked. A refusal names the missing requirement.

**A record is pinned; currency is computed.** A record keeps the pack revision and the evidence it
was decided on. Whether it still satisfies today's pack is a separate, computed question. A
requirement revision declares its behavioural impact, and only one that changes required behaviour
creates a gap, for the people whose scope it touches; a formatting change, a moved document or a
clarification creates none. A missing specialised requirement restricts only the action that needs
it. Renewal needs a stated reason; there is no calendar reset.

**The rules against bureaucracy are rules.** A mandatory requirement names what becomes unsafe,
unauthorized or unreliable without it, or it is optional reading. An unavailable resource or
reviewer is a blocker on the organization and never the person's failure. A waiver cannot turn
missing evidence into demonstrated competence. Time on a page, forced watch duration and
monitoring are not evidence. An assistant may explain, assemble and check that fields are present;
it never infers competence and never grants anything.

**A pack is approved by someone who did not draft it.** Approving a pack revision judges its
drafting — whether its requirements are the right ones, their consequences true, their resources
the authoritative ones — so it is refused to the person who drafted that revision (KF-SAS-RQ-047):
by the act's precondition and the dispatcher's declared map (`separation_of_duty`) and, beneath
them, by the database (`KF-QUAL-005`, `20261225022923`). Another person holding the act over the
organization approves it. A pack that is superseded is still approved by the act that writes its
new revision, and an organization of one person cannot approve a pack at all; both are recorded
as the owner's decisions (§100.95).

**The pages.** `/qualification/packs` lists the packs the reader may read, each with its standing
and who drafted and approved it (`GET /qualification/packs`). `/qualification/packs/<id>` shows one
pack: every revision with its drafter and approver, what its newest revision requires in words —
the resources and scope by title — and Approve where the dispatcher's own preflight offers it to the
reader and they did not draft it; to its drafter it says that someone else approves it. An approved
pack offers Assign there: the person and their contact found by name and picked
(`assign_qualification`). `/qualification/packs/new` drafts a pack by choosing: roles in words,
resources and scope found in the reader's own search and referenced at the revision the API reads
for them (`GET /qualification/packs/references`), gated acts and what comes first ticked, keys
derived from the title; the pack validator's problems are said in words, and the document is sent
but never shown. A record whose pack closes on acceptance offers Accept, on its page, to a holder of
the pack's acceptor role once nothing mandatory is missing, never to its person.

The person's "Start Here" view is generated from the record, the pack and the evidence, never
edited separately. As built it is not a projection of §59's closed grammar: it is a generated,
digest-bound view of its own kind, `kf-start-here-v1`, whose digest covers everything it shows
(`packages/qualification/src/start-here.ts`). A qualification record is confidential: the person, their named contact
and the crediting reviewers read it, and others learn only the applicable scope and current
eligibility, through the ordinary grant path.

**KF-SAS-RQ-254.** Qualification SHALL follow one protocol for every person, and no evaluator,
route, view or policy SHALL branch on a role or job title; a role SHALL differ only in the
qualification pack assigned to it.

**KF-SAS-RQ-255.** A qualification requirement SHALL state the outcome that must be true and the
evidence that counts toward it; a document SHALL be a resource of a requirement, and opening it
SHALL establish nothing unless the requirement names acknowledgement as its outcome.

**KF-SAS-RQ-256.** Evidence SHALL be credited as acknowledged, located or demonstrated, and a
credit SHALL NOT be upgraded from one mode to another, nor one task taken as evidence of an
unrelated one.

**KF-SAS-RQ-257.** The reviewer who accepts a piece of work SHALL credit the evidence it provides
in the same act, and a separate approval SHALL be required only where it authorizes something
different.

**KF-SAS-RQ-258.** Qualification SHALL NOT grant a permission, and a permission SHALL NOT imply a
qualification; the database SHALL enforce a qualification only for an action that declares it, at
the moment of the act, and its refusal SHALL name the missing requirement.

**KF-SAS-RQ-259.** A revision of a qualification requirement SHALL create a gap only when it
declares a change to required behaviour, and then only for the people whose scope it touches.

**KF-SAS-RQ-260.** A mandatory qualification requirement SHALL name what becomes unsafe,
unauthorized or unreliable without it.

**KF-SAS-RQ-261.** An unavailable resource or reviewer SHALL be recorded as a blocker on the
organization, and SHALL NOT be recorded as the person's failure.

### 24B. The experience

**Built, milestone by milestone, and the decision is still proposed.** This section states what
a person and an agent experience, as
[ADR 0040](../decisions/atoms/KF-ADR-0040-the-experience-scope-is-the-product.md) records the
owner's decisions of 2026-10-06. It was specified before it was built, so that the application
could be checked against something, and §100.46 to §100.53 recorded each part against the
milestone that would build it. Each is now closed:

- **Built for agent submission, the verification policy and Needs you (M2,
  `20261007100000`):** the KF MCP server, `kf-mcp`; the closed list of acts an agent may write;
  `core.verification_policy` and its third basis, `verified_by_policy` (§48A); proposals of
  institutional acts; and `GET /needs-you` (§100.46, §100.47).
- **Built for scope as the product (M3, `20261007200000` and `20261007200100`):** roles as
  composable presets projected into `org.effective_access_grant` with their role path; the
  organization overview as a record; the master-document page; one dashboard layout; the density
  setting; and phone width (§100.48 to §100.50).
- **Built for the agent at home (M4, `20261007300000`):** the in-app agent, routed by the
  classification of its context under `core.model_routing_policy`; the daily digest and the
  urgent push, `kf-notify@` (§100.51, §100.52).
- **Built for joining (M5, `20261007400000`):** qualification (§24A), `kf invite` and Start Here,
  which is the first panel of the dashboard while a person's qualification is open (§100.41,
  §100.53).

What each milestone left open is a §100 entry of its own (§100.45 and §100.54 onward), and ADR
0040 awaits the owner's acceptance.

**Scope is the product.** The Fabric gives every person and every agent exactly the knowledge
their grants entitle them to, as one living document, and every contribution flows back into the
same record and becomes trusted when someone with authority verifies it. Everything in this
section is that sentence applied to a surface. The primary users, in order, are the owner, then
engineers, then invited people who must be brought in to contribute. Agents are first class
throughout.

**Two surfaces, one record.** A person works through an agent that reads and writes the Fabric
over a KF MCP server, and through the web application, which is the home screen and holds an
agent of its own. Both dispatch the typed acts every other surface dispatches (§8A, KF-SAS-RQ-203).
Neither has a private path to storage.

**One dashboard, scoped by grants.** Every person sees the same layout: the overview, their master
document, Needs you, Work in flight, Recent record, and People & qualification. A panel shows what
the viewer's grants reach and nothing else. An empty panel collapses, and a person whose
qualification is open sees Start Here first. There is no screen per role or title, for the reason
§24A gives for qualification: a fork per title is maintained by nobody.

**A master record is scope, compiled.** A person's master document is their master record (§57)
and has no other input. The living organization overview and any handwritten handbook are ordinary
records, and they reach a reader only through that reader's grants. Granted nothing, a person
receives a master record and no overview. Granted the overview, they receive a master record that
includes it. The overview is generated from the record, every statement linking to its source.
It is evaluated over the reader's own corpus as every projection is (§59), so a statement drawn
from a record the reader cannot see is withheld and counted, never shown.

**The master document reads as one document.** It opens with a title block: whose view, as of
when, how many records it covers, and how many are withheld, as one count (ADR 0037). Its contents
are by subject, not by record type: the company, then each product, then each project, and under
each the parts one projection definition sets, `master_document` — purpose, current state,
requirements, design and decisions, risks, verification, open issues, documents and people, and
the remainder every definition has (§59). A record goes under the product or project its typed
fields and relations lead to, by a declared table of links read under the reader's row security;
a record no link leads from, or whose only parents the reader cannot read, is the company's, and
a parent the reader cannot read is never named. Every record shown is a citation — a link, its
kind and state in words, whether it is verified, by whom when the reader may read the verifier,
its revision and its date, and what its authors wrote — and every one is read again live, so a
record whose grant was revoked after compiling is counted and not shown. Open items stand first in
their part and are marked, as is what waits on the reader. Above the definition's member budget
the outline is refused, not truncated, and the document is read by kind instead (ADR 0014). This
is [ADR 0045](../decisions/atoms/KF-ADR-0045-the-master-document-reads-as-a-document.md). What
changed since the reader last read is marked in place — new, changed, added to their view — against
a cursor their own browser keeps, one per person and organization; the server records no reading,
and what left their view is one count. The whole document downloads as one Markdown file, escaped,
every citation an absolute link back, or as one PDF rendered by pandoc and pdflatex under the
document parser's hardening and a process-group cap; above the budget the download is refused
(413), not cut short.

**Roles are composable presets of scope.** A role is a preset: assigning it grants its scope, so
an engineer receives the engineering documents and a CEO what a CEO's master document should hold.
A role may include other roles, and inclusion is a directed acyclic graph the database keeps
acyclic. Assigning a role projects its scope, and the scope of every role it includes, into
`org.effective_access_grant`, the one view every read and write consults (§18). A role is
therefore not a second access mechanism, and an explanation of access (§19) names the role path
by which a grant arrived. Until M3 `org.role` was a flat list of names with no preset and no
inclusion; the model change is `20261007200000` (§100.48, closed).

**Agents submit; authority verifies.** Anything an agent writes, from the in-app agent or over MCP,
is the named person's act with the agent's participation recorded (§24, KF-SAS-RQ-204). It enters
unverified (§48A) and becomes trusted when a person with authority verifies it. By default this
takes one click, from Needs you or on the record's own page: both dispatch the same
`verify_record` at `reviewed_individually`, naming the version the person read. A record page
offers the button only to a person the act would accept, and tells anyone else why in words: they
added the record, or an agent added it for them; they do not act with the verifying authority; or
they are an agent. The page's offer is read from the act's own checks
(`GET /objects/:id/verification`), and the act still decides on the click. An organization may set a verification policy, per record kind
and per declared agent, under which a record is verified on arrival once the organization trusts
that agent for that kind. The default for every kind and agent requires a person. Setting a
policy is an attributed act, and a record verified under one says so, naming the policy, as
KF-SAS-RQ-231 requires a bulk promotion to say so. An institutional act (§20) is outside every
policy: an agent may propose one, which waits in Needs you, and only the explicit confirmation of
the person holding the authority performs it.

**The in-app agent answers from the record and drafts into it.** It answers by retrieval over the
reader's corpus (§64A, §64C), citing every record it drew on and stating how many were withheld
(§64B). Asked to record something, it fills the same form, with the same fields, a person would
fill, and the person commits it with one gesture. A capture may later be committed without that
gesture under the person's own setting. An institutional act never is.

**Controlled knowledge does not leave the host to be answered.** KF-SAS-RQ-218 keeps controlled
content from leaving the host to be embedded. Generation has the same exposure, so the same line
applies to it. Content classified `confidential` or `restricted` (§16) is answered only by a model
on the host — LAMU — and is never sent to a provider's model, with no fallback. Content classified
`public` or `internal` may go to a provider where the organization's configuration permits. The
highest classification in an answer's context decides, and every answer names its backend.

**The reader's own computer is where the reader reads.** A model the reader runs on the computer
they are using — Ollama, LM Studio, later LAMU — is a third kind of backend, `reader_device`
([ADR 0046](../docs/decisions/atoms/KF-ADR-0046-ask-is-answered-on-the-readers-own-computer.md)).
The reader's browser reaches it at a loopback address (`127.0.0.1`, `localhost`, `[::1]`). The
server never reaches it, and refuses any other address before reading anything (`KF-ROUTE-006`).
It is neither the host's model nor a provider's, so the provider ceiling does not govern it: it may
be given whatever the reader may read, because the page already shows that text to the reader on
that same computer. Retrieval stays on the server. For each question the web application reads the
context as the person, under current authority, and each read is recorded as a disclosure naming
the reader's computer (§64C). The browser receives that turn's prompt only, never the corpus, and
with it a signed, single-use turn token naming the reader and the sources served. The browser
returns the model's text with the token. The server refuses a token that is forged, altered,
expired, someone else's (`KF-CHAT-003`) or already used (`KF-CHAT-004`). It checks every citation
against the token's sources (`KF-CHAT-002`). It seals the answer at the reader's ceiling, not at its
sources' label: the text came from the browser, and uncited text beside valid citations can hold
anything the reader can read, so the ceiling is the one label KF can vouch for. Ask
uses the reader's model when one is saved on that device and answers. Otherwise it uses the
organization's path above, and then search, saying why. A phone has none. Drafting stays on the
organization's path.

**Notifications are quiet by default.** A daily email digest lists what needs the person, and an
immediate ntfy push is sent only for an urgent item: a person blocked on the organization, a failed
alert, or an act someone is waiting on. The push shares the path the operational alerts use
(§87). Each person may set their own push destination, which is stored sealed (§100.57), on
`/settings/notifications`, where they also turn the digest and the push on or off; a server that
cannot yet send a push or an email says so there in words rather than offering it. A
notification leaves the host, so it names the item and links to it, and carries no record content
the preceding paragraph would keep from a provider.

**A person need not be technical.** The owner's direction of 2026-10-16: the people KF serves
expect to click, sign in and get what they need, and never see a terminal, an identifier or a
policy paragraph. A person who holds exactly one live assignment, in one organization the API can
describe, is not asked to choose: the web application proposes that assignment at their clearance
and keeps it only if the API confirms it as it confirms a selection; anyone holding none, several,
or one the API refused chooses, and every person can change their context. Every page names the
signed-in person, their role, their organization and the highest classification they can see, in
words; identifiers are shown only on request. Home leads with one box that searches the person's
records and, where a model is configured, answers from them, citing every record used and counting
those withheld; where no model is configured it says so and searches. Search shows each result's
title, kind, state, verification, last change and a passage of its text; how the list was ranked
is available on request, and the count of matching records the person may not see is always shown.
A person may add any file, or a whole folder, without describing it as a controlled document
(`/add`): each file is one ingest act, accepted or refused on its own, and its row says where it
is — waiting, adding, added, already here, or not added with the reason in plain words; the
refusal's code is kept for support and never shown. A file whose exact bytes are already a record
the person may read is answered "already here" and added by nobody again, so a folder chosen again
after a failure adds only what is missing, and a file the server could not be reached for is
offered again with one button. A folder's hidden and system files are left out and counted; the
limits (10 MB a file, 1,000 files at a time) are stated on the page, and on an iPhone or iPad,
where no folder can be chosen, the page says to choose several files at once from Files.

**No page is a dead end.** The owner's rule for the first release: no page in the navigation is a
stub, a dead end, a raw error or a data dump. Service status answers in words whether the service
is working, when the last backup finished, when the activity log was last signed and whether
search can find every record, from the readiness the API measures as the page is asked for; every
check is listed by its plain name on request, and what one measured is shown only to a signed-in
person who asks. Search's kind and state are chosen from lists, the states those of the chosen
kinds. Model training runs lists the runs the reader may read, newest first, each a link to its
page (`GET /ml/runs`: the runs' external references and when each was recorded, under row
security). A project's history says what was done in words and who did it by name (`GET
/objects/:id/history` carries each actor's name where the reader may read the person); the
record's id and each change's digest are under Technical details. `apps/web/e2e/house-rule.mjs`
is the rule as a check: nothing a person can see holds a raw id, a digest, a snake_case code, an
error or JSON, and no page scrolls sideways at 390 px. `done-when-live.test.mjs` walks every page
in the navigation with it against the Véracier stack.

**One click on a workstation.** A person on a workstation obtains their own organization's
Knowledge Fabric by one install step and one click (`pnpm kf:install-launcher`,
`docs/workspace.md`). A loopback-only page, reachable only with a per-start token, takes the
organization, their name, username and password, and creates the organization, the person, their
identity-provider account and a `technical_authority` assignment cleared to `confidential` through
the bootstrap-tier commands; the password goes only to the identity provider. The workspace runs
under its own compose project, ports and state directory, and reset deletes only those. Files added
at setup are each an attributed `POST /ingest` act, under the deny list and content scan `kf ingest`
applies, and each refusal is reported by its code. A packaged installer for Windows or macOS is not
built (§100.73).

**A phone reads, verifies and captures.** At phone width a person can read the dashboard and
records, verify from Needs you, capture text, a photo or a voice note as an observation (§8A), and
talk to the agent. Heavier work is designed for a desktop and still works on a phone.

**It installs as an app.** From Edge on Windows (the manifest) and from Safari on an iPhone (Add to
Home Screen: the 180-pixel touch icon, the app's title and the ordinary status bar,
`appleWebApp`), Knowledge Fabric opens as an app of its own; **Install the app**
(`/help/install`, open to anyone) says how on each. The installed app is the same site in its
own window and keeps nothing for offline use. Whether signing in from the installed iPhone app
returns into it, with the identity provider on another port of the host, is not proven (§100.84).

**A record shows its file.** A record that is a photo shows the photo, fitted to the screen, with
the record's title as its alternative text; one that is a voice note plays in the page. Both are
read through the source route a download uses, as the signed-in person and never from a public
address; that route names the media type, shows photos, recordings, PDFs and plain text in place
only when asked, and answers a single byte range, without which Safari on an iPhone plays no
recording. A format the browser cannot show (a HEIC photo on Edge) is replaced by a sentence
saying so beside the download. A file whose text the Fabric reads shows the text read from it,
labelled as machine output, or says plainly that its text could not be read and that search finds
it by its name only. Its media type, digest and revision label are shown on request, under "File
details".

**It reads as a document.** Reading views are set for reading. Lists are dense where a person
scans them. Verified, unverified and withheld are shown by form, not by colour alone. A density
setting makes any view extremely compact, and changes presentation and nothing else (§81).

**Every record page reads alike.** A record's page, and a controlled document's, shows whether it
has been checked by the same chip, its history as sentences naming who acted, and Verify, which
works at phone width as from Needs you. No act is listed as text: an act is a working control or
is not on the page, and a kind whose controls live on its own page (a controlled document, a
project, a qualification record) links there. A refusal is reported by its code in words, never
by the API's message.

**Joining is being granted scope, then qualifying.** An invitation leads to sign-in and then to
Start Here, the view generated from the person's qualification record that §24A and
[ADR 0038](../decisions/atoms/KF-ADR-0038-qualification-is-evidence-against-a-versioned-pack.md)
specify. The in-app agent is the guide, under §24A's rule that an assistant explains and assembles
and never infers competence or grants anything. The fifth stage is a small real Warrant. The
targets are understanding the project in the first hour and a first accepted contribution on the
first day. There is no onboarding system besides grants and qualification.

**People, in words.** The People page names the reader's role and what it grants, read or act, on
which record by its title, up to which classification, and the roles it includes; the Roles page
says the same of every role in the organization, counting a role's records where it holds more
than three of a kind and listing them, and why each was granted, on request. Every role in the
vocabulary is listed, one with no preset as granting nothing of its own. A person whose act grant
reaches the organization changes a role's preset on the Roles page: gives the role read or act on
the whole organization or on one record, found by a search under their own grants and picked by
its title, never typed as an id, and listed under that title once given, as search titles it
(a file without its path, an extracted text after its file), up to a classification chosen in
words; removes one of its grants; includes another role, or stops including one. Each takes a
reason and is one of the four institutional acts of ADR 0040 decision 4 (`grant_role_scope`,
`revoke_role_scope`, `include_role`, `exclude_role`), targeting the organization, so it applies at
once to every holder of the role and is recorded as that person's act. A change is offered only
where the dispatcher's own preflight of its act passes for the reader (`GET /roles/changes`),
never to an agent, and a refusal is said in words. The Roles page said until then that only the
owner changes a role; a preset never was the owner credential's, and no page offered its acts. The
People page lists the
invitations the reader may follow — their own, those they sent and those naming them as the contact — and
where each stands: waiting to be used, working through Start Here, qualified, or expired. Inviting
a person and assigning a role to one stay owner-credential acts (KF-SAS-RQ-236); the page shows
the owner's `kf invite` command on request and runs nothing. Start Here's evidence is found by searching the person's own records and
picked from what the search returns.

**KF-SAS-RQ-262.** Every person SHALL be shown the same dashboard layout, each panel SHALL show
only what that person's grants reach, and no panel, route or view SHALL branch on a role or job
title.

**KF-SAS-RQ-263.** A record written with an agent's participation SHALL be recorded as the named
person's act with that participation, and SHALL be unverified until a person with authority
verifies it or a verification policy in force for its kind and agent does.

**KF-SAS-RQ-264.** A verification policy SHALL be set per organization, record kind and declared
agent by an attributed act. In the absence of a policy, a person SHALL verify. A record verified
under a policy SHALL record that basis and the policy that applied.

**KF-SAS-RQ-265.** An agent SHALL NOT perform an institutional act without the explicit
confirmation of the person holding its authority, and no verification policy SHALL apply to an
institutional act.

**KF-SAS-RQ-266.** An agent that drafts a record for a person SHALL present the fields a person
would fill, and the record SHALL be written only by a gesture of that person or under a setting
that person made, which SHALL NOT reach an institutional act.

**KF-SAS-RQ-267.** A person's master document SHALL be their scope compiled, and an organization
overview or handbook SHALL reach it only as an ordinary record through that person's grants.

**KF-SAS-RQ-268.** A generated overview SHALL link each statement to its source record and SHALL
be evaluated over its reader's corpus, withholding and counting every statement whose source that
reader cannot see.

**KF-SAS-RQ-269.** A role SHALL be a preset of scope that may include other roles, the database
SHALL refuse an inclusion that forms a cycle, and assigning a role SHALL project its scope and its
included roles' scope into the one effective grant view.

**KF-SAS-RQ-270.** An explanation of access SHALL name the role path by which a grant reached the
person.

**KF-SAS-RQ-271.** Content classified `confidential` or `restricted` SHALL NOT be sent to a model
off the host, and where no on-host model can answer, the request SHALL be refused rather than sent
to a provider.

**KF-SAS-RQ-272.** Every agent answer SHALL name the backend that produced it, cite the records it
drew on, and state how many were withheld.

**KF-SAS-RQ-273.** Reading the dashboard and records, verifying from Needs you, and capturing an
observation SHALL work at phone width.

**KF-SAS-RQ-274.** Notifications SHALL be a digest, and an immediate push only for an item marked
urgent, and SHALL carry no record content above what a provider model may receive.

**KF-SAS-RQ-275.** An invited person SHALL reach Start Here, generated from their qualification
record, and joining SHALL require no mechanism other than grants and qualification.

**KF-SAS-RQ-276.** A density setting SHALL change only presentation, and every view SHALL be
usable at its most compact setting.

**REQ-277.** A model on the reader's own computer SHALL be reached only by the reader's browser at a
loopback address, SHALL be given only the prompt prepared for one turn from records the reader may
read under current authority, and every read for it SHALL be recorded as a disclosure naming the
reader's computer. Such a model is the reader's, not a model off the host in the sense of
KF-SAS-RQ-271, whose statement keeps its migrated text until this specification takes a version of
its own (§100.81).

**REQ-278.** An answer written on the reader's computer SHALL be accepted only with an
unexpired, unused turn token the server signed for that reader, and only if every citation names a
source the token carries. It SHALL be sealed at the higher of the reader's ceiling and its sources'
label, never at the sources' label alone, because the server did not write its text.

**REQ-279.** Where the reader's own model cannot answer, Ask SHALL answer through the
organization's model or with the matching records instead, and SHALL say so.

---
