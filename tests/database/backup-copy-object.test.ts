/**
 * An off-site copy in an S3 bucket names its object version (migration 20261003000100,
 * ADR 0039), against a real PostgreSQL.
 *
 * `remote-object` is a claim that a specific version of a specific object was read back at a
 * bucket elsewhere. The table refuses the row that makes the claim without naming the version,
 * a half-recorded identity, and an endpoint with a credential in it — each of which would leave
 * the drill unable to pull back exactly what was verified.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTransaction } from '@kf/database';
import { startHarness, type Harness } from './harness.js';

let h: Harness;
let runId: string;

beforeAll(async () => {
  h = await startHarness();
  runId = await withTransaction(h.adminPool, async (tx) => {
    const run = await tx.one<{ id: string }>(
      `insert into ops.backup_run
         (started_at, finished_at, kind, location, manifest_digest, byte_size, database_name)
       values (now() - interval '10 minutes', now() - interval '5 minutes', 'logical',
               '/srv/kf-backups/20261003T020000Z', $1, 4096, current_database())
       returning id`,
      ['a'.repeat(64)],
    );
    return run.id;
  });
}, 180_000);

afterAll(async () => {
  await h?.stop();
});

const OBJECT = {
  object_endpoint: 'https://s3.us-west-004.backblazeb2.com',
  object_bucket: 'kf-backups-example',
  object_key: 'kf-backups/20261003T020000Z.tar.gpg',
  object_version_id: '4_z0123456789abcdef_f1_d20261003_m020000_c004_v0402000_t0001',
  object_size_bytes: 4096,
};

async function copy(label: string, fields: Record<string, unknown>): Promise<void> {
  const row: Record<string, unknown> = {
    backup_run_id: runId,
    destination_label: label,
    manifest_digest: 'a'.repeat(64),
    ciphertext_sha256: 'b'.repeat(64),
    ...fields,
  };
  const columns = Object.keys(row);
  await withTransaction(h.adminPool, (tx) =>
    tx.query(
      `insert into ops.backup_copy (${columns.join(', ')})
       values (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
      columns.map((column) => row[column]),
    ),
  );
}

describe('an object copy keeps its version', () => {
  it('records a remote-object copy with its whole identity and retention', async () => {
    await copy('b2-backups', {
      offsite: true,
      offsite_basis: 'remote-object',
      ...OBJECT,
      object_retention_mode: 'COMPLIANCE',
      object_retain_until: '2026-11-07T02:00:00Z',
    });
    const row = await withTransaction(h.adminPool, (tx) =>
      tx.one<{ object_version_id: string; offsite: boolean }>(
        `select object_version_id, offsite from ops.backup_copy where destination_label = 'b2-backups'`,
      ),
    );
    expect(row).toEqual({ object_version_id: OBJECT.object_version_id, offsite: true });
  });

  it('refuses remote-object without the version the drill must pull', async () => {
    await expect(
      copy('no-version', { offsite: true, offsite_basis: 'remote-object' }),
    ).rejects.toThrow(/backup_copy_remote_object_names_version/);
  });

  it('refuses half an identity', async () => {
    const { object_version_id: _dropped, ...partial } = OBJECT;
    await expect(
      copy('half', { offsite: false, offsite_basis: 'local-unattested', ...partial }),
    ).rejects.toThrow(/backup_copy_object_identity_whole/);
  });

  it('refuses remote-object that is not off-site, and an endpoint carrying a credential', async () => {
    await expect(
      copy('not-offsite', { offsite: false, offsite_basis: 'remote-object', ...OBJECT }),
    ).rejects.toThrow(/backup_copy_offsite_matches_basis/);
    await expect(
      copy('credentialed', {
        offsite: true,
        offsite_basis: 'remote-object',
        ...OBJECT,
        object_endpoint: 'https://keyid:secret@s3.us-west-004.backblazeb2.com',
      }),
    ).rejects.toThrow(/backup_copy_object_endpoint_has_no_credentials/);
  });

  it('refuses a retention mode without its date', async () => {
    await expect(
      copy('half-lock', {
        offsite: true,
        offsite_basis: 'remote-object',
        ...OBJECT,
        object_retention_mode: 'GOVERNANCE',
      }),
    ).rejects.toThrow(/backup_copy_object_retention_whole/);
  });

  it('still records a bucket on this host as not off-site', async () => {
    await copy('local-objects', { offsite: false, offsite_basis: 'local-unattested', ...OBJECT });
  });
});
