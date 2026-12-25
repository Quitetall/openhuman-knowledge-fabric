import { describe, expect, it } from 'vitest';
import {
  displayTitle,
  extractedTextTitle,
  isPathLike,
  readableTitle,
  titleFromFileName,
  titleFromText,
} from './index.js';

/**
 * Readable titles (readable-title.ts). Each guard here was falsified when written: the case it
 * pins was broken in the source, the test named the failure, and the source was restored.
 */

describe('a file name as words', () => {
  it('drops directories and the extension, and turns separators into spaces', () => {
    expect(titleFromFileName('certificats/electropulse_carbon_trust_2024.pdf')).toBe(
      'Electropulse carbon trust 2024',
    );
    expect(titleFromFileName('bench-note-kevin.txt')).toBe('Bench note kevin');
    expect(titleFromFileName('contrats/acquired/precistec_accord_interessement_2021.pdf')).toBe(
      'Precistec accord interessement 2021',
    );
  });

  it('reads nested and Windows paths by their last segment', () => {
    expect(titleFromFileName('/srv/estate/by_entity/uk/a/b/c/Annual_Report.docx')).toBe(
      'Annual Report',
    );
    expect(titleFromFileName('C:\\Users\\x\\Documents\\Plan_qualité.xlsx')).toBe('Plan qualité');
  });

  it('keeps French accents, composing a decomposed name', () => {
    // A Mac writes `é` as e + U+0301; a reader must see one letter.
    const decomposed = 'Proce\u0301dure_de_re\u0301ception.pdf';
    expect(titleFromFileName(decomposed)).toBe('Procédure de réception');
    expect(titleFromFileName(decomposed)).toBe('Procédure de réception'.normalize('NFC'));
    // An accented first letter is capitalised as itself.
    expect(titleFromFileName('élément_de_preuve_réception.pdf')).toBe(
      'Élément de preuve réception',
    );
    // A name with any capital keeps its case.
    expect(titleFromFileName('déclaration_de_conformité_EN9100.pdf')).toBe(
      'déclaration de conformité EN9100',
    );
  });

  it('strips only a known extension, and keeps hyphens and dots inside numbers', () => {
    expect(titleFromFileName('AV-3000_spec_v1.2.pdf')).toBe('AV-3000 spec v1.2');
    expect(titleFromFileName('PV_2024-01-15.md')).toBe('PV 2024-01-15');
    // Not a file extension: kept.
    expect(titleFromFileName('Rapport S.A')).toBe('Rapport S A');
    expect(titleFromFileName('notes.final')).toBe('Notes final');
  });

  it('leaves the case of a name that has any capital, and sentence-cases an all-lower one', () => {
    expect(titleFromFileName('iPhone_notes.txt')).toBe('iPhone notes');
    expect(titleFromFileName('NCR_0042.pdf')).toBe('NCR 0042');
  });
});

describe('the document’s own title first', () => {
  it('takes the metadata title, else the first heading, else the file name', () => {
    expect(
      readableTitle({ fileName: 'x/scan_0001.pdf', metadataTitle: 'Rapport de conformité' }),
    ).toBe('Rapport de conformité');
    expect(readableTitle({ fileName: 'x/notes.md', text: 'intro\n\n# Plan de test\n' })).toBe(
      'Plan de test',
    );
    expect(readableTitle({ fileName: 'x/scan_0001.pdf' })).toBe('Scan 0001');
  });

  it('ignores a metadata title that names the tool, a file, or nothing', () => {
    for (const junk of [
      '',
      '   ',
      'Untitled',
      'Microsoft Word - offre.docx',
      'scan_0001.pdf',
      '---',
    ]) {
      expect(readableTitle({ fileName: 'a/offre_commerciale.pdf', metadataTitle: junk })).toBe(
        'Offre commerciale',
      );
    }
  });

  it('skips a candidate over the record’s 240-character bound rather than cutting it', () => {
    expect(readableTitle({ fileName: 'a/court.pdf', metadataTitle: 'x'.repeat(241) })).toBe(
      'Court',
    );
  });

  it('reads ATX and setext headings, not body lines', () => {
    expect(titleFromText('## Résumé ##\n')).toBe('Résumé');
    expect(titleFromText('Plan qualité\n=====\n')).toBe('Plan qualité');
    expect(titleFromText('just a line of text\nanother\n')).toBeUndefined();
    expect(titleFromText('#hashtag is not a heading\n')).toBeUndefined();
  });
});

describe('a stored title as a reader sees it', () => {
  it('drops a path segment and keeps the words', () => {
    expect(
      displayTitle(
        'Rapport developpement durable — UK · certificats/electropulse_carbon_trust_2024.pdf',
      ),
    ).toBe('Rapport developpement durable — UK');
    expect(
      displayTitle(
        'Rapport developpement durable — UK · certificats/electropulse_carbon_trust_2024.pdf — texte extrait (pdftotext)',
      ),
    ).toBe('Rapport developpement durable — UK — texte extrait (pdftotext)');
  });

  it('turns a title that is only a file name or a path into words', () => {
    expect(displayTitle('bench-note-kevin.txt')).toBe('Bench note kevin');
    expect(displayTitle('us_02/material_cert_av3000.pdf')).toBe('Material cert av3000');
  });

  it('returns a title with no path in it exactly as stored', () => {
    for (const title of [
      'Notes on the a/b test',
      'Contrat-cadre de fourniture — Précis-Tec',
      'Rev 3.0 — release',
      'Électropulse',
    ]) {
      expect(displayTitle(title)).toBe(title);
    }
  });

  it('knows a path from words', () => {
    expect(isPathLike('certificats/x.pdf')).toBe(true);
    expect(isPathLike('Accord 2021.pdf')).toBe(true);
    expect(isPathLike('a/b')).toBe(true);
    expect(isPathLike('a/b test')).toBe(false);
    expect(isPathLike('S.A.')).toBe(false);
  });

  it('names an extracted text after its file', () => {
    expect(extractedTextTitle('Rapport RSE — UK')).toBe('Text of Rapport RSE — UK');
  });
});

describe('a role assignment titled by its role’s code', () => {
  it('shows the code in words, and leaves every other title as stored', () => {
    // kf-vps-1's founding records (2026-12-25): the master document showed the code.
    expect(displayTitle('system_administrator assignment (founding)')).toBe(
      'System administrator assignment (founding)',
    );
    expect(displayTitle('performer assignment (service: storage-steward)')).toBe(
      'Performer assignment (service: storage-steward)',
    );
    expect(displayTitle('Quality authority assignment')).toBe('Quality authority assignment');
    expect(displayTitle('assignments due this week')).toBe('assignments due this week');
    expect(displayTitle('Notes on system_administrator assignment')).toBe(
      'Notes on system_administrator assignment',
    );
  });
});
