#!/usr/bin/env bash
# Take a WAL-G base backup off-site and record it in the ledger (ADR 0043).
#
#   base-backup.sh            as kf-wal, from kf-base-backup.service
#
# A base backup is the start of the continuous-archive chain: it plus the WAL archived since
# (archive_command = scripts/walg.sh wal-push, deploy/postgres/pitr-offsite.conf) recovers the
# cluster to the last archived segment. It is recorded as ops.backup_run kind 'base' with one
# off-site copy at KF_WAL_LABEL, attested to the approved failure domain KF_WAL_FAILURE_DOMAIN,
# so readiness can count the archive toward the declared recovery point.
#
# The logical backup (scripts/backup.sh) is not replaced: it survives a PostgreSQL major version
# this cluster's binaries can no longer read, and it is what the restore drill proves.
#
# Environment (kf-base-backup.service sets these):
#   PGHOST, PGUSER            the replication login (kf-wal, peer, on the local socket); the
#                             backup streams over BASE_BACKUP, so no data-directory access.
#                             PGDATA, when set, reads the files directly instead (as postgres).
#   KF_DATABASE_NAME          the KF database the ledger lives in (kf)
#   KF_WAL_LABEL              destination label recorded on the copy (b2-knowledge-fabric-wal)
#   KF_WAL_FAILURE_DOMAIN     approved ops.physical_failure_domain_evidence.domain_ref
#   KF_WALG                   the wrapper (default: this release's scripts/walg.sh)
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
WALG="${KF_WALG:-$ROOT/scripts/walg.sh}"
DB="${KF_DATABASE_NAME:?set KF_DATABASE_NAME to the KF database}"
LABEL="${KF_WAL_LABEL:?set KF_WAL_LABEL to the copy destination label}"
DOMAIN="${KF_WAL_FAILURE_DOMAIN:?set KF_WAL_FAILURE_DOMAIN to an approved failure domain}"
PSQL=(psql --no-psqlrc -v ON_ERROR_STOP=1 -X -d "$DB")

echo "==> checking the failure domain is approved"
# Before the upload, so a typo fails in seconds; the foreign key would refuse it anyway.
CURRENT="$("${PSQL[@]}" -tA -v domain="$DOMAIN" <<'SQL'
select count(*) from ops.physical_failure_domain_evidence
 where domain_ref = :'domain' and (valid_until is null or valid_until > now());
SQL
)"
[ "$CURRENT" = 1 ] || {
  echo "refusing: $DOMAIN has no current approval in ops.physical_failure_domain_evidence" >&2
  exit 1
}

echo "==> pushing a base backup"
"$WALG" backup-push ${PGDATA:+"$PGDATA"}

echo "==> reading it back from the archive"
# The listing and the stop sentinel come from the bucket, not from local state: a backup that
# is listed there finished uploading (WAL-G writes the sentinel last).
LISTING="$("$WALG" backup-list --json --detail)"
read -r NAME STARTED FINISHED SIZE < <(printf '%s' "$LISTING" | node -e '
  let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
    const all = JSON.parse(s);
    if (!Array.isArray(all) || all.length === 0) { console.error("no base backup listed"); process.exit(1); }
    const b = all.reduce((a, c) => (c.finish_time > a.finish_time ? c : a));
    if (!/^base_[0-9A-F]{24}(_D_[0-9A-F]{24})?$/.test(b.backup_name) || !(b.compressed_size > 0)) {
      console.error("unexpected backup listing"); process.exit(1);
    }
    console.log([b.backup_name, b.start_time, b.finish_time, b.compressed_size].join(" "));
  });')
SENTINEL_SHA256="$("$WALG" st cat "basebackups_005/${NAME}_backup_stop_sentinel.json" | sha256sum | cut -d' ' -f1)"
[[ "$SENTINEL_SHA256" =~ ^[0-9a-f]{64}$ ]] && [ "$SENTINEL_SHA256" != "$(printf '' | sha256sum | cut -d' ' -f1)" ] || {
  echo "could not read the stop sentinel of $NAME back from the archive" >&2
  exit 1
}
PREFIX="$(. "${KF_WAL_ENV:-/etc/kf/wal.env}" && printf '%s' "$KF_WAL_S3_PREFIX")"
[ -n "$PREFIX" ] || { echo "KF_WAL_S3_PREFIX is empty" >&2; exit 1; }
LOCATION="wal-g:$PREFIX/basebackups_005/$NAME"

echo "==> recording $NAME"
# One transaction: the run, its off-site copy, and the encryption evidence, whose approver and
# validity are the failure-domain approval's (the person's judgement this rests on), exactly as
# scripts/backup-offsite.sh records an attested copy. The digest is the stop sentinel's as read
# back from the bucket: it names every file of the backup and exists only once all of them do.
"${PSQL[@]}" -q -v location="$LOCATION" -v started="$STARTED" -v finished="$FINISHED" \
  -v size="$SIZE" -v digest="$SENTINEL_SHA256" -v label="$LABEL" -v domain="$DOMAIN" <<'SQL'
begin;
with run as (
  insert into ops.backup_run
    (started_at, finished_at, kind, location, manifest_digest, byte_size, database_name)
  values (:'started'::timestamptz, :'finished'::timestamptz, 'base', :'location', :'digest',
          :'size'::bigint, current_database())
  returning id
), copy as (
  insert into ops.backup_copy
    (backup_run_id, destination_label, offsite, manifest_digest,
     offsite_basis, failure_domain_ref, ciphertext_sha256)
  select id, :'label', true, :'digest', 'attested-domain', :'domain', :'digest' from run
  returning id, failure_domain_ref, ciphertext_sha256
)
insert into ops.encrypted_backup_evidence
  (backup_copy_id, failure_domain_ref, evidence_ref, encrypted, separate_from_primary,
   approved_by, approved_at, valid_until)
select c.id, d.domain_ref,
       'kf-base-backup:v1:copy=' || c.id || ':sentinel-sha256=' || c.ciphertext_sha256,
       true, true, d.approved_by, d.approved_at, d.valid_until
  from copy c
  join ops.physical_failure_domain_evidence d on d.domain_ref = c.failure_domain_ref;
commit;
SQL

echo "==> base backup $NAME off-site and recorded ($SIZE bytes compressed)"
