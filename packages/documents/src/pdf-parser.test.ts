/**
 * The PDF reader, run against the real poppler `pdftotext` (SAS §52, §100.74).
 *
 * The PDFs are written byte by byte (tests/fixtures/pdf/minimal-pdf.ts) rather than checked in:
 * a text page, a document longer than the page cap, a scanned page with an image and no text
 * layer, and bytes that only claim to be a PDF. What is asserted is what a person relies on — the words come out, a page past the cap
 * is said to be unread, and a PDF with no readable text is KEPT (no parse, no refusal) — plus the
 * limits the child runs under, each shown to bite by a stand-in binary that reports what it was
 * given.
 *
 * What this does not cover: how well poppler lays out a complicated page (columns, tables), which
 * differs between releases and is recorded by the parse's `parserVersion`; encrypted PDFs, which
 * cannot be written here without an RC4/AES implementation and which pdftotext answers with a
 * non-zero exit like any other unreadable file.
 */

import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDocumentParser,
  parsedTextState,
  parsesMediaType,
} from './internal/document-parser.js';
import { validateParsedDocument } from './internal/parse-contract.js';
import {
  PDF_PAGES_NOT_READ_LOSS_CODE,
  PDFTOTEXT_PROJECTION_CONTRACT,
  PdftotextDocumentParser,
} from './internal/pdf-parser.js';
import { minimalPdf } from '../../../tests/fixtures/pdf/minimal-pdf.js';

const pdf = minimalPdf;

const REPORT = pdf([
  ['Rapport de controle', '', 'Porosite interne detectee par', 'controle ultrasonore.'],
  ['Page two heading', '', 'Words on page two.'],
]);

let work: string;

/** A stand-in for pdftotext: answers -v like poppler, and runs `body` for an extraction. */
async function standIn(name: string, body: string): Promise<string> {
  const path = join(work, name);
  await writeFile(
    path,
    [
      '#!/bin/sh',
      'if [ "$1" = "-v" ]; then echo "pdftotext version 0.0-stand-in" >&2; exit 0; fi',
      'cat > /dev/null',
      body,
      '',
    ].join('\n'),
  );
  await chmod(path, 0o755);
  return path;
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'kf-pdftotext-'));
});

afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

describe('the real pdftotext reads a PDF’s text layer', () => {
  it('reads each page into paragraph atoms that carry their page, under a valid receipt', async () => {
    const parsed = await new PdftotextDocumentParser().parse(REPORT, 'application/pdf');
    expect(parsed).toBeDefined();
    // The receipt the database will check: every digest recomputed from these bytes.
    const receipt = validateParsedDocument(parsed!, REPORT);
    expect(receipt.parser).toBe('pdftotext');
    expect(receipt.parserVersion).toMatch(/^\d+\.\d+/);
    expect(receipt.projectionContract).toBe(PDFTOTEXT_PROJECTION_CONTRACT);
    expect(receipt.conversionLoss).toEqual([]);
    const text = receipt.atoms.map((atom) => atom.text).join(' ');
    expect(text).toContain('Porosite interne detectee par controle ultrasonore.');
    expect(receipt.atoms.every((atom) => atom.kind === 'paragraph')).toBe(true);
    // An atom never spans a page break, and says which page it came from.
    const pageOf = (word: string) =>
      receipt.atoms.find((atom) => atom.text.includes(word))?.attributes['page'];
    expect(pageOf('ultrasonore')).toBe(1);
    expect(pageOf('Words on page two')).toBe(2);
    // Its blocks are separate atoms, not one run of text.
    expect(receipt.atoms.length).toBeGreaterThanOrEqual(3);
  });

  it('is deterministic within one host', async () => {
    const parser = new PdftotextDocumentParser();
    const first = await parser.parse(REPORT, 'application/pdf');
    const second = await parser.parse(REPORT, 'application/pdf');
    expect(second!.contentDigest).toBe(first!.contentDigest);
  });

  it('reads only the first pages up to the cap, and records the rest as not read', async () => {
    const long = pdf([['First page words'], ['Second page words'], ['Third page words']]);
    const parsed = await new PdftotextDocumentParser({ maxPages: 2 }).parse(
      long,
      'application/pdf',
    );
    const receipt = validateParsedDocument(parsed!, long);
    const text = receipt.atoms.map((atom) => atom.text).join(' ');
    expect(text).toContain('Second page words');
    expect(text).not.toContain('Third page words');
    expect(receipt.conversionLoss.map((loss) => loss.code)).toEqual([PDF_PAGES_NOT_READ_LOSS_CODE]);
    // Exactly at the cap is the whole document, and no loss is claimed.
    const whole = await new PdftotextDocumentParser({ maxPages: 3 }).parse(long, 'application/pdf');
    expect(whole!.conversionLoss).toEqual([]);
    expect(whole!.atoms.map((atom) => atom.text).join(' ')).toContain('Third page words');
  });

  it('keeps a scanned PDF with no text layer: no parse, and its text state is unreadable', async () => {
    const scanned = pdf([{ image: true }]);
    const parsed = await new PdftotextDocumentParser().parse(scanned, 'application/pdf');
    expect(parsed).toBeUndefined();
    expect(parsedTextState(parsed, 'application/pdf')).toBe('unreadable');
  });

  it('keeps a damaged PDF: no parse, never a refusal', async () => {
    const damaged = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog broken');
    await expect(
      new PdftotextDocumentParser().parse(damaged, 'application/pdf'),
    ).resolves.toBeUndefined();
  });

  it('declines anything that is not a PDF, and reads a PDF however its type is spelled', async () => {
    const parser = new PdftotextDocumentParser();
    expect(await parser.parse(REPORT, 'image/jpeg')).toBeUndefined();
    expect(await parser.parse(REPORT, 'Application/PDF; charset=binary')).toBeDefined();
  });

  it('keeps a source above the byte cap unread rather than refusing it', async () => {
    const parser = new PdftotextDocumentParser({ maxSourceBytes: 64 });
    expect(await parser.parse(REPORT, 'application/pdf')).toBeUndefined();
  });
});

describe('pdftotext runs under limits a hostile PDF cannot choose', () => {
  it('SIGKILLs an extraction that outlives the deadline, and keeps the file', async () => {
    const path = await standIn('slow', 'exec sleep 30');
    const started = Date.now();
    const parsed = await new PdftotextDocumentParser({ pdftotextPath: path, timeoutMs: 300 }).parse(
      REPORT,
      'application/pdf',
    );
    expect(parsed).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('runs the child under the address-space ceiling, and an allocation past it is caught', async () => {
    // The stand-in allocates a 256 MiB buffer, then reports the ceiling it ran under.
    const path = await standIn(
      'allocates',
      '/bin/dd if=/dev/zero of=/dev/null bs=256M count=1 2>/dev/null || exit 1\n' +
        'printf "allocated under %s KiB\\n" "$(ulimit -v)"',
    );
    const roomy = await new PdftotextDocumentParser({
      pdftotextPath: path,
      maxMemoryMiB: 1024,
    }).parse(REPORT, 'application/pdf');
    expect(roomy?.atoms[0]?.text).toBe(`allocated under ${String(1024 * 1024)} KiB`);
    const tight = await new PdftotextDocumentParser({
      pdftotextPath: path,
      maxMemoryMiB: 64,
    }).parse(REPORT, 'application/pdf');
    expect(tight).toBeUndefined();
  });

  it('fails loudly, not as an unreadable PDF, when the ceiling is too low to start pdftotext', async () => {
    // A host fault: every PDF would otherwise be reported unreadable and nobody would notice.
    // Measured on poppler 26.12: it starts under 64 MiB and not under 32, so 4 can never start.
    await expect(
      new PdftotextDocumentParser({ maxMemoryMiB: 4 }).parse(REPORT, 'application/pdf'),
    ).rejects.toThrow(/could not be started/);
  });

  it('kills a child whose output passes the cap', async () => {
    const path = await standIn('chatty', 'yes "many words on one line" | head -c 200000');
    const parsed = await new PdftotextDocumentParser({
      pdftotextPath: path,
      maxOutputBytes: 1024,
    }).parse(REPORT, 'application/pdf');
    expect(parsed).toBeUndefined();
  });

  it('gives the child an empty environment and / as its working directory', async () => {
    process.env['KF_PDFTOTEXT_TEST_SENTINEL'] = 'inherited';
    try {
      const path = await standIn(
        'environment',
        'printf "cwd %s\\n\\nsentinel [%s]\\n" "$(pwd)" "$KF_PDFTOTEXT_TEST_SENTINEL"',
      );
      const parsed = await new PdftotextDocumentParser({ pdftotextPath: path }).parse(
        REPORT,
        'application/pdf',
      );
      expect(parsed!.atoms.map((atom) => atom.text)).toEqual(['cwd /', 'sentinel []']);
    } finally {
      delete process.env['KF_PDFTOTEXT_TEST_SENTINEL'];
    }
  });

  it('replaces a NUL the reader emits and records it as conversion loss', async () => {
    const path = await standIn('nul', 'printf "before\\000after\\n\\f"');
    const parsed = await new PdftotextDocumentParser({ pdftotextPath: path }).parse(
      REPORT,
      'application/pdf',
    );
    const receipt = validateParsedDocument(parsed!, REPORT);
    expect(receipt.atoms[0]!.text).toBe('before\uFFFDafter');
    expect(receipt.conversionLoss.map((loss) => [loss.code, loss.path])).toEqual([
      ['nul_character_replaced', '/pages/1'],
    ]);
  });

  it('refuses a relative KF_PDFTOTEXT_PATH rather than searching PATH for it', async () => {
    await expect(
      new PdftotextDocumentParser({ pdftotextPath: 'pdftotext' }).parse(REPORT, 'application/pdf'),
    ).rejects.toThrow(/absolute path/);
  });
});

describe('one parser for every format the Fabric reads', () => {
  it('sends a PDF to pdftotext and Markdown to pandoc, and declines a photo', async () => {
    const parser = createDocumentParser();
    expect((await parser.parse(REPORT, 'application/pdf'))?.parser).toBe('pdftotext');
    expect((await parser.parse(Buffer.from('# Heading\n\nText.\n'), 'text/markdown'))?.parser).toBe(
      'pandoc',
    );
    expect(await parser.parse(Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg')).toBeUndefined();
  });

  it('names the state of a file’s text in the words POST /ingest answers with', async () => {
    const parsed = await createDocumentParser().parse(REPORT, 'application/pdf');
    expect(parsedTextState(parsed, 'application/pdf')).toBe('read');
    expect(parsedTextState(undefined, 'application/pdf')).toBe('unreadable');
    expect(parsedTextState(undefined, 'text/markdown')).toBe('unreadable');
    expect(parsedTextState(undefined, 'image/jpeg')).toBe('not_applicable');
    expect(parsedTextState(undefined, 'audio/webm')).toBe('not_applicable');
    expect(parsesMediaType('application/pdf')).toBe(true);
    expect(parsesMediaType('image/png')).toBe(false);
  });
});
