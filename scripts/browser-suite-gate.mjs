#!/usr/bin/env node
/**
 * Decide a browser job's verdict from the TAP that `node --test` wrote, not from its exit status.
 *
 *   node --test --test-reporter=tap --test-reporter-destination=run.tap … e2e/*.test.mjs
 *   node scripts/browser-suite-gate.mjs run.tap --min-pass 5 --allow-skip 'live stack walk'
 *
 * `node --test` exits 0 when every test SKIPPED, and every live suite in apps/web/e2e skips unless
 * its variable is set. A job that ran nothing would therefore be green, which is worse than no job
 * (ci.yml's header). So this fails unless:
 *
 *   - the TAP has its summary (`# tests`, `# pass`, `# fail` …); no summary means nothing ran;
 *   - nothing failed or was cancelled, and no test is left as a to-do (node's own count);
 *   - at least `--min-pass` tests passed;
 *   - every skipped test's reason begins with an `--allow-skip` prefix; with none given, a skip
 *     fails. The live suites all skip with "live stack walk; set …", so the mocked job allows that
 *     reason and nothing else, and the live job allows none.
 *
 * Exit 0 for a pass, 1 for a failure; each finding is printed on its own line.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The verdict for one TAP report. Pure, so the suite can test it without a browser. */
export function verdict(tap, { minPass, allowSkip = [] }) {
  const findings = [];
  const summary = {};
  for (const match of tap.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gm)) {
    summary[match[1]] = Number(match[2]);
  }
  for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    if (summary[key] === undefined) findings.push(`the TAP has no "# ${key}" line: nothing ran`);
  }
  if (findings.length > 0) return { ok: false, summary, findings };
  if (summary.fail > 0) findings.push(`${summary.fail} failed`);
  if (summary.cancelled > 0) findings.push(`${summary.cancelled} cancelled`);
  if (summary.todo > 0) findings.push(`${summary.todo} marked TODO`);
  if (summary.pass < minPass) findings.push(`${summary.pass} passed; at least ${minPass} must`);
  const skips = [...tap.matchAll(/^\s*ok \d+ - (.*?) # SKIP(?: (.*))?$/gm)];
  if (skips.length !== summary.skipped) {
    findings.push(`the summary counts ${summary.skipped} skipped but ${skips.length} were read`);
  }
  for (const [, name, reason = ''] of skips) {
    if (!allowSkip.some((prefix) => reason.startsWith(prefix))) {
      findings.push(`skipped, and not for an allowed reason: ${name} (${reason || 'no reason'})`);
    }
  }
  return { ok: findings.length === 0, summary, findings };
}

function parseArgs(argv) {
  const out = { file: undefined, minPass: undefined, allowSkip: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--min-pass') out.minPass = Number(argv[++i]);
    else if (a === '--allow-skip') out.allowSkip.push(argv[++i] ?? '');
    else if (out.file === undefined && !a.startsWith('--')) out.file = a;
    else throw new Error(`unknown argument ${a}`);
  }
  if (out.file === undefined) throw new Error('usage: browser-suite-gate.mjs <tap> --min-pass N');
  if (!Number.isInteger(out.minPass) || out.minPass < 1) throw new Error('--min-pass N, N >= 1');
  if (out.allowSkip.some((prefix) => prefix === '')) throw new Error('--allow-skip needs a prefix');
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = verdict(readFileSync(args.file, 'utf8'), args);
    console.error(`browser suites: ${JSON.stringify(result.summary)}`);
    for (const finding of result.findings) console.error(`  FAIL ${finding}`);
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
