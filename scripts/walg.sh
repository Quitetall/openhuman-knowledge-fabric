#!/usr/bin/env bash
# Run WAL-G against the off-site archive, with its credentials read from files (ADR 0043).
#
#   walg.sh wal-push %p                      PostgreSQL's archive_command, as postgres
#   walg.sh wal-fetch %f %p                  a restore's restore_command
#   walg.sh backup-push /var/lib/postgresql/18/main
#   walg.sh backup-list --json --detail
#
# Configuration is /etc/kf/wal.env (KF_WAL_ENV overrides it). It names files, never values:
#
#   KF_WAL_S3_PREFIX=s3://knowledge-fabric/kf-wal/pg18
#   KF_WAL_B2_S3_ENDPOINT=https://s3.us-east-005.backblazeb2.com
#   KF_WAL_B2_APPLICATION_KEY_ID_FILE=/etc/kf/wal/b2-key-id
#   KF_WAL_B2_APPLICATION_KEY_FILE=/etc/kf/wal/b2-key
#   KF_WAL_PGP_KEY_FILE=/etc/kf/backup-recipient.asc   # PUBLIC key: pushes encrypt to it
#
# The PGP key on this host is the recovery key's public half, the same one backups are
# encrypted to. WAL-G pushes with a public key and fetches only with the private one, so a
# stolen host cannot read its own archive. A restore sets KF_WAL_PGP_KEY_FILE to the private
# key (the drill's sealed copy, or the owner's) for that run only.
#
# The values reach WAL-G on its environment and nowhere else: not argv, not a config file.
set -euo pipefail

env_file="${KF_WAL_ENV:-/etc/kf/wal.env}"
[ -f "$env_file" ] && [ ! -L "$env_file" ] || { echo "walg.sh: $env_file is missing" >&2; exit 2; }
caller_pgp="${KF_WAL_PGP_KEY_FILE:-}"   # a restore names the private key for its own run
# shellcheck disable=SC1090
. "$env_file"
[ -z "$caller_pgp" ] || KF_WAL_PGP_KEY_FILE="$caller_pgp"

read_one_line() {
  local name="$1" path="$2" value
  [ -n "$path" ] || { echo "walg.sh: $name is not set in $env_file" >&2; return 1; }
  [ -f "$path" ] && [ ! -L "$path" ] && [ "$(stat -c '%s' "$path")" -le 4096 ] || {
    echo "walg.sh: $name ($path) is missing, a link or too large" >&2; return 1;
  }
  value="$(cat -- "$path")"
  [ -n "$value" ] && [[ "$value" != *$'\n'* && "$value" != *$'\r'* ]] || {
    echo "walg.sh: $name ($path) must hold exactly one line" >&2; return 1;
  }
  printf '%s' "$value"
}

: "${KF_WAL_S3_PREFIX:?walg.sh: set KF_WAL_S3_PREFIX in the env file}"
: "${KF_WAL_B2_S3_ENDPOINT:?walg.sh: set KF_WAL_B2_S3_ENDPOINT in the env file}"
[[ "$KF_WAL_S3_PREFIX" =~ ^s3://[a-z0-9][a-z0-9-]{4,61}[a-z0-9](/[A-Za-z0-9._-]+)+$ ]] || {
  echo "walg.sh: KF_WAL_S3_PREFIX must be s3://<bucket>/<path>" >&2; exit 2;
}
[[ "$KF_WAL_B2_S3_ENDPOINT" =~ ^https://s3\.([a-z]{2}-[a-z]+-[0-9]{3})\.backblazeb2\.com$ ]] || {
  echo "walg.sh: KF_WAL_B2_S3_ENDPOINT must be a Backblaze B2 S3 endpoint" >&2; exit 2;
}
region="${BASH_REMATCH[1]}"
pgp="${KF_WAL_PGP_KEY_FILE:?walg.sh: set KF_WAL_PGP_KEY_FILE in the env file}"
[ -f "$pgp" ] && [ ! -L "$pgp" ] || { echo "walg.sh: $pgp is missing or a link" >&2; exit 2; }

key_id="$(read_one_line KF_WAL_B2_APPLICATION_KEY_ID_FILE "${KF_WAL_B2_APPLICATION_KEY_ID_FILE:-}")"
key="$(read_one_line KF_WAL_B2_APPLICATION_KEY_FILE "${KF_WAL_B2_APPLICATION_KEY_FILE:-}")"

exec env -i PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 HOME="${HOME:-/nonexistent}" \
  PGHOST="${PGHOST:-/var/run/postgresql}" PGUSER="${PGUSER:-postgres}" PGDATABASE="${PGDATABASE:-postgres}" \
  ${PGPORT:+PGPORT="$PGPORT"} \
  WALG_S3_PREFIX="$KF_WAL_S3_PREFIX" AWS_ENDPOINT="$KF_WAL_B2_S3_ENDPOINT" AWS_REGION="$region" \
  AWS_S3_FORCE_PATH_STYLE=true AWS_ACCESS_KEY_ID="$key_id" AWS_SECRET_ACCESS_KEY="$key" \
  WALG_PGP_KEY_PATH="$pgp" WALG_COMPRESSION_METHOD=zstd WALG_UPLOAD_DISK_CONCURRENCY=1 \
  WALG_PREVENT_WAL_OVERWRITE=true \
  WALG_LOG_LEVEL="${WALG_LOG_LEVEL:-NORMAL}" \
  "${KF_WALG_BIN:-/usr/local/bin/wal-g}" "$@"
