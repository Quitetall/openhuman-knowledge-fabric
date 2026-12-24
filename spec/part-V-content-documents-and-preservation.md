---
format: openwarrant/1.0
profile: spec
part_of: doc:SPEC.md
summary: Content, documents and preservation, from docs/sas/KF_Software_Architecture_Specification.md.
---
# Content, documents and preservation

## 46. Artifacts and versions

An **artifact** is a logical piece of content with a kind and a source system. An **artifact
version** is an immutable statement that a specific set of bytes existed and was used: a
SHA-256, a size, a media type, and an optional revision label.

Versions are append-only. A new revision of a document is a new version, never an edit of an
old one, so a claim that cited a digest continues to cite exactly what it cited.

**KF-SAS-RQ-090.** An artifact version SHALL be immutable once written, and a change to content
SHALL produce a new version rather than modify an existing one.

## 47. Digest addressing

Content is addressed by SHA-256 over its exact bytes. A compiled view lives at
`compiled-views/sha256/<digest>`, which makes the address a function of the content.

The consequence is stated because it has teeth: **a silent parse change means one document with
two addresses.** That is why §52.3's pandoc measurement matters, and why the parser identity is
recorded on every parse.

**KF-SAS-RQ-091.** Content SHALL be addressed by a digest over its exact bytes, and the
producing toolchain's identity SHALL be recorded alongside the result.

## 48. Ingestion: copy or reference, never by default

ADR 0012. A file enters the Fabric one of two ways, and the caller must say which. There is no
default, and a batch that does not state its intent is refused before any database pool, source
file or object store is touched.

**Copy** (`--mode=copy`) — the Fabric holds the bytes. They are hashed, written to the working
store with create-only semantics, and attached by `attach_evidence`.

The order is load-bearing, and since 2026-09-23 it is this. **Content is scanned first**: a path
or content shape that must never enter — private keys, credential files, likely bank details, tax
and card numbers — refuses the whole batch before a byte goes anywhere, reading inside ZIP
packages and PDF streams under a decompression bound
(`apps/api/src/ingest/content-policy.ts`; a backstop, not a guarantee, and the threat model
states its blind spots). **A batch has a ceiling**, which a caller may lower and not raise. **The
act is rehearsed before any put**: the classification is checked against the session's ceiling
and the act is run through the transactional preflight, so a refusal that can be known in advance
is known before the object store — outside the transaction and immutable — is touched. **The
storage key is derived by the server** from the bound organization and the digest; a caller-named
key is refused. **The document is parsed before the transaction opens**, so a source pandoc
cannot parse is refused without holding a transaction, and the act inside it only checks that
the parse was computed over the exact bytes it verified. A PDF is the exception (§52.5): one whose
text cannot be read is kept unread rather than refused, and `POST /ingest` says so.

Two bounds are stated because each once answered 500. **A title outside `core.object`'s 1 to 240
characters is refused, not truncated**: `POST /ingest` answers 400 `invalid_ingest` before a byte
is stored, and a create act refuses it as `precondition_failed` naming the field. The route used to
accept 512 characters and let the insert fail; a shortened title would be a name nobody chose.
**A file is accepted up to the size it can be downloaded back at** (20 MiB, the source download
limit), and refused by name above it; the route had shared the import's JSON body limit, which
refused scanned PDFs well under that. A text derived outside the Fabric from a file it holds — a
PDF's extracted or recognised text — names its source: `attach_evidence` accepts a `derived_from`
artifact (`derivedFrom` on `POST /ingest`), which the act draws as an edge, and refuses one the
actor cannot read, in another organization, or the artifact itself, writing nothing
(`tests/database/artifact-derivation-and-text.test.ts`).

**A folder is many files, never one item** (2026-12-24). A person may choose a folder — on
`/add` ("Choose a folder", or a folder dropped on the page) or as `kf ingest <folder>` — and it is
admitted as §48A allows: one gesture, one act per file. Each file takes the path an explicitly named
file takes (deny list, content scan, rehearsal, parse, act) and is accepted or refused on its own:
a refused file does not refuse the rest, where an explicit list of files stays one batch, admitted
all or nothing, at most 250. Hidden entries and an operating system's litter (`.DS_Store`,
`Thumbs.db`, `desktop.ini`, Office's `~$` lock files, `__MACOSX`) are left out and counted; the
command follows no symbolic link, reads only regular files and goes at most 32 folders deep. One
import takes at most 1,000 files and is refused whole above that, and `/add` takes at most 10 MB a
file. Copy mode only: reference mode records named external documents against a manifest, which a
walk cannot write, and a Drive source is not in a folder. The command prints each file's outcome as
it settles (text or `--json`) and exits 0 when none was refused, 1 otherwise. **Each file asks
first, so an import is resumable**: `skipIfPresent` on `POST /ingest`, and the same lookup on the
command's database path (`apps/api/src/ingest/existing.ts`), answers a file whose exact bytes are
already a record the person may read with that record — 200, `existing: true` — and stores and
records nothing. A record with those bytes that they may not read is never named: the file is added
as a new record, exactly as if that one did not exist (`tests/database/artifact-derivation-and-text.test.ts`).
None of this is a sync (§8.8): it runs when the person runs it, and watches, mirrors and removes
nothing.

**Reference** (`--mode=reference`) — the Fabric does not hold the bytes. It records governed
metadata, the digest, and a versioned external locator through `register_external_artifact`.
The file is still hashed, because the digest is the whole point of a reference.

Reference mode exists for a specific reason: **a vendor datasheet is third-party copyright.** It
is referenced by document number, revision and hash, and never committed. Before reference mode
existed, the only way anything could enter was by copying its bytes, so the safe path did not
exist and the unsafe one was the only one available.

The planner (`apps/api/src/ingest/plan.ts`) is pure — no database, no filesystem — so its
refusals happen before any side effect, and they are tested by planting each one.

**KF-SAS-RQ-092.** Ingestion SHALL require an explicit copy-or-reference intent, and SHALL
refuse a batch that does not state one.

**KF-SAS-RQ-093.** The system SHALL support recording an external artifact by digest and locator
without holding its bytes.

### 48A. Verification, and what unverified means

[ADR 0031](../decisions/0031-a-draft-is-a-record-that-says-so.md). §48 admits one named item at a
time and KF-SAS-RQ-021 forbids admitting a container. Neither says how many acts a single gesture
may produce, and the distinction decides whether a low-friction capture path is possible at all.

**One gesture may produce many acts. It may not produce zero, and it may not produce one act
covering many items.** Zero acts is folder synchronisation — unattributable, and what RQ-021
forbids. One act covering many items is "I admitted this folder", the same container decision
reached by a different route. Many acts from one gesture is cheap capture with full attribution,
which KF-SAS-RQ-202 already permits. The person clicks once; the ledger receives one entry per
item, each naming them. A capture path built this way is a fast path **through** this machinery
rather than around it.

**Verification is orthogonal to lifecycle state, and this revision exists because the last one
assumed otherwise.** `draft` is the initial state of only some of the state machines in
`ontology/state-machines.yaml`; the others begin at `planned`, `proposed`, `active`, `open`,
`captured`, `prospective`, `in_service` or `received`. So "unverified" cannot be
`lifecycle_state = 'draft'` — a work order that begins at `planned` was never a draft, and under the
previous wording the rules below did not reach it at all.

Nor is it "any initial state". Equipment whose lifecycle begins at `in_service` is not unverified;
that is simply where that machine starts. Conflating the two would also produce nonsense acts —
promoting from `draft` something that was never in draft.

A record therefore carries **whether anyone has verified it, and who**, independently of where its
lifecycle sits. A record may be `active` and unverified — captured by a sync, unchecked — or `draft`
and verified, because somebody reviewed a draft.

**An unverified record is a record.** Law 6 applies, it is attributed and audited from the moment
it is written (RQ-202), and it appears in the preservation export marked unverified. Excluding it
would create a class of stored thing that can vanish, and §64B defines that category deliberately
narrowly.

**It is a member of a master record, and the projection says it is unverified.** Omission is not
available: a master record that silently omits is the failure §63 was written against. What is
required instead is that a reader can tell which members nobody has checked. An unlabelled
unverified record inside "everything you may see" is worse than an absent one, because it borrows
the credibility of the records around it.

**It is not citable as evidence.** A Warrant tracing to an unverified record is a claim resting on
something nobody has checked, which is the ticked box §97.3 exists to prevent. This is the single
place an unverified record is not a record like any other, and it is where the distinction earns
its keep.

**A promotion act records its basis.** Reviewing five hundred documents one at a time and promoting
five hundred in one gesture are different facts. A ledger that writes "verified" for both has made
the word carry no information, and an auditor asking whether a person looked at a document then has
no answer available. Recording the basis costs the fast path nothing and stops it misrepresenting
itself.

A third basis, `verified_by_policy`, names the verification policy that applied (§24B,
`20261007100000`). The database writes it itself, at commit, for a record an agent's act created
while the policy in force for its organization, kind, act and agent says `verified_on_submit`,
and records as verifier the person who set that policy; a row claiming it otherwise is refused
(`KF-VPOL-003`). It is never written for an institutional act.

**KF-SAS-RQ-227.** A single caller gesture MAY dispatch many acts, SHALL dispatch at least one per
item it admits, and SHALL NOT dispatch one act covering several items.

**KF-SAS-RQ-228.** An unverified record SHALL be a record under Law 6, attributed from the moment
it is written, and SHALL appear in the preservation export marked as unverified.

**KF-SAS-RQ-229.** A projection that includes an unverified member SHALL label it as such, and
SHALL NOT omit it silently.

**KF-SAS-RQ-230.** An unverified record SHALL NOT be citable as evidence for a requirement or a
Warrant.

**KF-SAS-RQ-231.** An act that promotes a record from unverified SHALL record whether the item was
reviewed individually or promoted in bulk.

**KF-SAS-RQ-232.** Whether a record is verified SHALL be recorded independently of its lifecycle
state, and SHALL NOT be inferred from the state a record happens to occupy.

## 49. Object storage and the working store

Bytes go to an object store with **create-only** semantics: a put to an existing key is refused
rather than overwriting. Combined with digest addressing, this means a key can only ever hold
one set of bytes.

Ingestion distinguishes an authority refusal from a storage failure, and since 2026-09-23 it
prevents rather than cleans up: every refusal that can be known before the put is made before it
(§48), for `POST /ingest`, `POST /documents` and `kf ingest` alike. What can still slip through —
a crash between the put and the commit, an act refused by a check the rehearsal cannot see — is
swept by `kf-storage --collect-orphans`, which deletes a key under an organization's evidence
prefixes that no version or location references once it is older than a grace period (168 hours
as shipped), and, since `20261011210000`, a compiled view no version or location in any
organization references (§100.64). Each deletion is recorded in the append-only `content.orphan_collection`
(`20260924000400`), written through one definer seam that takes the collector and organization
from the sealed principal and requires a declared service actor, and carried in the preservation
export. Collection is not an act, because an act is on a record and an orphan is bytes no record
points at; it is still attributed and kept.

KF-SAS-RQ-094 is therefore met by prevention, a sweep, and a record of the sweep — not by the
first alone.

**KF-SAS-RQ-094.** Object writes SHALL be create-only, and a failed act SHALL NOT leave
unreferenced content in a store.

## 50. Storage locations

ADR 0017. Where the bytes are is a **set of locations**, each verifiable on its own.

`content.artifact_store` declares a store: an id, a kind, a bound address (endpoint and bucket,
never credentials — an endpoint carrying a user or password is refused by a check), whether it is
writable, and whether it is public. Every process that holds a store — the API, ingestion, the
worker, `kf-storage` and the dogfood loader — resolves it through `StoreRegistry.fromDatabase`
against these rows before building a client, and is refused (`StoreAddressMismatch`) when its
configured address differs. A store is declared and bound only through
`content.bind_artifact_store`, which binds an address to a store that has none and never rebinds;
no application role can insert or update the table (`20260925160000`). The checkpoint runner's
anchor bucket is not an artifact store and is outside the registry by design. `content.artifact_location` records one version's presence in one
store with a role — `working`, `hot_cache`, `durable_copy`, `evidence_copy`, `public_copy` — a
URI, a store version, and its own verification state.

The working row is mirrored by trigger from the append-only version row, so the old
`storage_uri` field became a compatibility view of a location rather than a second truth.

`readVersionBytes` degrades: if the working store fails for any reason, it serves a
**verified** durable copy. Degrading to an unverified copy would be serving bytes nobody
checked.

**KF-SAS-RQ-095.** A version's bytes MAY exist in several stores, each location carrying its own
role and verification state.

**KF-SAS-RQ-096.** A read that falls back to a secondary copy SHALL serve only a copy whose
digest has been verified.

**KF-SAS-RQ-249.** A process SHALL address a store only through the address its declaration
records, and SHALL refuse to use one whose configured address differs; a store's recorded address
SHALL NOT be changed once bound, and SHALL NOT carry a credential.

## 51. Replication and verification

`replicate_artifact_version` copies bytes to another store and records the location.
`verify_artifact_location` re-reads a location and re-hashes it, recording either the verified
digest or a verification failure.

Both are typed acts, so replication and verification are attributable and auditable rather than
background magic. §87.4 states the scheduling, and §100.4 records that it is not scheduled on
any host today.

**KF-SAS-RQ-097.** Replication and verification SHALL be recorded acts, and a verification
failure SHALL be recorded rather than retried into silence.

## 52. Document parsing and atoms

A document is parsed into ordered, independently hashed **atoms**. The parse records four
digests — source, atoms, loss and projection — each with its preimage persisted, so a claim
about the parse can be checked rather than trusted.

**52.1 Conversion loss is recorded, not discarded.** The parser reports every richer claim the
atom projection cannot retain. A lossy conversion that says nothing is indistinguishable from a
lossless one. A NUL, which PostgreSQL cannot store, is replaced by U+FFFD and recorded as a
`nul_character_replaced` loss naming the string, by its JSON pointer, and the code-point ranges
replaced, so the original is recoverable from the parse; a receipt still carrying a NUL fails
closed (52.2). Until `0.1.0-draft.9` a NUL made the parse receipt unstorable and the ingest
answered 500 (`tests/database/document-parse-nul.test.ts`).

**52.2 The parse fails closed.** `attach_evidence` refuses a parser receipt whose source, atom,
loss or projection digest lacks its preimage.

**52.3 pandoc is deliberately unpinned, and the golden is frozen instead.** CI runs pandoc
3.1.3, the dogfood host 3.1.11.1, this workstation 3.10.2, and all three produce the **same**
content digest for markdown. So the parse is version-stable and a pin is not a correctness
requirement.

Two traps that measurement exposed. `parserVersion` originally recorded `pandoc-api-version` —
the AST *schema* version, not the binary — and now records `<binary>+api.<schema>`, for example
`3.10.2+api.1.23.1.2`. And no test ran the real pandoc at all until one was written, despite CI
installing it for that purpose.

The method generalises and is stated as a requirement: **report the digest from both hosts, and
freeze only what they agree on.** A golden frozen from one machine is that machine's output, not
the parser's behaviour.

**52.4 Search reads the parse.** Until `20260926000100` only a controlled document was indexed by
its parsed text; a file admitted by `attach_evidence` was found by its title alone, although the
same act had parsed it. The search index now carries the atoms of an artifact's newest parsed
version. A file the Fabric does not read — a photo, a recording, an archive — is still found by
its title, and so is a PDF with no text layer (§52.5); such a file's text reaches search only as
the derived artifact §48 describes.

**52.5 What parses what.** One parser routes by media type
(`packages/documents/src/internal/document-parser.ts`): pandoc reads docx, odt, Markdown and plain
text; poppler's `pdftotext` reads `application/pdf`; anything else is declined and kept as bytes.
Until 2026-12-24 a PDF was bytes only. pdftotext reads the PDF's text layer page by page, each
block of lines becoming one `paragraph` atom that carries its page number, under the projection
contract `kf.pdftotext-atoms.v1`; `parserVersion` is the binary's version from `pdftotext -v`.
It runs from a trusted directory or `KF_PDFTOTEXT_PATH`, never the inherited `PATH`, with an empty
environment, `/` as its working directory and the source on stdin, under a page cap, a wall-clock
deadline, an address-space ceiling and output caps (`docs/deployment/private-host.md` names each
and its default); pages past the cap are recorded as `pdf_pages_not_read` loss. Unlike a source
pandoc refuses, **a PDF that cannot be read is kept, not refused** — an image-only scan, a damaged
or encrypted file, one that hit a limit — with no parse recorded, because a parse receipt claims
the words of the bytes and an empty one written when a deadline passed on a loaded host would
claim a fact about that minute. `POST /ingest` answers `text`: `read` when a parse with words was
recorded, `unreadable` when the Fabric reads that kind of file but none came out, and
`not_applicable` for a kind it does not read. Nothing recognises text in an image (§100.83).
Layout can differ between poppler releases, so 52.3's rule holds: no PDF golden is frozen from one
host (`packages/documents/src/pdf-parser.test.ts`).

**KF-SAS-RQ-098.** A parse SHALL record the identity of the tool that produced it, including the
executable version and not only its data-format version.

**KF-SAS-RQ-099.** A cross-host golden SHALL be frozen only over output that independent hosts
were measured to agree on.

**KF-SAS-RQ-100.** Conversion loss SHALL be enumerated and recorded with the parse.

## 53. Controlled documents

A controlled document has a lifecycle, an effective state, a classification, and revisions that
supersede rather than replace. Making one effective, superseding it and withdrawing it are all
institutional acts requiring `act` (§20).

**KF-SAS-RQ-101.** A controlled document's effective state SHALL change only through an
institutional act, and a superseded revision SHALL remain retrievable.

## 54. Compilation and rendering

A compiled view is a deterministic projection of a document's atoms to a target format, stored
by content digest. Rendering to Markdown, HTML, PDF and DOCX runs through pandoc with a LaTeX
engine for PDF.

Determinism is the requirement, not the format list: the same atoms and the same toolchain
produce the same bytes, which is what makes the content address meaningful.

The exact repeat cannot arise — a compilation basis is unique and a second, different result for
one request is refused — but a basis also carries the compiler's qualification state, so
requalifying the same pinned binary made a new basis over the same sources that nothing compared
with the old. A compilation whose basis matches an earlier succeeded run in everything but that
qualification must now reproduce the earlier run's semantic and view digests, or it is recorded as
the request's failed run with `nondeterministic_output`, naming the run it did not reproduce
(`20260925160100`, `KF-DOC-DETERMINISM-001`; [ADR 0002](../decisions/0002-liminal-backed-document-compiler.md)'s
dated note). Acceptance reads that record: once a run over the same sources and pinned compiler
has failed as `nondeterministic_output`, no succeeded run of theirs is accepted — not the run it
named, and not a later one that happens to match it — by the dispatcher precondition and by a
trigger on the acceptance row (`20260925170000`, `KF-DOC-DETERMINISM-002`). What that does not do
is in §100.35.

**KF-SAS-RQ-102.** Compilation SHALL be deterministic for a given source and toolchain, and the
result SHALL be addressed by its digest.

## 55. Preservation export

The export is the answer to "the database died". It carries every governed row in a canonical
form, and its inventory is **closed**: a table is in the export, or the export refuses to claim
completeness.

That closure is enforced across three places that must agree — the export section list, the
import target list, and the import order — and migration-seeded rows must be reconciled in the
restore path rather than colliding with rows the migrations already created.

Adding a governed table without updating all of them fails the round-trip test. This has caught
every new table added since it was written, which is the only reason to have it.

**KF-SAS-RQ-103.** The preservation inventory SHALL be closed, and a governed table absent from
it SHALL fail a gate rather than be silently omitted.

## 56. The round trip

Export, import into an **empty** database, export again, compare. If that holds, "the database
died" is a restore.

The test is `tests/round-trip/export.test.ts`, and the property it asserts is byte equality of
the two exports, not merely that the import did not error.

Backup and restore are the operational half of the same guarantee (§88), including a monthly
drill that pulls the newest off-site ciphertext back, checks it is the object recorded as sent,
decrypts it as `kf-drill`, restores it into a throwaway PostgreSQL 18 cluster that it deletes
afterwards, and records the result against the production ledger.
A backup is not valid until it has been restored, so the drill runs the **shipped scripts**
rather than a test-only path.

**KF-SAS-RQ-104.** An export imported into an empty database SHALL re-export byte-identically.

An export written by an earlier exporter must import too, because the backups are exactly that. A
table whose shape a migration changed is converted on import as the migration converted it, keyed
on what the archive itself carries — `work.deliverable`'s retired columns become
`work.deliverable_retired_attribute` rows (`20260925130100`,
`tests/round-trip/deliverable-upconversion.test.ts`) — and a section missing from a format-2
archive is accepted only when `section-eras.ts` names it as added later without a format bump,
file, manifest entry and count all absent together, and absent with the sections that arrived in
its commit and every section after it. A blanket rule would accept a truncated export. Where the
migration that added a section derived its rows rather than creating the table empty, the import
derives them the same way (storage locations, `20260902000200`).

**KF-SAS-RQ-248.** An export written by an earlier exporter of the same format SHALL import into
the current schema, each changed-shape table converted as its migration converted it, and a
section SHALL be accepted as absent only when it is named as a later addition.

**KF-SAS-RQ-105.** Restore SHALL be exercised on a schedule using the shipped scripts, and its
result SHALL be recorded.

---
