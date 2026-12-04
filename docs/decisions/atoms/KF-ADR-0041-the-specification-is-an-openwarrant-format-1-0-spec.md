---
schema: oh.war/atom/v1
adr_uuid: 01a24248-24f3-72cf-a8da-ead3a2e72295
local_alias: KF-ADR-0041
role: adr
jurisdiction: bound
order: 30
classification: public
status: proposed
decided: 2026-12-04
---

# ADR KF-0041: The specification moves from the SAS to an OpenWarrant Format 1.0 spec

- **Status:** proposed 2026-12-04
- **Decision owner:** the owner, in chat on 2026-12-04; recorded here by the technical
  authority's agent. The move is his decision; accepting the new specification is a separate act
  that is his alone (below)
- **Scope:** where KF's specification lives and in what encoding, what governs it, what the
  `sas` CI job checks, and what becomes of the SAS under `docs/sas/`
- **Builds on:** OpenWarrant OW-ADR-0032 (accepted 2026-10-16: OpenWarrant Format 1.0 is the
  standard, and the SAS becomes rationale) and OpenWarrant's docs/format/FORMAT-1.0.md at tag
  `v1.0.0-alpha.10` (commit `6f76a68ee`), the version CI builds `war` from

## Context

Until now KF's specification was the Software Architecture Specification,
`docs/sas/KF_Software_Architecture_Specification.md`, governed by digest through the revision
records in `docs/sas/revisions/`. Its newest revision, 0.1.0-draft.9, is proposed; the newest
accepted one is 0.1.0-draft.8.

OpenWarrant changed underneath it. OW-ADR-0032 made Format 1.0 the standard, and FORMAT-1.0
§15 item 13 says it in one line: "The SAS is rationale. Records cite ids, not `§`. A
repository's specification is `SPEC.md` and its parts (4.5)." §4.5 calls a specification under
`docs/sas/` a legacy encoding, and §14 says how one migrates: `SPEC.md` takes Purpose and Scope,
each top-level SAS part becomes one `spec/<area>.md`, and each §106 requirement row becomes a
`requirement` record `REQ-<n>` with the row's text as its `statement` and the old id as the field
`legacy.id`. "The SAS files stay where they are and stay accepted; the new specification is not
accepted until someone accepts it (Appendix C). A reader resolves an old id to the new record
through `legacy.id`, so existing citations and pins keep working."

The CI `sas` job had been red for weeks on one finding, `authority.actor-not-human` on
`docs/sas/revisions/0.1.0-draft.8.toml`: draft.8 was accepted at a terminal, and
`docs/authority/roles.toml` gives the owner no `ssh_principal`, so war cannot tie the acceptance
to a human signature. The owner-pending entry for it passed its `review_by` date, 2026-10-31.

On 2026-12-04 the owner decided, in his words: "move to the new spec format now. I am not going
to sign draft.8 because we shouldn't have to do that with openwarrant anymore anyways."

## Decision

1. **The specification is `SPEC.md` and its parts `spec/*.md`, OpenWarrant Format 1.0.** They
   were written by `war plan spec migrate --write` (war 1.0.0-alpha.10) from the SAS at revision
   0.1.0-draft.9, and nothing in them was reworded: `SPEC.md` (version `0.1.0-draft.9`, Purpose
   and Scope) and one part per SAS part, Part I to Part X.

2. **The layout is `SPEC.md` + `spec/`, not the master docs/work/spec/spec.md.** FORMAT-1.0
   revision 4 prefers the master, and the reader at alpha.10 knows its path, but the migrator
   writes only `SPEC.md` and `spec/<area>.md`, and the acceptance code (`war plan spec accept`,
   `war plan spec status`, `war sign spec`) names the root `doc:SPEC.md`. §4.5 keeps `SPEC.md`
   "read as before". Moving to the master later is a mechanical change for a war that migrates
   to it; doing it by hand now would be a hand-made layout no tool here writes.

3. **Every SAS requirement is exactly one record.** 207 §106 rows in draft.9, 207 `REQ-` records,
   each carrying its old id as `legacy.id`, with the record id §14 derives (`KF-SAS-RQ-017` →
   `REQ-017`) and the row's text as `statement`. All 207 are in `spec/part-X-governance.md`,
   because §106 is in Part X. The inline requirement sentences (`**KF-SAS-RQ-017.** …`) stay in
   the body of their sections, where the SAS had them.

4. **`spec/part-X-governance.md` is not split.** It is 183 KB and 220 units. War 1.0.0-alpha.10
   has no option to split a part, and a split by hand would be the kind of edit this ADR refuses
   to make while migrating. A later change may split it along the SAS's own numbered sections
   into further `part_of: doc:SPEC.md` files without rewording, record ids unchanged.

5. **The SAS stays.** `docs/sas/` keeps the document, its revision records, its accepted
   revisions' acceptance and its compiled projections; FORMAT-1.0 §14 reads it forever. It is
   the specification's rationale and history. Nothing under it is edited by this change except
   the owner-pending register (item 8). `roles.toml`, `allowed_signers`, accepted ADR text and
   Warrant atoms are untouched.

6. **Citations keep working.** Code, ADRs and Warrants cite `KF-SAS-RQ-nnn`, over a thousand
   times. They are not rewritten. `scripts/resolve-sas-citations.mjs` now resolves them against
   the Format 1.0 specification through `legacy.id` by default and names the record each one
   resolves to; `--projection` still resolves against the SAS projection.

7. **The gate checks the new specification.** The `sas` CI job is renamed "Spec current
   (war check --generated)"; its id stays `sas`, because Warrant atoms and the specification's own
   text name it. `scripts/war-check-gate.mjs` now also requires a `format.well-formed` pass that
   read at least as many Format 1.0 documents as the tree's specification has files, and treats
   any `format.*` finding that is not a pass, and any non-pass finding on `SPEC.md` or a file under
   `spec/`, as never excusable by the owner-pending register. The SAS projection comparisons stay
   required, because war still compiles them. `tests/conformance/specification.test.ts` holds what
   war does not: `SPEC.md` is the root, every file under `spec/` is a part of it, and the newest
   SAS revision's requirements and the specification's records are the same set, one each, with
   the same text while the specification states the SAS revision it came from.

8. **The owner's decision on draft.8 is recorded, not turned into a signature or a deadline.**
   The register entry for draft.8 carries `owner_decision`, quoting him and dated. Its `review_by`
   is unchanged, so the gate keeps failing on it. See "The draft.8 finding" below.

### Acceptance of the new specification is the owner's act, and it is signed

FORMAT-1.0 §4.5 holds acceptance per record, and Appendix C.2 makes `accept` an act of the
authority profile: a response file under `docs/authority/responses/`, named
SPEC-<12 hex>.response.toml, with a detached SSH signature beside it, made with
`ssh-keygen -Y sign` under namespace `oh.war/response`, valid only when it verifies against the
allowed-signers file (docs/authority/allowed_signers, which KF does not have yet) for the principal
`roles.toml` binds to a human holding the authorizer role. "A tool MUST NOT make an act itself."
War 1.0.0-alpha.10 implements exactly that: `war plan spec accept` writes nothing and only emits
the request, and `crates/openwarrant-cli/src/spec_accept.rs` counts an act only when
`authority_check::verify` says it is signed ("a production `war` believes only signed acts").

So the owner's sentence holds in one sense and not in the other. It holds for the gate: an
unaccepted Format 1.0 specification is not an ERROR or a WARN in `war check` at alpha.10, and
`war plan spec status` reports it as `none` accepted. It does not hold for acceptance: the new
specification is accepted only by a signed act, and the owner's `roles.toml` entry has no
`ssh_principal` today. Until he signs, the specification is the repository's text and no record
of it is accepted.

### The draft.8 finding

War 1.0.0-alpha.10 checks the SAS's revisions whether or not `SPEC.md` exists
(`crates/openwarrant-cli/src/check.rs`, the SAS acceptance loop). An unsigned acceptance of the
newest accepted revision, draft.8, is an ERROR; of a revision a later accepted one superseded, a
WARN, "normative for nothing". After this change war still reports, verbatim:

    ERROR authority.actor-not-human          SAS-0.1.0-draft.8: Brian Lam has no `ssh_principal` in docs/authority/roles.toml, so a signature cannot be tied to this actor

OpenWarrant prescribes two ways to clear it, and both are signatures: sign draft.8, or sign a
later SAS revision's acceptance, which makes draft.8 superseded. Re-dating the entry would hide it
behind a new deadline. This change does none of the three and invents no fourth; the gate stays
red on that one finding, the register says why, and the choice is the owner's.

## Options rejected

- **Sign draft.8.** The owner's decision.
- **Re-date the draft.8 entry.** A new `review_by` would read as a promise to act that nobody
  made, and the owner asked for the opposite of a deadline.
- **Drop `[paths] sas` from `openwarrant.toml`, or override the `spec` type so it no longer
  selects `acceptance`.** Either stops war reading the SAS revisions and turns the gate green.
  Both contradict FORMAT-1.0 §14, which reads a legacy SAS forever and keeps its accepted
  revisions accepted, and both would be a mechanism invented to make a finding disappear.
- **The master docs/work/spec/spec.md.** Preferred by revision 4, not written or accepted by any
  command of alpha.10 (Decision 2).
- **Rewrite every `KF-SAS-RQ-nnn` citation to `REQ-nnn`.** §14 makes the old id resolve, and a
  thousand edits across code and accepted records would change text nobody needed changed.
- **Keep the SAS as the specification and leave the move for later.** The owner decided now.

## How we will know

- `war plan spec status` names the specification and its records, and counts how many are
  accepted: 0 of 315 today, all of them once the owner signs.
- `tests/conformance/specification.test.ts` fails if a SAS requirement is lost, doubled,
  renumbered, invented or reworded, and the planted cases in it prove it can.
- The `sas` job ("Spec current") fails if war stops reading the specification, if a part is
  malformed, or if any generated view drifts; it was falsified by planting a malformed record in a
  part before this change was proposed.
- `node scripts/resolve-sas-citations.mjs docs/decisions docs/warrants CONTRIBUTING.md` resolves
  every citation through `legacy.id`.

## Consequences

- The specification is edited in `SPEC.md` and `spec/`, record by record; an edit lapses the
  acceptance of the record it touches and no other. The SAS is no longer revised.
- The CI job stays red on draft.8 until the owner signs draft.8, signs a later SAS revision, or
  re-dates the entry with a reason. No agent does any of those.
- To accept the specification the owner needs an SSH key bound to him: an `ssh_principal` on his
  `roles.toml` entry and a matching `allowed_signers` line (Appendix C.1), then
  `war sign spec --ssh-sign`.
