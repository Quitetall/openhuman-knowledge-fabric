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
  authority's agent. Both the move and dropping the signed-acceptance step (below) are the
  owner's decisions
- **Scope:** where KF's specification lives and in what encoding, what governs it, what the
  `sas` CI job checks, what becomes of the SAS under `docs/sas/`, and whether anything in this
  repository needs a signature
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

On 2026-12-04 the owner decided: "move to the new spec format now. I am not going
to sign draft.8 because we shouldn't have to do that with openwarrant anymore anyways." Later the
same day, told that OpenWarrant still requires a signed act to accept anything, the owner decided:
"Why do we use the acceptance stuff in openwarrant when I could instead have you just do it
yourself with vibe preset? No need to use roles.toml or me to sign stuff, that has slowed us down
immensely."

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

5. **The SAS is retired, and its revision records leave war's view.** `docs/sas/` keeps the
   document and its compiled projections as rationale. Its revision records move, unedited, from
   `docs/sas/revisions/` to `docs/sas/retired-revisions/`, where war does not read them, and the
   owner-pending register `docs/sas/owner-pending.json` is deleted: with no signing there is
   nothing pending on the owner. `tests/conformance/sas-governance.test.ts` still holds the
   records' history (digest chain, append-only identifiers) at the new path.

6. **Citations keep working.** Code, ADRs and Warrants cite `KF-SAS-RQ-nnn`, over a thousand
   times. They are not rewritten. `scripts/resolve-sas-citations.mjs` now resolves them against
   the Format 1.0 specification through `legacy.id` by default and names the record each one
   resolves to; `--projection` still resolves against the SAS projection.

7. **The gate checks the new specification.** The `sas` CI job is renamed "Spec current
   (war check --generated)"; its id stays `sas`, because Warrant atoms and the specification's own
   text name it. `scripts/war-check-gate.mjs` now also requires a `format.well-formed` pass that
   read at least as many Format 1.0 documents as the tree's specification has files, and treats
   any `format.*` finding that is not a pass, and any non-pass finding on `SPEC.md` or a file under
   `spec/`, as a failure. Any ERROR fails; there is no register to excuse one. The SAS projection comparisons stay
   required, because war still compiles them. `tests/conformance/specification.test.ts` holds what
   war does not: `SPEC.md` is the root, every file under `spec/` is a part of it, and the newest
   SAS revision's requirements and the specification's records are the same set, one each, with
   the same text while the specification states the SAS revision it came from.

8. **The repository runs OpenWarrant's `vibe` preset** (`war admin preset vibe`, the
   `[preset]` table in `openwarrant.toml`): no signatures, no required PR gate. No `roles.toml`
   `ssh_principal` and no `allowed_signers` file are needed.

### What `vibe` does and does not change

The `vibe` preset sets when OpenWarrant asks for signatures in the ticket, PR-gate and release
flows (`signing = "never"`). It does not touch acceptance: under war 1.0.0-alpha.10 an acceptance
is still only a signed act ("A tool MUST NOT make an act itself", FORMAT-1.0 Appendix C.2), and
an agent cannot make one. So nobody accepts the Format 1.0 specification: `war plan spec status`
reports 0 records accepted, and stays so. `war check` reports nothing for an unaccepted
specification, so this costs no finding. In this repository the specification is what is on the
default branch, and a change to it is reviewed like any other change, by pull request.

The draft.8 ERROR (`authority.actor-not-human`, an acceptance recorded at a terminal by an actor
with no `ssh_principal`) came from war reading the old revision records. Applying `vibe` alone
did not clear it (checked on 2026-12-04 against war 1.0.0-alpha.10); moving the records out of
war's view did, and `war check --generated` then exits 0 with no ERROR.

## Options rejected

- **Sign draft.8, or set up a signing key to accept the new specification.** The owner's
  decision: signing slowed the work down, and nothing in this repository needs it.
- **Re-date the draft.8 entry.** A new `review_by` would read as a promise to act that nobody
  made.
- **Leave the revision records where war reads them and keep the gate red.** A check that is
  always red stops being read.
- **Have the agent make the acceptance.** War refuses it, and a recorded acceptance nobody signed
  is what produced the draft.8 finding in the first place.
- **The master docs/work/spec/spec.md.** Preferred by revision 4, not written or accepted by any
  command of alpha.10 (Decision 2).
- **Rewrite every `KF-SAS-RQ-nnn` citation to `REQ-nnn`.** §14 makes the old id resolve, and a
  thousand edits across code and accepted records would change text nobody needed changed.
- **Keep the SAS as the specification and leave the move for later.** The owner decided now.

## How we will know

- `tests/conformance/specification.test.ts` fails if a SAS requirement is lost, doubled,
  renumbered, invented or reworded, and the planted cases in it prove it can.
- The `sas` job ("Spec current") fails on any war ERROR, if war stops reading the specification,
  if a part is malformed, or if any generated view drifts; it was falsified by planting a
  malformed record in a part before this change was proposed.
- `node scripts/resolve-sas-citations.mjs docs/decisions docs/warrants CONTRIBUTING.md` resolves
  every citation through `legacy.id`.

## Consequences

- The specification is edited in `SPEC.md` and `spec/`, record by record. The SAS is no longer
  revised.
- No act in this repository needs the owner's signature. What was a signed act is now a merged
  pull request.
- The old SAS acceptances are history: kept in `docs/sas/retired-revisions/`, no longer checked
  by war. A repository that later needs signed acceptance (a regulated customer, say) switches
  with `war admin preset team` or `regulated` and sets up keys then.
