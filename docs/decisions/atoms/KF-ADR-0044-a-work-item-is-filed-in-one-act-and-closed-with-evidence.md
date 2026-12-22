---
schema: oh.war/atom/v1
adr_uuid: 01a29d6d-b405-7844-93d9-3c7a2c0fbcbd
local_alias: KF-ADR-0044
role: adr
jurisdiction: bound
order: 30
classification: public
status: proposed
decided: 2026-12-22
---

# ADR KF-0044: A work item is filed on a list in one act, and closed with what someone else can re-check

- **Status:** proposed 2026-12-22 (implemented as written; the owner's to accept)
- **Decision owner:** technical authority
- **Scope:** a new object type pair for a team's findings — what it is, how it moves, who reads it,
  and what each move costs
- **Extends:** ADR 0024 (friction is an architectural property), ADR 0027 (access is a grant on
  every read), ADR 0034 (capture is cheap), ADR 0035 (an agent acts for a named human)

## Context

The owner's brief (2026-12-22): the workflow must be genuinely fast — fewer steps than not using
the Fabric; boilerplate automated; friction only where it pays.

The owner measured the alternative first. In the Soma three-seed test (per three runs, open book)
a team working from a chat channel used 152 tool calls and 9.9 M input tokens and scored 10.3 of
13; the same team tracking its findings as `nonconformity` records through `kfm` used 185 calls and
12.6 M tokens for the same score. The extra cost had five causes: five access grants per new item,
four lifecycle acts per close, reads that waited for a recompiled master record, UUIDs, and a lead
who read every item and wrote the status by hand.

None of the existing types is a finding. `nonconformity` is a QMS record with a five-state
lifecycle ending in a terminal `closed` and an enterprise namespace; `work_package` belongs to a
project and is accepted, waived or cancelled for good; `observation` is promoted or withdrawn,
both terminal, and promotion is institutional. Each is right for what it is, and each is the
friction the measurement found.

## Decision

1. **Two new types, `work_list` and `work_item`.** A list is a team's channel: a key (2 to 10
   capital letters or digits, starting with a letter, unique in the organization), a title, the
   categories whose `fixed` close must be independent (default `{A}`), and the number the next
   item receives. An item is one finding: a title, and optionally a body, a category (`A`, `B` or
   `C`, default `B`), a location, an assignee, and evidence; when closed, its resolution
   (`fixed`, `wont_fix`, `duplicate`, `withdrawn`), its closing evidence or reason, the item it
   duplicates, and who closed it when. Who filed it is the envelope's `created_by`. The typed rows
   are `work.work_list` and `work.work_item` (migration `20261222100000`), and a read route can
   answer every list view, item page and report from them and the envelope, with no master record
   and no search index.

2. **Open ⇄ closed, with nothing terminal.** `close_work_item` moves open → closed and
   `reopen_work_item` closed → open, one act per move. A finding closed in error, or one that
   comes back, is the same finding: it keeps its number and its history. The machine declares
   `terminal: []`, as `person` does.

3. **Numbers per list, drawn atomically.** An item is `KEY-N`, `N` counting from 1 in its list.
   `open_work_item` draws `N` by advancing the list's `next_number` in one `update … returning`,
   which row-locks the list until the act commits: a concurrent open on the same list waits and
   then draws the next number. `unique (list_id, number)` is the backstop. Nobody types a UUID.

4. **A close carries what someone else can re-check.** `fixed` (the default) and `wont_fix` need
   `evidence`; `duplicate` needs `duplicate_of`, an item of the same list (by id, `KEY-N` or `N`);
   `withdrawn` needs a reason, which is the act's reason. `reopen_work_item` needs a reason. Each
   is at least eight characters that are not one character repeated — the dispatcher's existing
   rule for a reason (`MINIMUM_REASON_LENGTH`), applied to evidence too. This is the friction that
   pays: it is what lets a reader trust a closed item without re-doing the work. A duplicate close
   records the root of its target's duplicate chain (the target, or, if the target is itself
   closed as a duplicate, what it duplicates, and so on to the first item that is not), and a close
   that would make a loop is refused.

5. **The independent close.** When an item's category is in its list's `independent_close` and
   the resolution is `fixed`, the person who filed it may not close it: "Category A needs someone
   other than <filer> to close it as fixed." Any other resolution is theirs to record, with the
   evidence or reason it needs. An agent acting for the filer is the filer.

6. **Visibility.** An item takes its list's classification, always (the database refuses
   otherwise, `KF-WORK-002`). A list defaults to `public`, the lowest classification inside the
   tenancy (ADR 0027): every member reads it with no sharing step. Who can read a list, and so
   its items, at any classification is exactly: (a) organization members whose role assignment
   covers that classification (an assignment's ceiling caps it; a null ceiling caps nothing, so
   such a member reads every classification they are cleared for), (b) anyone holding a read grant
   on the list, made with the existing `grant_access` (to a person) or `grant_role_scope` (to a
   role), which covers its items, and (c) the list's creator, who receives `read` and `act` on it
   in the creating act. A `restricted` list is therefore not invite-only: a member whose role
   covers `restricted` reads it with no grant, and a grant is how someone below that ceiling gets
   in. The creator's grant is there because without it they could not see a restricted list they
   had just made, and `act` is what lets them share it. It grants nothing beyond a record they
   authored, at a classification within their clearance.
   Writing to a list or an item needs the same read the gate grants: a member cleared for a
   restricted list but not granted it is told there is no such list.

7. **Five acts, none institutional.** `create_work_list`, `open_work_item`, `update_work_item`
   (fields and/or a note; a note alone is a comment, kept in the act and shown in history),
   `close_work_item`, `reopen_work_item`. Filing, noting, closing and reopening a finding approves
   nothing. `create_work_list` is a person's own act: an agent's is refused by the act and by the
   database (`KF-WORK-001`), because creating a list is a setup decision and carries a grant. The
   four item acts are on the agent list (`AGENT_ACTS`), so an agent acting for a person files,
   notes, closes and reopens in one call each; what it writes is unverified until verified, like
   anything an agent writes (ADR 0040), and an organization that trusts an agent for work items
   says so with a verification policy.

8. **Every refusal is a 422 with a plain sentence**, said by `@kf/work-control` before the
   database is asked, naming what is missing ("Closing SOMA-4 as fixed needs evidence: what
   someone else can re-check, …"). A record the actor may not read is a 404, whether it exists or
   not. The two database guards carry rule ids, so even their refusals arrive as 422.

## How a grant on a list reaches its items

The rule is applied where the read gate gets its coverage: `enumerateAccessCoverage` in
`@kf/authorization`. Each live read grant that reaches the person is returned as before, and once
more for every item of the work list that is its scope, keyed by the item, with the grant's own
source, ceiling and scope. `coveringGrants`, `readGranted`, search, the dashboard, the master record
and the access explanation all consume that coverage, so they agree, and the explanation names the
list's grant as what reached the item. Only `read` is widened: `act` stays at the scope it names
(`org.act_grant_reaches` is unchanged).

**The view `org.effective_access_grant` is unchanged**, on purpose. The master-record currency
(20261011300000) derives from that view which tables the grant coverage reads, and records a write
to any of them as naming nothing — every reader's compiled reading recounts. Putting the list-item
join in the view would have made every item opened or closed force that recount across the
organization. Instead, the one thing the currency must learn is learned directly: a grant written or
revoked on a work list names every item of the list as well as the list
(`work.work_list_grant_names_items`, a trigger on `org.access_grant`), so a revoked list grant drops
the items from every compiled reading at its next read, exactly as it drops the list. An item's
list never changes, so an item's own writes stay confined to the records they name.

SQL that applies the read rule inside the database without the coverage — the notification digest
(`core.notification_person_reads`) and the dashboard's candidate query, which the application
re-checks — does not know the rule, and so can only leave a list-granted item out, never put one
in.

## Options rejected

- **Extend `nonconformity`.** A QMS record: terminal `closed`, five states (four acts to close),
  an enterprise namespace, a severity scale that means something to an auditor. Bending it would
  change an approved R01 semantic and still cost what the measurement found.
- **Extend `work_package` or `observation`.** A work package belongs to a project and ends
  accepted, waived or cancelled; an observation is promoted (institutional) or withdrawn, both
  terminal. Neither has a close that carries evidence, and neither can be reopened.
- **A terminal `closed` or `verified` state.** A finding that recurs would have to be filed again
  as a new item, losing its number and history; the compiler forbids leaving a terminal state.
- **Numbers from a sequence, global or per list, or enterprise identifiers.** A sequence is not
  transactional: a refused open leaves a gap, and a sequence per list is DDL per list. Enterprise
  identifiers are allocated by an institutional act (ADR 0018). A global number is unrelated to
  the team's list and longer to say.
- **A grant per item** — the status quo, and five grants per new item in the measurement.
- **The list-item rule inside `org.effective_access_grant`.** Every work-item write would become a
  write that names nothing to the master-record currency (above), and every consumer of the view —
  including `act` authority — would widen with it.
- **`duplicate_of` and the assignee as relation edges.** Two shapes for one fact: the edge would
  have to be retired on every reopen and reassignment to stay true, and the read routes would read
  the columns anyway. They are columns; the two types join every relation's `&any_type`, so an
  observation can still `concern` an item and evidence can still `evidence` one.
- **Lists classified `internal` by default**, the envelope default. A list nobody can read without
  a grant is not what `internal` means: any member whose role covers `internal` reads it anyway,
  so the default would hide nothing, and the sharing step is the cost being removed.
- **Invite-only (grant-only) lists.** Not built. They need a rule that ignores organization-wide
  role coverage for the list's items, which is a new authorization rule. Open question; the
  owner's decision.
- **The independent close as the dispatcher's separation of duty.** That rule refuses the creator
  for every target of an act, as a 403, whatever the category or resolution; this one depends on
  both, and is a finding's rule, not an authority rule.
- **Granting the creator through `grant_access`.** It is institutional (`requires: act`), so a
  member without act authority could create a restricted list and never see it.

## How we will know

- **The step budget.** Re-run the owner's Soma three-seed test with work items once the read
  routes, the batch post and the report exist. The decision is wrong if the work-item arm needs
  more calls or input tokens than the chat arm (152 calls, 9.9 M tokens per three runs) at the same
  or better score, or if a close without re-checkable evidence gets through.
- **`tests/database/work-items.test.ts`** walks open → close → reopen → close; proves each refusal
  is a 422 naming what is missing (evidence, a duplicate's target and its list, a withdrawal's and a
  reopening's reason, the independent close); opens twelve items at once on one list and requires
  1–12 with no gap or repeat; proves a member reads a public list's items with no grant, not a
  restricted list's until one grant on the list, its creator from the act, and another organization
  none; that an `internal` list is read with no grant by a member whose role covers `internal` or
  has no ceiling, and not by a public-ceiling member; that the grant names the list's items to the currency; that an agent opens and closes and
  cannot create a list; and both database guards. Each was watched failing against a planted defect.
- **Contention.** Opens on one list serialize on its row. If an open's p95 under a team's real
  concurrency exceeds ADR 0024's 500 ms act bar, the counter moves to its own row.
- **Coverage size.** A list grant adds one coverage row per item to every read by its grantees. If
  the read gate's time at a few thousand items on granted lists exceeds ADR 0024's one-second read
  bar, the rule moves to a lookup by the item's list.

## What this does not decide

- The read routes, the batch post endpoint and its grammar, the generated report, the CLI, the MCP
  tools and the web pages: they build on these tables and acts.
- Archiving or renaming a list, moving an item between lists, or changing a list's independent
  close. None has an act. Reclassifying a list has no act either; one that is added must carry the
  list's items with it (`KF-WORK-002` holds only at insert).
- Notifications and Needs you ("Assigned to you", "Waiting for an independent close").

## Consequences

The ontology gains two types, one machine and five acts, which moves the schema pack further from
its signed `1.0.0-draft.4` cut: a re-cut and a fresh human approval are owed (KNOWN_DRIFT says so).
The preservation export carries `work-lists` and `work-items`, and the dashboard's Work in flight
lists open work items (a closed one is at rest: it can be reopened, and is done until it is).
