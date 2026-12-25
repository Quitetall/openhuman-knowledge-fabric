import {
  pandocReadsMediaType,
  PandocDocumentParser,
  type PandocParserOptions,
} from './pandoc-parser.js';
import type { DocumentParser, ParsedDocument } from './parse-contract.js';
import {
  isPdfMediaType,
  PdftotextDocumentParser,
  type PdftotextParserOptions,
} from './pdf-parser.js';

/**
 * The Fabric's document parser: one `DocumentParser` that hands each source to the reader for its
 * media type (SAS §52) — pandoc for docx, odt, Markdown and plain text; poppler's pdftotext for
 * PDF — and declines everything else (a photo, a recording, an archive), which is then kept as
 * bytes. Every caller that parses (`POST /ingest`, `POST /documents`, `kf ingest`, the dogfood
 * loaders) constructs this, so what parses what is decided here once.
 */
export interface DocumentParserOptions {
  readonly pandoc?: PandocParserOptions;
  readonly pdftotext?: PdftotextParserOptions;
}

class FabricDocumentParser implements DocumentParser {
  readonly #pandoc: PandocDocumentParser;
  readonly #pdf: PdftotextDocumentParser;

  constructor(options: DocumentParserOptions) {
    this.#pandoc = new PandocDocumentParser(options.pandoc);
    this.#pdf = new PdftotextDocumentParser(options.pdftotext);
  }

  parse(bytes: Buffer, mediaType: string): Promise<ParsedDocument | undefined> {
    return isPdfMediaType(mediaType)
      ? this.#pdf.parse(bytes, mediaType)
      : this.#pandoc.parse(bytes, mediaType);
  }
}

export function createDocumentParser(options: DocumentParserOptions = {}): DocumentParser {
  return new FabricDocumentParser(options);
}

/** Whether the Fabric reads text out of this media type at all. */
export function parsesMediaType(mediaType: string): boolean {
  return pandocReadsMediaType(mediaType) || isPdfMediaType(mediaType);
}

/**
 * What became of a file's text, in the words `POST /ingest` answers with:
 *
 *   read            a parse holding at least one non-empty atom was recorded;
 *   unreadable      the Fabric reads text from this kind of file, but none came out — an
 *                   image-only or damaged PDF, a reader limit hit — and the file was kept anyway;
 *   not_applicable  not a kind of file the Fabric reads text from (a photo, a recording, …).
 */
export type ParsedTextState = 'read' | 'unreadable' | 'not_applicable';

export function parsedTextState(
  parsed: ParsedDocument | undefined,
  mediaType: string,
): ParsedTextState {
  if (parsed !== undefined && parsed.atoms.some((atom) => atom.text.trim() !== '')) return 'read';
  return parsesMediaType(mediaType) ? 'unreadable' : 'not_applicable';
}
