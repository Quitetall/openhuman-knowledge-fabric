---
schema: oh.war/atom/v1
adr_uuid: 01a268fe-4a58-7e51-91ef-8d15a372e2f6
local_alias: KF-ADR-0043
role: adr
jurisdiction: bound
order: 30
classification: public
status: proposed
decided: 2026-12-12
---

# ADR KF-0043: Continuous archiving goes off-site, and the recovery point counts it

- **Status:** proposed 2026-12-12
- **Decision owner:** the owner declared the recovery objective on 2026-12-12 (lose at most one
  hour of work, restore within 24 hours, prove a restore every 35 days, point-in-time recovery
  required) and approved building what meets it; the design below is recorded by the technical
  authority's agent
- **Scope:** where PostgreSQL's WAL is archived, how base backups are taken and recorded, and how
  readiness measures the recovery point when the objective requires point-in-time recovery
- **Builds on:** `ops.recovery_objective` and `pitr_readiness`
  (`deploy/systemd/README.md`, "Declare the recovery objective first"), `deploy/postgres/pitr.conf`
  (KF-SAS-RQ-166), the off-site copy and failure-domain evidence of `scripts/backup-offsite.sh`

## Context

The first production host declared `rpo_seconds = 3600` with `requires_pitr = true`. Two things
then stood between the declaration and a host that meets it.

1. **The archive stayed on the host.** `pitr.conf` archives to `/srv/kf-wal`, on the database's
   own disk. That recovers a dropped table to a moment, and nothing at all after the host is lost,
   which is the failure an hour-long recovery point is declared against.
2. **Readiness could not count an archive.** `backup_freshness` compared the newest backup's age
   with `rpo_seconds`, and `secure_object_storage_evidence` required an encrypted off-site backup
   newer than `rpo_seconds`. With nightly backups both fail 23 hours a day under a one-hour
   objective, however healthy the archive. The only way to turn them green was hourly full
   backups or widening the objective; the check was measuring the wrong thing.

## Decision

1. **WAL-G archives to the backup bucket.** `archive_command` runs `scripts/walg.sh` (`wal-push %p`)
   (`deploy/postgres/pitr-offsite.conf`): WAL-G pushes each segment, zstd-compressed and encrypted
   to the recovery key's OpenPGP **public** half, to `s3://<backup bucket>/kf-wal/pg18` in the
   approved failure domain the logical backups already use. The private half is not on the host,
   so the host cannot read its own archive; the restore drill's sealed copy and the owner's copy
   can. `WALG_PREVENT_WAL_OVERWRITE` makes a different segment under a reused name fail, as
   KF-SAS-RQ-166 requires of any archive command. `archive_timeout = 5min` bounds the point on a
   quiet server.
2. **One wrapper, values only on WAL-G's environment.** `scripts/walg.sh` reads
   `/etc/kf/wal.env` (`KF_WAL_ENV` overrides it), which names files, never values: the B2 key id
   and key (one line each, owner-only), the endpoint, the prefix and the PGP key. It execs WAL-G
   with a clean environment: no secret on argv or in a config file.
3. **A nightly base backup as its own account.** `kf-base-backup.timer` (03:00, an hour after the
   logical backup) runs `scripts/base-backup.sh` as `kf-wal`. It streams the backup over
   PostgreSQL's replication protocol on the local socket (database role `kf-wal`, peer
   authentication, `REPLICATION`, member of `kf_backup` and `pg_read_all_settings`), so it never
   reads the data directory and does not run as `postgres`. Its B2 key is its own copy
   (`/etc/kf/wal-base/`, `/etc/kf/wal-base.env`).
4. **A base backup is recorded like any other backup.** After the push the script reads the
   backup back from the bucket, the listing and the stop sentinel, which WAL-G writes last, and
   records, in one transaction, `ops.backup_run` (`kind = 'base'`,
   `location = 'wal-g:<prefix>/basebackups_005/<name>'`, digest = the sentinel's SHA-256 as read
   back), one off-site `ops.backup_copy` (`attested-domain`, the approved failure domain) and its
   `ops.encrypted_backup_evidence`, whose approver and validity are the domain approval's, exactly
   as `backup-offsite.sh` records an attested copy.
5. **The recovery point is the archive's when its whole chain holds.**
   `packages/operations/src/internal/recovery-point.ts` computes it. Without a PITR objective it is
   the newest backup's age, unchanged. With one, the archive is counted only when: `archive_mode`
   is on; something has been archived; the last attempt did not fail; and a base backup with an
   off-site copy finished within 48 hours (`BASE_BACKUP_MAX_AGE_SECONDS`; replaying days of WAL
   is not a 24-hour restore). Then the recovery point is zero when nothing has been written past
   the last archived segment, and otherwise the time since the last successful archive. Any link
   missing, the backup's age stands and the check says which link was missing
   (`measured.archive_not_counted`). A broken archive can only make the answer worse.
6. **The encrypted-copy evidence follows.** Under a PITR objective a base backup's encrypted
   off-site copy counts for `secure_object_storage_evidence` for as long as the recovery point
   counts that base backup (48 hours); a logical backup keeps the `rpo_seconds` window.
7. **The logical backup and its drill stay.** The nightly logical backup is still taken, copied
   and drilled: it survives a PostgreSQL major version the cluster's binaries can no longer read,
   and its drill proves checkpoint trust and object-store bytes, which a base backup does not.
   `restore-drill.sh` and `backup.sh`'s pruning and space estimate select `kind = 'logical'` only.
8. **WAL-G 3.0.9, pinned.** 3.0.10 reserves each backup name with a conditional `PutObject`
   (`If-None-Match`) that Backblaze B2 does not implement (HTTP 501), so every `backup-push`
   fails. 3.0.9 is installed by SHA-256 from the release's own checksum file.

## Options rejected

- **Hourly logical backups.** Meets the number by brute force: 24 dumps, encryptions, uploads and
  ledger rows a day, and still up to an hour lost, where the archive loses at most five minutes.
- **pgBackRest.** Equally capable; WAL-G was chosen because one static binary pushes and fetches
  with OpenPGP public-key encryption that reuses the recovery key KF already holds, with no
  repository host or second key to keep.
- **Base backups as `postgres` reading the data directory.** Faster, and delta-capable, but every
  KF unit runs as its own `kf-*` account (KF-SAS-RQ-163); the replication protocol gives the backup
  without the superuser account or file access.
- **Recording each WAL segment in the ledger.** Thousands of rows a week that say what
  `pg_stat_archiver` already says. Readiness reads the archiver directly.

## How we will know

- `recovery-point.test.ts` removes each link of the chain in turn and requires the answer to fall
  back to the backup's age with the reason named; the readiness suite requires the same under a
  PITR objective on a server with archiving off.
- On the host, `backup_freshness` reports `recovery_point_basis: archive` and an age of minutes,
  `pitr_readiness` is ok, and `secure_object_storage_evidence` counts the newest base backup.
- A restore from the bucket alone works: on 2026-12-12 a streamed base backup was fetched with
  the drill's sealed key, WAL replayed from the archive, and a row written after the base backup
  was present in the restored cluster.

## Consequences

- The host needs WAL-G at `/usr/local/bin/wal-g`, the two env files, two copies of the WAL bucket
  key (postgres-only for `archive_command`, `kf-wal`-only for base backups) and the `kf-wal`
  database role. `provision-host.sh` creates the account and `/etc/kf/wal-base`; the rest is in
  the first-host runbook.
- Archive retention is not automated yet. The backup bucket has object lock on, and deletion is a
  separate decision; at today's size the archive grows by megabytes a day.
- The restore drill does not yet exercise a point-in-time restore. Until it does, the archive's
  restore was proven by hand once (above), and readiness relies on the archiver's own success
  record between drills.
