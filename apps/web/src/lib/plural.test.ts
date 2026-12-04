import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inSentence, pluralTitle } from './plural';

describe('pluralTitle', () => {
  it.each([
    ['Artifact', 'Artifacts'],
    ['Person', 'People'],
    ['Equipment', 'Equipment'],
    ['Corrective and Preventive Action', 'Corrective and Preventive Actions'],
    ['Initiative or Project', 'Initiatives or Projects'],
    ['Product or System', 'Products or Systems'],
    ['Work Package', 'Work Packages'],
    ['Supplier', 'Suppliers'],
    ['Warrant', 'Warrants'],
    ['Risk', 'Risks'],
    ['Organization overview', 'Organization overviews'],
    ['Nonconformity', 'Nonconformities'],
    ['ML Promotion Decision', 'ML Promotion Decisions'],
    ['Box', 'Boxes'],
    ['Batch', 'Batches'],
    ['Survey', 'Surveys'],
  ])('%s → %s', (singular, plural) => {
    expect(pluralTitle(singular)).toBe(plural);
  });

  it('gives every title the ontology ships a plural that differs from it, except the uncountable', () => {
    const yaml = readFileSync(
      new URL('../../../../ontology/object-types.yaml', import.meta.url),
      'utf8',
    );
    const titles = [...yaml.matchAll(/^ {4}title: (.+)$/gm)].map((match) => match[1]!.trim());
    expect(titles.length).toBeGreaterThan(30);
    const unchanged = titles.filter((title) => pluralTitle(title) === title);
    expect(unchanged).toEqual(['Equipment']);
  });
});

describe('inSentence', () => {
  it('lower-cases a title but keeps an acronym', () => {
    expect(inSentence('Artifacts')).toBe('artifacts');
    expect(inSentence('ML Promotion Decisions')).toBe('ML promotion decisions');
  });
});
