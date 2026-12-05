/**
 * The specification is an OpenWarrant Format 1.0 one (ADR 0041): `SPEC.md` and its parts
 * `spec/*.md`, migrated from the SAS by `war plan spec migrate` (FORMAT-1.0 §4.5, §14). The SAS
 * under `docs/sas/` stays as the legacy encoding and the rationale; its requirement identifiers
 * live on as each record's `legacy.id`, and every citation in code, ADRs and Warrants resolves
 * through that field (`scripts/resolve-sas-citations.mjs`).
 *
 * What this holds, because `war check` does not:
 *
 *   - the root is the specification: profile `spec`, a `version`, Purpose and Scope, and every
 *     file under `spec/` is a part of it (a stray file there would be read by nobody);
 *   - every requirement of the newest SAS revision is exactly one `REQ-` record carrying it as
 *     `legacy.id`, with the record id §14 derives from it — none lost, none doubled, none
 *     invented (KF-SAS-RQ-183: an identifier a Warrant cites must keep naming something);
 *   - while the specification states the SAS revision it was migrated from as its version, each
 *     record's `statement` is that revision's requirement text, byte for byte: the migration
 *     reworded nothing.
 *
 * What this cannot check: acceptance. The new specification is accepted record by record by a
 * person's signed act (FORMAT-1.0 Appendix C.2; `war sign spec`), and `war plan spec status` says
 * how many records are accepted. No test or agent performs or stands in for that act.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const SPEC = join(ROOT, 'SPEC.md');
const PARTS = join(ROOT, 'spec');
const REVISIONS = join(ROOT, 'docs', 'sas', 'retired-revisions');

interface Requirement {
  record: string;
  legacy: string | undefined;
  statement: string | undefined;
  file: string;
}

function frontmatter(text: string): Record<string, string> {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
  return Object.fromEntries(
    block
      .split('\n')
      .map((line) => /^([A-Za-z_.]+): (.*)$/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => [match[1]!, match[2]!.trim()]),
  );
}

/** Every `requirement` record of a document: its id, `legacy.id` and `statement`. */
function requirements(text: string, file: string): Requirement[] {
  const out: Requirement[] = [];
  let current: Requirement | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      const heading = /^## (REQ-[A-Za-z0-9-]+) (?:·|\|) requirement (?:—|--) /.exec(line);
      current =
        heading === null
          ? undefined
          : { record: heading[1]!, legacy: undefined, statement: undefined, file };
      if (current !== undefined) out.push(current);
      continue;
    }
    if (current === undefined) continue;
    const field = /^(legacy\.id|statement): (.*)$/.exec(line);
    if (field?.[1] === 'legacy.id') current.legacy = field[2]!.trim();
    else if (field?.[1] === 'statement') current.statement = field[2]!;
  }
  return out;
}

/** FORMAT-1.0 §14: `KF-SAS-RQ-017` → `REQ-017`; a `.` becomes `-`. */
function derivedId(legacy: string): string {
  return `REQ-${legacy
    .replace(/^KF-SAS-/, '')
    .replace(/^RQ-/, '')
    .replace(/\./g, '-')}`;
}

/** What is wrong between the SAS's identifiers and the specification's records. Pure. */
function parity(sas: ReadonlyMap<string, string>, records: Requirement[], compareText: boolean) {
  const problems: string[] = [];
  const byLegacy = new Map<string, Requirement[]>();
  const ids = new Set<string>();
  for (const record of records) {
    if (ids.has(record.record)) problems.push(`${record.record} is declared twice`);
    ids.add(record.record);
    if (record.statement === undefined || record.statement.trim() === '') {
      problems.push(`${record.record} has no statement`);
    }
    if (record.legacy === undefined) continue;
    byLegacy.set(record.legacy, [...(byLegacy.get(record.legacy) ?? []), record]);
  }
  for (const [legacy, text] of sas) {
    const carriers = byLegacy.get(legacy) ?? [];
    if (carriers.length !== 1) {
      problems.push(`${legacy} is the legacy.id of ${carriers.length} record(s), not exactly one`);
      continue;
    }
    const record = carriers[0]!;
    if (record.record !== derivedId(legacy)) {
      problems.push(`${legacy} is carried by ${record.record}, not ${derivedId(legacy)}`);
    }
    if (compareText && record.statement !== text) {
      problems.push(
        `${record.record} states ${JSON.stringify(record.statement)}, not the SAS's text`,
      );
    }
  }
  for (const legacy of byLegacy.keys()) {
    if (!sas.has(legacy)) problems.push(`${legacy} is a legacy.id no SAS revision lists`);
  }
  return problems;
}

/** The newest SAS revision's requirements, and the version that revision has. */
function newestRevision(): { version: string; requirements: Map<string, string> } {
  const revisions = readdirSync(REVISIONS)
    .filter((name) => name.endsWith('.toml'))
    .map((name) => readFileSync(join(REVISIONS, name), 'utf8'));
  const predecessors = new Set(
    revisions.map((text) => /^predecessor = "([^"]+)"$/m.exec(text)?.[1]).filter(Boolean),
  );
  const newest = revisions.filter(
    (text) => !predecessors.has(/^version = "([^"]+)"$/m.exec(text)![1]!),
  );
  expect(newest, 'the SAS revisions do not end in exactly one newest revision').toHaveLength(1);
  const text = newest[0]!;
  const table = text.slice(text.indexOf('[requirements]'));
  // Basic strings, and the one-line `"""…"""` form a title that opens with a quote needs.
  const requirements = new Map(
    [...table.matchAll(/^(KF-SAS-RQ-\d+) = (?:"""(.*)"""|"((?:[^"\\]|\\.)*)")$/gm)].map((match) => [
      match[1]!,
      match[2] ?? (JSON.parse(`"${match[3]!}"`) as string),
    ]),
  );
  const listed = table.match(/^KF-SAS-RQ-\d+ = /gm)?.length ?? 0;
  expect(requirements.size, 'a requirement line of the revision was not parsed').toBe(listed);
  return { version: /^version = "([^"]+)"$/m.exec(text)![1]!, requirements };
}

const rootText = readFileSync(SPEC, 'utf8');
const root = frontmatter(rootText);
const partFiles = readdirSync(PARTS)
  .filter((name) => name.endsWith('.md'))
  .sort();
const records = [
  ...requirements(rootText, 'SPEC.md'),
  ...partFiles.flatMap((name) =>
    requirements(readFileSync(join(PARTS, name), 'utf8'), `spec/${name}`),
  ),
];
const sas = newestRevision();

describe('the specification is OpenWarrant Format 1.0 (ADR 0041)', () => {
  it('SPEC.md is the root specification: profile spec, a version, Purpose and Scope', () => {
    expect(existsSync(SPEC)).toBe(true);
    expect(root.format).toBe('openwarrant/1.0');
    expect(root.profile).toBe('spec');
    expect(root.part_of).toBeUndefined();
    expect(root.version).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
    expect(rootText).toMatch(/^## Purpose$/m);
    expect(rootText).toMatch(/^## Scope$/m);
  });

  it('every file under spec/ is a part of SPEC.md (non-vacuous)', () => {
    expect(partFiles.length).toBeGreaterThanOrEqual(10);
    for (const name of partFiles) {
      const matter = frontmatter(readFileSync(join(PARTS, name), 'utf8'));
      expect({ name, profile: matter.profile, part_of: matter.part_of }).toEqual({
        name,
        profile: 'spec',
        part_of: 'doc:SPEC.md',
      });
    }
  });

  it('the legacy SAS is not a second root: no docs/work/spec master beside SPEC.md', () => {
    // FORMAT-1.0 §4.5 refuses the master `docs/work/spec/spec.md` when SPEC.md is also there.
    expect(existsSync(join(ROOT, 'docs', 'work', 'spec', 'spec.md'))).toBe(false);
  });
});

describe('every SAS requirement is exactly one REQ record (FORMAT-1.0 §14, KF-SAS-RQ-183)', () => {
  it('reads both sides (non-vacuous)', () => {
    expect(sas.requirements.size).toBeGreaterThan(200);
    expect(records.filter((record) => record.legacy !== undefined).length).toBeGreaterThan(200);
  });

  it('the newest SAS revision and the specification carry the same identifiers, once each', () => {
    // Text is compared only while the specification says it is that SAS revision: once it has a
    // version of its own, its records are edited here and the SAS is rationale (OW-ADR-0032).
    const compareText = root.version === sas.version;
    expect(parity(sas.requirements, records, compareText)).toEqual([]);
    expect(records.filter((record) => record.legacy !== undefined)).toHaveLength(
      sas.requirements.size,
    );
  });

  it('catches a lost, a doubled, a misnumbered, an invented and a reworded requirement (planted)', () => {
    const sasIds = new Map([
      ['KF-SAS-RQ-001', 'one'],
      ['KF-SAS-RQ-002', 'two'],
      ['KF-SAS-RQ-003', 'three'],
    ]);
    const record = (id: string, legacy: string, statement: string): Requirement => ({
      record: id,
      legacy,
      statement,
      file: 'planted',
    });
    expect(
      parity(
        sasIds,
        [
          record('REQ-001', 'KF-SAS-RQ-001', 'one, reworded'),
          record('REQ-009', 'KF-SAS-RQ-002', 'two'),
          record('REQ-777', 'KF-SAS-RQ-777', 'invented'),
          record('REQ-777', 'KF-SAS-RQ-002', 'two'),
        ],
        true,
      ).sort(),
    ).toEqual(
      [
        'REQ-001 states "one, reworded", not the SAS\'s text',
        'REQ-777 is declared twice',
        'KF-SAS-RQ-002 is the legacy.id of 2 record(s), not exactly one',
        'KF-SAS-RQ-003 is the legacy.id of 0 record(s), not exactly one',
        'KF-SAS-RQ-777 is a legacy.id no SAS revision lists',
      ].sort(),
    );
    expect(derivedId('KF-SAS-RQ-017')).toBe('REQ-017');
    expect(derivedId('KF-SAS-101.1')).toBe('REQ-101-1');
  });
});
