import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { recordVerification } from '@kf/domain';
import type { ProjectionDefinition } from '@kf/ontology-compiler';
import { ProjectionRefused } from './engine.js';
import { COMPANY, placeMembers, projectOutline, type OutlineSubjects } from './outline.js';
import type { ProjectionCorpus, ProjectionMember } from './types.js';

/**
 * The outline (KF-ADR-0045): a corpus placed under subjects, then by parts. Each property below is
 * one the design names: a partition (every member once), the company as the remainder, placement
 * only through records the reader holds, deterministic order and digest, and refusals rather than
 * truncation.
 */

const ORG = 'org-a';
const SUBJECTS: OutlineSubjects = {
  version: 1,
  types: ['organization', 'product_system', 'initiative_project'],
  maxDepth: 4,
};

const definition = (
  JSON.parse(
    readFileSync(
      new URL('../../../generated/projections/knowledge-fabric.projections.json', import.meta.url),
      'utf8',
    ),
  ) as { projection_definitions: ProjectionDefinition[] }
).projection_definitions.find((d) => d.id === 'master_document')!;

const member = (
  objectId: string,
  objectType: string,
  title: string,
  overrides: Partial<ProjectionMember> = {},
): ProjectionMember => ({
  objectId,
  objectType,
  title,
  organizationId: ORG,
  classification: 'internal',
  contentDigest: objectId.padStart(64, '0').slice(-64),
  itemState: 'included',
  verification: recordVerification(undefined),
  ...overrides,
});

const members = [
  member(ORG, 'organization', 'Véracier'),
  member('p1', 'product_system', 'AeroValve'),
  member('j1', 'initiative_project', 'Ramp-up'),
  member('j0', 'initiative_project', 'Acquisition'),
  member('ci', 'configuration_item', 'Valve body'),
  member('nc', 'nonconformity', 'Porosity'),
  member('capa', 'capa', 'Fix porosity'),
  member('wp', 'work_package', 'Line 2'),
  member('req', 'requirement', 'Sealing'),
  member('doc', 'artifact', 'Report.pdf'),
  member('sup', 'organization', 'Aciéries de Savoie'),
];

const parents = new Map<string, readonly string[]>([
  ['ci', ['p1']],
  ['nc', ['ci']],
  ['capa', ['nc']],
  ['wp', ['j1']],
  ['sup', [ORG]],
]);

const corpus: ProjectionCorpus = {
  personId: 'person',
  organizationId: ORG,
  corpusDigest: 'c'.repeat(64),
  members,
};

const sectionOf = (result: ReturnType<typeof projectOutline>, id: string) => {
  for (const group of result.groups) {
    for (const section of group.parts.sections) {
      if (section.members.some((m) => m.objectId === id)) return [group.key, section.id];
    }
  }
  return undefined;
};

describe('the outline', () => {
  it('reads the master_document parts the ontology declares, in the order the owner named', () => {
    expect(definition.sections.map((s) => s.id)).toEqual([
      'purpose',
      'current_state',
      'requirements',
      'design',
      'risks',
      'verification',
      'open_issues',
      'documents',
      'people',
    ]);
    expect(definition.remainder.id).toBe('other');
    expect(definition.filter).toBeUndefined();
  });

  it('places the company first, then products, then projects by title, and every member once', () => {
    const result = projectOutline({ definition, subjects: SUBJECTS, corpus, parents });
    expect(result.groups.map((g) => g.key)).toEqual([COMPANY, 'p1', 'j0', 'j1']);
    const placed = result.groups.flatMap((g) => g.parts.sections.flatMap((s) => s.members));
    expect(placed.map((m) => m.objectId).sort()).toEqual(members.map((m) => m.objectId).sort());
    expect(result.measurements.memberCount).toBe(members.length);
    expect(result.groups[0]!.subject?.objectId).toBe(ORG);
  });

  it('follows typed parents to their subject, several hops up', () => {
    const result = projectOutline({ definition, subjects: SUBJECTS, corpus, parents });
    expect(sectionOf(result, 'ci')).toEqual(['p1', 'design']);
    expect(sectionOf(result, 'nc')).toEqual(['p1', 'open_issues']);
    expect(sectionOf(result, 'capa')).toEqual(['p1', 'open_issues']);
    expect(sectionOf(result, 'wp')).toEqual(['j1', 'current_state']);
    expect(sectionOf(result, 'p1')).toEqual(['p1', 'purpose']);
    expect(result.measurements.placedByParent).toBe(4);
  });

  it('puts a record no parent leads from under the company, in its part, or the remainder', () => {
    const result = projectOutline({ definition, subjects: SUBJECTS, corpus, parents });
    expect(sectionOf(result, 'req')).toEqual([COMPANY, 'requirements']);
    expect(sectionOf(result, 'doc')).toEqual([COMPANY, 'documents']);
    // Another organization's record is not a subject and not the company's own record.
    expect(sectionOf(result, 'sup')).toEqual([COMPANY, 'purpose']);
    expect(result.groups.some((g) => g.key === 'sup')).toBe(false);
    const unknownType = projectOutline({
      definition,
      subjects: SUBJECTS,
      corpus: { ...corpus, members: [...members, member('inv', 'invoice', 'Invoice 7')] },
      parents,
    });
    expect(sectionOf(unknownType, 'inv')).toEqual([COMPANY, 'other']);
  });

  it('never places a record by a parent outside the corpus, and says nothing of it', () => {
    // The reader holds the work package but not its project: it stays with the company, and the
    // project's id appears nowhere in the result.
    const narrow = { ...corpus, members: members.filter((m) => m.objectId !== 'j1') };
    const result = projectOutline({ definition, subjects: SUBJECTS, corpus: narrow, parents });
    expect(sectionOf(result, 'wp')).toEqual([COMPANY, 'current_state']);
    expect(JSON.stringify(result)).not.toContain('"j1"');
  });

  it('takes the first candidate that leads to a subject, skipping ones that lead nowhere', () => {
    const many = new Map(parents);
    many.set('req', ['doc', 'ci']);
    const result = projectOutline({ definition, subjects: SUBJECTS, corpus, parents: many });
    expect(sectionOf(result, 'req')).toEqual(['p1', 'requirements']);
  });

  it('stops at the depth ceiling and survives a cycle', () => {
    const chain = new Map(parents);
    chain.set('capa', ['nc']);
    const shallow = projectOutline({
      definition,
      subjects: { ...SUBJECTS, maxDepth: 2 },
      corpus,
      parents: chain,
    });
    // capa → nc → ci → p1 is three hops.
    expect(sectionOf(shallow, 'capa')).toEqual([COMPANY, 'open_issues']);
    expect(sectionOf(shallow, 'nc')).toEqual(['p1', 'open_issues']);
    const loop = new Map(parents);
    loop.set('doc', ['req']);
    loop.set('req', ['doc']);
    const looped = projectOutline({ definition, subjects: SUBJECTS, corpus, parents: loop });
    expect(sectionOf(looped, 'doc')).toEqual([COMPANY, 'documents']);
    expect(sectionOf(looped, 'req')).toEqual([COMPANY, 'requirements']);
  });

  it('is deterministic: member order does not move the result or its digest', () => {
    const a = projectOutline({ definition, subjects: SUBJECTS, corpus, parents });
    const b = projectOutline({
      definition,
      subjects: SUBJECTS,
      corpus: { ...corpus, members: [...members].reverse() },
      parents,
    });
    expect(b).toEqual(a);
    expect(a.outlineDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes its digest when a record moves to another subject, or another part', () => {
    const a = projectOutline({ definition, subjects: SUBJECTS, corpus, parents });
    const moved = new Map(parents);
    moved.set('wp', ['j0']);
    const b = projectOutline({ definition, subjects: SUBJECTS, corpus, parents: moved });
    expect(b.outlineDigest).not.toBe(a.outlineDigest);
    const versioned = projectOutline({
      definition,
      subjects: { ...SUBJECTS, version: 2 },
      corpus,
      parents,
    });
    expect(versioned.outlineDigest).not.toBe(a.outlineDigest);
  });

  it('refuses a corpus over the member budget rather than truncating it', () => {
    const small = { ...definition, budgets: { maxMembers: 5, maxRuntimeMs: 5000 } };
    expect(() =>
      projectOutline({ definition: small, subjects: SUBJECTS, corpus, parents }),
    ).toThrow(ProjectionRefused);
  });

  it('refuses a definition that narrows the corpus or walks relations', () => {
    const filtered = { ...definition, filter: { objectTypes: ['risk'] } };
    expect(() =>
      projectOutline({ definition: filtered, subjects: SUBJECTS, corpus, parents }),
    ).toThrow(/must not filter/);
    const walking = { ...definition, traverse: { relations: 'all' as const, maxDepth: 1 } };
    expect(() =>
      projectOutline({ definition: walking, subjects: SUBJECTS, corpus, parents }),
    ).toThrow(/must not traverse/);
    expect(() =>
      projectOutline({
        definition,
        subjects: { ...SUBJECTS, types: ['product_system'] },
        corpus,
        parents,
      }),
    ).toThrow(/organization/);
  });

  it('refuses a member with no verification label, through the engine', () => {
    const bad = {
      ...corpus,
      members: [
        ...members,
        { ...member('x', 'risk', 'Unlabelled'), verification: undefined } as never,
      ],
    };
    expect(() => projectOutline({ definition, subjects: SUBJECTS, corpus: bad, parents })).toThrow(
      ProjectionRefused,
    );
  });

  it('places with the same rule placeMembers states on its own', () => {
    const homes = placeMembers(SUBJECTS, ORG, members, parents);
    expect(homes.get('capa')).toBe('p1');
    expect(homes.get(ORG)).toBe(COMPANY);
    expect(homes.get('j1')).toBe('j1');
  });
});
