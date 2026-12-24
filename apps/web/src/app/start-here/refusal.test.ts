import { describe, expect, it } from 'vitest';
import { inWords } from './refusal';

describe('inWords', () => {
  it('leaves the rule code off a refusal and keeps its sentence', () => {
    expect(inWords('KF-QUAL-031: evidence is submitted only by the record’s own person')).toBe(
      'Evidence is submitted only by the record’s own person',
    );
    expect(inWords('the record is closed')).toBe('The record is closed');
    expect(inWords('KF-QUAL-031')).toBe('That was not accepted.');
  });
});
