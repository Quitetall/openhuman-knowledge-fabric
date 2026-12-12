/**
 * ADR 0043: under a PITR objective the recovery point is the archive's, and the archive counts
 * only when every link of its chain holds. Each case removes one link and requires the answer to
 * fall back to the newest backup's age — a broken archive may only make the answer worse.
 */
import { describe, expect, it } from 'vitest';
import {
  BASE_BACKUP_MAX_AGE_SECONDS,
  recoveryPoint,
  type RecoveryPointInput,
} from './internal/recovery-point.js';

const now = new Date('2026-12-12T12:00:00Z');
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

const healthy: RecoveryPointInput = {
  requiresPitr: true,
  backupAgeSeconds: 10 * 3600,
  archive: {
    archiveMode: 'on',
    lastArchivedAt: minutesAgo(4),
    lastFailedAt: null,
    unarchivedBytes: 8192,
  },
  offsiteBaseBackupAgeSeconds: 9 * 3600,
  now,
};

describe('recoveryPoint', () => {
  it('measures the archive when the whole chain holds', () => {
    expect(recoveryPoint(healthy)).toEqual({ ageSeconds: 240, basis: 'archive' });
  });

  it('is zero when nothing has been written past the last archived segment', () => {
    const quiet = {
      ...healthy,
      archive: { ...healthy.archive, lastArchivedAt: minutesAgo(600), unarchivedBytes: 0 },
    };
    expect(recoveryPoint(quiet)).toEqual({ ageSeconds: 0, basis: 'archive' });
  });

  it('reads an unknown unarchived amount conservatively, from the last archive', () => {
    const unknown = { ...healthy, archive: { ...healthy.archive, unarchivedBytes: null } };
    expect(recoveryPoint(unknown)).toEqual({ ageSeconds: 240, basis: 'archive' });
  });

  it('uses the backup alone when the objective does not require PITR', () => {
    expect(recoveryPoint({ ...healthy, requiresPitr: false })).toEqual({
      ageSeconds: 36_000,
      basis: 'backup',
    });
  });

  const broken: [string, RecoveryPointInput, RegExp][] = [
    [
      'archive_mode off',
      { ...healthy, archive: { ...healthy.archive, archiveMode: 'off' } },
      /archive_mode is off/,
    ],
    [
      'nothing archived',
      { ...healthy, archive: { ...healthy.archive, lastArchivedAt: null } },
      /nothing has been archived/,
    ],
    [
      'a failed last attempt',
      { ...healthy, archive: { ...healthy.archive, lastFailedAt: minutesAgo(1) } },
      /last archive attempt failed/,
    ],
    [
      'no off-site base backup',
      { ...healthy, offsiteBaseBackupAgeSeconds: null },
      /no base backup/,
    ],
    [
      'a stale base backup',
      { ...healthy, offsiteBaseBackupAgeSeconds: BASE_BACKUP_MAX_AGE_SECONDS + 1 },
      /past the 48-hour limit/,
    ],
  ];
  it.each(broken)('falls back to the backup age on %s, and says why', (_name, input, reason) => {
    const point = recoveryPoint(input);
    expect(point.basis).toBe('backup');
    expect(point.ageSeconds).toBe(36_000);
    expect(point.archiveRefused).toMatch(reason);
  });

  it('never reports an archive point older than the newest backup', () => {
    const lagging = { ...healthy, backupAgeSeconds: 60 };
    expect(recoveryPoint(lagging)).toEqual({ ageSeconds: 60, basis: 'backup' });
  });
});
