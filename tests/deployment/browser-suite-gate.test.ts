/**
 * The browser jobs' verdict (scripts/browser-suite-gate.mjs), checked on TAP shaped as
 * `node --test --test-reporter=tap` writes it.
 *
 * The gate exists because `node --test` exits 0 when every test skipped, and each live suite in
 * apps/web/e2e skips unless its variable is set: a job whose stack never came up, or whose
 * variable was misspelt, would report green having driven no browser. Each case below is one way
 * that could happen, and each must fail.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const GATE = join(ROOT, 'scripts', 'browser-suite-gate.mjs');
const work = mkdtempSync(join(tmpdir(), 'kf-browser-gate-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

interface Test {
  readonly name: string;
  readonly result: 'ok' | 'not ok';
  readonly skip?: string;
}

/** A TAP report in node's own shape: one subtest per test, then the summary. */
function tap(tests: readonly Test[], overrides: Partial<Record<string, number>> = {}): string {
  const lines = ['TAP version 13'];
  tests.forEach((t, index) => {
    lines.push(`# Subtest: ${t.name}`);
    lines.push(
      `${t.result} ${index + 1} - ${t.name}${t.skip === undefined ? '' : ` # SKIP ${t.skip}`}`,
    );
    lines.push('  ---', '  duration_ms: 1', "  type: 'test'", '  ...');
  });
  const summary: Record<string, number> = {
    tests: tests.length,
    suites: 0,
    pass: tests.filter((t) => t.result === 'ok' && t.skip === undefined).length,
    fail: tests.filter((t) => t.result === 'not ok').length,
    cancelled: 0,
    skipped: tests.filter((t) => t.skip !== undefined).length,
    todo: 0,
    ...overrides,
  };
  lines.push(`1..${tests.length}`);
  for (const [key, value] of Object.entries(summary)) lines.push(`# ${key} ${value}`);
  lines.push('# duration_ms 10');
  return `${lines.join('\n')}\n`;
}

let n = 0;
function gate(report: string, ...args: string[]): { status: number | null; stderr: string } {
  n += 1;
  const file = join(work, `run-${n}.tap`);
  writeFileSync(file, report);
  const run = spawnSync(process.execPath, [GATE, file, ...args], { encoding: 'utf8' });
  return { status: run.status, stderr: run.stderr };
}

const LIVE_SKIP = 'live stack walk; set KF_VERACIER_LIVE=1 with the Véracier fixture stack running';
const mocked: Test[] = [
  { name: 'dogfood OIDC … hold in a browser', result: 'ok' },
  { name: 'experience', result: 'ok' },
  { name: 'Véracier: reach differs by person', result: 'ok', skip: LIVE_SKIP },
];
const MOCKED_ARGS = ['--min-pass', '2', '--allow-skip', 'live stack walk'];

describe('browser-suite-gate', () => {
  it('passes the mocked job: what ran passed, and only the live suites skipped', () => {
    const result = gate(tap(mocked), ...MOCKED_ARGS);
    expect(result.stderr).toContain('"pass":2');
    expect(result.status).toBe(0);
  });

  it('passes the live job when every suite ran and passed', () => {
    const live = mocked.map((t) => ({ name: t.name, result: 'ok' as const }));
    expect(gate(tap(live), '--min-pass', '3').status).toBe(0);
  });

  it('fails a run in which everything skipped, which node --test exits 0 for', () => {
    const allSkipped = mocked.map((t) => ({ ...t, skip: LIVE_SKIP }));
    const result = gate(tap(allSkipped), ...MOCKED_ARGS);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('0 passed; at least 2 must');
  });

  it('fails the live job when a live suite skipped, whatever passed beside it', () => {
    const result = gate(tap(mocked), '--min-pass', '2');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('not for an allowed reason');
  });

  it('fails a skip whose reason is not the allowed one', () => {
    const quiet = [...mocked, { name: 'a mocked suite', result: 'ok' as const, skip: 'flaky' }];
    const result = gate(tap(quiet), ...MOCKED_ARGS);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('a mocked suite (flaky)');
  });

  it('fails a failure, a cancellation and a to-do', () => {
    const failed = [...mocked, { name: 'broken', result: 'not ok' as const }];
    expect(gate(tap(failed), ...MOCKED_ARGS).stderr).toContain('1 failed');
    expect(gate(tap(mocked, { cancelled: 1 }), ...MOCKED_ARGS).stderr).toContain('1 cancelled');
    expect(gate(tap(mocked, { todo: 1 }), ...MOCKED_ARGS).status).toBe(1);
  });

  it('fails a report with no summary: a crashed runner wrote nothing to count', () => {
    const result = gate('TAP version 13\n', ...MOCKED_ARGS);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no "# pass" line');
  });

  it('fails when the skips it can read disagree with the summary', () => {
    expect(gate(tap(mocked, { skipped: 2 }), ...MOCKED_ARGS).stderr).toContain(
      'counts 2 skipped but 1 were read',
    );
  });

  it('refuses to run without a floor on what must pass', () => {
    expect(gate(tap(mocked)).status).toBe(1);
  });
});
