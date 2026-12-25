# Retrieval installation

How a host gets semantic search on its own CPU (ADR 0039 decision 5), and what a person must still
supply. The startup this installs is the [composed retrieval startup](retrieval-startup.md); the
index key's custody is [retrieval key release](retrieval-key-release.md), unchanged.
[`provision-host.sh`](../../scripts/deploy/provision-host.sh) runs the installer,
[`provision-retrieval.sh`](../../scripts/deploy/provision-retrieval.sh), on every run, and
`--check` reports it like everything else: what provisioning will do, and what only a person can
supply. `provision-host.sh --only retrieval` runs it and nothing else, for a host that must not be
re-provisioned whole ([below](#semantic-search-alone---only-retrieval)).

## What it installs, and from what

Every piece comes from bytes a pin in [`deploy/retrieval/`](../../deploy/retrieval/) names, and is
refused when its digest differs. Every fetch happens at installation; the units run with no
network but the provider/engine private loopback.

| Piece             | Installed at                                    | From                                                                                                                                                                                                                                                                                                                                                   | Accepted when                                                                                                                                                                                      |
| ----------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LAMU engine       | `/usr/local/lib/kf-retrieval/lamu` (0755 root)  | `/var/lib/kf/retrieval-supply/lamu`, placed by a person, or `LAMU_URL_amd64` if one is ever pinned                                                                                                                                                                                                                                                     | its sha256 is `LAMU_SHA256_amd64`, and, asked as `kf-retrieval`, its `kf-retrieval serve --help` lists every option `scripts/retrieval/config.mjs` passes                                          |
| Python runtime    | `/opt/kf-runtimes/embedding-<lock>-<time>`      | Debian 13's `/usr/bin/python3.13` and exactly the wheels [`embed-requirements-cpu.txt`](../../deploy/retrieval/embed-requirements-cpu.txt) pins, installed by pip as `kf-embedding` (`--require-hashes --only-binary=:all: --no-deps`), from the indexes the lock names or from `/var/lib/kf/retrieval-supply/wheels`                                  | it assembles ([assembler](embedding-runtime.md)), imports `numpy`, `safetensors`, `tokenizers`, `torch` and `transformers` as `kf-embedding`, and verifies against the digest its assembly printed |
| bge-m3 model      | `/opt/kf-models/bge-m3-5617a9f61b02-f16` (root) | a prepared directory in `/var/lib/kf/retrieval-supply/bge-m3-f16`; else the six Hub files at the pinned revision, from `/var/lib/kf/retrieval-supply/bge-m3` or fetched, each checked against [`bge-m3.sources`](../../deploy/retrieval/bge-m3.sources), converted by [`prepare-model.py`](../../scripts/embedding/prepare-model.py) as `kf-embedding` | its `SHA256SUMS` hashes to `MODEL_MANIFEST_SHA256`, the digest [`model.py`](../../scripts/embedding/model.py) refuses anything else than at startup                                                |
| Key broker policy | `/etc/kf/retrieval-key-release.json` (0644)     | `kf-retrieval`'s uid, the canonical release directory, and the manifest digest `install-release.sh` verified (`/opt/.kf-install/<release>.verified`)                                                                                                                                                                                                   | always rendered from those; re-rendered when the release changes                                                                                                                                   |
| Startup contract  | `/etc/kf/retrieval-runtime.json` (0644)         | all of the above, the model identity and port the pins name, and `kf-api`'s and `kf-worker`'s uids                                                                                                                                                                                                                                                     | rendered only when every piece above is installed, and only as `parseConfig` accepts it                                                                                                            |

The units (`kf-embedding.service`, `lamu-retrieval.service`, `kf-retrieval-key.socket`,
`kf-retrieval-key@.service`, `kf-retrieval-credentials.path`) are installed with every other unit,
or by themselves with `--only retrieval` (below). Enabling them is the
[runbook](first-host-runbook.md)'s step, as for every service.

A new release changes the release digest, and the startup and the key broker refuse any release
but the one both contracts name (`startup_release_mismatch`) rather than run the old pins against
it. So `install-release.sh` re-renders both for the release it makes live, after every `install`
and `rollback` ([below](#following-a-release)). This previously read "the next `provision-host.sh`
re-renders both contracts; until it does, the startup refuses the new release": nothing else ran it,
so semantic search stayed off after every release until a person did. A runtime that stops
verifying (a host library updated under it) is reported, not rebuilt in place: move it aside and
re-run, and a fresh one is built.

## Semantic search alone: `--only retrieval`

A host that already runs the Fabric, whose owner allows semantic search to be installed and
nothing else re-provisioned (kf-vps-1, 2026-12-24: only `--check` of the full run is allowed),
takes the installer by itself:

```sh
# sudo /opt/kf/scripts/deploy/provision-host.sh --only retrieval --check   # changes nothing
# sudo /opt/kf/scripts/deploy/provision-host.sh --only retrieval
```

It is the full run's semantic-search steps, in the full run's order, and no other:

| Step        | What it makes or checks                                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts    | `kf-retrieval-key`, `kf-embedding` and `kf-retrieval`, each created once; `kf-api` and `kf-worker` added to group `kf-retrieval`        |
| Directories | `/etc/kf`, `/var/lib/kf` and `/var/lib/kf/retrieval-supply`, with the full run's owners and modes                                       |
| Units       | the five above, each copied when it is missing or differs from the release; `systemctl daemon-reload` when one changed                  |
| Installer   | everything in the table above: the engine, the runtime, the model, the key broker's policy and the startup contract, from the same pins |

Nothing else is created, changed or reported: no other account, directory, env file, secret,
unit, database login, object store, nginx site or tailnet setting is read for change or written.
`--check` lists only semantic search's own steps, under "missing, and `provision-host.sh --only
retrieval` creates it" and "inputs only a person can supply". Two things it needs and may not
make it names instead: `kf-api` or `kf-worker` absent (the full run creates them, and without
their uids the startup contract is not rendered), and `kf-alert@.service` absent (the unit the
provider, the engine and the broker route a failure to). Any `--only` value but `retrieval`,
`retrieval-contracts` ([below](#following-a-release)) and `mcp` (the hosted MCP server's scope,
[docs/agents/mcp.md](../agents/mcp.md#on-the-host-owner)), an empty one or a list included, and a
second `--only`, are refused with exit 64 before anything is read; it never falls back to the full
run.

Run it from `/opt/kf`, the installed release: it reads its pins and modules from the release it
runs from, and the broker's policy and the startup contract name that release's canonical
directory and verified digest. A release without this mode refuses `--only` as an unknown
option. Install one that has it with `install-release.sh` first.

What it leaves to a person, as the full run does: enabling the units (the
[runbook](first-host-runbook.md)'s step), and connecting the applications. The API and the
worker search lexically until `KF_RETRIEVAL_SOCKET=/run/lamu-retrieval/retrieval.sock` is in
`/etc/kf/api.env` and `/etc/kf/worker.env` and both are restarted. The worker refuses to start
against an engine that answers without the vectors-only write path from a local embedder; one it
cannot reach yet, as at boot, when the engine waits for its key, it starts without, queues records
for embedding and embeds them once the engine answers (kf-vps-1, 2026-12-25: a worker that exited
instead gave up two seconds before the engine served, and ran none of its other jobs). The restart is
also what gives both their new membership of `kf-retrieval`: a running process keeps the groups
it started with.

Records captured before the worker had an engine are indexed lexically and never queued for
embedding: only an act committed while the engine is configured queues its records. Queue the
ones that exist once, after the restart; the worker embeds them in the background, and the backlog
shows when it is done (all zeros):

```sh
# sudo -u postgres psql -d kf -c 'select retrieval.enqueue_embedding(array(select id from core.object))'
# sudo -u postgres psql -d kf -c 'select * from retrieval.embedding_backlog()'
```

A record is embedded from its title and the start of its text, its first 8,000 characters: the
embedder refuses an input over 8,192 tokens rather than cut it, and 8,000 characters fit in every
script (`EMBEDDED_TEXT_LIMIT` in `apps/worker/src/embedding.ts` gives the measurements). The rest of
a long record is found by its words. A record the worker gave up on before this limit existed
(`gave_up` in the backlog) is queued again with `retrieval.enqueue_embedding`, as above, naming it.

On kf-vps-1 (2026-12-25) the five records then on the host were embedded within two minutes.
Because the engine's key arrived before `kf-retrieval-credentials.path` was enabled, the engine
was started once by hand (`systemctl start lamu-retrieval`); from the next boot the path unit
starts it when the key arrives.

`tests/deployment/provision-host.test.ts` ("--only retrieval") runs both modes on two fake hosts
that already run the Fabric, with the same stand-ins: every retrieval path the full run makes,
`--only retrieval` makes with the same type, mode and bytes; no other path appears, changes or
goes, where the full run from the same state rewrites the kept nginx site, `api.env` and older
API and alert units; its only account changes are its three accounts and the two memberships.
`--check` changes nothing and lists none of what the full `--check` of the same host lists for
the rest, and an unknown scope is refused before anything is written. With the mode removed,
all four tests fail.

## Following a release

Both contracts name the release they were rendered for, by its canonical directory and the
manifest digest `install-release.sh` verified, and the startup and the key broker refuse any other.
So every switch of `/opt/kf` must re-render them, and
[`install-release.sh`](../../scripts/deploy/install-release.sh) does: after `install` and after
`rollback`, when either contract exists on the host, it runs `provision-host.sh --only
retrieval-contracts` from beside itself, for the release it has just made live.

That scope installs, fetches and builds nothing, reads no secret, and touches no account, unit or
service. It keeps what the host has and re-renders both contracts when each piece is what the new
release pins: the engine (its sha256, and asked as `kf-retrieval` for every option the new
release's startup passes), the runtime the startup contract names (still verifying against its
pin), the model directory and its manifest digest, and the five units, byte for byte. When one is
not, as when a release moves a pin or changes a unit, it names it, changes neither contract, and
`install-release.sh` exits 3 with the release live and the command that brings semantic search to
it:

```sh
# sudo /opt/kf/scripts/deploy/provision-host.sh --only retrieval
# sudo systemctl restart kf-embedding.service lamu-retrieval.service
```

The running provider and engine keep the release they started from until they are restarted, as
every service does: `install-release.sh` starts and stops nothing, and on success says which two to
restart. A rollback to a release older than this scope still follows, because the scope runs from
the release doing the switch, with the pins and startup module of the release it switches to.

`tests/deployment/provision-host.test.ts` ("install-release.sh, on a host where semantic search is
installed") runs the real install script and verifier on releases under a fake `/opt`: it installs
one, installs semantic search for it with `--only retrieval`, then installs a second. Both
contracts then name the second release and its verified digest; nothing else on the fake host
changed but the install's own records, and no account tool, unit, fetch or build ran; a rollback
brings both contracts back. A release that pins another engine, and one whose engine unit differs,
are each installed and named, leave both contracts as they were and exit 3, and the command named
then brings semantic search to the live release. With the re-render removed from
`install-release.sh`, both tests fail: the install exits 0 and the contracts keep naming the
release before it.

## What a person supplies, and why

- **The LAMU engine**, in `/var/lib/kf/retrieval-supply/lamu`. LAMU publishes no release artifact,
  so there is nothing to fetch by digest; the person copies the build the pin names from where it
  was built, and provisioning checks it. If LAMU ever publishes one, its URL goes in
  `LAMU_URL_amd64` and this item disappears.
- **The index key**, at `/run/kf-workstation-credentials/current/retrieval-index-key`, at every
  boot, by the workstation credential handoff. It is never generated or stored on the host
  ([retrieval key release](retrieval-key-release.md)); `kf-retrieval-credentials.path` starts the
  engine when it arrives.
- **Python 3.13 with pip** (`apt-get install python3 python3-pip`), when the host lacks it.
- **readelf and ldd** (`apt-get install binutils`; `ldd` comes with libc), with which the runtime
  assembler checks every native library's dependencies. Debian 13's minimal image has no
  binutils, and without it the assembly is refused.

The model and the wheels are **not** person-supplied by default. Both are public, both are pinned
by sha256 (each wheel by the lock, each Hub file by `bge-m3.sources`, and the converted directory
by the provider's own manifest digest), so fetching them at installation and refusing a mismatch
gives the same assurance as a person copying them, with one fewer hand step and one fewer place to
copy the wrong file from. A host that must install offline supplies them instead
(`/var/lib/kf/retrieval-supply/wheels`, `.../bge-m3` or `.../bge-m3-f16`) and the same digests are
checked. The conversion was reproduced on the workstation on 2026-10-11 with the CPU lock's wheels
(Python 3.13.14, `torch 2.11.0+cpu`, `transformers 5.5.3`, `numpy 2.5.4`): its `SHA256SUMS` hashed
to `ab6184aa…54f9a`, the provider's pin.

## The engine pin

The pin is LAMU `20fb9c89` (`lamu 1.0.0-rc.1`, sha256 `588cfc89…fd3c88`), the first LAMU `main`
build with both KF's current retrieval protocol and the key-release client
(`--key-release-socket`, `--kf-release-sha256`). It is `cargo build --release --locked -p lamu` at
that commit with LAMU's default features; the retrieval engine needs no optional feature. The
owner keeps the pinned bytes; a rebuild is not guaranteed to reproduce them, so a host is supplied
that copy, not a fresh build. KF's real-engine suite (`packages/retrieval/src/real-engine.test.ts`,
`KF_RETRIEVAL_ENGINE_BIN=<the build>`) passes against it, 11 of 11 on 2026-12-05, including the
check that its `kf-retrieval serve --help` lists every option the host startup passes, the probe
the installer makes. Each write is synced to the store before it is answered, and the suite's client
waits 5 s: on a temp directory under heavy disk load the suite can fail with `engine did not answer`, for
this build and the previous pin alike; run it with `TMPDIR` on a quiet disk or tmpfs.

The previous pin, `26923afb` (sha256 `c45c672f…6e962`), the build KF-WAR-0002 pinned and the
fixture stacks run, has no `--key-release-socket`, so the installer refuses it with the option it
lacks, renders no contract, and `--check` says so. Moving the pin is the owner's decision: change
`LAMU_COMMIT` and `LAMU_SHA256_amd64` in [`retrieval.release`](../../deploy/retrieval/retrieval.release)
and KF-WAR-0001's basis together; `tests/deployment/retrieval-installation.test.ts` holds them
equal.

## Evidence

`tests/deployment/provision-host.test.ts` ("semantic search on the host") runs the real installer
in a fake root with public stand-ins for the engine, the interpreter and the runtime assembler: a
full install renders a contract `parseConfig` accepts and leaves `--check` listing only the index
key; an engine that is not the pinned bytes, a pinned engine lacking a startup option, a converted
model that is not the pinned directory, a Hub file that is not the pinned one, wheels that fail
their hashes and a runtime that stops verifying are each refused. Each refusal was falsified: with
its check removed, its test fails. `tests/deployment/retrieval-installation.test.ts` holds the
pins equal to the code that enforces them. Neither is a host install: no VM was available on
2026-10-11, and installation on a host, the real key release, restart and reboot remain the proof
[retrieval startup](retrieval-startup.md) lists.
