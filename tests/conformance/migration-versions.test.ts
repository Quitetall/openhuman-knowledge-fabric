/**
 * Every migration has a version of its own.
 *
 * dbmate's version is the leading digits of a migration's file name, and it records each applied
 * version once in `schema_migrations`. Two files with the same digits pass review on their own
 * branches, and each branch's suites pass, but once both are merged the second is refused and
 * the database cannot be built from the migrations. Two branches merged on 2026-12-24 both used
 * `20261224100000`, and the live stack's migrations failed in CI. This reads the directory and
 * names any version that more than one file uses.
 *
 * Seen to fail on that merge's tree, where `20261224100000_an_assistant_connects_for_its_person`
 * and `20261224100000_an_invitation_is_read_by_who_sent_it` share a version.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'database', 'migrations');

/** File names under `database/migrations`, grouped by the version dbmate reads from each. */
function versionsUsedTwice(names: readonly string[]): Record<string, string[]> {
  const byVersion = new Map<string, string[]>();
  for (const name of names) {
    const version = /^(\d+)_/.exec(name)?.[1];
    if (version === undefined) continue;
    byVersion.set(version, [...(byVersion.get(version) ?? []), name]);
  }
  return Object.fromEntries([...byVersion].filter(([, files]) => files.length > 1));
}

describe('migration versions', () => {
  it('names a version that two files share', () => {
    expect(versionsUsedTwice(['1_a.sql', '2_b.sql', '1_c.sql', 'README.md'])).toEqual({
      '1': ['1_a.sql', '1_c.sql'],
    });
  });

  it('gives every migration in the repository its own version', () => {
    const names = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql'));
    expect(names.length).toBeGreaterThan(0);
    expect(versionsUsedTwice(names)).toEqual({});
  });
});
