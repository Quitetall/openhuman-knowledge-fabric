/**
 * `scripts/war-check-gate.mjs` turns `war check --generated --json` into the CI verdict of the
 * `spec` job (KF-SAS-RQ-017, RQ-181; ADR 0041). Under the `vibe` preset nothing is excusable: any
 * ERROR fails, and so does a report that checked nothing. Every way it could wave something
 * through is planted here and must fail. The fixtures are shaped like a real report from war at
 * the pinned commit.
 *
 * What this cannot check: that war itself detects drift. That was proved against the pinned build
 * by hand-editing NORMATIVE.md and the SAS (see the commit that added this file), and the CI job
 * runs the real binary on every change.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'war-check-gate.mjs');

interface Diagnostic {
  severity: string;
  rule: string;
  file: string | null;
  message: string;
}

const SPEC_FILES = 11;

const base = (): Diagnostic[] => [
  {
    severity: 'pass',
    rule: 'format.well-formed',
    file: null,
    message: '11 Format 1.0 document(s), 315 unit(s): nothing refused, nothing UNKNOWN',
  },
  {
    severity: 'pass',
    rule: 'sas-normative.section-labels',
    file: null,
    message: 'no unsupported numbered SAS heading hides or mislabels a normative body statement',
  },
  ...(['NORMATIVE.md', 'NORMATIVE.json', 'SECTIONS.md', 'SECTIONS.json'] as const).map(
    (file): Diagnostic => ({
      severity: 'pass',
      rule: file.startsWith('NORMATIVE') ? 'sas-normative.drift' : 'sas-sections.drift',
      file: null,
      message: `${file} matches a fresh compilation`,
    }),
  ),
  {
    severity: 'warn',
    rule: 'sas.proposed-unaccepted',
    file: 'docs/sas/KF_Software_Architecture_Specification.md',
    message: 'proposed',
  },
];

const unsigned: Diagnostic = {
  severity: 'error',
  rule: 'authority.unsigned',
  file: 'docs/sas/revisions/0.1.0-draft.7.toml',
  message: 'no signed response',
};

const scratch = mkdtempSync(join(tmpdir(), 'kf-war-gate-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let counter = 0;

function gate(diagnostics: Diagnostic[], warExit: number, specFiles: number | null = SPEC_FILES) {
  const report = join(scratch, `report-${counter++}.json`);
  writeFileSync(
    report,
    JSON.stringify({ schema: 'oh.war/report/v1', command: 'check', diagnostics }),
  );
  const args = [SCRIPT, report, '--war-exit', String(warExit)];
  if (specFiles !== null) args.push('--spec-files', String(specFiles));
  const run = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { status: run.status, out: run.stdout + run.stderr };
}

describe('war-check-gate.mjs (KF-SAS-RQ-017, RQ-181)', () => {
  it('passes today’s shape: drift compared, the specification read, no error', () => {
    const run = gate(base(), 0);
    expect(run.out).toContain('PASS');
    expect(run.status).toBe(0);
  });

  it('fails any error: there is no register to excuse one', () => {
    const run = gate([...base(), unsigned], 2);
    expect(run.status).toBe(1);
    expect(run.out).toContain('authority.unsigned');
  });

  it('fails drift', () => {
    const drifted = base().map((diagnostic) =>
      diagnostic.message.startsWith('NORMATIVE.md')
        ? { ...diagnostic, severity: 'error', file: 'docs/sas/generated/NORMATIVE.md' }
        : diagnostic,
    );
    const run = gate(drifted, 2);
    expect(run.status).toBe(1);
    expect(run.out).toContain('no passing sas-normative.drift for NORMATIVE.md');
  });

  it('fails a report that compared nothing', () => {
    const run = gate(base().slice(6), 0);
    expect(run.status).toBe(1);
    expect(run.out).toContain('sas-normative.section-labels');
    expect(run.out).toContain('no passing sas-sections.drift for SECTIONS.json');
    expect(run.out).toContain('no passing format.well-formed');
  });

  it('fails when war read fewer Format 1.0 documents than the specification has files', () => {
    const run = gate(base(), 0, 12);
    expect(run.status).toBe(1);
    expect(run.out).toContain("read the specification's 12 file(s) (war read 11");
  });

  it('fails a warning on the specification itself', () => {
    const onSpec: Diagnostic = {
      severity: 'warn',
      rule: 'context.statement-shape',
      file: 'spec/part-X-governance.md',
      message: 'long statement',
    };
    const run = gate([...base(), onSpec], 0);
    expect(run.status).toBe(1);
    expect(run.out).toContain('the specification itself');
  });

  it('fails an unknown severity, and a status that disagrees with the report', () => {
    const unknown: Diagnostic = { severity: 'unknown', rule: 'x.y', file: null, message: '' };
    expect(gate([...base(), unknown], 0).status).toBe(1);
    expect(gate(base(), 2).out).toContain('the report and the status disagree');
    expect(gate([...base(), unsigned], 0).out).toContain('the report and the status disagree');
  });

  it('refuses input that is not a war check report', () => {
    const bad = join(scratch, 'bad.json');
    writeFileSync(bad, '{"schema":"oh.war/report/v1","command":"compile"}');
    const run = spawnSync(process.execPath, [SCRIPT, bad, '--war-exit', '0'], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status).toBe(2);
  });

  it('counts this tree’s specification files when --spec-files is not given', () => {
    // The fixture says war read 11 documents: SPEC.md and the ten parts this tree has.
    const run = gate(base(), 0, null);
    expect(run.out).toContain('PASS');
    expect(run.status).toBe(0);
  });
});
