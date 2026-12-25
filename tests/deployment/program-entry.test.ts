/**
 * The host runs these programs through the release link: `node /opt/kf/scripts/…`, where
 * `/opt/kf` points at `knowledge-fabric-<id>`. node loads an entry module from its real path, so
 * a script that compared `import.meta.url` with `process.argv[1]` decided it was being imported,
 * did nothing and exited 0. On kf-vps-1 (2026-12-25) that made the runtime assembler print no
 * digest, and it would have made both retrieval units and the key broker exit at once, cleanly,
 * with `Restart=on-failure` never restarting them. Each is run here through a symlinked release
 * directory with no arguments: a program that ran refuses them and exits 1.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../..');
const parent = mkdtempSync(join(tmpdir(), 'kf-program-entry-'));
const link = join(parent, 'kf');
symlinkSync(ROOT, link);
afterAll(() => rmSync(parent, { recursive: true, force: true }));

describe('a host program runs when started through the release link', () => {
  for (const script of [
    'scripts/retrieval/startup.mjs',
    'scripts/embedding/assemble-runtime.mjs',
    'scripts/embedding/verify-runtime.mjs',
    'scripts/deploy/retrieval-key-release.mjs',
    'scripts/deploy/recovery-barrier.mjs',
  ]) {
    it(script, () => {
      const run = spawnSync(process.execPath, [join(link, script)], {
        encoding: 'utf8',
        timeout: 20_000,
        env: { PATH: '/usr/bin:/bin' },
      });
      expect(run.error).toBeUndefined();
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(1);
    });
  }
});
