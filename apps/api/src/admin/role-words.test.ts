import { describe, expect, it } from 'vitest';
import { assignmentTitle, roleWords } from './role-words.js';

describe('a role in words', () => {
  it('titles an assignment by its role in words, never by the role id', () => {
    expect(assignmentTitle('av3000_programme')).toBe('Av3000 programme assignment');
    expect(assignmentTitle('technical_authority')).toBe('Technical authority assignment');
    expect(assignmentTitle('ceo')).toBe('Ceo assignment');
    expect(assignmentTitle('av3000_programme')).not.toMatch(/_/);
  });

  it('keeps an id it cannot put in words', () => {
    expect(roleWords('_')).toBe('_');
  });
});
