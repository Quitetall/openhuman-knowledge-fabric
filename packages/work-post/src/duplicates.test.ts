import { describe, expect, it } from 'vitest';
import {
  HELP_TEXT,
  duplicateWarnings,
  locationPins,
  possibleDuplicates,
  titleSimilarity,
  type DuplicateCandidate,
} from './index.js';

const item = (
  number: number,
  title: string,
  location: string | null = null,
): DuplicateCandidate => ({ ref: `SOMAQ-${String(number)}`, number, title, location });

describe('a location as part.pin tokens', () => {
  it('reads the dotted form, "pin N" and "pad N" as the same pin', () => {
    expect(locationPins('U45.48')).toEqual(['U45.48']);
    expect(locationPins('U45 pin 48')).toEqual(['U45.48']);
    expect(locationPins('u45 PAD 048')).toEqual(['U45.48']);
  });

  it('gives a pin after a list of parts to each of them', () => {
    expect(locationPins('U16, U35, U36 and U45 pad 64')).toEqual([
      'U16.64',
      'U35.64',
      'U36.64',
      'U45.64',
    ]);
    expect(locationPins('Rev B U35/U36/U45 pad 47 open')).toEqual(['U35.47', 'U36.47', 'U45.47']);
  });

  it('reads several pins of one part, several dotted pins, and grid balls', () => {
    expect(locationPins('U45 pins 47, 48 and 49')).toEqual(['U45.47', 'U45.48', 'U45.49']);
    expect(locationPins('U55.2, U55.5')).toEqual(['U55.2', 'U55.5']);
    expect(locationPins('U16 pin 3, U17 pin 4')).toEqual(['U16.3', 'U17.4']);
    expect(locationPins('U3 ball A12')).toEqual(['U3.A12']);
  });

  it('names no pin for a part alone, a word between part and pin, or a voltage', () => {
    expect(locationPins('U45')).toEqual([]);
    expect(locationPins('U45 DVDD pin 48')).toEqual([]);
    expect(locationPins('bench 4, 3.3 V rail')).toEqual([]);
    expect(locationPins(null)).toEqual([]);
  });
});

describe('near-identical titles', () => {
  it('compares words without case, accents or stop-words', () => {
    expect(titleSimilarity('DRDY outputs tied together', 'DRDY outputs shorted together')).toBe(
      0.6,
    );
    expect(titleSimilarity('The U45 DVDD is on 5 V', 'u45 dvdd on 5 v')).toBe(1);
    expect(titleSimilarity('Défaut de masse', 'defaut de masse')).toBe(1);
  });

  it('is 0 with no words to compare', () => {
    expect(titleSimilarity('the of', 'and a')).toBe(0);
  });
});

describe('possible duplicates and the warning that names them', () => {
  const open = [
    item(12, 'DRDY outputs tied together', 'U35/U36/U45 pad 47'),
    item(18, 'U45 DVDD on 5 V', 'U45 pin 48'),
    item(19, 'Ferrite bead footprint wrong', 'FB2'),
  ];

  it('flags a shared pin with the one line that merges the newer into the older', () => {
    const filed = item(20, 'DVDD rail of U45 tied to +5V', 'U45.48');
    expect(duplicateWarnings(filed, [...open, filed])).toEqual([
      'possible duplicate of SOMAQ-18: same U45.48 — to merge: SOMAQ-20 dup SOMAQ-18',
    ]);
  });

  it('flags a near-identical title with no location at all', () => {
    expect(duplicateWarnings(item(21, 'DRDY outputs shorted together'), open)).toEqual([
      'possible duplicate of SOMAQ-12: near-identical title — to merge: SOMAQ-21 dup SOMAQ-12',
    ]);
  });

  it('says both reasons, strongest candidate first', () => {
    const filed = item(22, 'U45 DVDD on 5 V rail', 'U16, U35, U36 and U45 pad 47; U45.48');
    expect(duplicateWarnings(filed, open)).toEqual([
      'possible duplicate of SOMAQ-18: same U45.48 and a near-identical title — to merge: SOMAQ-22 dup SOMAQ-18',
      'possible duplicate of SOMAQ-12: same U35.47, U36.47, U45.47 — to merge: SOMAQ-22 dup SOMAQ-12',
    ]);
  });

  it('merges a newer candidate into the item checked, so both posters get the same line', () => {
    // SOMAQ-18 learns of SOMAQ-20, filed at the same time: the line is still 20 dup 18.
    const later = item(20, 'DVDD rail of U45 tied to +5V', 'U45.48');
    expect(duplicateWarnings(open[1]!, [...open, later])).toEqual([
      'possible duplicate of SOMAQ-20: same U45.48 — to merge: SOMAQ-20 dup SOMAQ-18',
    ]);
  });

  it('warns about nothing that differs, and never about the item itself', () => {
    expect(duplicateWarnings(item(23, 'Bleed resistor missing', 'R12 pin 1'), open)).toEqual([]);
    expect(possibleDuplicates(open[0]!, open)).toEqual([]);
  });

  it('names three candidates with their lines and counts the rest in one more warning', () => {
    const many = Array.from({ length: 5 }, (_, i) => item(i + 1, `Fault ${String(i)}`, 'U9.1'));
    const warnings = duplicateWarnings(item(30, 'Another fault', 'U9 pin 1'), many);
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toBe(
      'possible duplicate of SOMAQ-1: same U9.1 — to merge: SOMAQ-30 dup SOMAQ-1',
    );
    expect(warnings[3]).toBe('2 more possible duplicates: SOMAQ-4, SOMAQ-5');
  });
});

describe('the help text', () => {
  it('tells a poster to post first: duplicates are flagged in the answer', () => {
    expect(HELP_TEXT).toContain(
      'Post findings straight away: the answer flags likely duplicates, with the line that merges them.',
    );
  });
});
