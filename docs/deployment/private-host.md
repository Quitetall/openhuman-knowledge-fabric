# Private-host dogfood deployment

This is the deployment contract for the first shared dogfood host. It is not a production
claim, a commissioning record or evidence of institutional readiness. The host may serve
records only after every required control below has been exercised with evidence from that
host.

## Boundary

- The only permitted profile is `KF_DEPLOYMENT_PROFILE=dogfood`.
- Application processes run with `NODE_ENV=production`.
- A reverse proxy terminates TLS before either the API or web process; the API receives
  `KF_TLS_TERMINATED_UPSTREAM=1` and listens on loopback only (`HOST=127.0.0.1`, pinned on the
  unit's command line).
- Keycloak authenticates the person. PostgreSQL remains the authority for identity links,
  current role assignments, classification and action permission.
- The workstation build is promoted byte-for-byte. The private host does not run `pnpm build`,
  resolve a newer dependency or substitute source from another checkout.
- The fixed `KF_DEV_*` caller is absent. Setting `KF_ALLOW_FIXED_IDENTITY=1` cannot enable it in
  this profile.

The Next.js dogfood path uses OIDC authorization code with PKCE, an encrypted owner-only-file
session key and bearer forwarding to the API. Repository fixtures exercise that boundary; they
are not evidence against a real Keycloak realm. The web unit remains blocked from shared use
until the host's realm, audience mapper, subject links and role assignments pass preflight.

## Target topology

```text
browser or API client
        |
        | HTTPS
        v
reverse proxy ----> Keycloak (issuer, login, MFA/session policy)
        |
        +----------> API :4000 ----> PostgreSQL 18
        |                    \-----> S3-compatible object store
        |
        +----------> Web :3000 ----> API :4000 (server-side bearer forwarding)

API :4000 --(Unix socket)--> kf-attestor ----> PostgreSQL 18 (own login, kf_attestor)
worker ---------------------> PostgreSQL 18
checkpoint signer ----------> PostgreSQL 18 + isolated signing key
```

PostgreSQL, object storage and Keycloak may begin on the same private host for bounded dogfood,
but they need independent credentials, backups and off-host copies. The workstation Compose
file is a dependency rehearsal with public credentials and Keycloak `start-dev`; it is never
copied onto the host as deployment configuration.

## First host (ADR 0039)

The first commissioned host is a rented KVM VPS (about 4 vCPU and 8 GB, Debian 13). People reach
it over a Tailscale tailnet, and it publishes nothing. Its certificate is the publicly trusted one
`tailscale cert` issues for its tailnet name. Its durable artifact copies and its encrypted
off-site backups are in Backblaze B2. That is ADR 0039, proposed on 2026-10-03 and not yet on
this branch (`KF-ADR-0039-the-first-host-is-a-vps-on-a-tailnet-with-seaweedfs-and-b2.md`, on
`harden/defensive-posture`).
The rest of this document applies unchanged. This section is the order to do it in, and it names
what is specific to this host.

**The alternative it replaces.** The rest of this document was written for a host on a private
network with a certificate from a CA you run: the private-CA path, with
[`deploy/nginx/knowledge-fabric.conf`](../../deploy/nginx/knowledge-fabric.conf) and an `rsync`
off-site destination. That path still works. Set `KF_HOST_ACCESS=private-ca` in
`/etc/kf/tailnet.env` and provisioning checks none of the tailnet items below. Each person's
devices must then trust your CA, which is the cost ADR 0039 chose not to pay.

### 1. What the owner sets up (outside this repository)

1. **The VPS.** Full virtualisation (KVM), not a container plan: bubblewrap needs real user,
   mount and PID namespaces (§85.5), and the host preflight refuses a plan that lacks them. Keep
   the provider's web console login. Once the firewall is on, it is the second way in.
2. **Tailscale.**
   - Install tailscale from pkgs.tailscale.com.
   - Run `sudo tailscale up` and approve the host in the admin console.
   - In the console's DNS settings, turn on MagicDNS and **HTTPS Certificates**; without them
     `tailscale cert` refuses.
   - Join each person's devices.
   - Write `TS_PERMIT_CERT_UID=kf-tls` into `/etc/default/tailscaled`, then run
     `systemctl restart tailscaled`. This lets the renewal unit fetch the certificate without
     operator rights over tailscaled.
   - Confirm `ssh <host>.<tailnet>.ts.net` works before step 6 closes the public address.
3. **Backblaze B2.** Two private buckets, in one region:
   - **The backup bucket.** Account, bucket and key setup for encrypted off-site backups is
     [backup custody](backup-custody.md), and nothing here repeats it. Its application key does
     not go on the host by hand. It is delivered from the workstation's encrypted store through
     the volatile channels in [B2 credential custody](b2-credential-custody.md) (copier) and
     [drill B2 credential delivery](drill-b2-credential-delivery.md) (restore drill). The
     transport, and what it verifies, is [the B2 ciphertext transport](b2-ciphertext-transport.md).
   - **The durable bucket.** Every artifact version is replicated here (the `durable` store,
     ADR 0017). Create a key restricted to it with listBuckets, listFiles, readFiles and
     writeFiles, and no deleteFiles. Its keyID is `S3_DURABLE_ACCESS_KEY_ID` in
     `/etc/kf/storage/storage.env`. Its applicationKey is the 0600 file
     `/etc/kf/storage/s3-durable-secret`, written by hand, never on a command line. The bucket
     page shows the endpoint (`https://s3.<region>.backblazeb2.com`) and the region (`<region>`).

### 2. `provision-host.sh --check`

Install the release (step 3 shows how), then run `sudo /opt/kf/scripts/deploy/provision-host.sh`
once to create what a machine can. After that, `--check` lists what only you can supply, each with
its path. On this host the database logins are no longer among them: with PostgreSQL 18 installed
locally (Debian: `postgresql-18` from apt.postgresql.org), provisioning makes every login and its
connection string itself ([Provision the host](#provision-the-host)). Besides the keys described
there, it asks for:

- **host requirements:** `tailscale` at `/usr/bin/tailscale` and `nginx` at `/usr/sbin/nginx`
  (Debian: `apt install nginx-light`);
- **the tailnet:**
  - `tailscale status` must report the host up;
  - `/etc/kf/tailnet.env` needs `KF_TAILNET_HOSTNAME` (`<host>.<tailnet>.ts.net`) and
    `KF_TAILNET_ADDRESS` (`tailscale ip -4`). Provisioning fills both from `tailscale status`
    once the host is up, and reports a value that disagrees with it;
  - `/etc/default/tailscaled` needs `TS_PERMIT_CERT_UID=kf-tls`;
  - the certificate goes in `/etc/kf/tls/tailnet.crt`;
- **nginx:** Debian's `/etc/nginx/sites-enabled/default`, which listens on `0.0.0.0:80`, must be
  removed, and nginx then **restarted**: a reload keeps the wildcard `:80` socket the default site
  opened, measured on the 2026-10-07 rehearsal. Provisioning also installs a drop-in
  (`/etc/systemd/system/nginx.service.d/kf-tailnet-address.conf`) that makes nginx wait at boot
  for the tailnet address it listens on; without it nginx lost the race with tailscaled and the
  rehearsal host came back from its first reboot serving nothing. Provisioning renders
  [`deploy/nginx/knowledge-fabric-tailnet.conf`](../../deploy/nginx/knowledge-fabric-tailnet.conf)
  for this host into `/etc/nginx/sites-available/knowledge-fabric.conf` and enables it;
- **the off-site bucket:** `provision-host.sh` does not ask for it. `KF_OFFSITE_DESTINATION=b2`
  and `KF_DRILL_OFFSITE_SOURCE=b2` select it, and its B2 settings arrive by the
  delivery in [B2 credential custody](b2-credential-custody.md) and
  [drill B2 credential delivery](drill-b2-credential-delivery.md). Their root-only status commands,
  `b2-status` and `drill-b2-status`, say whether a generation is ready on this boot;

- **the durable bucket:** in `/etc/kf/storage/storage.env`, `S3_DURABLE_ENDPOINT`,
  `S3_DURABLE_REGION`, `S3_DURABLE_ACCESS_KEY_ID` and `S3_DURABLE_BUCKET`, with the secret in
  `/etc/kf/storage/s3-durable-secret`. B2 documents no conditional writes. If the first
  replication fails on `If-None-Match`, set `S3_DURABLE_CONDITIONAL_CREATE=false`
  ([`storage.env.example`](../../deploy/systemd/storage.env.example) says what that costs).

Re-run `--check` until it exits 0.

### 3. Install

Build once on the workstation ([Build once on the workstation](#build-once-on-the-workstation)).
Copy the archive to the host over the tailnet, then install it with `install-release.sh`
([Install and roll back](#install-and-roll-back-install-releasesh)). Apply the migrations with
`kf-migrate.service`. The API's origins (`KF_WEB_ORIGIN=https://<host>.<tailnet>.ts.net`,
`KF_API_ORIGIN=https://<host>.<tailnet>.ts.net:8443`; a tailnet name has no subdomains, so the API
is on the same name at port 8443), the web's redirect URI and the notifier's origin are filled by
`provision-host.sh` from the tailnet name; until 2026-10-07 they were typed by hand. Then enable the services and timers as
[`deploy/systemd/README.md`](../../deploy/systemd/README.md) lists them.

Keycloak's issuer must be https and reachable by the people signing in, which on this host means
the tailnet name. Neither template proxies Keycloak (the issuer is its own authority boundary), and
**this repository does not configure Keycloak's TLS on the tailnet host**. Decide it at
commissioning: Keycloak serving its own HTTPS on the tailnet address, or a reviewed nginx server
for it. Record the issuer in `OIDC_ISSUER`.

### 4. Certificate

```sh
sudo systemctl enable --now kf-tls-renew.timer
sudo systemctl start kf-tls-renew.service     # tailscale cert, then nginx -t, then reload
```

`kf-tls-renew.service` runs as `kf-tls`. It writes `/etc/kf/tls/tailnet.crt` and `tailnet.key`
(the key 0600, owned by `kf-tls`), and only its last two steps run with privileges: `nginx -t`,
then the reload. A configuration nginx refuses is never loaded, and the unit fails and alerts. The
certificate lasts 90 days. `tailscale cert` returns the cached one until renewal is due, so the
daily timer costs nothing. The timer declares `X-KF-MaxSilenceSec`, so `scripts/timer-liveness.sh`
names it if it stops firing, weeks before the certificate would lapse.

Then the firewall. Do this only after `ssh <host>.<tailnet>.ts.net` works:
[`deploy/nftables/knowledge-fabric-tailnet.nft`](../../deploy/nftables/knowledge-fabric-tailnet.nft)
drops everything on the public interface except tailscaled's WireGuard port (`udp/41641`) and the
ICMP and DHCP replies the address needs. Include it from `/etc/nftables.conf`, run
`nft -c -f /etc/nftables.conf`, then `systemctl enable --now nftables`.

### 5. Commissioning

Run `kf-commissioning` as in [Commissioning: run it, do not read it](#commissioning-run-it-do-not-read-it),
with this host's values:

```sh
KF_PUBLIC_HOSTNAME=<host>.<tailnet>.ts.net \
KF_TLS_CERTIFICATE=/etc/kf/tls/tailnet.crt \
KF_TLS_PRIVATE_KEY=/etc/kf/tls/tailnet.key \
KF_REVERSE_PROXY_CONFIG=/etc/nginx/sites-available/knowledge-fabric.conf \
KF_PRIVATE_LISTEN_ADDRESSES="$(tailscale ip -4),$(tailscale ip -6)" \
  …the rest as in that section… kf-commissioning
```

On this host, two checks carry ADR 0039's access rule:

- `reverse_proxy_posture` refuses any nginx `listen` that is not on one of those addresses or
  loopback: a bare port, `0.0.0.0`, `[::]` or a public address.
- `public_exposure` lists the host's listening sockets (`ss`). Every one must be on loopback, on a
  tailnet address, bound to `tailscale0`, or the tailnet transport (`KF_PUBLIC_LISTEN_ALLOWED`,
  default `udp:41641`). If your provider assigns the public address by DHCP, add `udp:68` there
  deliberately; the check names everything else.

Neither proves what the firewall admits. The evidence for that comes from outside the tailnet: a
port scan of the public address (`nmap -Pn -p- <public address>` and
`sudo nmap -sU -p 41641 <public address>`) shows nothing open but `41641/udp`. Record it with the
commissioning output.

Then run the backup path once by hand: `systemctl start kf-backup.service`, which pulls in
`kf-backup-offsite.service`. Its journal must record a verified remote cloud object. Then run
`systemctl start kf-restore-drill.service`. The drill pulls back exactly the recorded version, and
its notes carry `transport=b2 backup_copy_id=<id>`. What each step proves and does not prove is in
[the B2 ciphertext transport](b2-ciphertext-transport.md#evidence-and-remaining-commissioning).

### 6. Reboot

Reboot the host. Then re-run `provision-host.sh --check`, the certificate unit, `kf-commissioning`
and the port scan. A service that works only in the install shell is not deployed (§91.3), and a
firewall loaded only by hand is not a firewall.

## Supported host platform

The current private-host artifacts support one platform contract: a GNU/FHS Linux host using
systemd. They are not portable deployment artifacts for macOS, BSD, Windows, non-systemd Linux
or an arbitrary container image. Release and verification scripts rely on Bash plus GNU
userland behavior such as `readlink -f`, `realpath -ms`, `stat -Lc`, `find -printf`,
`sha256sum`, `install` and FHS locations under `/opt`, `/etc`, `/var/lib`, `/run` and
`/usr/bin`.

Install **pandoc** in `/usr/local/bin`, `/usr/bin` or `/bin`, or set `KF_PANDOC_PATH` to its
absolute path, for the process that serves document import. The inherited `PATH` is not searched:
a writable directory early on a service account's `PATH` would otherwise choose the program that
parses evidence.
Install a **LaTeX engine** beside it — `pdflatex`, from `texlive-latex-base
texlive-latex-recommended texlive-fonts-recommended lmodern` on Debian/Ubuntu — for the process
that renders master records to PDF: pandoc produces a PDF only through an engine, and it is a
separate package. Prove both exactly as CI does:
`printf '# probe\n\nOne paragraph.\n' | pandoc --from=gfm --to=pdf --standalone -o /tmp/probe.pdf`.
`packages/documents/src/internal/pandoc-parser.ts` runs
`pandoc --sandbox --from=<format> --to=json +RTS -M512m -RTS` as a child process, so a host
without it answers every document import with HTTP 500 and logs `pandoc not found in
/usr/local/bin:/usr/bin:/bin` — the API deliberately does not tell the caller more than a request
id.

The child runs under limits a hostile source cannot choose, because pandoc's Markdown reader is
super-linear on some inputs: 10 KB of nested blockquotes drove it to 8.5 GB RSS, and 30 000
nested link brackets ran past two minutes, both — until 2026-09-23 — while holding the
`attach_evidence` transaction open. `POST /ingest`, `POST /documents` and `kf ingest` now parse
before their transaction opens and before a byte is stored
(`packages/documents/src/internal/preparse.ts`); the act inside the transaction only checks that
the parse was computed over the exact bytes it verified (SHA-256 and media type) and refuses it
otherwise. The pre-parse travels in-process, never in the payload, and only `preparseDocument`
can make one. An act dispatched with no pre-parse (the generic `/actions` route, the dogfood
loaders) still parses inside its transaction, bounded as below. `--sandbox` denies the reader file and network access; `+RTS -M` caps the GHC heap
(`KF_PANDOC_MAX_HEAP_MIB`, default 512); a wall-clock deadline SIGKILLs the child
(`KF_PANDOC_TIMEOUT_MS`, default 30 000); stderr kept for diagnostics is capped
(`KF_PANDOC_MAX_STDERR_BYTES`, default 64 KiB). A source that trips one is answered
`422 document_refused` with `detail.reason` of `timeout`, `memory`, `output_limit` or
`parser_failed`, never with pandoc's stderr, which can quote the source. The RTS flag is the one
pandoc's own manual recommends in its security notes; a build linked without `-rtsopts` would
fail every parse with "Most RTS options are disabled" — loudly, rather than parsing unbounded.
Measured accepted on 3.10.2; the CI host's 3.1.3 runs the same flag in the parser tests.

**This requirement was undocumented until 2026-08-18**, when CI ran the suite on a machine that
was not the workstation and three import tests failed opaquely. It had always been satisfied here
by pandoc being installed years ago for something else, which is the same way the PostgreSQL 18
client and `/usr/bin/node` were satisfied: by accident of one machine's history.

**The version is an open question, not a settled requirement.** The parser reads
`pandoc-api-version` from the AST and records it as the atoms' `parserVersion`, so the version is
carried in the provenance rather than assumed — but nothing requires a particular one, and two
hosts running different pandocs can produce different atoms for the same source. For a system
whose parity criterion is byte-identical compilation, that is worth a decision rather than a
default. Recorded here so the decision is visible; not taken here.

**A third version was measured on 2026-08-26, and it agrees.** The first host to exist runs
pandoc 3.1.11.1 — a version between the two the drift digests were frozen against, which
bracketed it without covering it. All ten drift-prone constructs were re-run there, using the
parser out of the INSTALLED release rather than one rebuilt for the occasion:

| pandoc   | where                | result |
| -------- | -------------------- | ------ |
| 3.1.3    | CI, ubuntu-24.04 apt | 10/10  |
| 3.1.11.1 | this dogfood host    | 10/10  |
| 3.10.2   | workstation          | 10/10  |

So "no version pin required" now rests on three versions rather than two, and the host is no
longer an assumption. The question stays open on purpose: three agreeing versions is evidence,
not a guarantee, and the constructs are the ones thought most likely to drift rather than a
proof that none can.

Install **pdftotext**, from **poppler-utils** on Debian/Ubuntu, in `/usr/local/bin`, `/usr/bin` or
`/bin`, or set `KF_PDFTOTEXT_PATH` to its absolute path (a relative one is refused), for the
process that serves `POST /ingest` and `kf ingest`. As with pandoc, the inherited `PATH` is not
searched. Prove it exactly as CI does, on the PDF the pandoc probe above produced:
`pdftotext -enc UTF-8 /tmp/probe.pdf - | grep paragraph`.
`packages/documents/src/internal/pdf-parser.ts` reads a PDF's text layer into search
(SAS §52.5). A host without it answers a PDF upload with HTTP 500 and logs `pdftotext not found
in /usr/local/bin:/usr/bin:/bin`, so **install poppler-utils before deploying a release that
reads PDFs**; a host that never receives a PDF never looks for it.

The child runs with an empty environment, `/` as its working directory, the PDF on stdin and no
descriptor but its three pipes, under these limits, each with its default and the variable that
overrides it (a positive integer; any other value fails every PDF parse loudly):

| limit                                                                                    | default   | variable                        |
| ---------------------------------------------------------------------------------------- | --------- | ------------------------------- |
| source size; a larger PDF is kept and not read                                           | 20 MiB    | `KF_PDFTOTEXT_MAX_SOURCE_BYTES` |
| pages read from the front; the rest are recorded as conversion loss `pdf_pages_not_read` | 500       | `KF_PDFTOTEXT_MAX_PAGES`        |
| wall-clock deadline, then SIGKILL                                                        | 30 000 ms | `KF_PDFTOTEXT_TIMEOUT_MS`       |
| address space (RLIMIT_AS, set by `/bin/sh`'s `ulimit -v` before it execs pdftotext)      | 512 MiB   | `KF_PDFTOTEXT_MAX_MEMORY_MIB`   |
| text output, past which the child is killed                                              | 16 MiB    | `KF_PDFTOTEXT_MAX_OUTPUT_BYTES` |
| stderr kept; the rest is discarded                                                       | 64 KiB    | `KF_PDFTOTEXT_MAX_STDERR_BYTES` |

**What is not enforced**: the child is not in a network or filesystem sandbox. poppler has no
network client and resolves no remote reference, and it opens only its own configuration and
font files; that is the reason, and it is a property of poppler, not a wall. `/bin/sh` must
support `ulimit -v` (dash and bash do); one that cannot set the ceiling makes every PDF fail
loudly rather than be read unbounded. The address-space ceiling is checked at the first parse by
running `pdftotext -v` under it, so a ceiling too low to start pdftotext at all is an error in the
log, not a stream of unreadable PDFs.

**A PDF that cannot be read is kept, not refused**, unlike a document pandoc refuses: an image-only
scan, a damaged or encrypted file, or one that tripped a limit is stored with no parse,
found by its title, and `POST /ingest` answers `"text": "unreadable"` (`"read"` when its words were
recorded, `"not_applicable"` for a kind of file the Fabric does not read text from). No OCR is
run (SAS §100.83). `parserVersion` is the version `pdftotext -v` reports; layout can differ
between poppler releases, so no PDF golden is frozen from one host (SAS §52.3).

Install **python3**, on `PATH`, for the LamQuant compatibility oracle.
`packages/documents/src/lamquant-compat.ts` runs the source gates through
`options.pythonExecutable ?? 'python3'`, and nothing in the codebase supplies that option — the
fallback IS the production path. A host without python3 fails every compatibility run with
`spawn python3 ENOENT`.

**This requirement was undocumented until 2026-08-20**, and it is the sixth of its kind. It was
found by moving CI onto a deliberately near-empty `ubuntu:24.04` container, and it is worth
noting that **GitHub's hosted runner would never have found it**: `ubuntu-latest` ships python3,
so CI was green on a machine that satisfied the requirement by accident in exactly the way this
workstation did. Only an image that installs nothing exposed it.

No version is pinned. The gates are invoked as a plain interpreter and this repository does not
constrain which python3; if that ever needs to be a real requirement it belongs here, next to
the same open question recorded above for pandoc.

Install a Node.js version allowed by `package.json` (`>=24.18.1 <25`) as the real executable
`/usr/bin/node`. Service units and Liminal runtime assembly/verification invoke that absolute
path; an `nvm`, `asdf`, shell alias or PATH-only Node installation does not satisfy the host
contract. Install bubblewrap as `/usr/bin/bwrap`, and qualify the kernel and systemd unit with
the user, mount, PID, IPC, network, UTS and cgroup namespaces plus mount syscalls permitted by
`kf-worker.service`.

Namespaces bound what the compiler can see, not what it can use, so the sandbox also carries
resource ceilings (`packages/documents/src/liminal-adapter/limits.ts`). bubblewrap mounts a 64 MiB
root tmpfs instead of an unbounded one (`--size`, which predates the `--disable-userns` the sandbox
already requires), and util-linux `prlimit` at `/usr/bin/prlimit` starts bubblewrap with RLIMIT_DATA
2 GiB, RLIMIT_FSIZE 256 MiB (it must exceed the compiler executable, which bubblewrap writes under
it), RLIMIT_NOFILE 256 and no core dumps; `kf-worker.service` refuses to start without it. The
process count is bounded by the unit's `TasksMax=` rather than RLIMIT_NPROC, which counts every
process of the uid.

The compiler runs under two syscall filters. **Its own**: bubblewrap loads
`packages/documents/src/liminal-adapter/seccomp.ts` through `--seccomp FD` just before it execs
the compiler — a classic-BPF deny list assembled in TypeScript (no libseccomp or C toolchain at
build time) that refuses mount, ptrace and `process_vm_*`, module, reboot, swap, raw I/O, clock,
keyring, `unshare`/`setns`/`clone` with any `CLONE_NEW*` flag, `bpf`, `userfaultfd` and the rest
of the kernel-admin surface with EPERM, and `clone3`/io_uring with ENOSYS so libc and libuv fall
back. It is defined for x86_64 and aarch64; on any other architecture the worker refuses to run
the compiler rather than run it unfiltered, and the startup preflight loads the same filter, so
a host that cannot load it fails at start. **The unit's**, by inheritance — seccomp filters pass
across fork and exec and can only be added to, so everything `kf-worker.service` denies,
bubblewrap and the compiler are denied too. That unit filter is `@system-service @mount` minus
`@privileged @debug @module @raw-io @reboot @swap @clock @cpu-emulation @obsolete @keyring`
(and `userfaultfd kcmp process_vm_readv process_vm_writev`), re-admitting only `capset` and
`pivot_root`, which bubblewrap was measured to need (systemd 261: without `capset` it dies of
SIGSYS, without `pivot_root` it cannot enter its root), with `SystemCallErrorNumber=EPERM`.
`tests/deployment/worker-syscall-filter.test.ts` runs a real sandbox under exactly those lines
with `systemd-run --user` where that works, and `packages/documents/src/seccomp.test.ts` runs a
probe under bubblewrap with and without the compiler filter. If a host's systemd names a call
bubblewrap needs differently, the preflight fails at start with bubblewrap's error; add the call
to the re-admit line with a measurement, never widen the groups.

The packaged Liminal compiler must be a native ELF executable for the target architecture and
must load with its nonempty, reviewed interpreter/shared-library closure on that host. Linux
procfs must provide `/proc/self/fd/<n>` descriptor semantics: the worker opens and hashes the
compiler and every runtime file, passes those descriptors to bubblewrap, and mounts the pinned
descriptors inside the sandbox. A host that hides or emulates those descriptors is unsupported.

Every runtime-closure entry must be a normalized absolute regular-file path below exactly one
of `/lib/`, `/lib64/`, `/usr/lib/` or `/usr/lib64/`. The verifier rejects other roots,
directories, an ambient `/usr` mount, non-root ownership, group/other-writable files and closure
bytes that differ from the release manifest. Multiarch subdirectories are permitted only as
descendants of those approved roots. The workstation build architecture, target ELF
architecture and reviewed runtime closure therefore have to match.

## Build once on the workstation

**`scripts/deploy/build-release.sh` is this section, executable.** It is a transcript, not a
substitute — every paragraph below explains why a step is what it is, and each of those is a
defect somebody already hit. Read this; run that; change both together or they drift.

It exists because the build had only ever been run from a copy in a session scratchpad, and that
scratchpad was cleared overnight twice — the second time taking the host's SSH key with it. A
procedure whose only executable form lives in `/tmp` gets reconstructed from memory the next
time it is needed, which is how a release quietly stops matching its own runbook.

Use Linux with the same architecture as the target and the pinned Node.js and pnpm versions.
The build machine also needs a C11 compiler (`cc`) and linker for the small Linux peer-credential
and credential-custody helpers. CPU architecture alone is insufficient: their ISA floor, libc and interpreter must load
on the target. The Arch workstation's glibc CRT marked both C and Rust binaries as x86-64-v3;
the selected VM refused them before application code ran. Do not remove that loader guard.
For the C atoms, this workstation can use
`CC=musl-gcc KF_PEER_CREDENTIALS_STATIC=1 bash scripts/deploy/build-release.sh`:
the shared atom builder fixes the architecture baseline and links static musl without carrying
the workstation's glibc CRT. Dynamic builds require a target-compatible build image/runtime.
LAMU is a separate artifact and needs its own target-compatible build, not this C option.
The release carries the executable; the target does not need a C toolchain. See
[retrieval-key release](retrieval-key-release.md) for its purpose and remaining integration.
Build in a newly created disposable worktree at the exact commit intended for dogfood. Do not
reuse an interactive checkout: Git's normal dirty check omits ignored `dist/`, `.next/` and
dependency trees, so it cannot prove runtime bytes are fresh. Before installing anything, the
fresh worktree must contain no tracked, untracked or ignored entry beyond committed content:

```sh
source_root="$(git rev-parse --show-toplevel)"
release_commit="$(git rev-parse HEAD)"
build_parent="$(mktemp -d)"
git -C "$source_root" worktree add --detach "$build_parent/source" "$release_commit"
cd "$build_parent/source"
test -z "$(git status --porcelain=v1 --untracked-files=all --ignored)" || {
  echo 'refusing release build from a nonempty disposable worktree' >&2
  exit 1
}
# Public, secret-free build tree: do not inherit an operator's restrictive umask.
umask 022
pnpm install --frozen-lockfile
pnpm gate
```

`pnpm gate` runs every check `ci.yml` defines except the `secrets` scan, in that file's order, ending with
`pnpm build` — so the release bytes below are built by the same command that gates them. It
replaces the five checks previously listed here, which were five of the seven: the two ontology
gates were missing, so a release could be cut from a tree whose committed `generated/` did not
match its `ontology/`. `tests/deployment/gate-parity.test.ts` keeps the command and `ci.yml` in
agreement, and pins the CI jobs that run no pnpm command so a second CI-only gate cannot appear
unnoticed.

This paragraph used to say `pnpm gate` was the only gate an operator could rely on, because no
CI job had ever executed here — 38 runs, 38 failures at job-start on Actions billing. CI passed
for the first time on 2026-08-18 (run `32146924053`, commit `93e5b6c4`).

Read the platform requirements above with that in mind. Qualifying the first machine that was not
the workstation found FIVE of them unsatisfied, and the suite had been green throughout on a
workstation that happened to satisfy all five by accident of its own history. That is the specific
risk this document exists to remove, and it went undetected for the life of the repository because
there was never a second machine to detect it.

After those gates pass, assemble runnable package directories from those already-built bytes.

**`--legacy` is gone as of 2026-08-26, and with it the sentence that said this was "a packaging
mode, not permission to change the lockfile".** That sentence declined
`injectWorkspacePackages`, and declining it is what made the release tree unusable. `pnpm deploy
--legacy` writes workspace links whose relative depth only holds inside this monorepo:

```
packages/operations/node_modules/@kf/database -> ../../../../../../packages/database
```

Six levels up from `/opt/kf/knowledge-fabric-<id>/` is `/opt/packages/database`. The link
escapes the release, and `@kf/database`'s code was never copied in, so the dangling link was
the only reference to it. Every process importing a workspace package died on the host —
including `kf-commissioning`, the program this whole section exists to make runnable.

`pnpm-workspace.yaml` now sets `injectWorkspacePackages: true` and the deploys below are plain
`--prod`. Measured on the resulting tree: `@kf/database` and `@kf/domain` resolve inside the
deploy's own `.pnpm/` store, carry their `dist/`, and **no symlink resolves outside the deploy
root**. The cost is a larger lockfile, accepted deliberately — see the note in
`pnpm-workspace.yaml`.

**These six lines carried `--deploy-all-files` until 2026-08-25, and on the pinned pnpm that
flag does not exist.** `packageManager` pins `pnpm@11.21.0`; `pnpm deploy --help` lists
`--legacy` and `--prod` and no such option, so the documented command exits immediately with
`Unknown option: 'deploy-all-files'`. Every release built by following this section verbatim
would have stopped here, and none ever was — this was found by running it for the first time.

Removing it needed care, because the sentence it replaced named a real hazard: root
`.gitignore` excludes `dist/` and `.next/`, and a deploy that honours the packlist ships a
package with no runtime in it. So the question is not whether the flag is gone but whether its
BEHAVIOUR is, and that was measured rather than assumed on pnpm 11.21.0:

| deploy of               | `dist/` | `.next/`                                   |
| ----------------------- | ------- | ------------------------------------------ |
| `@kf/operations`, plain | present | n/a                                        |
| `@kf/web`, plain        | n/a     | present — `BUILD_ID`, `server/`, 365 files |

and `--config.deploy-all-files=true` produced a tree byte-identical to plain. The flag became
the default. Its removal is therefore safe here and the old warning is now false, but the
hazard it described is not imaginary: if a future pnpm reverts this, a release will ship
without runtime and nothing in the tarball will look wrong. `tests/deployment/deploy-flags.test.ts`
holds these commands to the flags the pinned pnpm actually accepts.

```sh
release_id="$(git rev-parse --short=12 HEAD)"
release_root="release/knowledge-fabric-$release_id"
test ! -e "$release_root" || {
  echo "refusing to reuse $release_root" >&2
  exit 1
}
install -d "$release_root/apps" "$release_root/packages"

pnpm --filter @kf/api deploy --prod "$release_root/apps/api"
pnpm --filter @kf/web deploy --prod "$release_root/apps/web"
pnpm --filter @kf/worker deploy --prod "$release_root/apps/worker"
pnpm --filter @kf/checkpoint deploy --prod "$release_root/apps/checkpoint"
pnpm --filter @kf/storage deploy --prod "$release_root/apps/kf-storage"
pnpm --filter @kf/attestor deploy --prod "$release_root/apps/attestor"
pnpm --filter @kf/notify deploy --prod "$release_root/apps/notify"
pnpm --filter @kf/mcp deploy --prod "$release_root/apps/mcp"
pnpm --filter @kf/operations deploy --prod "$release_root/packages/operations"
pnpm --filter @kf/export deploy --prod "$release_root/packages/export"

cp -a scripts deploy "$release_root/"
install -d "$release_root/docs"
cp -a docs/operating-model docs/backup-and-restore docs/deployment "$release_root/docs/"
cp -a database "$release_root/"
install -d "$release_root/generated"
cp -a generated/sql-registry "$release_root/generated/"

# Package the already-installed, architecture-matched native dbmate binary. Target never
# resolves this tool from a registry or PATH.
dbmate_binary="$(node --input-type=module -e \
  "import { resolveBinary } from './node_modules/dbmate/dist/resolveBinary.js'; \
   process.stdout.write(resolveBinary())")"
install -d "$release_root/tools"
install -m 0755 "$dbmate_binary" "$release_root/tools/dbmate"
cc -std=c11 -O2 -Wall -Wextra -Werror -D_FORTIFY_SOURCE=3 -fstack-protector-strong \
  -Wl,-z,relro,-z,now scripts/deploy/peer-credentials.c \
  -o "$release_root/tools/kf-peer-credentials"

# A release MAY carry a reviewed Liminal compiler, and must say which. ADR 0010 defers the
# Liminal-backed compiler: v1.0 ships the native one, so `liminal=none` is the ordinary case
# and this block was previously an unconditional `exit 1`.
#
# All three values, or none of the three. A partial set is refused rather than resolved,
# because guessing which half was meant is how a release seals an artifact nobody reviewed.
# When supplied: runtime paths are the target's immutable ELF interpreter/library closure, and
# stay external because the ELF records their absolute paths, but their ordered paths and
# content digests are sealed into the release. Empty or placeholder artifacts are refused.
liminal_supplied=0
for value in "${LIMINAL_COMPILER_ARTIFACT:-}" "${LIMINAL_CARGO_LOCK_ARTIFACT:-}" \
             "${LIMINAL_RUNTIME_FILE_PATHS:-}"; do
  test -n "$value" && liminal_supplied=$((liminal_supplied + 1))
done
case "$liminal_supplied" in
  3) liminal_declaration=sealed ;;
  0) liminal_declaration=none ;;
  *) echo 'supply all of LIMINAL_COMPILER_ARTIFACT, LIMINAL_CARGO_LOCK_ARTIFACT and' \
          'LIMINAL_RUNTIME_FILE_PATHS, or none of them' >&2
     exit 1 ;;
esac

if [ "$liminal_declaration" = sealed ]; then
  IFS=: read -r -a liminal_runtime_files <<< "$LIMINAL_RUNTIME_FILE_PATHS"
  scripts/deploy/assemble-liminal-runtime.sh \
    "$release_root" \
    "$LIMINAL_COMPILER_ARTIFACT" \
    "$LIMINAL_CARGO_LOCK_ARTIFACT" \
    "${liminal_runtime_files[@]}"
fi

# Next may write runtime cache data. Unit bind-mounts this exact directory from /var/cache;
# no other path inside immutable release becomes writable.
install -d "$release_root/apps/web/.next/cache"

# `liminal=` is what `liminal_runtime_inventory` reads. BUILD-METADATA is covered by
# SHA256SUMS, so the declaration is sealed with everything else and cannot be edited on the
# host without failing `migrate-release.sh check`.
printf 'git_commit=%s\nnode=%s\npnpm=%s\ndbmate=%s\nliminal=%s\n' \
  "$(git rev-parse HEAD)" "$(node --version)" "$(pnpm --version)" \
  "$("$release_root/tools/dbmate" --version)" "$liminal_declaration" \
  > "$release_root/BUILD-METADATA"
if [ "$liminal_declaration" = sealed ]; then
  cat "$release_root/vendor/liminal/RUNTIME.env" >> "$release_root/BUILD-METADATA"
fi
# Normalise modes BEFORE sealing. The build machine's umask is not part of the release, and
# on 2026-08-26 it turned out to be: the first host install carried 650 group/other-writable
# files, and `migrate-release.sh check` refused on the first one it reached. SHA256SUMS covers
# content, not modes, so nothing downstream would have noticed the difference — only the
# verifier, at install time, on somebody else's evening.
#
# Removing write bits alone retained owner-only generated files under umask 077:
# those bytes would become root-owned and unreadable to separate service identities.
# Release bytes contain no secrets. Make regular files readable, and propagate existing
# executable intent, without making data executable or following symlinks.
find "$release_root" -type d -exec chmod go-w,go+rx {} +
find "$release_root" -type f -exec chmod go-w,go+r {} +
find "$release_root" -type f -perm /111 -exec chmod a+x {} +

(
  cd "$release_root"
  find -P . -mindepth 1 -type d -printf '%P\n' | LC_ALL=C sort > DIRECTORIES
  find -P . -type l -printf '%P\t%l\n' | LC_ALL=C sort > SYMLINKS
  find -P . -type f ! -path ./SHA256SUMS -printf '%P\0' \
    | LC_ALL=C sort -z \
    | xargs -0 sha256sum > SHA256SUMS
)
sha256sum "$release_root/SHA256SUMS" \
  > "release/knowledge-fabric-$release_id.manifest.sha256"

# `--owner=root --group=root --numeric-owner`: the release is root-owned ON THE HOST, and
# `migrate-release.sh check` enforces that with KF_EXPECTED_RELEASE_OWNER_UID=0. Without
# these, tar records whoever ran the build — uid 1000 on this workstation — and `sudo tar -x`
# faithfully restores it, so the documented verification fails on a release that is otherwise
# perfect and the operator's only recourse is an undocumented `chown -R`.
tar -C release --owner=root --group=root --numeric-owner \
  -czf "release/knowledge-fabric-$release_id.tar.gz" \
  "knowledge-fabric-$release_id"
(
  cd release
  sha256sum "knowledge-fabric-$release_id.tar.gz" \
    > "knowledge-fabric-$release_id.tar.gz.sha256"
)
```

The archive intentionally contains no `.env`, database dump, signing key, certificate or
operator token. Transfer the archive, archive checksum and manifest checksum through the
approved private channel. On target, verify archive checksum before extraction. Run verifier
with release-packaged dbmate, exact reviewed manifest digest/version and expected owner uid:

```sh
sudo -u kf-migrator env \
  KF_DBMATE_BIN=/path/to/extracted-release/tools/dbmate \
  KF_EXPECTED_DBMATE_VERSION=2.35.0 \
  KF_EXPECTED_RELEASE_MANIFEST_SHA256=<reviewed-manifest-digest> \
  KF_EXPECTED_RELEASE_OWNER_UID=0 \
  /path/to/extracted-release/scripts/deploy/migrate-release.sh check \
  /path/to/extracted-release
```

Command rejects changed bytes, extra files/directories/symlinks, changed or escaping links,
special filesystem entries, wrong ownership, group/other-writable paths, unpinned dbmate and
malformed migration pairs.

`assemble-liminal-runtime.sh` refuses a compiler or `Cargo.lock` whose SHA-256 is not the one
pinned in [`../../deploy/liminal/reviewed-digests.env`](../../deploy/liminal/reviewed-digests.env).
Until 2026-09-23 the sealed digest was computed from whatever binary the build machine was
given, so it faithfully described bytes nobody had reviewed. The pin is empty today (ADR 0010
defers the compiler), so a sealed Liminal release first needs a reviewed commit that pins the
digests, with the provenance of those bytes in its message.

Copy the six `LIMINAL_*` pin values from `vendor/liminal/RUNTIME.env` into reviewed worker
configuration. Do not source that file as shell code. Before worker starts,
`verify-liminal-runtime.sh` requires configured compiler and lock paths to resolve to packaged
bytes, rehashes those bytes, verifies exact ordered host-library paths against
`RUNTIME-CLOSURE.json`, and streams every library through bounded hashing. Runtime files must
be root-owned, non-writable by group/other, at most 128 MiB each and at most 512 MiB together.
Worker startup then stages and executes that
same pinned compiler under bubblewrap with `--protocol kf-document-v1 --preflight`. It requires
exact canonical response `{"protocol":"kf-document-v1","status":"ready"}\n`. Generic
`/usr/bin/true`, empty locks and successful sandbox setup alone are not compiler evidence.
Assembler/verifier helpers and worker unit discard `NODE_OPTIONS` and `NODE_PATH`; deployment
must not restore preload hooks through a unit drop-in.
Preflight proves byte identity and runtime loadability only; it does not qualify, ratify, enable
or promote the compiler. Those remain separate human-authority records.

Extract as root with `tar --no-same-owner --no-same-permissions`; otherwise archive may retain
workstation uid and release verifier correctly refuses `KF_EXPECTED_RELEASE_OWNER_UID=0`.
Extract into a new directory **beside** the live link — `/opt/knowledge-fabric-<release-id>` —
never over the previous release or the `/opt/kf` link target. Do not rebuild or edit under a
release directory.

### Install and roll back: `install-release.sh`

The switch is a script, not a sentence. Until 2026-09-25 this section said "switch `/opt/kf`
atomically" and "keep the previous release intact" and nothing implemented either: an operator
typing `ln -sfn` gets an unlink-then-create with a window in which `/opt/kf` does not exist, and
"keep the previous release" was a matter of remembering its name.
[`../../scripts/deploy/install-release.sh`](../../scripts/deploy/install-release.sh) does both:

```sh
# After the file check and the rollback rehearsal pass, with kf-api, kf-web and kf-worker stopped:
cd /
sudo env \
  KF_EXPECTED_DBMATE_VERSION=2.35.0 \
  KF_EXPECTED_RELEASE_MANIFEST_SHA256=<reviewed-manifest-digest> \
  KF_EXPECTED_RELEASE_OWNER_UID=0 \
  /opt/knowledge-fabric-<release-id>/scripts/deploy/install-release.sh install \
  /opt/knowledge-fabric-<release-id>

sudo /opt/kf/scripts/deploy/install-release.sh status     # live and previous, verified digests
sudo /opt/kf/scripts/deploy/install-release.sh rollback   # previous becomes live again
```

What `install` does, in order, and what it refuses:

1. **Verifies the candidate** with `migrate-release.sh check` — the same verifier as above, with
   the release-packaged dbmate — so a release whose `SHA256SUMS` does not hash to the reviewed
   digest, or whose files differ from it, is refused before anything moves.
2. Refuses a release that is not a real directory directly under the install root (the parent of
   `/opt/kf`), one that is already live, and an `/opt/kf` that exists but is not a symlink.
3. Records what it verified — manifest digest, dbmate version, owner uid — under
   `/opt/.kf-install/`, so a later rollback can verify the release it returns to without the
   operator retyping its digest.
4. Points `/opt/kf.previous` at the release that was live, then swaps `/opt/kf` by creating a
   new link under a temporary name and renaming it over the old one with `mv -T` — one
   `rename(2)`, so every reader sees either the old release or the new one, never neither.
5. Where semantic search is installed, re-renders its two contracts for the release now live
   (`provision-host.sh --only retrieval-contracts`): from the engine, runtime and model already
   installed, with no network and no secret. A release that pins one the host does not have, or
   whose retrieval units differ, is left live with both contracts unchanged, and the script exits
   3 naming `provision-host.sh --only retrieval`, which installs it
   ([retrieval installation](retrieval-installation.md#following-a-release)).

`rollback` re-verifies the previous release against its recorded digest and swaps the two links
the same way, then re-renders semantic search's contracts as step 5 does; the release rolled back
from becomes `/opt/kf.previous`, so a second `rollback` rolls forward again. It refuses when there is no previous release, when the previous release was
never installed by this script (no record), or when it no longer verifies. It changes files only:
it does not stop or start a service and never touches the database — see
[application-only rollback](#migration-and-rollback-rehearsal) for when that is allowed. Both
commands take a lock under `/opt/.kf-install/`, so two installs cannot interleave.
`KF_INSTALL_ROOT` and `KF_INSTALL_LINK` (defaults `/opt` and `kf`) exist so
`tests/deployment/install-release.test.ts` can run it against a temporary prefix.

Then run the privileged migration, then service preflight.

Database migrations are separate privileged operation. They run once with `kf-migrator`
credential from exact migration set reviewed for release; API and worker never receive that
credential.
[`../../scripts/deploy/migrate-release.sh`](../../scripts/deploy/migrate-release.sh) has no
mutating default command and `kf-migrate.service` has no install target. Starting application
services never applies schema changes.

## Migration and rollback rehearsal

For an existing host with a worker-owned Graphile queue, follow the
[queue-owner backup handoff](worker-queue-backup.md) in the restored target before
applying KF migrations. KF ownership does not confer permission to grant the
worker's sequences; do not transfer ownership to make rehearsal pass.

Before migration, stop API, web and worker; take pre-migration backup, copy it off host, and
restore it into isolated target. Then provision separate disposable PostgreSQL 18 cluster with
no non-system schemas. Its credential must differ from production migrator credential.

The trusted schema/migration owner is a **non-superuser with `BYPASSRLS`**, as
[ADR 0026](../decisions/atoms/KF-ADR-0026-definer-functions-resolve-under-a-bound-context.md)
requires for its security-definer seams. Application logins must not have that attribute.
Check both before rehearsal: the selected disposable login initially lacked it, so all
152 migrations applied but the ontology seed refused a forced-RLS trigger write. That
failed target is retained, not emptied or silently repaired; a new empty target passed
after reconciling only the disposable migration owner's declared attribute.

**Run it from a directory `kf-migrator` can read** — the `cd /` below is load-bearing, not
tidiness.

```sh
cd /
sudo -u kf-migrator env \
  KF_DBMATE_BIN=/path/to/extracted-release/tools/dbmate \
  KF_EXPECTED_DBMATE_VERSION=2.35.0 \
  KF_EXPECTED_RELEASE_MANIFEST_SHA256=<reviewed-manifest-digest> \
  KF_EXPECTED_RELEASE_OWNER_UID=0 \
  KF_MIGRATION_LOCK_FILE=/var/lib/kf-migrator/migration.lock \
  KF_REHEARSAL_DATABASE_URL_FILE=/etc/kf/migrator/rehearsal-database-url \
  KF_REHEARSAL_DISPOSABLE_CLUSTER_CONFIRMATION=dedicated-disposable-cluster \
  KF_REHEARSAL_TARGET_LABEL=<non-secret-target-label> \
  KF_REHEARSAL_RECEIPT_KEY_FILE=/etc/kf/migrator/rehearsal-receipt-key \
  KF_COMMISSIONING_EVIDENCE_DIR=/var/lib/kf/commissioning \
  /path/to/extracted-release/scripts/deploy/migrate-release.sh rehearse-rollback \
  /path/to/extracted-release \
  /var/lib/kf-migrator/rollback-rehearsal-<release-id>.receipt
```

On the `cd /`: `sudo -u` keeps the invoking user's working directory, the script runs `find`
from inside a subshell that `cd`s away, and `find` refuses to finish when it cannot return to
where it started. Launched from an admin home directory at 0700 the rehearsal dies before
touching the database on `find: Failed to restore initial working directory: /home/<admin>:
Permission denied`, which names neither the release nor the rehearsal and reads like a
release-tree fault. It does not widen any search — every `find` in the script is rooted at the
release or migration directory explicitly — it only gives the process a cwd it can return to.
Measured on this host, 2026-08-26.

Both `rehearse-rollback` and `apply` run `dbmate up --strict`: dbmate refuses to apply a
migration whose version is older than one already applied, instead of quietly inserting it into
history out of order. Before 2026-09-25 neither passed `--strict`, so a migration added with a
back-dated version applied on hosts that already had its successors, and the schema then depended
on which order a host happened to receive them in. After seeding, both read
`registry.schema_release` (current) and refuse unless its `ontology_digest` equals the
`-- source_digest:` the release's generated seed declares — the fresh-install digest check
KF-SAS-RQ-081 requires.

Rehearsal refuses reserved/nonempty databases, applies every migration, seeds exact generated
ontology, then rolls back **to the forward-only floor** and verifies it stopped exactly there —
both the number of migrations still applied and the version sitting on top. Migrations
deliberately retain cluster-global roles; destroy disposable cluster afterward. Receipt contains
digests/version/label/floor, no URL or credential. Receipt is execution evidence, not approval
or commissioning record.

**The floor, and why full rollback is not claimed.** Some migrations are one-way security
hardening or records-model corrections and cannot be reverted — `20260816000300_typed_table_row_security` would return 29
tables to unrestricted reads, `20260816000500` another 28. Each declares itself with
`-- kf:forward-only <reason>` in its down section (how many, `generated/measurements.md` says), and rollback stops at the highest such
migration (currently `20261002000100_cloud_backup_copy_keeps_its_version`). The earlier contract —
roll back everything, expect an empty database — could never pass once staged RLS landed, and
the first rehearsal ever run failed on `cannot drop column organization_id of table core.action
because other objects depend on it`. The promise was narrowed rather than loosened: it is still
an exact assertion, just about a named floor instead of about zero.

A down section that is empty and does **not** declare itself is refused outright, in `check` as
well as in the rehearsal. It is indistinguishable at run time from the deliberate case, and the
difference only surfaces when a rollback is needed and quietly does nothing. The declaration
requires a reason after it — a bare marker is not a declaration — because the reason is the only
thing a reviewer reads to judge whether the irreversibility was intended. Declaring forward-only
while also carrying down statements is likewise refused: one of the two is wrong and there is no
safe way to guess which.

Receipts are `format=kf-migration-rollback-rehearsal-v3`. v2 moved from v1 because reading a
v2 as a v1 would read "reversible to a floor" as "reversible" — the overclaim this exists to
remove. v3 moved from v2 because a v2 receipt was plain text whose every field could be derived
from the release alone, so it could be written without running the rehearsal. A v3 receipt also
records `post_migration_schema_sha256` — a digest of the columns, constraints, indexes and
function bodies the rehearsal database held after migrating and seeding — and ends with
`hmac_sha256`, an HMAC over every preceding byte under `/etc/kf/migrator/rehearsal-receipt-key`.
That key is host-local, 0600 `kf-migrator`, 32 random bytes, and never leaves the host;
`scripts/deploy/provision-host.sh` creates it (see [Provision the host](#provision-the-host)).

That is the legacy private-file provisioning path. The selected VM instead uses
workstation encrypted-store custody; do not run that plaintext key generator there.
The [systemd migration-credential adapter](migration-credential-custody.md) now
accepts PID 1's exact service-UID credential copies and confines temporary
PostgreSQL password files to unswapped tmpfs. Its selected-host checkpoints record
the actual encrypted-store handoff and freshly authenticated rehearsal separately
from the earlier public native proof. Neither is production migration or commissioning.

The [TypeScript native credential reader](native-credential-reader.md) supplies
the same explicit custody choice for `loadSecret` and direct signing-key paths.
It invokes the release's root-protected C checker before reading and keeps the
ordinary owner-only file rule unchanged. Its public PID1 proof is not installed
consumer commissioning; selected startup delivery and exact service bindings
must still be demonstrated independently.

The [closed application credential delivery](application-credential-delivery.md)
profiles cover API, worker, attestor, checkpoint, storage and readiness separately.
Their delivery templates do not install consumer bindings or commission startup.

`apply` (and `kf-migrate.service`) recompute the MAC with the same key and refuse a receipt that
does not verify, a v2 receipt, and a v1 receipt, each by name — and each refusal prints the exact
`rehearse-rollback` command, with this release's path, manifest digest and dbmate version filled
in, that produces a receipt `apply` will accept. An upgrade from a release whose receipt predates
v3 therefore stops with the next command on screen rather than a pointer to this section. A receipt therefore authorises a
migration only on the host whose rehearsal produced it. The schema digest is evidence of what
the rehearsal saw; it is not compared against production, whose history can legitimately differ.

**First passing rehearsal**, release `3054582c84a1` on this host, 2026-08-26 — a historical
record for the pre-master-record tree, not a claim about the current tree. The next release
must generate a fresh receipt because the forward-only floor moved:

| field                 | value                                               |
| --------------------- | --------------------------------------------------- |
| `migrations_total`    | 67                                                  |
| `migrations_reverted` | 7                                                   |
| `forward_only_floor`  | `20260816000600_external_identity_reader_grant.sql` |
| database afterwards   | 60 applied, highest version `20260816000600`        |

67 − 7 = 60, and the floor is the 60th migration, so the receipt and the database agree without
either being derived from the other. Every prior attempt failed; the run before this one died on
`cannot drop column organization_id of table core.action because other objects depend on it`.

Set exact receipt path and manifest digest in `/etc/kf/migrator.env`; point `/opt/kf` at
verified release; run `systemctl start kf-migrate.service`. Any failure stops deployment.
Runner never attempts automatic production rollback: forward migration plus seed can cross
transaction boundaries, so automatic `down` could turn one known failure into partial rollback.

Application-only rollback is allowed only when reviewed compatibility evidence says previous
release accepts new schema: stop services, run `install-release.sh rollback` (it re-verifies the
previous release before switching `/opt/kf` back), then re-run preflight. Readiness and the API
both compare the installed ontology digest with the live release's, so a rollback across an
ontology change is refused at API startup rather than served. For incompatible schema or partial migration, restore pre-migration backup
into new database instance, verify audit/export/readiness there, then change credential file
under approved recovery procedure. First close ingress and hold every API and retrieval-engine
cache holder with the [persistent recovery interlock](../backup-and-restore/README.md#live-recovery-stop-permission-cache-holders-first);
resume only fresh processes after verification. This applies to PITR as well as dump recovery:
a restored band-version epoch can repeat a cached token. Never run `dbmate down` against production database.

## PostgreSQL JIT: off, and readiness checks it

**`jit = off` is required.** Install
[`../../deploy/postgres/planner.conf`](../../deploy/postgres/planner.conf) into the cluster's
`conf.d` and reload. It is the same setting `docker-compose.yml` and the test harness use,
`tests/deployment/postgres-settings-parity.test.ts` holds the three in agreement, and since
2026-09-25 readiness reads `current_setting('jit')` on the live server and fails
`planner_settings` when it is not `off` (KF-SAS-RQ-076).

This section's earlier recommendation — "leave the defaults alone", and set JIT per role only if
a scan-heavy path needed it — predates `planner.conf` and is superseded by it: the measurements
below showed JIT never helping and sometimes costing 9x, and `planner.conf` records why off beats
a threshold. They are kept because they are the evidence. An earlier revision still suggested
`jit_above_cost = 500000`, which was wrong twice over:

The fabric's row-level security nests: a typed table's policy tests `exists (select 1 from
core.object …)`, and `core.object`'s own policies run inside that. On an unbounded scan the
planner's estimate for the nested form comes out around **2.2 million** — an artefact of the
subplan structure, not of the work — which crosses the default `jit_above_cost` of 100,000,
and PostgreSQL compiles ~44 functions for a query that does not need them.

That much is real. What was missing was whether it happens to any query the application
actually runs. Measured on 36,007 objects as `kf_readonly` (`KF_MEASURE_RLS=1`,
`tests/database/rls-read-cost.test.ts`), with the query shapes the API issues:

| query shape            | JIT         | with JIT | JIT off | planner estimate |
| ---------------------- | ----------- | -------- | ------- | ---------------- |
| point read by id       | idle        | 0.5 ms   | 0.3 ms  | 70               |
| bounded list (50 rows) | idle        | 13.4 ms  | 15.4 ms | 6,174            |
| envelope join, bounded | idle        | 1.0 ms   | 1.0 ms  | 6,274            |
| unbounded `count(*)`   | **engaged** | 146.7 ms | 16.2 ms | 2,222,440        |

**JIT never engages on a bounded query.** Every application shape estimates three to four
orders of magnitude below the threshold. Tuning JIT would change nothing about API latency,
and a setting that changes nothing is worse than none: it reads as a mitigation.

The second error was the value. Against a 2.2 million estimate, `500000` is still below the
threshold being crossed:

| setting on the unbounded scan | median                                           |
| ----------------------------- | ------------------------------------------------ |
| default                       | 151.5 ms                                         |
| `jit_above_cost = 500000`     | 140.1 ms ← the value previously recommended here |
| `jit_above_cost = 5000000`    | 16.2 ms                                          |
| inline + optimize raised      | 25.0 ms                                          |
| `jit = off`                   | 17.0 ms                                          |

The previously suggested value buys 7%. Raising `jit_inline_above_cost` and
`jit_optimize_above_cost` instead recovers most of the win while keeping basic JIT, because
those two phases were 90 ms of the 137 ms.

The per-role override this section once suggested (`alter role kf_readonly set jit_above_cost
= …`) is withdrawn: a role- or database-level `jit` setting is exactly what `planner_settings`
now reports, because it makes one login's plans differ from every environment the measurements
describe. `select setting, source from pg_settings where name = 'jit'` says where a non-`off`
value came from.

One caveat that cuts the other way, worth knowing before treating 9x as a standing figure: the
JIT cost is roughly FIXED (~130 ms of compilation) while the scan cost grows with the data. At
ten times this row count the scan itself dominates and the relative penalty shrinks; far enough
out, JIT starts paying for itself. The 9x is a property of this data size, not a constant.
Re-measure with `tests/database/rls-read-cost.test.ts` (`KF_MEASURE_RLS=1`) before changing
`planner.conf`, and change it there, in `docker-compose.yml` and in the harness together.

## Provision the host

Every identity, directory, environment file and machine-generatable secret the units need is
created by one command, which is safe to re-run and never overwrites what exists:

```sh
sudo /opt/kf/scripts/deploy/provision-host.sh --check   # what is missing; changes nothing
sudo /opt/kf/scripts/deploy/provision-host.sh           # create everything a machine can
```

It generates the rollback-receipt HMAC key, the web session key, the readiness token
(`KF_READINESS_TOKEN_FILE`), the master-record link key (`KF_MASTER_RECORD_LINK_SECRET_FILE`) and
the checkpoint signing key — whose id is its own fingerprint, published in
`/etc/kf/checkpoint-public-keys/` before `CHECKPOINT_SIGNING_KEY_ID` is written — each `0600`,
owned by the one identity that reads it, never printed and never on a command line. It creates
the twenty service identities (including `kf-notify`, `kf-audit-verify`, `kf-drill`, `kf-attestor`, the three retrieval identities, `kf-tls`, and `kf-objects` and `kf-objects-init` for the object store) and
the `kf-archive` and `kf-attest` groups, installs the units
and the environment templates, installs the pinned SeaweedFS binary for this host's own object
store (`kf-objects`, ADR 0039; refused unless both pinned sha256 digests match), generates each
service's object-store secret and writes the store's non-secret manifest (the bucket, and which
identities it serves) — the store renders its identities from the secrets PID 1 hands it at each
start, into its runtime directory, so no file of them stays on disk; the storage key is granted
the orphan-collection policy in SeaweedFS's form, the drill's key read-only — installs semantic
search from its pins (the LAMU engine, a closed Python 3.13 runtime from hash-locked wheels, the
bge-m3 model, then `/etc/kf/retrieval-runtime.json`; see
[retrieval installation](retrieval-installation.md)), prints that
policy instead for a store that is not this host's own, and asks the object store whether the
storage key really may list and delete versions. On a host whose PostgreSQL 18 is local it makes
the database, its group roles, the migrator login and one login per service with its `0600`
connection string, installs the planner settings and creates the disposable rehearsal cluster
(`deploy/systemd/README.md` lists each login's roles). It ends by listing only what a person must
supply, each with the exact file it goes in: database logins only when the database is elsewhere,
object-store secrets and routing, the off-site destination, the alert
webhook, the OIDC issuer, the preservation key (external custody by design), and the backup
recovery key — for which `--generate-recovery-key <file>` or `--seal-drill-key <file>` does the
sealing. [`deploy/systemd/README.md`](../../deploy/systemd/README.md) says what each piece is for.

Re-run it after installing every new release: a release that adds an identity or a secret (the
2026-09-23 one added `kf-drill`, `/etc/kf/drill/` and `/etc/kf/drill.env`; the 2026-09-24 one added
`kf-attestor`, the `kf-attest` group, `/etc/kf/attestor/` and `/etc/kf/attestor.env`) gets it created there,
not discovered by a unit failing at 04:00. `--check` exits 0 only when nothing is missing, and
`kf-commissioning` points at it when a unit or a secret file is absent.

## Runtime configuration

The API environment contains non-secret routing facts:

```sh
NODE_ENV=production
KF_DEPLOYMENT_PROFILE=dogfood
KF_TLS_TERMINATED_UPSTREAM=1
HOST=127.0.0.1
PORT=4000
OIDC_ISSUER=https://identity.example.internal/realms/knowledge-fabric
OIDC_AUDIENCE=knowledge-fabric-api
OIDC_JWKS_URI=https://identity.example.internal/realms/knowledge-fabric/protocol/openid-connect/certs
```

The issuer is exact: it must equal the token `iss`, including scheme and path. The API audience
must appear in `aud`; a browser-client ID is not a substitute unless the provider deliberately
adds the API audience. The JWKS endpoint has to be reachable by the API without disabling TLS
verification.

Credentials arrive through owner-only files:

- `DATABASE_URL_FILE` for the constrained application role;
- `S3_SECRET_ACCESS_KEY_FILE` plus the non-secret S3 endpoint, region, access-key ID and bucket;
- a different worker database credential if its grants differ;
- `KF_WEB_ORIGIN` and `KF_API_ORIGIN`, the public origins a rendered master record links to
  (the Object View at `<web>/objects/<id>`, the bytes at `<api>/documents/<id>/source`).
  Origins only — no path — and absent means renderings carry no links, which is the honest
  reading for a process that has not been told its own public name.
- `KF_MASTER_RECORD_LINK_SECRET_FILE`, an owner-only random HMAC key (minimum 32 bytes) for
  signed, expiring master-record links;
- a migrator credential readable only by `kf-migrator`, never API/web/worker;
- an attestor database credential (`/etc/kf/attestor/database-url`) readable only by
  `kf-attestor`, never by the API — see "The identity attestor" below;
- a 32-byte base64 web session key readable only by `kf-web` (generated by provisioning, as are
  the link key above and the readiness token);
- `CHECKPOINT_SIGNING_KEY_PATH`, readable only by the signer identity and never by the API.

Do not set `DATABASE_URL`, `S3_SECRET_ACCESS_KEY`, `KF_ALLOW_FIXED_IDENTITY` or any `KF_DEV_*`
value on the host. The API already refuses inline database and S3 secrets in production.

Keycloak configuration must be reviewed as configuration, not clicked into existence and then
remembered. At minimum record the realm export or equivalent reproducible configuration,
client redirect origins, API audience mapper, token lifetime, MFA policy, administrator access
and key-rotation procedure. Link each allowed token `sub` to a person through the recorded
operating procedure; never auto-provision a person from a successful login.

[`deploy/keycloak/knowledge-fabric-realm.json`](../../deploy/keycloak/knowledge-fabric-realm.json)
is that reproducible configuration **for the workstation**, and it is a starting point for a host
rather than something to import unchanged: its redirect URI is `http://localhost:3000/...` and its
issuer is plaintext HTTP, both of which `identity_provider_policy` preflight refuses. Take it as
the shape to review — client posture, PKCE method, audience mapper — and re-derive the host's own.
`scripts/deploy/create-dev-user.sh` is explicitly not part of this path; it refuses any
non-loopback Keycloak, because an account created from a shell variable has no approval record
and no owner. See [`identity-and-login.md`](identity-and-login.md) for what has actually been
walked against the workstation realm, including the parts that stop short of a usable session.

Tracked service units and non-secret environment templates live in
[`../../deploy/systemd/`](../../deploy/systemd/). API and web bind only `127.0.0.1`; command
arguments override environment-file attempts to widen them. Worker and migrator have separate
unprivileged identities. There are two nginx templates. Both redirect HTTP, terminate TLS, reject
unknown virtual hosts and proxy only to loopback:

- [`../../deploy/nginx/knowledge-fabric-tailnet.conf`](../../deploy/nginx/knowledge-fabric-tailnet.conf)
  is for the first host (ADR 0039; see [First host](#first-host-adr-0039)). `provision-host.sh`
  renders it for the host's tailnet name and address, and every `listen` is on that address. Its
  certificate comes from `tailscale cert` through `kf-tls-renew.timer`.
- [`../../deploy/nginx/knowledge-fabric.conf`](../../deploy/nginx/knowledge-fabric.conf) is the
  private-CA alternative. Replace its example hostnames with reviewed names and certificate paths,
  and run `nginx -t`. Its certificates come from a CA you run, and this repository neither
  generates nor enrolls them.

The template also rate-limits per client address and answers the excess with `429`: `/ingest`
at 10 requests a minute (burst 5), `/documents` and `/search` at 10 a second (burst 40), the
web's `/auth/` login paths at 10 a minute (burst 5), `/readiness` at 1 a second and to loopback
only, and at most 50 concurrent connections per address on each site. Its zone declarations
(`limit_req_zone`, `limit_conn_zone`) sit at the top of the file and therefore require it to be
included at `http{}` level, as `sites-enabled`/`conf.d` are. The web site sends a
`Content-Security-Policy` floor of `frame-ancestors 'none'` plus `X-Frame-Options: DENY`; the
application itself sends the full nonce-based policy on every page (`apps/web/src/proxy.ts`).

## The identity attestor

Since migration `20260924001000` the database binds a person for the API's login only on an
**attestation** that the person presented a valid bearer token, and only the group role
`kf_attestor` may issue one. `kf-attestor` is the process that holds it: it verifies each token
exactly as the API used to (issuer, audience, RS256 pinned, expiry, keys over TLS), resolves the
subject to a person, asks the database to attest, and hands the attestation back to the API over
a Unix socket that only the two of them can open. A compromised API can still act for people who
are sending it requests — it sees their tokens — but no longer for anybody it merely names.

An attestation lives until the earlier of the token's expiry and one minute, and is reusable by
every transaction of the request within that time. That replay window is stated rather than
engineered away: an attacker in control of the API sees every bearer token and can have a fresh
attestation issued for any of them until the token itself expires (Keycloak access tokens: 300 s),
so single use would have cost a round trip per transaction and bought nothing.

Provision it before starting the API of a release that carries the migration. The Unix side is
part of [Provision the host](#provision-the-host): re-running `provision-host.sh` on that release
creates `kf-attestor`, the `kf-attest` socket group (`kf-attestor` and `kf-api` only),
`/etc/kf/attestor` (`0700 kf-attestor`), an empty `0600` `/etc/kf/attestor/database-url`, and
`/etc/kf/attestor.env` from its template, with the `OIDC_*` values copied from `api.env` once that
is filled. Do not create them by hand; `--check` lists whatever is still missing.

```sql
-- As the owner. kf_attestor (the group) comes from the migration; the LOGIN is the host's.
create role kf_attestor_host login password '<from the secret manager>' inherit;
grant kf_attestor to kf_attestor_host;
grant connect on database kf to kf_attestor_host;
-- The storage sweep acts as a declared service actor, which has no token to attest. Its login
-- keeps working only as a member of kf_service_actor (binds service actors, nobody else).
grant kf_service_actor to <the kf-storage login>;
```

Write the attestor login's URL into `/etc/kf/attestor/database-url`, confirm `/etc/kf/attestor.env`
carries the same `OIDC_*` values as `api.env`, then `systemctl enable --now kf-attestor.service` before
restarting `kf-api.service`. The API unit names `KF_ATTESTOR_SOCKET=/run/kf-attestor/attestor.sock`
on its command line and waits up to ten seconds for the socket; the API refuses to start under the
dogfood profile without it, or through a login that holds `kf_attestor` or `kf_service_actor`.
`kf-attestor` in turn refuses a login that is not in `kf_attestor`, or that is also in `kf_app` or
`kf_worker`.

Prove the separation by hand once, and let `attestor_separation` keep proving it:

```sh
test -S /run/kf-attestor/attestor.sock && stat -c '%a %U:%G' /run/kf-attestor/attestor.sock  # 660 kf-attestor:kf-attest
sudo -u kf-api curl -s --unix-socket /run/kf-attestor/attestor.sock http://attestor/health  # {"status":"ok"}
sudo -u kf-api cat /etc/kf/attestor/database-url   # must fail: Permission denied
sudo -u kf-web curl -s --unix-socket /run/kf-attestor/attestor.sock http://attestor/health  # must fail
```

**Rolling back past this release** needs the migration's down section as well as the previous
release: the previous API binds without an attestation, which the new `core.bind_principal`
refuses. The down section is real (not forward-only) for exactly that reason, and it re-opens
precisely the gap described above, nothing wider.

### Agents acting for a person (ADR 0035, migration `20260925100000`)

An agent forms and dispatches an act for a person on a token it obtained by **standard token
exchange**, and the attestor verifies which client holds it. Keycloak 26.4 records the exchanging
client only as `azp`, so each agent client carries a hardcoded-claim mapper stamping
`act.client_id` with its own id (the committed realm's `knowledge-fabric-agent` is the shape; see
[`identity-and-login.md`](identity-and-login.md#an-agent-acting-for-a-person--token-shape-verified-end-to-end-derived)
for what was measured). On a host:

1. In the host realm, give each agent client: confidential access, **Standard token exchange** on
   (`standard.token.exchange.enabled`), an `act-client-id` mapper (`oidc-hardcoded-claim-mapper`,
   claim `act.client_id`, value = the client id, access token only), and an audience mapper for the
   API's audience. Add the agent as an audience of the person-facing client, which is what lets
   the agent exchange that client's tokens. Re-export and review as for any realm change.
   `identity_provider_policy` refuses exchange on a public client or on one without its own
   `act.client_id` mapper, and any mapper stamping `act` for another client.
2. Declare it in the database, over the owner credential:
   `pnpm kf:declare-agent --client <id> --declared-by <person uuid> --reason <text>`. Until then
   every token that names it is refused `401 undeclared_agent`.
3. Hand the agent its client secret out of band. Nothing about the agent is configured in
   `kf-api` or `kf-attestor`; the attestor reads the declaration from the database per request.

`core.action.agent_participation` then names the agent on every act dispatched through its token,
and is null for a person acting directly. The database writes it from the attestation; the API
cannot set it. **Rolling back past this migration** drops the column, the declarations and the
attestor's recorded agent: take an export first if the participation history must survive (the export carries `agent_participation` in `actions.json`; declarations are not exported — a restored host's owner declares its own agents).

## Host preflight and evidence

Before any shared user is admitted:

0. Run `sudo /opt/kf/scripts/deploy/provision-host.sh --check` and supply what it lists until it
   exits 0.
1. Verify the release archive and internal checksum manifest.
2. Verify `systemd-analyze verify` and `nginx -t` on installed artifacts. Verify proxy redirects
   HTTP to HTTPS and application ports reject non-loopback connections.
3. Verify a valid bearer token succeeds, a wrong issuer fails, a wrong audience fails, an
   unknown `sub` fails, a revoked identity fails and fixed identity headers are ignored.
4. Verify `/health` reports process liveness, `/ready` performs a database round trip (and
   reports `checks.login`) and `/readiness` reports separate service and institutional
   verdicts (from the host: `curl http://127.0.0.1:4000/readiness`; through nginx the endpoint
   is refused, and a forwarded caller without `X-KF-Readiness-Token` gets only
   `{"ready": …}`). Service `degraded`, `failed` or `unknown` is a failed service preflight. Any institutional blocker still fails the governed
   operation or commissioning claim it protects even when HTTP status is `200`; never treat service
   availability as institutional approval.
5. Run and record a backup, off-host copy and restore drill using the declared recovery
   objective. To an S3 bucket (ADR 0039: Backblaze B2), the copy is read back from the version
   the bucket returned, and the drill restores exactly that version.
   See [First host](#first-host-adr-0039), step 5.
6. Verify checkpoint signing from the signer service and prove the API service account cannot
   read the private key.
7. Verify rollback rehearsal receipt matches exact release; verify migration service succeeded
   once and does not run on reboot or application restart.
8. Verify `verify-liminal-runtime.sh /opt/kf` succeeds under `kf-worker`, then prove a changed
   compiler, lock or runtime-library copy fails before worker start. Preserve failure output;
   never convert it into a qualification receipt.
9. Verify the API refuses to start when `/etc/kf/api/database-url` names a superuser, a
   `BYPASSRLS` login or a member of the schema owner (the migrator URL is the usual mistake): it
   logs `refusing to serve: database login …` and exits. Row-level security does not bind such
   a login, so serving through it would silently disable every tenant and classification policy.
10. Verify the attestor: a valid token succeeds through the API, `/ready` reports
    `checks.attestor: ok`, stopping `kf-attestor.service` turns bearer requests into
    `503 attestor_unavailable` (never 401, never 500), logs `kf-attestor is unreachable` once with
    the socket path, and turns `/ready` into 503, and the API refuses to start when `/etc/kf/api/database-url` names a
    login that holds `kf_attestor` or `kf_service_actor`.
11. Reboot host and re-run checks. Service that works only in install shell is not
    deployed.

## Commissioning: run it, do not read it

The [unit-file composition check](commissioning-unit-composition.md) now includes
selected drop-ins and refuses unreviewed overrides. Its success describes files
in the declared directory, not proof that PID 1 loaded them. Loaded-manager,
native credential and reboot evidence remain required for host commissioning.

Everything below used to be a prose list of things nobody had done — a checklist a reader can
agree with and move past. It is now a program.

The Node version comes out of the release's own sealed metadata rather than a literal, because
a literal goes stale against the release it is meant to describe. It is a function so that an
absent, empty or duplicated line fails HERE, loudly, instead of passing an empty string to
`kf-commissioning` — which would report "no tested Node version was supplied" about a value
the operator believes they supplied.

```sh
kf_release_node_version() {
  local version
  version="$(sed -n 's/^node=v//p' "$KF_RELEASE_DIR/BUILD-METADATA")"
  test "$(printf '%s' "$version" | grep -c .)" -eq 1 || {
    echo "BUILD-METADATA in $KF_RELEASE_DIR has no single node= line" >&2
    return 1
  }
  printf '%s' "$version"
}

KF_SYSTEMD_DIR=/etc/systemd/system \
KF_SHIPPED_UNIT_DIR=/opt/kf/deploy/systemd \
KF_PUBLIC_HOSTNAME=fabric.example.org \
KF_TLS_CERTIFICATE=/etc/ssl/kf/fullchain.pem \
KF_TLS_PRIVATE_KEY=/etc/ssl/kf/privkey.pem \
KF_IDENTITY_ISSUER=https://sso.example.org/realms/kf \
KF_IDENTITY_CLIENT_ID=knowledge-fabric \
KF_IDENTITY_POLICY=/etc/kf/realm-policy.json \
KF_IDENTITY_POLICY_SHA256=<digest recorded at review> \
KF_REVERSE_PROXY_CONFIG=/etc/nginx/sites-enabled/kf \
KF_PRIVATE_LISTEN_ADDRESSES=<the private addresses people reach this host on> \
KF_RELEASE_DIR="$(readlink -f /opt/kf)" \
KF_EVIDENCE_DIR=/var/lib/kf/commissioning \
KF_RELEASE_ID=<release this host is running> \
KF_EXPECTED_NODE_VERSION="$(kf_release_node_version)" \
  kf-commissioning            # add --json for an evidence record
```

`KF_EVIDENCE_DIR` holds three receipts `evidence_receipts` reads, and until 2026-10-07 nothing
wrote any of them: `install-release.sh` now writes `release-verification.json` there on every
install and rollback, and `migrate-release.sh rehearse-rollback` writes `rollback-rehearsal.json`
when given `KF_COMMISSIONING_EVIDENCE_DIR` (above); `provision-host.sh` makes the directory,
`0775 root:kf-migrator`. The third, a ratified `compiler-qualification.json`, is owed only by a
release that seals a Liminal compiler; one that declares `liminal=none` owes none (KF-WAR-0001
rehearsal; the gate was re-qualified for it).

**`KF_REVERSE_PROXY_CONFIG` and `KF_RELEASE_DIR` were missing from this block until
2026-08-24, and that was not cosmetic.** `reverse_proxy_posture` and
`liminal_runtime_inventory` are two of the checks (eight then; nine since `attestor_separation`),
both read one of those paths, and a check with no input reports `unverifiable` — which fails. So
an operator following this document exactly could not reach 8/8 satisfied, and the two failures would name variables
this document had never mentioned. It was found by running `kf-commissioning` on a
workstation, which had also never been done.

Three more have defaults and are therefore easy to miss, and two of them decide verdicts:

| variable                      | default                             | what it changes                                          |
| ----------------------------- | ----------------------------------- | -------------------------------------------------------- |
| `KF_CERTIFICATE_RENEWAL_DAYS` | `21`                                | how close to expiry a certificate may be and still pass  |
| `KF_ROLLBACK_REHEARSAL_DAYS`  | `180`                               | how old a rollback rehearsal receipt may be              |
| `KF_ALERT_DISPATCH`           | `/opt/kf/scripts/alert-dispatch.sh` | the script `--send-test-alert` runs                      |
| `KF_PRIVATE_INTERFACE`        | `tailscale0`                        | a socket bound to it counts as private                   |
| `KF_PUBLIC_LISTEN_ALLOWED`    | `udp:41641`                         | what may listen on every address (the tailnet transport) |
| `KF_SS`                       | `/usr/bin/ss`                       | the program that lists listening sockets                 |

`kf-commissioning --help` prints all of this from the same table the program reads, so it
cannot describe a different program than the one on the host. Prefer it to this section when
the two disagree, and then fix this section.

Exit status is 0 only when every check is **satisfied**. There are three states, and the third
is the point:

| state          | meaning                                                                     |
| -------------- | --------------------------------------------------------------------------- |
| `satisfied`    | the check looked at real host state and it was as required                  |
| `unsatisfied`  | the check looked at real host state and it was not                          |
| `unverifiable` | the check could not see what it needs — an absent path, an unsupplied value |

`unverifiable` fails exactly as `unsatisfied` does. It is a separate word only so that "we
looked and it was wrong" is never confused with "we could not look". A verifier that reported a
missing certificate as compliant would be worse than no verifier, because somebody would cite
it.

`identity_provider_policy` reads the realm export as well as digesting it, and refuses one that
has brute-force protection off or `failureFactor` above 10; a `passwordPolicy` without
`length(12)` or more and `notUsername`; no second factor enrolled by default (`CONFIGURE_TOTP`
or `webauthn-register` with `defaultAction: true`); an offline idle timeout above 7 days or no
enabled offline maximum lifespan of at most 30 days; `revokeRefreshToken` off; an
`accessTokenLifespan` that is absent or above 300 seconds; or any client with
`directAccessGrantsEnabled` or `implicitFlowEnabled`, or whose `access.token.lifespan` attribute
overrides the realm's with more than 300 seconds. The 300 s ceiling
(`MAX_ACCESS_TOKEN_LIFESPAN_SECONDS`) is the attestation replay bound: a compromised API can have
kf-attestor vouch for any token passing through it until that token expires, so the access-token
lifetime, not the attestation's one minute, is how long it can act for somebody who has stopped
using it. The shipped
`deploy/keycloak/knowledge-fabric-realm.json` passes; record its digest at review as
`KF_IDENTITY_POLICY_SHA256`.

What each check reads, and the blocker it closes:

| check                       | reads                                                                                                                                                                                                                      | blocker                                                              |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `unit_provenance`           | installed units against the ones this release ships, byte for byte; `User=` on the API and checkpoint units; `OnFailure=` on each                                                                                          | units installed, identities separated, alerting wired                |
| `systemd_loaded_units`      | local system manager load paths, concrete/template-instance fragments and selected drop-ins, reload/transient state, identities, alert targets and declared no-new-privileges/swap/core limits                             | loaded metadata agrees with reviewed files; not startup/reboot proof |
| `secret_posture`            | direct/PID1 secret-source metadata: nonempty single-link regular files, entitled owner/UID aliases and effective numeric ACL readers; exact native public EnvironmentFiles checked against the closed shared field catalog | source metadata only; not live delivery, rotation, restart or reboot |
| `attestor_separation`       | `kf-attestor.service` runs as a user other than the API's; its socket (`KF_ATTESTOR_SOCKET`) is a socket it owns, closed to other, open to kf-api alone; kf-api can read none of its secrets                               | the API cannot vouch for a person itself                             |
| `tls_termination`           | the certificate for the public hostname — SAN coverage, validity window, renewal margin — and the private key's mode                                                                                                       | site hostname, certificate, TLS termination                          |
| `identity_provider_policy`  | issuer is https, client is named, the reviewed realm policy on disk still digests to what was reviewed, and that realm is not weak (see below)                                                                             | reviewed reproducible Keycloak realm/client policy                   |
| `runtime_version`           | the Node version this process runs, against the tested one                                                                                                                                                                 | host uses the exact tested runtime                                   |
| `reverse_proxy_posture`     | the installed nginx configuration: refuses a cleartext server that proxies, a non-loopback upstream, TLS 1.0/1.1, a proxying block that drops the original scheme, and a `listen` off `KF_PRIVATE_LISTEN_ADDRESSES`        | installed nginx validation                                           |
| `public_exposure`           | the host's listening sockets (`ss`): each on loopback, a private address or interface, or an allowed transport                                                                                                             | nothing listens on the public interface                              |
| `liminal_runtime_inventory` | the compiler and its runtime closure on this host, via the release's own `verify-liminal-runtime.sh`                                                                                                                       | reviewed compiler artifact and runtime-closure inventory             |
| `evidence_receipts`         | release verification, rollback rehearsal and compiler qualification receipts: present, naming this release, ratified, recent enough                                                                                        | rollback receipt, migration result, ratified compiler qualification  |

`unit_provenance` and `secret_posture` consider only the unit names this release ships.
Everything else installed on the host is somebody else's contract, and an earlier version that
read the whole of `/etc/systemd/system` reported that `display-manager.service` declares no
`OnFailure=` — true, irrelevant, and enough to fail a correctly commissioned host.

### What it deliberately cannot tell you

Three things stay human evidence, and the verifier reports `unverifiable` rather than guessing:

- **real-provider browser evidence.** `identity_provider_policy` proves the deployment points
  at the reviewed policy; it cannot prove a person can sign in or that the flow behaves.
- **firewall rules.** The certificate check proves the name is covered,
  `reverse_proxy_posture` reads the installed nginx configuration, and `public_exposure` lists what
  is listening on the host. None of them proves what the firewall admits from outside. That is a
  port scan of the public address, run from off the tailnet and recorded by a person. This bullet said "firewall rules and installed nginx validation" until 2026-08-24,
  which stopped being true when `reverse_proxy_posture` shipped.
- **service start, restart and reboot behaviour.** `unit_provenance` proves the right units are
  installed; whether the host survives a reboot is observed, not inferred.

## Known blockers; no readiness claim

Repository supplies application/migrator units, environment templates, TLS proxy template,
release verifier, migration runner, rollback-rehearsal contract, and the commissioning verifier
above. None has been commissioned on a host.

Each blocker below names the `kf-commissioning` check that reports on it, or says plainly that
it has none. An earlier revision claimed "each now with a check that reports on it rather than
a paragraph describing it", and that was not true of four of them — a blanket claim over a list
where the coverage is genuinely uneven. `tests/deployment/commissioning-blockers.test.ts` keeps
these markers and the check registry in agreement, so neither can drift and an unchecked blocker
cannot quietly acquire the appearance of coverage.

- no reviewed reproducible Keycloak realm/client policy — `identity_provider_policy`. Real-provider
  browser evidence, named in the same sentence, has **no check**: the verifier reads the
  configured issuer, client and policy digest, and cannot tell whether a person ever completed a
  login against the real realm.
- no site hostnames or certificates — `tls_termination`, which reads the certificate the host
  presents, checks it covers the served name and is currently valid, and checks the private key
  is closed. Installed nginx validation is now `reverse_proxy_posture`, which reads the
  configuration as installed and refuses a cleartext server that proxies, an upstream that is
  not loopback, TLS 1.0/1.1, and a proxying block that does not forward the original scheme.
  It does not follow `include` directives and cannot interrogate the running nginx, so point it
  at the file that defines the server blocks. With `KF_PRIVATE_LISTEN_ADDRESSES` set it also
  refuses a `listen` on any other address. What is actually listening is `public_exposure`, which
  reads the host's sockets and names every one that is not on loopback, a private address or
  interface, or the allowed transport. Firewall rules have **no check**. What the firewall admits
  from outside remains a port scan of the public address, made and recorded by a person
  ([First host](#first-host-adr-0039), step 5).
- no installed user/file ownership evidence, service start/restart/reboot evidence —
  `unit_provenance`. `systemd_loaded_units` separately inspects the manager's loaded
  metadata; it does not establish running-process custody or successful startup/reboot.
  See [loaded-manager commissioning](commissioning-manager.md).
  [Current native consumer inspection](native-consumer-inspection.md) is a separate
  read-only command for live main-process identity, memory/privilege controls and
  namespace-visible credential metadata. It does not start inactive jobs or prove
  application use, restart/reboot or release acceptance.
  And no proof host uses exact tested Node/PostgreSQL versions —
  `runtime_version`.
- no host evidence that the API cannot attest to people itself — `attestor_separation`, which
  checks that `kf-attestor.service` runs as its own user, that its socket is owned by that user,
  closed to other and open only to a group kf-api is in, and that kf-api can read none of the
  secrets the attestor unit names (owner, group or world). The database half — only the
  kf_attestor role may issue an attestation, and the API's login may not hold it — is enforced by
  migration `20260924001000` and by the API refusing to start through such a login.
- no successful disposable-cluster rollback receipt or host migration result for a release —
  `evidence_receipts`, which requires a receipt matched to the running release id.
- no person has yet received an alert — **no check**, and none is possible from here.
  `kf-alert@.service` ships and `tests/deployment/alert-dispatch.test.ts` proves it delivers
  over real TLS and fails loudly when it cannot, but a webhook URL that is wrong, revoked or
  pointed at an abandoned channel passes every one of those and reaches nobody.
  `unit_provenance` verifies each unit declares `OnFailure=`, which is a weaker claim again.

  Run `kf-commissioning --send-test-alert` during commissioning. It sends one real alert and
  then tells you what it has and has not established: the endpoint accepted a message, and
  nothing more. Ask the person who is meant to receive alerts whether one arrived, naming
  `kf-commissioning-test.service`, and record their answer in the evidence.
  `kf-alert-heartbeat.timer` then keeps the path proven daily, by its absence.

- no reviewed native `kf-document-v1` Liminal artifact or external runtime-closure inventory —
  `liminal_runtime_inventory`, which runs the release's own
  `scripts/deploy/verify-liminal-runtime.sh` against the installed tree rather than
  reimplementing its digesting. It needs the six `LIMINAL_*` values `kf-worker.service`
  supplies, and reports `unverifiable` rather than passing when they are absent. The
  human-ratified qualification receipt in the same sentence is covered by `evidence_receipts`.
- key isolation is now expressed in the units — each private key is owned mode `0600` by the
  one identity that uses it — but **filesystem denial remains host evidence**. The units say
  who may read a key; only the installed host proves nobody else can. Reported by
  `secret_posture`, which inspects the mode of every secret a unit names.

  This line previously read "scheduled operation units still share `kf` identity". They did:
  five units ran as one account, so both signing keys were readable by the backup, offsite,
  readiness and restore-drill jobs, including the one whose purpose is copying bytes to another
  machine. Fixed 2026-08-17 by giving each its own identity. `kf-commissioning` now refuses a
  host where units sharing an identity do not need the same secrets — the property that failure
  violated, and one that comparing only the API against the checkpoint signer could not catch.

Until those are implemented and the host evidence exists, this document is a target and a
fail-closed checklist. It must not be cited as proof that the Knowledge Fabric is an
institutionally authoritative service.
