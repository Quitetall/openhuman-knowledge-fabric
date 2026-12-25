---
schema: oh.war/atom/v1
adr_uuid: 01a2a99f-62a1-73d5-9176-1197ba406bbc
local_alias: KF-ADR-0045
role: adr
jurisdiction: bound
order: 30
classification: public
status: proposed
decided: 2026-12-24
---

# ADR KF-0045: The master document reads as a document — by subject, cited, with what is open and what changed

- **Status:** proposed 2026-12-24 (decisions 1 to 8 implemented as written; the owner's to
  accept)
- **Decision owner:** technical authority
- **Scope:** how a person's master record is read as one controlled document: its outline, its
  citations, its open items, its marks for what changed since the reader last read it, and its
  export as one file
- **Extends:** ADR 0040 decision 3 (a master record is scope, compiled), ADR 0015 (a reading is a
  projection over the reader's own corpus), ADR 0037 (withheld is one count within the ceiling)
- **Keeps:** ADR 0013 (sections are not claim identity), ADR 0014 (budgets refuse rather than
  truncate)

## Context

ADR 0040 decided that a person's master document is their scope compiled and nothing else
(KF-SAS-RQ-267), and that a generated overview links every statement to its source
(KF-SAS-RQ-268). What was built under it, `kf-master-document-v1`, was a catalogue: one section per
object type in the order of the type's name, eight titles each, a corpus digest in the page's
details. It said what the reader holds. It did not read as a document: a project's risks, tests and
open nonconformities were in three lists by kind, none of them under the project, and nothing on
the page said what a record said, who had verified it, or whether it had moved since the reader
last looked.

The owner's goal for v1.0 is the master document rebuilt as a real document: a title block (whose
view, as of when, how many records it covers, how many are withheld — counted, never named);
contents by subject, not by record type — the company, then each product or project, each with its
purpose, current state, requirements, design and decisions, risks, verification, open issues and
people, in an order an outline template sets; prose and tables, current state first; every
statement linked to its source with whether it is verified, its revision and its date; open items
and what needs the reader in place, and marks for what changed since they last read it; handwritten
pages slotting into the outline; generated text labelled; one PDF or Markdown file; and a page that
works at a phone's 390 px and prints cleanly. Roles already decide which parts a person sees: scope
does it (ADR 0040 decision 4).

## Decision

1. **The outline is a projection, evaluated per subject.** The parts and their order are one
   ordinary projection definition, `master_document` (ontology/projections.yaml): Purpose, Current
   state, Requirements, Design and decisions, Risks, Verification, Open issues, Documents, People,
   and the mandatory remainder, Other records. Each part names the object types that read in it; a
   type the template does not name reads in the remainder, so nothing silently leaves the document
   (ADR 0015). The definition has no filter and no traversal: the outline is the whole corpus.
   `projectOutline` (@kf/projections) places every readable member under one subject and evaluates
   the definition once per subject with the one engine, so each subject inherits its guarantees —
   members ⊆ corpus, every member in exactly one part, every member labelled verified or not — and
   the outline asserts the partition across subjects. Parts are not claim identity (ADR 0013): the
   claim is still identified by its corpus digest, and the outline's own digest
   (`kf-outline-result-v1`) is carried in the reading for tests and caches, never shown.

2. **Subjects, and where a record goes.** The subjects are the company — the reader's own
   organization record, first — then each product (`product_system`), then each project
   (`initiative_project`), each type ordered by title. A product or project is its own subject.
   Any other record goes under the subject its PARENTS lead to: the typed fields and relations that
   say a record is part of another, declared in order in `MASTER_DOCUMENT_SUBJECTS` (version 1,
   @kf/documents) — a work package's project, a milestone's project, a configuration item's parent
   system, a nonconformity's subject, a CAPA's nonconformities, a test definition's requirement, a
   risk control's risk, a role assignment's scope, and so on; then the relations `contains`,
   `decomposes_into`, `baseline_contains`, `scoped_to`, `raised_against`, `remediated_by`,
   `mitigates`, `verifies`, `implements`, `concerns`, `evidences` and `derived_from`. Placement
   follows candidates depth-first up to six hops; the first candidate that leads to a product or
   project decides. A candidate outside the reader's corpus is skipped, so a record is never placed
   by a record its reader cannot read, and nothing about that parent is said. **A record no parent
   leads to a subject from belongs to the company**, in the part its type reads in: the company is
   the outline's remainder, as Other records is each subject's. Another organization's record (a
   supplier's) is an ordinary member, not a subject.

3. **A citation is the unit of every statement.** Every record the document shows is a citation:
   a link to the record, its kind and state in words, whether it is verified — by whom, when and how
   — its revision (the row version every write advances) and its date, and the record's own
   hand-written fields as their authors wrote them, with coded values, dates and yes-or-no facts in
   words (`recordWords`, generic over the record's typed row; no per-type code). A verifier is
   named only when the reader may read the verifier's own record; otherwise the citation says it is
   verified and when, not by whom. No id, digest or snake-case code is shown. The organization
   overview, when the reader's grants reach it, stands first and is labelled as generated from the
   record; a handwritten page (a controlled document, an authored fragment, a file) is an ordinary
   record and reads in Documents under the subject it belongs to.

4. **Everything shown is read again, live.** The outline is built over the claim's included
   members re-read now under the reader's row security and the one grant coverage. A record whose
   grant was revoked after compiling is not shown — no title, no id, no kind — and is counted, once,
   as no longer in scope. Withheld is ADR 0037's one number: what row security shows the reader in
   the organization at or below their ceiling minus what a grant reaches, never per level or kind.

5. **Open items and what needs you, in place.** In Open issues an item is open when its state has
   a declared way onward (`registry.state_transition`) and is not at rest, the dashboard's rule.
   Open items sort first in their part, each subject and part shows its open count, and the title
   block shows the document's. A record that waits on the reader — one to verify, a proposal that
   targets it, an item assigned to them — carries a Needs you mark where it stands.

6. **"Since you last read" is a cursor the reader's client keeps.** The server keeps no record of
   reading: a view is not an act, and nothing about who read what is written. The web keeps one
   cookie per person and organization holding the instant the reader last marked the document read;
   the first visit sets it. The API is asked `?since=<instant>` and marks each shown record `new`
   (created after it), `changed` (its `updated_at` is after it, or the latest claim holds other
   content for it than the reader's claim at the cursor did), or `added` (in scope now, absent from
   the reader's latest claim compiled at or before the cursor), and counts, as one number, the
   records that claim held that the reader cannot read now — never which. Mark as read moves the
   cursor to the reading's own instant. A write that neither advances `updated_at` nor changes the
   content a claim records is not marked, and the cursor stays with the browser (§100.87).

7. **One file.** `GET /master-document/export?format=markdown|pdf` renders the whole document —
   every part of every subject, unpaged — from the same reading the page renders, as Markdown
   (escaped, every citation an absolute link to the record) or as PDF through pandoc, hardened as
   the document parser is: a pinned executable, `--sandbox`, a heap and time cap, an output cap,
   raw TeX and HTML disabled in the input, `pdflatex -no-shell-escape` with file access limited to
   the working directory. A character the PDF engine cannot set is replaced visibly, and the PDF
   says so; the Markdown file keeps every character. Above the outline's member budget the export
   is refused (413), never truncated (ADR 0014). The render is one process group under `prlimit`
   (processor time, address space and file size for pandoc and pdflatex alike), killed whole at its
   deadline; nothing pandoc or LaTeX prints is read, since LaTeX echoes the record text it stopped
   at, so a failure is said by a fixed reason and exit code; and the API makes at most one PDF per
   person and two at once, refusing more with 503 rather than queueing them.

8. **Above the budget, a catalogue.** The outline is evaluated over every readable member, so it
   is bounded by the definition's member budget (10 000). A larger claim is refused as an outline
   and read as v1 read it — a catalogue by kind, a page of one kind at a time by the claim's own
   item index — with the reason on the page.

## Options rejected

- **Subjects and links in the projection grammar.** The grammar's checks (ONT-013 to ONT-018) are
  against the ontology, and the links name storage the ontology does not describe:
  `work_package.project` is stored as `work.work_package.project_id`, a nonconformity's subject is a
  column no ontology field declares, and a CAPA reaches its nonconformities through a join table. A
  link the compiler could not check would read as checked. The links are declared next to the one
  query that reads them, and two tests check them against what each names: the ontology (types and
  relations exist) and the database catalog (each column exists and holds a uuid).
- **Placing by relevance traversal (`person_anchors`).** That walk answers "what touches me", and
  every member would land under whichever subject the walk reached first; the order of a document
  is what a record is part of, not who reached it.
- **One section per subject, parts as sub-headings computed by the page.** The parts would then be
  page code, not a definition any surface can read; the export would need its own copy.
- **Counting withheld records per subject or part.** Per-subject counts of what a reader cannot see
  say where the unseen records sit, which ADR 0037 refuses.
- **A server-kept read cursor (a table of who read what, when).** A view would become a write, and
  the Fabric would hold a reading history nobody asked it to keep. The client's cookie costs one
  device per cursor, which the owner can revisit.
- **"Changed" from the claim's item digests.** A digest changes when the record's content does, but
  comparing needs the old claim's items for every shown record and says nothing about a record that
  was not in the old claim; the row's own times answer both in the query that reads it.
- **PDF from the browser's print.** Printing is supported and styled, but a file to send must be the
  same bytes for every reader asking at the same state, and must not depend on a browser.
- **Truncating the outline to the first N subjects or members at size.** Refused by ADR 0014; the
  catalogue by kind is the honest reading at that size.

## How we will know

- **Placement.** `packages/projections/src/outline.test.ts` proves the partition, the company as
  remainder, placement several hops up, skipping a parent outside the corpus without naming it, the
  first fruitful candidate, the depth ceiling and a cycle, determinism and digest, and the refusals.
  Each test fails against the catalogue it replaces.
- **Scope.** `tests/database/master-document.test.ts` reads a fixture organization as two readers
  with different reach and proves that a record under a product its reader cannot read is placed
  under the company and the product is named nowhere in the answer; that withheld is one count and
  no unseen title, kind or id appears; that a record revoked after compiling is not shown and is
  counted; and that every declared link names an existing uuid column.
- **The page.** `apps/web/e2e/master-document.test.mjs` (mocked) renders the title block, the
  contents, a subject's parts, a citation with its verification, revision and date, an open item
  and a Needs you mark, at 390 px with no sideways scroll, then the cursor, Mark as read and both
  downloads; `master-document-live.test.mjs` (opt-in, `KF_MASTER_DOCUMENT_LIVE=1`, run by CI's
  live-stack job) signs in as two Véracier personas with different reach and checks the outline, a
  citation link, an open item, a new-since mark after the CEO files a work item, and both
  downloads.
- **Since and export.** `tests/database/master-document.test.ts` proves new, changed, added and
  left against a cursor, and that both exports read the page's reading and refuse above the budget;
  `packages/documents/src/master-document-export.test.ts` proves the Markdown escapes what a record
  says, every character the PDF whitelist admits typesets, a timed-out render leaves no process
  behind, and a failure carries none of the document.
- **The bar.** The page is read under ADR 0024's one-second read bar at the sample corpus. If the
  outline over a claim near its budget exceeds it, the outline is computed once per claim and kept
  with it (the claim is immutable), not per view.

## What this does not decide

- Which subject a requirement, risk or test belongs to when no link says so. The Véracier sample has
  no `verifies`, `mitigates` or `implements` edge to a product, so its requirements and risks read
  under the company. Linking them is data, not code.
- People per project beyond role assignments scoped to it: the People part lists the persons and
  assignments the reader holds that are placed there.
- Editing the outline template per organization or per role. The template is one definition; a
  second is a second definition with its own version, and none exists.
- A cursor that follows the reader across devices.

## Consequences

- The master document's wire format moves to `kf-master-document-v2`; the web reads only v2.
- The web's plain-language vocabulary moves to @kf/domain, so the API, the page and the exports say
  the same words.
- The record of which subject a record reads under is a declared table in code with a version; a
  change to it changes the outline's digest.
