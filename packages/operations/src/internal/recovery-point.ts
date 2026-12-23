import type { Tx } from '@kf/database';

/**
 * How old the newest recoverable moment is: the recovery point the declared objective is
 * measured against (ADR 0043).
 *
 * Without continuous archiving the newest recoverable moment is the newest backup, so the
 * recovery point is that backup's age. With it, a base backup plus the WAL archived since
 * recovers to the last archived segment, and the recovery point is how long ago the oldest
 * UNARCHIVED write happened — zero on a quiet server whose current segment holds nothing, and
 * at most archive_timeout while the only open segment is the one after the last archived.
 *
 * The archive is only counted when every link of that chain is recorded or measured here:
 * the objective requires it, archive_mode is on, its last attempt succeeded, and a base
 * backup with an off-site copy finished within BASE_BACKUP_MAX_AGE_SECONDS. Anything less
 * and the backup's age stands, so a broken archive can only ever make the answer worse.
 *
 * What this does NOT see: where archive_command sends the segments. A server archiving to
 * its own disk satisfies every condition above. That is the operator's recorded fact
 * (deploy/postgres/pitr-offsite.conf ships the off-site command), the same way the
 * failure-domain approvals are.
 */

/** A base backup older than this is not counted: replaying days of WAL is not a 24-hour restore. */
export const BASE_BACKUP_MAX_AGE_SECONDS = 2 * 86_400;

export interface ArchiveState {
  readonly archiveMode: string;
  readonly lastArchivedAt: Date | null;
  readonly lastFailedAt: Date | null;
  /** Bytes of WAL written past the end of the last archived segment; null when not computable. */
  readonly unarchivedBytes: number | null;
  /** wal_segment_size, in bytes. */
  readonly segmentBytes: number;
  /** archive_timeout, in seconds; 0 when it is off. */
  readonly archiveTimeoutSeconds: number;
}

export interface RecoveryPointInput {
  readonly requiresPitr: boolean;
  /** Age of the newest backup of any kind, in seconds. */
  readonly backupAgeSeconds: number;
  readonly archive: ArchiveState;
  /** Age of the newest base backup with an off-site copy, in seconds; null when there is none. */
  readonly offsiteBaseBackupAgeSeconds: number | null;
  readonly now: Date;
}

export interface RecoveryPoint {
  readonly ageSeconds: number;
  readonly basis: 'backup' | 'archive';
  /** Why the archive was not counted, when it was not and the objective requires it. */
  readonly archiveRefused?: string;
}

export function recoveryPoint(input: RecoveryPointInput): RecoveryPoint {
  const byBackup: RecoveryPoint = { ageSeconds: input.backupAgeSeconds, basis: 'backup' };
  if (!input.requiresPitr) return byBackup;

  const refuse = (reason: string): RecoveryPoint => ({ ...byBackup, archiveRefused: reason });
  const { archive } = input;
  if (archive.archiveMode !== 'on' && archive.archiveMode !== 'always') {
    return refuse(`archive_mode is ${archive.archiveMode}`);
  }
  if (archive.lastArchivedAt === null) return refuse('nothing has been archived yet');
  if (archive.lastFailedAt !== null && archive.lastFailedAt > archive.lastArchivedAt) {
    return refuse('the last archive attempt failed');
  }
  if (input.offsiteBaseBackupAgeSeconds === null) {
    return refuse('no base backup has an off-site copy recorded');
  }
  if (input.offsiteBaseBackupAgeSeconds > BASE_BACKUP_MAX_AGE_SECONDS) {
    return refuse(
      `the newest off-site base backup is ${Math.floor(input.offsiteBaseBackupAgeSeconds / 3600)} ` +
        `hours old, past the ${BASE_BACKUP_MAX_AGE_SECONDS / 3600}-hour limit`,
    );
  }

  // Nothing written past the last archived segment: everything committed is in the archive.
  // Otherwise the oldest unarchived write is no older than the last successful archive, which
  // is the conservative reading (it ignores the few seconds an upload takes).
  const sinceArchive = Math.max(
    0,
    Math.floor((input.now.getTime() - archive.lastArchivedAt.getTime()) / 1000),
  );
  // A quiet server is never empty past its last segment: checkpoint and standby-snapshot
  // records keep landing there, and PostgreSQL does not close a segment for them. It does close
  // one for any other record — every commit — once archive_timeout has passed since the last
  // switch (checkpointer.c, CheckArchiveTimeout). So while the open segment is the one right
  // after the last archived, with nothing closed waiting, no commit in it is older than
  // archive_timeout. Without this, the reading above grew by a minute a minute on an idle host
  // and failed the objective with nothing at risk (kf-vps-1, 2026-12-23: "684 minutes").
  const onlyOpenSegment =
    archive.unarchivedBytes !== null &&
    archive.unarchivedBytes < archive.segmentBytes &&
    archive.archiveTimeoutSeconds > 0;
  const archiveAge =
    archive.unarchivedBytes === 0
      ? 0
      : onlyOpenSegment
        ? Math.min(sinceArchive, archive.archiveTimeoutSeconds)
        : sinceArchive;
  return archiveAge < input.backupAgeSeconds
    ? { ageSeconds: archiveAge, basis: 'archive' }
    : byBackup;
}

/** The archiver as the server reports it. Readable by the unprivileged readiness login. */
export async function archiveState(tx: Tx): Promise<ArchiveState> {
  const row = await tx.one<{
    archive_mode: string;
    last_archived: Date | null;
    last_failed: Date | null;
    unarchived: string | null;
    segment_bytes: string;
    archive_timeout_seconds: string;
  }>(
    // A plain segment name is TTTTTTTT LLLLLLLL SSSSSSSS: timeline, then the log and segment
    // numbers whose product with the segment size is its start LSN. A .backup, .history or
    // .partial name is not a plain segment, and leaves the byte count unknown (null).
    `select current_setting('archive_mode') as archive_mode,
            a.last_archived_time as last_archived,
            a.last_failed_time as last_failed,
            case when a.last_archived_wal ~ '^[0-9A-F]{24}$' and not pg_is_in_recovery() then
              greatest(0, pg_wal_lsn_diff(pg_current_wal_lsn(),
                '0/0'::pg_lsn + (
                  ('x' || substr(a.last_archived_wal, 9, 8))::bit(32)::bigint * 4294967296
                  + (('x' || substr(a.last_archived_wal, 17, 8))::bit(32)::bigint + 1) * s.seg
                )::numeric))::text
            end as unarchived,
            s.seg::text as segment_bytes,
            (select setting from pg_settings where name = 'archive_timeout') as archive_timeout_seconds
       from pg_stat_archiver a
      cross join (select setting::bigint as seg from pg_settings
                   where name = 'wal_segment_size') s`,
  );
  return {
    archiveMode: row.archive_mode,
    lastArchivedAt: row.last_archived,
    lastFailedAt: row.last_failed,
    unarchivedBytes: row.unarchived === null ? null : Number(row.unarchived),
    segmentBytes: Number(row.segment_bytes),
    archiveTimeoutSeconds: Number(row.archive_timeout_seconds),
  };
}

/** Age in seconds of the newest base backup with an off-site copy, or null. */
export async function offsiteBaseBackupAge(tx: Tx): Promise<number | null> {
  const row = await tx.maybeOne<{ age_seconds: string }>(
    `select extract(epoch from now() - b.finished_at)::bigint::text as age_seconds
       from ops.backup_run b
      where b.kind = 'base'
        and exists (select 1 from ops.backup_copy c where c.backup_run_id = b.id and c.offsite)
      order by b.finished_at desc, b.id desc
      limit 1`,
  );
  return row === undefined ? null : Number(row.age_seconds);
}
