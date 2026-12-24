---
format: openwarrant/1.0
profile: spec
part_of: doc:SPEC.md
summary: Operations, from docs/sas/KF_Software_Architecture_Specification.md.
---
# Operations

## 84. The platform contract

**One platform: a GNU/FHS Linux host running systemd.**

The deployment artifacts are not portable to macOS, BSD, Windows, non-systemd Linux, or an
arbitrary container image. They rely on Bash with a GNU userland — `readlink -f`, `realpath -ms`,
`stat -Lc`, `find -printf`, `sha256sum`, `install` — and on FHS locations `/opt`, `/etc`,
`/var/lib`, `/run`, `/usr/bin`.

This is a trade, made deliberately. Portability was given up in exchange for being able to say
precisely what a host must provide, and then to check it. A contract that spans four platforms
is a contract that is verified on none of them.

**KF-SAS-RQ-160.** The deployment SHALL target exactly one declared platform contract, and SHALL
state it rather than implying portability.

## 85. Host requirements

The fact worth recording about the first six is that **every one was discovered by failure**, not
by design:

1. **pandoc**, in `/usr/local/bin`, `/usr/bin` or `/bin`, or at the absolute path
   `KF_PANDOC_PATH` names. The inherited `PATH` is deliberately not searched: a writable directory
   early on a service account's `PATH` would otherwise choose the program that parses evidence. A
   host without it answered every document import with HTTP 500. Undocumented until 2026-08-18.
   The version is deliberately unpinned (§52.3).
2. **A LaTeX engine** — `pdflatex`, from `texlive-latex-base`, `texlive-latex-recommended`,
   `texlive-fonts-recommended` and `lmodern` — for PDF rendering.
3. **python3**, on `PATH`. The fallback *is* the production path. Undocumented until 2026-08-20,
   the sixth of its kind, and found only by using a near-empty base image. A hosted runner with
   a fat default image would never have found it.
4. **Node.js** matching the engine range, as the real executable at `/usr/bin/node`. An `nvm`,
   `asdf`, shell alias or `PATH`-only installation does not satisfy the contract.
5. **bubblewrap** at `/usr/bin/bwrap`, with the kernel and unit qualified for the user, mount,
   PID, IPC, network, UTS and cgroup namespaces and the mount syscalls the worker permits.
6. **A PostgreSQL 18 client**, enforced by refusing any directory whose `psql`, `pg_dump`,
   `pg_dumpall` and `pg_restore` do not *all* report 18.

The 2026-09-23 hardening added three, and these were written down before a host needed them:

7. **gnupg**, because a backup is encrypted to a public key before it leaves the process that
   took it, and the drill decrypts it.
8. **rsync**, which ships the ciphertext off the host to an rsync destination; a Backblaze B2
   destination (§88) is reached without it.
9. **The PostgreSQL 18 server binaries** `initdb` and `pg_ctl`, at `KF_POSTGRES_SERVER_DIR`, for the
   drill's throwaway cluster.

[ADR 0039](../decisions/atoms/KF-ADR-0039-the-first-host-is-a-vps-on-a-tailnet-with-seaweedfs-and-b2.md),
proposed, added two for the first host, written down before it exists:

10. **tailscale** at `/usr/bin/tailscale`, with the host up on the tailnet and
    `TS_PERMIT_CERT_UID=kf-tls` in `/etc/default/tailscaled`, and **nginx** at `/usr/sbin/nginx`, on
    a host reached over a tailnet; `provision-host.sh --check` probes both. A host reached through a
    private CA instead (`KF_HOST_ACCESS=private-ca`) needs neither.
11. **SeaweedFS 4.48**, as `kf-objects`, the working object store. `provision-host.sh` installs it
    only from the pinned release tarball and only when both the tarball's and the `weed` binary's
    sha256 match `deploy/object-store/seaweedfs.release`, and refuses either that differs; and
    **curl**, which the store's readiness probe and bucket initialisation use
    (`deploy/object-store/ready.sh`, `init-buckets.sh`) and with which provisioning fetches the
    release.
12. **Python 3.13 with pip** at `/usr/bin/python3.13`, from which provisioning builds the
    embedder's closed runtime; and the LAMU engine the pins name, placed by a person at
    `/var/lib/kf/retrieval-supply/lamu` (§100.66).

Reading a PDF's text (§52.5) added one on 2026-12-24, written down before a host needed it:

13. **pdftotext**, from `poppler-utils`, in `/usr/local/bin`, `/usr/bin` or `/bin`, or at the
    absolute path `KF_PDFTOTEXT_PATH` names; the inherited `PATH` is not searched, for pandoc's
    reason. A host without it answers a PDF upload with HTTP 500.

`scripts/deploy/provision-host.sh` creates the accounts, directories and generated secrets a
machine can create, and `--check` changes nothing and lists what only a person can supply, each
with the path it goes in. It is step zero of the host preflight (§91.3). On a host whose
PostgreSQL 18 is local it also makes the database, its group roles, the migrator and one login per
service, each password only in that service's 0600 connection-string file; only a database
elsewhere leaves the logins to a person. Its first full run, on a VM shaped like the first host
(KF-WAR-0001 rehearsal, 2026-10-07), found 24 defects in the shipped scripts and units, each fixed
with a test that failed first (`docs/warrants/KF-WAR-0001/evidence/rehearsal-2026-10-07.md`).

The general lesson is a requirement in its own right, because it is the reason five of the first
six were found late.

**KF-SAS-RQ-161.** Every host requirement SHALL be stated and probed, and provisioning SHALL be
exercised on a minimal image rather than on one whose defaults hide the dependency.

## 86. Release and promotion

The workstation build is promoted **byte-for-byte**. The private host does not run a build,
resolve a newer dependency, or substitute source from another checkout.

Installation is immutable: a release is installed at a new path, verified against its checksum
manifest, and `/opt/kf` is switched atomically. The previous release is retained for rollback.
Nothing is ever rebuilt under the live path.

Until `0.1.0-draft.8` the switch and the rollback were two sentences in the deployment document.
`scripts/deploy/install-release.sh` is those sentences made executable: `install` verifies the
release with `migrate-release.sh check`, records what it verified, and points `/opt/kf.previous`
at the live release and `/opt/kf` at the new one by `rename(2)`, so the live path never
momentarily does not exist, as it did under `ln -sfn`; `rollback` re-verifies the previous release
against its recorded digest before swapping the two. It changes files only — never a service,
never the database — because when an application-only rollback is allowed is a decision the
deployment document states, not one the script can make.

A release tree must not depend on anything outside itself, and the verifier must say so —
`tests/deployment/release-self-contained.test.ts` is the gate.

**KF-SAS-RQ-162.** The artifact tested SHALL be the artifact deployed, promoted without
rebuilding, and installation SHALL be atomic and reversible.

## 87. Services and timers

Each service has an unprivileged account (§37); the units are counted in
[`generated/measurements.md`](../../generated/measurements.md).

| Service | Does |
|---|---|
| `kf-api` | the API |
| `kf-attestor` | verifies a bearer token and vouches to the database that its person is present (§24); the API reaches it over a Unix socket only the two of them can open |
| `kf-web` | the web workbench |
| `kf-worker` | background work, including outbox delivery |
| `kf-migrate` | applies one verified migration set |
| `kf-checkpoint` | signs a Merkle checkpoint over the audit log |
| `kf-audit-verify` | verifies the audit log against every signed checkpoint, holding no signing key |
| `kf-storage` | replicates and re-verifies artifact copies, and collects and records orphaned evidence bytes (§49), as the storage service actor |
| `kf-backup` | takes and records a backup |
| `kf-backup-offsite` | ships the newest backup's ciphertext off the host — to an rsync destination or, with the `b2` selector, a versioned Backblaze B2 bucket — and verifies it there, for B2 by reading back the version the bucket returned |
| `kf-restore-drill` | as `kf-drill`, pulls the newest off-site ciphertext back (from B2, exactly the recorded object version), decrypts it, restores it into a throwaway PostgreSQL 18 cluster and proves it |
| `kf-readiness` | checks the system is in the state it is supposed to be in |
| `kf-alert-heartbeat` | proves the alert path still reaches a person |
| `kf-alert@` | reports that a named unit failed, to a person |
| `kf-objects` | the working object store: SeaweedFS's S3 gateway on loopback, every byte under `/var/lib/kf-objects`, identities rendered at each start from credentials the service manager hands it ([ADR 0039](../decisions/atoms/KF-ADR-0039-the-first-host-is-a-vps-on-a-tailnet-with-seaweedfs-and-b2.md)) |
| `kf-objects-init` | creates the buckets with versioning on after every start of the store, and fails unless each reads back `Enabled` |
| `kf-tls-renew` | as `kf-tls`, renews the tailnet certificate with `tailscale cert` and, after `nginx -t`, reloads nginx |
| `kf-compiler-determinism` | as `kf-worker`, under the worker's sandbox and with exactly the worker's credentials (its native binding is the worker's, with another program), re-runs the newest recorded compilation successes and fails to an alert when one does not reproduce; records nothing (§100.35) |
| `kf-notify@` | `kf-notify@digest` e-mails each person what needs them, and `kf-notify@urgent` pushes, through the operational alert path, that something urgent does (§24B); as `kf-notify`, whose login executes two functions and reads no table |
| `kf-embedding` | as `kf-embedding`, the bge-m3 provider on the host's CPU, in a private network namespace shared only with the engine; runtime and model pinned by `/etc/kf/retrieval-runtime.json` (ADR 0039 decision 5, §100.66) |
| `lamu-retrieval` | as `kf-retrieval`, the LAMU engine over the encrypted derived index `/var/lib/lamu-retrieval/index`, serving the API and worker on a Unix socket; started when the index key arrives (`kf-retrieval-credentials.path`), taking it from the broker, never from a file |
| `kf-retrieval-key@` | as `kf-retrieval-key`, socket-activated per connection; releases the index key only to the engine's account for the installed release (§100.39) |

Timers: checkpoint hourly, readiness every fifteen minutes, urgent notification every five
minutes, backup, storage sweep, checkpoint verification, alert heartbeat, certificate renewal and
notification digest daily, compiler determinism re-run weekly, restore drill monthly. A timer that stops firing is
noticed: each declares how long it may be silent, and `scripts/timer-liveness.sh` reports one
that has been silent longer.

Two of these deserve emphasis because they are unusual. **`kf-backup-offsite` verifies the copy
at the destination**, not at the source, because a backup verified only where it was written
proves the writer worked. And **`kf-alert-heartbeat` exists to prove the alert path itself**: an
alerting system that has never delivered an alert is an untested alerting system, and the first
real alert is a bad time to find out.

**KF-SAS-RQ-163.** Each service SHALL run under a distinct unprivileged account, sharing one only
where two units require identical secrets and identical data.

**KF-SAS-RQ-164.** The alerting path SHALL be exercised on a schedule independently of any
failure, and its delivery to a person SHALL be evidenced.

## 88. Backup and restore

Daily backup, off-site copy verified at the destination, monthly restore drill running the
shipped scripts. Backup scripts pass no password on a process command line;
`tests/backup-restore/script-credentials.test.ts` asserts it.

Three rules added on 2026-09-23, each closing a way a backup could exist without being one:

- **Encrypted before it leaves.** The archive is encrypted to a recovery public key before
  anything ships, and only ciphertext goes off the host; the off-site copy records its digest,
  re-measured at the destination — for Backblaze B2 by reading back in full the version the bucket
  returned, whose identity is recorded in `ops.backup_copy.provider_object` (`20261002000100`) —
  and the drill pulls back that exact version, refusing any other.
- **Local copies are pruned only once an off-site copy exists.** A backup whose only copy is on
  this host is never pruned, however old; free space is checked before one is taken.
- **A local path is not off-site** unless a person attested it as a separate physical failure
  domain. `ops.backup_copy.offsite_basis` records why a copy counts, from what the script did
  rather than what an operator typed: a remote host, an attested domain, or, for B2, a remote
  object (`remote-object`), which counts only with the provider's object identity recorded.

B2 credentials reach the host only through the volatile per-consumer delivery
(`docs/deployment/b2-credential-custody.md`, `docs/deployment/drill-b2-credential-delivery.md`).

And one found on 2026-09-24 that made every deployed backup fail, which is why it is stated as a
requirement below. **The backup is taken by a login holding only `kf_backup`**, as
`provision-host.sh` provisions it, and until `20260925130000` that login could not take one:
`pg_dump` locks every table whose definition it dumps, and `kf_backup` had no usage on `search`
or `retrieval` and no select on tables added since its grant, so the dump failed on its first
statement — while the restore drill, which ran the same script as the superuser, passed. Worse was
waiting behind that: a dump by a login row security binds reads only what policies admit, and
seventeen tables, `core.object` and `core.audit_event` among them, had no policy for the backup
login, so a dump that did run would have held no records at all. Now `backup.sh` passes
`--enable-row-security`; every table whose rows are dumped carries a policy letting `kf_backup`
read all of it, with no restrictive policy narrowing it; the tables whose rows are excluded —
transient observations (§64B), the seal key, attestations — are granted `MAINTAIN` only, enough to
take the lock and not to read; and `tests/backup-restore/drill.test.ts` runs the shipped script as
a `kf_backup` login, asserts no table is out of its reach, and asserts the export it takes holds
every object. A drill that runs as a more privileged login than the backup proves a different
backup.

Point-in-time recovery is available and **not the default posture**: `deploy/postgres/pitr.conf`
turns on WAL archiving for a deployment whose declared recovery objective requires it, and it
requires a restart because `archive_mode` cannot be reloaded.

One line in that file is a general lesson. The archive command is `test ! -f <dest> && cp <src>
<dest>`, and the comment states why `cp -n` is **not** a substitute: it exits 0 when it skips.
An archive command that reports success for a file it did not write is a backup that silently
has a hole.

WAL retention is deliberately not set there: WAL is deleted by oldest base backup, not by age,
because age-based deletion can remove the WAL a retained base backup still needs.

**KF-SAS-RQ-165.** A backup SHALL be verified at its destination, and restore SHALL be proven on
a schedule using the shipped procedure.

**KF-SAS-RQ-166.** An archiving command SHALL fail on a write it did not perform, and SHALL NOT
report success for a skipped file.

**KF-SAS-RQ-245.** A backup SHALL be taken by a login holding only the backup role, SHALL hold
every row the backup claims to include, and its restore SHALL be proven from a backup taken by
that same login.

## 89. Checkpoints

An hourly signed Merkle checkpoint over the audit log, produced by `apps/checkpoint` — a
**separate process precisely so the Ed25519 signing key is not reachable from the API**. It runs
in two modes, `--run` and `--verify`, so the same code that signs can check.

Host preflight includes proving that the API service account cannot read the private key. The
signer reads the audit log and the actions' targets through its own login, `kf_checkpoint`, without
row locks and under its own row-security policy on `core.action` (`20261007900000`): until the
rehearsal nothing had run it as anything but the database owner, and through its own login it found
nothing to sign.

**KF-SAS-RQ-167.** Audit checkpoint signing SHALL run in a process the serving application
cannot reach the key of, and that isolation SHALL be evidenced on the host.

## 90. Readiness and alerting

`kf-readiness` runs every fifteen minutes and checks the system is in the state it is supposed to
be in — not that it responds. §91.2 states the distinction that makes this worth having. Among
what it compares against what the release declares: the seeded ontology's digest
(`schema_release`, §45), the live planner settings (`planner_settings`, §40), row security against
the migrations' declared set (`row_security_reconciled`, §38), and the audit chain's links and
their formats (§30).

## 91. Commissioning

**91.1 The boundary.** `docs/deployment/private-host.md` is a deployment contract, and its own
first paragraph refuses to be read as anything else: it is not a production claim, a
commissioning record, or evidence of institutional readiness. A host may serve records only after
every required control has been exercised **with evidence from that host**.

**91.2 Availability is not approval.** The strongest sentence in the operational documentation is
the instruction never to treat service availability as institutional approval. A system that
answers requests has proven it is running. Whether it is authorised to hold records is a
different question and is answered by evidence, not by uptime.

**91.3 Preflight.** The numbered checks in `docs/deployment/private-host.md` before any shared
user is admitted — cited, not counted here, because they grow. They begin with
`provision-host.sh --check` exiting clean, and include: a valid bearer succeeds while a wrong
issuer, wrong audience, unknown subject and revoked identity all fail; fixed-identity headers are
ignored; the API account cannot read the checkpoint key; the API refuses to serve through a login
row-level security cannot bind, or one holding `kf_attestor` or `kf_service_actor`; and stopping
the attestor turns bearer requests into 503 `attestor_unavailable` — not 401, which would tell the
caller their token was refused, and not a request served by the API vouching for them itself
(§24); nothing listens on the public interface but the private network's transport
(`public_exposure`), and nginx listens only on the private addresses (`reverse_proxy_posture`).
And then: **reboot the host and re-run them.** A service that works only in the install shell is
not deployed.

People reach the first host over a tailnet ([ADR 0039](../decisions/atoms/KF-ADR-0039-the-first-host-is-a-vps-on-a-tailnet-with-seaweedfs-and-b2.md),
proposed). Its name is its tailnet name, `<host>.<tailnet>.ts.net`; its certificate is the
publicly trusted one `tailscale cert` issues for that name, renewed daily by `kf-tls-renew.timer`
(§87); and nginx terminates TLS on the tailnet address alone. A host reached through a private
network with a certificate from a CA its operator runs remains the alternative
(`KF_HOST_ACCESS=private-ca`, `docs/deployment/private-host.md`). nginx on a tailnet host waits at
boot for the address it listens on (`deploy/nginx/nginx-waits-for-tailnet.conf`), and Debian's
default site is removed and nginx restarted, never reloaded, since a reload keeps `0.0.0.0:80` open.
`evidence_receipts` reads the receipts `install-release.sh` and `migrate-release.sh` write, and owes
a compiler qualification only for a release that declares `liminal=sealed`; `kf-commissioning
--json` writes its report to stdout. The step-by-step for the first host is
`docs/deployment/first-host-runbook.md`, and the controls no check covers are enumerated in
`docs/warrants/KF-WAR-0001/evidence/uncovered-controls.md` (KF-SAS-RQ-169).

**91.4 What no check covers.** Recorded explicitly, because an earlier revision claimed blanket
coverage that was untrue of four items. Real-provider browser evidence has no check. Firewall
rules have no check: `public_exposure` reads what listens on the host, and what the firewall
admits is a port scan of the public address made by a person. Filesystem denial of key access
remains host evidence. And no person has yet received an alert — there is no check for that, and
none is possible from the repository.

**KF-SAS-RQ-168.** Commissioning SHALL require evidence produced on the host being commissioned,
and service availability SHALL NOT be accepted as evidence of authorisation.

**KF-SAS-RQ-169.** Controls that no automated check covers SHALL be enumerated as such.

## 92. Threat model

`docs/threat-model/` states controls as tables of *where* and *proven by*. That specificity is
what makes the document worth reading, and it is also a hand-maintained index into a moving tree.

So `tests/deployment/docs-references.test.ts` checks that every repo-relative path any document
cites **resolves**. A renamed test file does not break the build; it breaks the document,
silently, by leaving a claim pointing at nothing — and a control whose evidence cannot be found
is indistinguishable from one that was never true.

The test states its own limit, which is the honest thing to do: it checks the reference resolves,
not that the file says what the document claims. Reading those rows against their tests is human
review; the test automates the part that rots.

A path that resolves cannot catch a control that cites no path at all, and one did: a threat-model
row whose "Proven by" cell read `—` while a test had proved it all along.
`tests/deployment/threat-model-references.test.ts` now parses every table with a "Proven by"
column and requires each cell to name at least one backticked path that exists, or to say `same`
under a proven row of the same table, with a planted table that must yield exactly its three
findings.

**KF-SAS-RQ-170.** Every documented control SHALL cite the artifact that proves it, and a gate
SHALL verify that every cited path resolves.

## 93. What operations cannot supply

Three things that no amount of engineering in this repository produces, stated so that a plan
which assumes otherwise is recognisably wrong:

**93.1 A commissioned host.** Nothing here creates one. Four of the five v1.0 criteria queue
behind that single fact. ADR 0004's seven-day floor is waived ([ADR 0032](../decisions/0032-the-seven-day-floor-is-waived.md)),
so cutover is reachable on the day a host exists rather than a week after — at the cost of the one
condition that could observe a restart, a certificate rotation or a daily timer, which the
remaining three do not.

**93.2 Evidence from a real identity provider in a real browser.** The automated proof uses a
controlled OIDC fixture, which is the right tool for a regression test and is not evidence about
a production provider.

**93.3 An alert a person actually received.** The heartbeat proves the path can run. Only a
person confirming receipt proves it reaches them.

**KF-SAS-RQ-171.** Claims requiring host, provider or human evidence SHALL be marked as
outstanding until that evidence exists, and SHALL NOT be inferred from a passing test.

### 93A. Fixture corpora

A test that seeds its own dozen records proves the code handles those records. Fictional
companies, each built from a permissively licensed public corpus, stand in for an organization's
real volume and variety, so that a defect which appears only at the size and mess of a company
appears here first. Each is loaded as its own organization:

| Organization | Built from (licence) | Fixture |
|---|---|---|
| Véracier Industries S.A. | EDiTh (Apache-2.0), multilingual PDFs | `fixtures/veracier/` |
| Redwood Inference, Inc. | EnterpriseRAG-Bench (MIT) | `fixtures/enterprise-rag-bench/` |
| Lee's Market, MediConn Solutions, Elexion Automotive | DRBench (Apache-2.0) | `fixtures/drbench/` |
| The Agent Company, Inc. | TheAgentCompany (MIT) | `fixtures/theagentcompany/` |

Their sizes are recorded, not repeated here: each fixture's `overlay/stats.json` counts its
documents and people, its README says what loaded and what was refused, and
`fixtures/multi/README.md` sets them side by side; `NOTICE` carries the attributions. The corpora
themselves live outside the repository, and the samples of all but Véracier's are committed.

**They are loaded through the real paths.** People, role assignments and organizations are written
by the owner-credential commands of §33 — the enumerated exception to the dispatcher, used exactly as
a deployment uses it — and everything after is the API: each document through `POST /ingest`, each
grant as a `grant_access` act, each record and observation as an act dispatched by the person who
performs it (`fixtures/lib/loader.mjs`). A load is idempotent: a second run replays every act.

**The wall between them is tested.** `tests/deployment/multi-org-isolation.test.ts` takes every
ordered pair of organizations on one stack and requires that the second's records are not found,
not searchable, not counted and not actable by the first's people. It was falsified before it was
trusted: with the object read policy's organization clause dropped, and separately with search's
organization filter removed, it failed, and passed again once each was restored (commit
`18b5877a`). It runs against the sample stack, opt-in (`KF_MULTI_LIVE=1`), not in the default
suite.

**Véracier searches by meaning.** Its stack runs the retrieval engine of §64A beside the Fabric,
with a local embedder — BAAI/bge-m3 (MIT) at a pinned revision, loaded offline and bound to
loopback (`fixtures/veracier/stack/`). The multi-organization stack starts no engine of its own;
the other corpora's baselines are scored with the API given one (`KF_RETRIEVAL_SOCKET`, the seam
`fixtures/lib/baseline.mjs` shares), and each report says whether semantic ranking was present.

**Numbers belong to reports.** Each corpus's search baseline is written by its
`search-baseline.mjs` to `fixtures/<corpus>/reports/search-baseline.md` and `.json`, and is cited
from there, never retyped here or anywhere else.

**The baselines are fused, and keep the numbers they replace.** Since `0.1.0-draft.9` every
baseline scores the lexical list, the semantic list and the fused list served first (§64A), each
under its ranking's name, and keeps the previous run's summary beside it as
`reports/search-baseline.2026-09-25.json`, shown in the report's "before" columns: every word
required, English stemming for every language, and two lists shown lexical first. The four reports
— [`veracier`](../../fixtures/veracier/reports/search-baseline.md),
[`enterprise-rag-bench`](../../fixtures/enterprise-rag-bench/reports/search-baseline.md),
[`drbench`](../../fixtures/drbench/reports/search-baseline.md) and
[`theagentcompany`](../../fixtures/theagentcompany/reports/search-baseline.md) — say, read
honestly, that fusion beats both of its sources on two corpora, EnterpriseRAG-Bench and DRBench,
and falls below the semantic list alone on the other two, Véracier and TheAgentCompany. The reason
is where the words do not overlap: Véracier's questions name people, products and figures in words
its mostly French documents do not hold, and TheAgentCompany's are whole task statements, so few
records hold half of a question, and the word matches that remain rank records the semantic list
does not; reciprocal rank fusion places those among its first ten. Véracier's report records that
reason; TheAgentCompany's records only the query design behind it. §100.45 carries it as a gap.
Nothing was tuned to move these numbers (§64).

That paragraph describes the `kf.fused.rrf.v1` runs. Each report now also carries a run under
`kf.fused.rrf.v2`, whose word matches vote by their share of the question above the floor (§64A),
and keeps the `v1` run beside it. The vote was chosen by a rule stated before the held-out half
of the questions was read, not fitted to them (`packages/search/AUTHORITY.md`), and the trade it
makes is §100.45's.

The corpora have already paid for themselves in defects, each surfaced by loading a company
rather than a test's handful of records: a NUL in a source answered 500 (§52.1); scanned PDFs exceeded the ingest body limit and
every file's parsed text was unsearchable (§48, §52.4); an observation naming another
organization's record answered 500 (§8A); a record embedded after its band version moved stayed
unfindable by meaning (§64A); and a title over 240 characters answered 500 (§48).

---
