import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ingestTitle, metadataTitle } from './document-title.js';

/**
 * The title ingest records: the document's own (PDF `/Title`, XMP, DOCX/ODF `dc:title`, a
 * markdown heading), else its file name as words. Each guard was falsified when written.
 */

function pdf(info: string, extra = ''): Buffer {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n${extra}2 0 obj\n<< ${info} >>\nendobj\ntrailer\n<< /Root 1 0 R /Info 2 0 R >>\n%%EOF\n`,
    'latin1',
  );
}

/** A minimal ZIP of deflated entries. */
function zip(entries: Readonly<Record<string, string>>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [entryName, text] of Object.entries(entries)) {
    const name = Buffer.from(entryName, 'utf8');
    const data = Buffer.from(text, 'utf8');
    const body = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const core = (title: string) =>
  `<?xml version="1.0"?><cp:coreProperties xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>A</dc:creator><dc:title>${title}</dc:title></cp:coreProperties>`;

describe('a PDF’s own title', () => {
  it('reads /Title as a literal string, with escapes', () => {
    expect(metadataTitle(pdf('/Title (Rapport \\(final\\) 2024) /Producer (x)'))).toBe(
      'Rapport (final) 2024',
    );
  });

  it('reads a UTF-16BE title, accents included, from hex and literal form', () => {
    const utf16 = Buffer.concat([
      Buffer.from([0xfe, 0xff]),
      Buffer.from('Procédure de réception', 'utf16le').swap16(),
    ]);
    expect(metadataTitle(pdf(`/Title <${utf16.toString('hex')}>`))).toBe('Procédure de réception');
    expect(metadataTitle(pdf(`/Title (${utf16.toString('latin1')})`))).toBe(
      'Procédure de réception',
    );
    // PDFDocEncoding: one byte per Latin-1 letter.
    expect(
      metadataTitle(pdf(`/Title (${Buffer.from('Qualité', 'latin1').toString('latin1')})`)),
    ).toBe('Qualité');
  });

  it('reads /Title from a compressed object stream', () => {
    const stream = deflateSync(Buffer.from('<< /Title (Plan de surveillance) >>', 'latin1'));
    const obj = Buffer.concat([
      Buffer.from(
        `3 0 obj\n<< /Type /ObjStm /Filter /FlateDecode /Length ${String(stream.length)} >>\nstream\n`,
        'latin1',
      ),
      stream,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
    ]);
    const bytes = Buffer.concat([Buffer.from('%PDF-1.5\n', 'latin1'), obj, Buffer.from('%%EOF\n')]);
    expect(metadataTitle(bytes)).toBe('Plan de surveillance');
  });

  it('falls back to XMP dc:title, and reads nothing from a PDF that states none', () => {
    const xmp =
      '4 0 obj\n<< /Type /Metadata /Subtype /XML >>\nstream\n<x:xmpmeta><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Certificat matière</rdf:li></rdf:Alt></dc:title></x:xmpmeta>\nendstream\nendobj\n';
    // XMP is UTF-8, inside a PDF that is otherwise bytes.
    const withXmp = Buffer.concat([
      Buffer.from('%PDF-1.4\n', 'latin1'),
      Buffer.from(xmp, 'utf8'),
      Buffer.from('trailer\n<< >>\n%%EOF\n', 'latin1'),
    ]);
    expect(metadataTitle(withXmp)).toBe('Certificat matière');
    expect(metadataTitle(pdf('/Producer (pdfTeX)'))).toBeUndefined();
  });
});

describe('an office package’s own title', () => {
  it('reads docProps/core.xml dc:title, entities decoded', () => {
    const docx = zip({
      '[Content_Types].xml': '<Types/>',
      'docProps/core.xml': core('Offre &amp; conditions — Véracier'),
      'word/document.xml': '<w:document/>',
    });
    expect(metadataTitle(docx)).toBe('Offre & conditions — Véracier');
  });

  it('reads an ODF meta.xml, and nothing from a package without a title', () => {
    expect(metadataTitle(zip({ 'meta.xml': core('Compte rendu') }))).toBe('Compte rendu');
    expect(metadataTitle(zip({ 'docProps/core.xml': core('') }))).toBeUndefined();
  });
});

describe('the title ingest records', () => {
  it('prefers the document’s title, else a markdown heading, else the file name as words', () => {
    expect(ingestTitle('a/b/scan_0001.pdf', pdf('/Title (Rapport annuel)'))).toBe('Rapport annuel');
    expect(
      ingestTitle('notes/bench-note-kevin.md', Buffer.from('# Banc d’essai, semaine 12\n')),
    ).toBe('Banc d’essai, semaine 12');
    expect(ingestTitle('notes/bench-note-kevin.txt', Buffer.from('no heading here\n'))).toBe(
      'Bench note kevin',
    );
    expect(ingestTitle('us_02/material_cert_av3000.pdf', pdf('/Title (Untitled)'))).toBe(
      'Material cert av3000',
    );
  });

  it('never throws on bytes that are not what their name says', () => {
    expect(ingestTitle('x/broken.docx', Buffer.from('PK\u0003\u0004garbage'))).toBe('Broken');
    expect(ingestTitle('x/broken.pdf', Buffer.from('%PDF-1.7 /Title ('))).toBe('Broken');
  });
});
