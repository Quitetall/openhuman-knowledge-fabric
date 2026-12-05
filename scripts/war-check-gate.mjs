#!/usr/bin/env node
/**
 * Decide a CI verdict from `war check --generated --json`.
 *
 *   war check --generated --json > report.json; echo $? > war-exit
 *   node scripts/war-check-gate.mjs report.json --war-exit "$(cat war-exit)"
 *
 * The specification is the OpenWarrant Format 1.0 one, `SPEC.md` and its parts `spec/*.md`
 * (ADR 0041, FORMAT-1.0 §4.5). The SAS under `docs/sas/` is retired rationale; war still compiles
 * its projections (FORMAT-1.0 §14). KF-SAS-RQ-017 says a difference between a committed generated
 * artifact and a fresh build fails the build, and KF-SAS-RQ-181 says every copy of the
 * specification states the revision and digest it reproduces. `war check --generated` checks
 * both; this script turns its report into the verdict of the `spec` job.
 *
 * The repository runs OpenWarrant's `vibe` preset (openwarrant.toml `[preset]`, ADR 0041): no
 * signatures, and no human acceptance step. The SAS revision records moved to
 * `docs/sas/retired-revisions/`, out of war's view, so their old unsigned acceptances are history,
 * not findings. Any ERROR now fails; nothing is excusable.
 *
 * Why not just use war's exit status: an exit 0 from a war that checked nothing is not a pass
 * (RQ-013). So this also fails:
 *   - a report with no `format.well-formed` pass that read at least as many Format 1.0 documents
 *     as this tree's specification has files (`SPEC.md` and `spec/*.md`);
 *   - no `sas-normative.drift` pass for both NORMATIVE.md and NORMATIVE.json, no
 *     `sas-sections.drift` pass for both SECTIONS.md and SECTIONS.json, or no
 *     `sas-normative.section-labels` pass;
 *   - any non-pass finding on `SPEC.md` or a file under `spec/`;
 *   - an `unknown` severity, or one this script does not recognise;
 *   - war's exit status disagreeing with its own report (non-zero with no error, or zero with one).
 *
 * Exit 0 pass, 1 fail, 2 usage or unreadable input.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEVERITIES = new Set(['pass', 'warn', 'error']);
const SPECIFICATION_FILE = (file) =>
  typeof file === 'string' && (file === 'SPEC.md' || file.startsWith('spec/'));

/** How many files this tree's specification has: `SPEC.md` and its `spec/*.md` parts. */
function specificationFiles(root) {
  const parts = existsSync(join(root, 'spec'))
    ? readdirSync(join(root, 'spec')).filter((name) => name.endsWith('.md')).length
    : 0;
  return (existsSync(join(root, 'SPEC.md')) ? 1 : 0) + parts;
}

function usage(message) {
  process.stderr.write(`war-check-gate: ${message}\n`);
  process.stderr.write(
    'usage: war-check-gate.mjs <report.json> --war-exit <n> [--spec-files <n>]\n',
  );
  process.exit(2);
}

function parseArguments(argv) {
  const options = {
    report: undefined,
    warExit: undefined,
    specFiles: undefined,
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const value = () => {
      const next = argv[++index];
      if (next === undefined) usage(`${argument} needs a value`);
      return next;
    };
    if (argument === '--war-exit') options.warExit = Number(value());
    else if (argument === '--spec-files') options.specFiles = Number(value());
    else if (argument.startsWith('--')) usage(`unknown option ${argument}`);
    else if (options.report === undefined) options.report = argument;
    else usage(`unexpected argument ${argument}`);
  }
  if (options.report === undefined) usage('name the report file');
  if (!Number.isInteger(options.warExit)) usage('--war-exit <n> is required');
  options.specFiles ??= specificationFiles(ROOT);
  if (!Number.isInteger(options.specFiles) || options.specFiles < 1) {
    usage('this tree has no specification (SPEC.md and spec/*.md), or --spec-files is not a count');
  }
  return options;
}

function readJson(path, what) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    usage(`cannot read ${what} ${path}: ${error.message}`);
  }
}

/** The failures, in words. Empty means the gate passes. Pure: no I/O, no clock. */
function evaluate(report, warExit, specFiles) {
  const failures = [];
  if (report?.schema !== 'oh.war/report/v1' || report?.command !== 'check') {
    return ['the input is not an oh.war/report/v1 report from `war check`'];
  }
  const diagnostics = Array.isArray(report.diagnostics) ? report.diagnostics : [];

  // The job exists for these; their absence means war checked something else, or nothing.
  const passes = (rule) =>
    diagnostics.filter((entry) => entry.rule === rule && entry.severity === 'pass');
  const compared = [
    ['sas-normative.drift', ['NORMATIVE.md', 'NORMATIVE.json']],
    ['sas-sections.drift', ['SECTIONS.md', 'SECTIONS.json']],
  ];
  for (const [rule, files] of compared) {
    const drift = passes(rule).map((entry) => String(entry.message));
    for (const file of files) {
      if (!drift.some((message) => message.startsWith(`${file} `))) {
        failures.push(`no passing ${rule} for ${file}: the projection was not compared`);
      }
    }
  }
  // war's message: "<n> Format 1.0 document(s), <m> unit(s): nothing refused, nothing UNKNOWN".
  const read = passes('format.well-formed')
    .map((entry) => /^(\d+) Format 1\.0 document\(s\), (\d+) unit\(s\)/.exec(String(entry.message)))
    .filter((match) => match !== null)
    .map((match) => Number(match[1]));
  if (!read.some((documents) => documents >= specFiles)) {
    failures.push(
      `no passing format.well-formed that read the specification's ${specFiles} file(s)` +
        (read.length > 0 ? ` (war read ${read.join(', ')} Format 1.0 document(s))` : '') +
        ': the specification was not checked',
    );
  }
  if (passes('sas-normative.section-labels').length === 0) {
    failures.push('no passing sas-normative.section-labels: section coverage was not checked');
  }

  let errors = 0;
  for (const diagnostic of diagnostics) {
    const where = `${diagnostic.severity} ${diagnostic.rule}${diagnostic.file ? ` (${diagnostic.file})` : ''}`;
    if (!SEVERITIES.has(diagnostic.severity)) {
      failures.push(`${where}: a severity this gate does not accept`);
      continue;
    }
    if (diagnostic.severity !== 'pass' && SPECIFICATION_FILE(diagnostic.file)) {
      failures.push(`${where}: the specification itself — ${diagnostic.message}`);
      continue;
    }
    if (diagnostic.severity !== 'error') continue;
    errors++;
    failures.push(`${where}: ${diagnostic.message}`);
  }

  if (errors > 0 !== (warExit !== 0)) {
    failures.push(
      `war exited ${warExit} with ${errors} error finding(s): the report and the status disagree`,
    );
  }
  return failures;
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  const report = readJson(options.report, 'war report');
  const failures = evaluate(report, options.warExit, options.specFiles);
  const counts = report?.counts ? JSON.stringify(report.counts) : 'no counts';
  if (failures.length === 0) {
    process.stdout.write(`war-check-gate: PASS (${counts}; war exit ${options.warExit})\n`);
    return 0;
  }
  for (const failure of failures) process.stdout.write(`war-check-gate: FAIL ${failure}\n`);
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
