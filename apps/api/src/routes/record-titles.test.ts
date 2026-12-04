import { describe, expect, it } from 'vitest';
import type { Tx } from '@kf/database';
import { readableExtractionSources, titleList, type ExtractionSource } from './record-titles.js';

/**
 * How a list presents an extracted text and titles its items (record-titles.ts). The database
 * half — which sources a reader may read — is tests/database/extracted-text-under-its-file.test.ts.
 */

interface Item {
  readonly id: string;
  readonly title: string;
  readonly excerpt?: string;
}

const PDF = 'Rapport RSE — UK · certificats/electropulse_carbon_trust_2024.pdf';
const pdf: Item = { id: 'pdf', title: PDF };
const text: Item = { id: 'txt', title: `${PDF} — texte extrait (pdftotext)`, excerpt: 'carbone' };
const other: Item = { id: 'other', title: 'bench-note-kevin.txt' };
const sources = new Map<string, ExtractionSource>([['txt', { objectId: 'pdf', title: PDF }]]);

describe('a list titled for a reader', () => {
  it('folds an extracted text into its file when both are in the list, keeping order', () => {
    const out = titleList([text, other, pdf], (i) => i.id, sources);
    expect(out.map((i) => i.id)).toEqual(['other', 'pdf']);
    expect(out[1]).toMatchObject({
      displayTitle: 'Rapport RSE — UK',
      extractedText: { objectId: 'txt', displayTitle: 'Text of Rapport RSE — UK' },
    });
    expect(out[0]!.displayTitle).toBe('Bench note kevin');
    // The stored title is returned unchanged beside the readable one.
    expect(out[1]!.title).toBe(PDF);
  });

  it('labels an extracted text after its file when the file is not in the list', () => {
    const [only] = titleList([text], (i) => i.id, sources);
    expect(only).toMatchObject({
      id: 'txt',
      displayTitle: 'Text of Rapport RSE — UK',
      extractedFrom: { objectId: 'pdf', displayTitle: 'Rapport RSE — UK' },
    });
  });

  it('titles a text whose file the reader may not read from its own title, naming no file', () => {
    const [only] = titleList([text], (i) => i.id, new Map());
    expect(only!.displayTitle).toBe('Rapport RSE — UK — texte extrait (pdftotext)');
    expect(only).not.toHaveProperty('extractedFrom');
    expect(only).not.toHaveProperty('extractedText');
  });

  it('gives a folded file its text’s passage when it has none of its own', () => {
    const out = titleList(
      [pdf, text],
      (i) => i.id,
      sources,
      (file, t) =>
        file.excerpt === undefined && t.excerpt !== undefined
          ? { ...file, excerpt: t.excerpt }
          : file,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.excerpt).toBe('carbone');
  });
});

describe('which sources a reader may read', () => {
  it('drops a source the grant check refuses, though row security showed it', async () => {
    const tx = {
      query: async () => [
        { text_id: 'txt', source_id: 'pdf', title: PDF, classification: 'confidential' },
        { text_id: 'txt2', source_id: 'pdf2', title: 'Other', classification: 'internal' },
      ],
    } as unknown as Tx;
    const out = await readableExtractionSources(
      tx,
      ['txt', 'txt2'],
      (_id, classification) => classification === 'internal',
    );
    expect([...out.keys()]).toEqual(['txt2']);
    expect(out.get('txt2')).toEqual({ objectId: 'pdf2', title: 'Other' });
  });
});
