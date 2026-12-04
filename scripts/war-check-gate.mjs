#!/usr/bin/env node
/**
 * Decide a CI verdict from `war check --generated --json`.
 *
 *   war check --generated --json > report.json; echo $? > war-exit
 *   node scripts/war-check-gate.mjs report.json --war-exit "$(cat war-exit)"
 *
 * The specification is the OpenWarrant Format 1.0 one, `SPEC.md` and its parts `spec/*.md`
 * (ADR 0041, FORMAT-1.0 §4.5). The SAS under `docs/sas/` is its legacy encoding: read forever,
 * its accepted revisions keep their acceptance, and war still compiles its projections
 * (FORMAT-1.0 §14). KF-SAS-RQ-017 says a difference between a committed generated artifact and a
 * fresh build fails the build, and KF-SAS-RQ-181 says every copy of the specification states the
 * revision and digest it reproduces. `war check --generated` checks both, and reads every Format
 * 1.0 document; this script turns its report into the CI verdict of the `spec` job.
 *
 * Why not just use war's exit status: it is non-zero today for a finding that is not a defect of
 * this tree. The accepted SAS revision 0.1.0-draft.8 was signed at a terminal by an actor
 * docs/authority/roles.toml gives no `ssh_principal` (`authority.actor-not-human`). War 1.0.0-alpha.10
 * reports that as an ERROR for the newest accepted SAS revision whether or not a Format 1.0
 * specification exists (OpenWarrant crates/openwarrant-cli/src/check.rs, the SAS acceptance loop),
 * and only a signature clears it. The owner decided on 2026-12-04 not to sign draft.8; that is
 * recorded on the entry (`owner_decision`), and it does not excuse the finding. A gate that
 * cannot pass until the owner acts gets disabled; a gate that ignores the finding forgets it. So
 * an ERROR is tolerated only when `docs/sas/owner-pending.json` names that exact rule AND that
 * exact file, and only until the entry's `review_by` date.
 *
 * An entry matches a finding of any severity. Since OpenWarrant 1.0.0-alpha.10 an unsigned
 * acceptance of a revision a later one superseded (draft.4 to draft.7) is a WARN, "normative for
 * nothing", not an ERROR; its entry still matches it, so the owner's debt stays named here and in
 * tests/conformance/sas-governance.test.ts, which requires an entry for every unsigned acceptance.
 *
 * Refused regardless of the register — these are never an owner's pending act:
 *   - any `*.drift`, `sas-normative.*` or `format.*` finding that is not a pass, and any finding
 *     not a pass on `SPEC.md` or a file under `spec/` (the specification itself);
 *   - an `unknown` severity, or one this script does not recognise;
 *   - a report with no `format.well-formed` pass that read at least as many Format 1.0 documents
 *     as this tree's specification has files (`SPEC.md` and `spec/*.md`), no
 *     `sas-normative.drift` pass for both NORMATIVE.md and NORMATIVE.json, no
 *     `sas-sections.drift` pass for both SECTIONS.md and SECTIONS.json, or no
 *     `sas-normative.section-labels` pass (war before 1.0.0-alpha.10 called it
 *     `sas-normative.complete`) — a check that compared nothing is not a pass (RQ-013);
 *   - a register entry that matches no finding at all: an excuse that outlives what it excused
 *     is how the next real finding gets waved through;
 *   - war's exit status disagreeing with its own report (non-zero with no error, or zero with one).
 *
 * What this does not check: whether the specification is accepted. Acceptance is per record and
 * is a person's signed act (FORMAT-1.0 Appendix C.2, `war sign spec --ssh-sign`); war 1.0.0-alpha.10
 * reports nothing in `war check` for an unaccepted one, and `war plan spec status` counts it.
 *
 * Exit 0 pass, 1 fail, 2 usage or unreadable input.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEVERITIES = new Set(['pass', 'warn', 'error']);
const NEVER_EXCUSED = (rule) =>
  rule.endsWith('.drift') || rule.startsWith('sas-normative.') || rule.startsWith('format.');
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
    'usage: war-check-gate.mjs <report.json> --war-exit <n> [--register <file>] [--today YYYY-MM-DD] [--spec-files <n>]\n',
  );
  process.exit(2);
}

function parseArguments(argv) {
  const options = {
    report: undefined,
    warExit: undefined,
    register: join(ROOT, 'docs', 'sas', 'owner-pending.json'),
    specFiles: undefined,
    today: new Date().toISOString().slice(0, 10),
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const value = () => {
      const next = argv[++index];
      if (next === undefined) usage(`${argument} needs a value`);
      return next;
    };
    if (argument === '--war-exit') options.warExit = Number(value());
    else if (argument === '--register') options.register = value();
    else if (argument === '--today') options.today = value();
    else if (argument === '--spec-files') options.specFiles = Number(value());
    else if (argument.startsWith('--')) usage(`unknown option ${argument}`);
    else if (options.report === undefined) options.report = argument;
    else usage(`unexpected argument ${argument}`);
  }
  if (options.report === undefined) usage('name the report file');
  if (!Number.isInteger(options.warExit)) usage('--war-exit <n> is required');
  if (!/^\d{4}-\d\d-\d\d$/.test(options.today)) usage('--today must be YYYY-MM-DD');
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
function evaluate(report, register, warExit, today, specFiles) {
  const failures = [];
  if (report?.schema !== 'oh.war/report/v1' || report?.command !== 'check') {
    return ['the input is not an oh.war/report/v1 report from `war check`'];
  }
  const diagnostics = Array.isArray(report.diagnostics) ? report.diagnostics : [];
  const entries = Array.isArray(register?.entries) ? register.entries : [];
  if (register?.schema !== 'kf/sas-owner-pending/v1') {
    failures.push('the owner-pending register is not kf/sas-owner-pending/v1');
  }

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

  const matches = (entry, diagnostic) =>
    entry.rule === diagnostic.rule && entry.file === diagnostic.file;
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
    if (NEVER_EXCUSED(String(diagnostic.rule))) {
      failures.push(`${where}: ${diagnostic.message}`);
      continue;
    }
    const entry = entries.find((candidate) => matches(candidate, diagnostic));
    if (entry === undefined) {
      failures.push(`${where}: not owner-pending — ${diagnostic.message}`);
    } else if (!(today <= String(entry.review_by))) {
      const decided = entry.owner_decision
        ? ` The owner decided on ${entry.owner_decision.date}: "${entry.owner_decision.quote}" — ` +
          'recorded, and not a signature: it does not clear the finding.'
        : '';
      failures.push(
        `${where}: owner-pending since ${entry.recorded}, review_by ${entry.review_by} has passed — ` +
          `the owner signs, withdraws, or re-dates the entry with a reason.${decided}`,
      );
    }
  }

  for (const entry of entries) {
    if (NEVER_EXCUSED(String(entry.rule)) || SPECIFICATION_FILE(entry.file)) {
      failures.push(`register entry ${entry.subject}: ${entry.rule} can never be owner-pending`);
    }
    if (!diagnostics.some((diagnostic) => matches(entry, diagnostic))) {
      failures.push(
        `register entry ${entry.subject} (${entry.rule}, ${entry.file}) matches no finding: ` +
          'it excuses nothing now, so remove it',
      );
    }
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
  const register = readJson(options.register, 'owner-pending register');
  const failures = evaluate(report, register, options.warExit, options.today, options.specFiles);
  const counts = report?.counts ? JSON.stringify(report.counts) : 'no counts';
  if (failures.length === 0) {
    process.stdout.write(`war-check-gate: PASS (${counts}; war exit ${options.warExit})\n`);
    return 0;
  }
  for (const failure of failures) process.stdout.write(`war-check-gate: FAIL ${failure}\n`);
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
