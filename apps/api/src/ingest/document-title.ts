/**
 * The title a file gives itself, read from its bytes, and the title ingest records from it.
 *
 *   PDF          the document information dictionary's `/Title`, else XMP's `dc:title`;
 *   DOCX & co.   `docProps/core.xml`'s `dc:title` (every OOXML package), or ODF's `meta.xml`;
 *   markdown,    the first heading (`titleFromText`).
 *   plain text
 *
 * Everything else, and any of these that states no usable title, takes its file name as words
 * (`readableTitle`). The bytes are read through `extractHiddenText`, the content scan's bounded
 * reader, so a file that would trip a decompression bound yields no metadata title rather than an
 * unbounded read — and the scan, which runs on the same bytes, refuses it anyway.
 *
 * What this does not read: a title drawn on page one but absent from the metadata (that would be
 * guessing from layout), a PDF whose Info dictionary sits in an object stream it cannot inflate,
 * or an encrypted PDF's encrypted strings. Each falls back to the file name.
 */

import { readableTitle } from '@kf/domain';
import { extractHiddenText, isPdf, isZip, pdfStringAt, xmlText } from './content-extract.js';

const TEXT_TYPES = /^text\/(plain|markdown|x-markdown)\b/;
const TEXT_EXTENSIONS = /\.(md|markdown|txt|text)$/i;

function firstMatchTitle(source: string): string | undefined {
  for (const m of source.matchAll(/\/Title\s*([(<])/g)) {
    // `<<` is a dictionary, not a hex string.
    if (m[1] === '<' && source[m.index + m[0].length] === '<') continue;
    const text = pdfStringAt(source, m.index + m[0].length - 1).trim();
    if (text !== '') return text;
  }
  return undefined;
}

function xmpTitle(source: string): string | undefined {
  const block = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/.exec(source)?.[1];
  if (block === undefined) return undefined;
  const li = /<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/.exec(block)?.[1] ?? block;
  const text = xmlText(Buffer.from(li, 'latin1').toString('utf8')).trim();
  return text === '' ? undefined : text;
}

/** The title a PDF's or an office package's metadata states, if any. Never throws. */
export function metadataTitle(bytes: Buffer): string | undefined {
  let parts;
  try {
    if (!isPdf(bytes) && !isZip(bytes)) return undefined;
    parts = extractHiddenText(bytes);
  } catch {
    return undefined;
  }
  if (isPdf(bytes)) {
    const raw = bytes.toString('latin1').replace(/stream\r?\n[\s\S]*?endstream/g, '');
    const fromInfo =
      firstMatchTitle(raw) ??
      parts
        .filter((p) => p.syntax)
        .map((p) => firstMatchTitle(p.text))
        .find((t) => t !== undefined);
    if (fromInfo !== undefined) return fromInfo;
    // XMP is usually an uncompressed stream, which the stream cut above removed.
    return (
      xmpTitle(bytes.toString('latin1')) ??
      parts
        .filter((p) => p.syntax)
        .map((p) => xmpTitle(p.text))
        .find((t) => t !== undefined)
    );
  }
  for (const name of ['docProps/core.xml', 'meta.xml']) {
    const part = parts.find((p) => p.part === name && !p.syntax);
    if (part === undefined) continue;
    const xml = Buffer.from(part.text, 'latin1').toString('utf8');
    const inner = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/.exec(xml)?.[1];
    if (inner === undefined) continue;
    const title = xmlText(inner).trim();
    if (title !== '') return title;
  }
  return undefined;
}

/** The title ingest records for the file at `path` with these bytes. */
export function ingestTitle(path: string, bytes: Buffer, mediaType?: string): string {
  const isText =
    (mediaType !== undefined && TEXT_TYPES.test(mediaType)) || TEXT_EXTENSIONS.test(path);
  const text = isText ? bytes.toString('utf8') : undefined;
  const meta = metadataTitle(bytes);
  return readableTitle({
    fileName: path,
    ...(meta === undefined ? {} : { metadataTitle: meta }),
    ...(text === undefined ? {} : { text }),
  });
}
