import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { actSentence, humanize, plainLabel, VOCABULARY_CODES } from './vocabulary';

const ontology = (file: string) =>
  readFileSync(new URL(`../../../../ontology/${file}`, import.meta.url), 'utf8');

/** `- id: risk` followed by `    title: Risk`, as object-types.yaml writes each type. */
function ontologyTitles(): Map<string, string> {
  const yaml = ontology('object-types.yaml');
  return new Map(
    [...yaml.matchAll(/^ {2}- id: ([a-z_]+)\n {4}title: (.+)$/gm)].map((m) => [
      m[1]!,
      m[2]!.trim(),
    ]),
  );
}

describe('kinds are the ontology’s own titles', () => {
  it('names every object type by its ontology title, and nothing the ontology does not declare', () => {
    const titles = ontologyTitles();
    expect(titles.size).toBeGreaterThan(30);
    for (const [id, title] of titles) expect(plainLabel('kind', id), id).toBe(title);
    expect([...VOCABULARY_CODES.kind].sort()).toEqual([...titles.keys()].sort());
  });

  it('says "Nonconformity" and "Risk", never the lower-case code', () => {
    expect(plainLabel('kind', 'nonconformity')).toBe('Nonconformity');
    expect(plainLabel('kind', 'capa')).toBe('Corrective and Preventive Action');
  });
});

describe('acts', () => {
  it('names only acts the ontology declares', () => {
    const declared = new Set(
      [...ontology('action-types.yaml').matchAll(/^ {2}- id: ([a-z_]+)$/gm)].map((m) => m[1]!),
    );
    expect(declared.size).toBeGreaterThan(100);
    expect(VOCABULARY_CODES.act.filter((code) => !declared.has(code))).toEqual([]);
  });

  it('labels an act by what happened, and writes it as a sentence about who did it', () => {
    expect(plainLabel('act', 'raise_nonconformity')).toBe('Raised');
    expect(plainLabel('act', 'grant_access')).toBe('Access granted');
    expect(actSentence('raise_nonconformity', 'Audrey Lescure')).toBe('Audrey Lescure raised it');
    expect(actSentence('identify_risk', 'Audrey Lescure')).toBe('Audrey Lescure identified it');
    expect(actSentence('grant_access', 'Isabelle Roche')).toBe('Isabelle Roche granted access');
  });
});

describe('how a work item was closed', () => {
  it('names each resolution @kf/work-control declares, and no other', () => {
    const source = readFileSync(
      new URL('../../../../packages/work-control/src/internal/work-items.ts', import.meta.url),
      'utf8',
    );
    const declared = /const RESOLUTIONS: readonly WorkItemResolution\[\] = \[([^\]]*)\]/.exec(
      source,
    );
    expect(declared, 'RESOLUTIONS in work-items.ts').not.toBeNull();
    const codes = [...declared![1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect(codes.length).toBe(4);
    expect([...VOCABULARY_CODES.resolution].sort()).toEqual([...codes].sort());
  });

  it('writes each as the word a person uses, never the code', () => {
    expect(plainLabel('resolution', 'fixed')).toBe('Fixed');
    expect(plainLabel('resolution', 'wont_fix')).toBe('Won’t fix');
    expect(plainLabel('resolution', 'duplicate')).toBe('Duplicate');
    expect(plainLabel('resolution', 'withdrawn')).toBe('Withdrawn');
    expect(plainLabel('kind', 'work_item')).toBe('Work item');
    expect(plainLabel('kind', 'work_list')).toBe('Work list');
    expect(plainLabel('state', 'open')).toBe('Open');
    expect(plainLabel('state', 'closed')).toBe('Closed');
  });
});

describe('a code with no entry falls back to its humanized form', () => {
  it('humanizes an unknown kind, state and act instead of failing or showing the code', () => {
    expect(plainLabel('kind', 'calibration_certificate')).toBe('Calibration certificate');
    expect(plainLabel('state', 'plan_approved')).toBe('Plan approved');
    expect(plainLabel('state', 'identified')).toBe('Identified');
    expect(plainLabel('act', 'retire_equipment')).toBe('Retire equipment');
    expect(actSentence('retire_equipment', 'Audrey Lescure')).toBe(
      'Audrey Lescure: Retire equipment',
    );
  });

  it('writes acronyms as letters and keeps digits', () => {
    expect(humanize('authorize_ml_promotion')).toBe('Authorize ML promotion');
    expect(humanize('av3000_programme')).toBe('Av3000 programme');
    expect(humanize('close_capa')).toBe('Close CAPA');
  });

  it('gives every state the ontology declares a plain word, with no underscore', () => {
    const states = new Set(
      [...ontology('object-types.yaml').matchAll(/^ {4}states: \[(.*)\]$/gm)].flatMap((m) =>
        m[1]!.split(',').map((state) => state.trim()),
      ),
    );
    expect(states.size).toBeGreaterThan(50);
    for (const state of states) {
      const label = plainLabel('state', state);
      expect(label, state).not.toContain('_');
      expect(label.charAt(0), state).toBe(label.charAt(0).toUpperCase());
    }
  });
});
