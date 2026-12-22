/**
 * A question becomes the words search can find it by (search-words.ts). What the engine then does
 * with those words is SQL and is measured in search-words.ts; this file holds what is decided here.
 */

import { describe, expect, it } from 'vitest';
import { searchWords } from './search-words.js';

describe('searchWords', () => {
  it('keeps the subject of a status question and drops the words that frame it', () => {
    expect(searchWords('What is the status of the AV-3000 programme?')).toBe('AV-3000 programme');
  });

  it('counts a contraction as the word it contracts, and drops punctuation around words', () => {
    expect(searchWords('What’s the latest on “bench rail”?')).toBe('bench rail');
    expect(searchWords("Why isn't the rail measured?")).toBe('rail measured');
  });

  it('leaves words that already are search words alone, in their order and case', () => {
    expect(searchWords('bench rail canteen')).toBe('bench rail canteen');
    expect(searchWords('CNB-2201 torque drift')).toBe('CNB-2201 torque drift');
  });

  it('searches the question as typed when nothing but question words is left', () => {
    expect(searchWords('  What is the status?  ')).toBe('What is the status?');
    expect(searchWords('')).toBe('');
  });

  it('does not touch a question in another language beyond the English list', () => {
    expect(searchWords('Quel est le statut du programme AV-3000 ?')).toBe(
      'Quel est le statut du programme AV-3000',
    );
  });
});
