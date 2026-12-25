---
format: openwarrant/1.0
profile: spec
part_of: doc:SPEC.md
summary: Interfaces, from docs/sas/KF_Software_Architecture_Specification.md.
---
# Interfaces

## 75. The HTTP surface

`@kf/api` exposes typed reads and typed actions. It holds no authority of its own: every write
is a dispatcher call, and every read binds the caller as a principal through
`core.bind_principal` with the attestation `kf-attestor` issued for that request (§17, §24). The
API names who is acting; the database decides whether that is anybody.

`tests/permissions/api-actions.test.ts` asserts the property that matters — **the API is not a
second way in.** Every refusal the dispatcher makes, the API makes, and nothing the dispatcher
refuses can be had through it.

The converse used to be claimed too — that the API makes no refusal the write path does not —
and the 2026-09-23 hardening made it untrue on purpose. The ingest surfaces refuse content that
must never enter (§48), a batch over its ceiling, and a sync over its limit; the action route
refuses an `effectiveAt` outside its bounds (§13); step-up refuses a money, release or
control-withdrawal act without a fresh strong authentication; the edge rate-limits. Each is an
**admission check on the request** — on what it carries, how much, when it claims to have
happened, how recently its bearer authenticated — and none grants, widens or substitutes for a
decision the write path makes. KF-SAS-RQ-150 is clarified in place to say exactly that. Its
identifier stands; the earlier wording was wrong about the design, not about a defect.

Notable reads: `GET /master-record` and `POST /master-record/compile`; `GET /objects/:id`, which
answers `409 master_record_stale` rather than compiling, and `POST /objects/:id/refresh` (§61);
`GET /objects/:id/access?person=`; `GET /documents/:id/source`; `GET /identifiers/:id`; the
signed public publication route; and the context source's `retrieve`, `read` and `revision`,
answered only on loopback and recorded as disclosures (§64C).

**KF-SAS-RQ-150.** The HTTP layer SHALL hold no authority of its own; SHALL permit nothing the
write path refuses; and every refusal it makes that the write path does not SHALL be an admission
check on the request — its content, size, stated time or authentication freshness — that grants
and widens nothing.

## 76. The command line

`kf` is the operator and ingestion interface. `kf ingest` drives the planner and the typed
document actions. `kf:grant-authority` performs the three acts that used to stand between a
verified token and a usable session — link the subject to a person, assign a role, grant a
clearance — as one command that records a real act and extends the audit chain. The assignment
ends at `--valid-to`, at most 366 days away and one year by default, and `--renew` ends the live
assignment now and records a new one (ADR 0036, §18); `kf:declare-service-actor` defaults the same
way, which partly supersedes ADR 0020's "nothing defaulted" for the end date alone.
`kf:revoke-identity` withdraws one: given the link's id, or its issuer and subject, and a
required deciding person and reason, it records a `revoke_external_identity` act extending the
audit chain, sets the link's `revoked_at` in the same transaction, and withdraws every attestation
the person holds, so "revoked" means the next request is refused. A link already revoked is
refused, not re-recorded, and the row is never deleted — who could sign in as whom is a fact an
investigation needs. One consequence is deliberate and worth knowing: `(issuer, subject)` is
unique whether revoked or not, so a revoked account cannot be linked again, and a person who needs
access back is given a new account. Until this command the runbook's answer was an owner typing an
UPDATE, the one change to who can sign in as whom that the record would not show.
`kf:declare-service-actor` declares a service person (§21), and `kf:declare-agent` declares or
withdraws an agent client (§24).

Two rules the CLI enforces because they are cheap there and expensive later: **no inline bearer
tokens** — `--token-file` only, refusing `--token` by name, `kf master-record` included — and
refusals printed verbatim before any credential or database is opened. The owner connection
string the administrative commands use is a secret like any other, read from the file
`DATABASE_OWNER_URL_FILE` names; an inline `DATABASE_OWNER_URL` is accepted only when `NODE_ENV`
is `development` or `test`. KF-SAS-RQ-151 is met as stated. Since 2026-09-23 a token file must also be
owner-only, read through the same `readSecretFile` rule as every other secret, and
`scripts/deploy/login-token.sh` takes a password from the terminal without echo or from an
owner-only file, refusing it from the environment. What the CLI writes is as sensitive as what it
reads: a master record written with `--out` is created `0600`.

**KF-SAS-RQ-151.** Operator commands SHALL accept secrets only by file reference, and SHALL
refuse an inline secret by name.

## 77. The schema pack

The pack is the versioned contract between this software and the domain specification. Nine
files under one manifest: five compiled from the ontology, three carried forward byte-for-byte
from R01, and a generated README.

The manifest is appended last and **does not list itself**, because a file cannot contain its own
hash — so verifying the manifest is a separate act, which is signing it.

The manifest carries the schema version, the document identifier, the status, what it supersedes,
the ontology source digest, the defects it corrects, and its `known_gaps`. The gaps are written
into the manifest and the README so that **approving the package is an informed act**.

Approval is human-only (§22). An approval records a digest over a canonical payload — the
manifest digest, the time, the approver's name, role and statement, the signing key id, and the
accepted gaps. The gaps are signed too, because an approval that committed to the manifest but
not to the gaps could be re-presented as though the approver had seen a shorter list.

**KF-SAS-RQ-152.** A release package SHALL carry its known gaps, and an approval SHALL commit to
the gaps as well as to the content.

**KF-SAS-RQ-153.** A package manifest SHALL NOT contain its own digest, and verification of the
manifest SHALL be a distinct act.

## 78. R01 preservation

Two guarantees, and the second exists because the first alone was unworkable.

**Preservation.** Every R01 type, edge, action and definition still exists, byte-identical. An
approved semantic cannot be redefined by an extension, ever.

**Declaration.** Every addition is named in a declared-additions list. A new type appearing
without being declared fails, so growth is recorded rather than absorbed.

The assertion used to be equality. Equality makes extension impossible, and an impossible check
gets weakened under pressure — which is how a conformance suite quietly stops meaning anything.

The mechanics are strict in ways worth stating:

- the golden files are **never patched**; divergence lives entirely in the compiler's output;
- recorded divergences are a fixed, **exhaustive** enumeration — three schema extensions and four
  R01 defect corrections — and any new difference, in either direction, fails;
- only two enum paths may widen, and each widening must be a strict **superset**, because
  swapping one token for another would otherwise pass as "the enum changed";
- every divergence must have a rationale that literally appears in the ontology source.

This is the mechanism that refused the registry un-pinning in §70.2.

**KF-SAS-RQ-154.** An approved definition SHALL be preserved byte-identically, every addition
SHALL be declared by name, and every divergence SHALL be enumerated exhaustively with a
rationale.

## 79. The registry pack

A second, separate pack for the identifier registry, under a different document authority
(`OH-DOC-000001-3`) and checked by a separate command, because the two are different authorities
and a single check would let one vouch for the other.

It carries five known gaps, including two rules that are honestly **not machine-enforceable**:
R13's readability rule is unenforced by the document's own wording, and R14's prohibition on PHI
and secrets in identifiers is only partially covered by a credential scanner, which finds
credential shapes and cannot recognise PHI.

**KF-SAS-RQ-155.** A rule that cannot be machine-enforced SHALL be recorded as such rather than
presented as enforced.

## 80. Generated artifacts

Ten artifacts under `generated/`: JSON Schema, vocabulary, state machines, JSON-LD context,
SHACL, OpenAPI, TypeScript types, the SQL registry seed, reference documentation, and the
projection definitions.

Deterministic by construction: there is deliberately **no wall-clock timestamp** in any artifact,
because a timestamp makes every build differ and turns the drift check into noise. The source
digest answers the same question better.

CI regenerates and diffs. A hand-edited generated file is an ontology change nobody reviewed.

**KF-SAS-RQ-156.** Generated artifacts SHALL contain no non-deterministic content, and SHALL be
verified by regeneration in continuous integration.

## 81. The web boundary

`@kf/web` renders projection results generically (§59) and carries two identity profiles that
never fall back into each other (§24). It holds no business rules and makes no authority
decisions; `@kf/ui` states the same constraint for its components.

**KF-SAS-RQ-157.** The presentation layer SHALL contain no authority decision and no business
rule.

## 82. Agent tools

Eight reads and one rehearsal (§32). Stated as an interface because the shape is the guarantee:
there is no general write tool, and adding one would be an authority change.

[ADR 0040](../decisions/atoms/KF-ADR-0040-the-experience-scope-is-the-product.md) is that change,
proposed, and built for milestone M2 (§24B, §100.46). The KF MCP server, `kf-mcp`
(`apps/mcp`), supersedes the paragraph above for an agent: nine tools — `search`, `read_record`,
`master_record`, `context_retrieve`, `context_read`, `list_needs_you`, `list_actions`, `draft_act`
and `submit_act` — over the HTTP API on the person's delegated token (§24), with no database
login of its own. Writes are the closed list `AGENT_ACTS` (`packages/domain/src/agent-acts.ts`),
each entry stating the fields a person would fill. No tool accepts a caller-supplied action type
(KF-SAS-RQ-020), and none performs an institutional act (KF-SAS-RQ-265): an institutional act is
only proposed, and the database refuses an agent performing one (`KF-AGENT-001`) or verifying
anything or answering a proposal (`KF-AGENT-002`).

[ADR 0047](../decisions/atoms/KF-ADR-0047-an-assistant-connects-from-the-app.md), proposed and
built, amends "no database login of its own" for the hosted server. `kf-mcp --hosted`, behind the
host's `/mcp`, serves many people, each by a connection token made in the app
(`/assistants`) and stored only as a hash; the token maps to the person's offline grant to the
declared agent client `knowledge-fabric-mcp`, sealed, from which the server mints the ≤ 300 s
delegated token the API takes (§24). Its one login, `kf_mcp`, selects, inserts and updates
`org.agent_connection` and `org.agent_delegation` and nothing else; every record it reads or
writes still goes through the API, so the tools, the closed write list and the person's reach are
the same as above. A revoked or expired connection is refused 401 on its next request.

## 83. Versioning and compatibility

The ontology carries a schema version, `1.2.0-draft.1` at this writing. The pack supersedes a
named predecessor. Digests are domain-separated by format tags — `kf-action-request-v1`,
`kf-projection-result-v2`, `kf-publication-v1` and the others §102 lists — so a format change is a
new tag rather than a silent reinterpretation of old bytes. `0.1.0-draft.8` exercised the rule
several times over: the audit chain's link became `kf-audit-link-v2` beside the `-v1` its recorded
links keep (§30), the projection result `-v2` (§59), the master-record payload and member `-v2`
(§58) and the document-parse receipt `-v2`, each recording per row or per manifest which format
it was computed under, so the old digests still verify as what they were.

**KF-SAS-RQ-158.** Every canonical format SHALL carry a version tag in its digest preimage, and
a format change SHALL produce a new tag rather than reinterpret existing digests.

---
