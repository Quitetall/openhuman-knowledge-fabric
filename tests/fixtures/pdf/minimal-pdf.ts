/**
 * A minimal, valid PDF written byte by byte, so a test reads a real PDF without a checked-in
 * binary: one Helvetica text object per page, or a scanned page — a 2 × 2 grey bitmap scaled over
 * it, with no text layer at all. Every offset in the cross-reference table is computed, so
 * poppler reads it without reconstructing anything.
 *
 * A page is its lines; an empty line is a gap of three leadings, which pdftotext reads as the end
 * of a block. Text is Latin-1 under the standard encoding, so keep it to ASCII.
 */
export type MinimalPdfPage = readonly string[] | { readonly image: true };

export function minimalPdf(pages: readonly MinimalPdfPage[]): Buffer {
  const objects: string[] = [];
  const add = (body: string): number => objects.push(body);
  const catalog = add('');
  const pagesObject = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids: number[] = [];
  for (const page of pages) {
    let resources: string;
    let stream: string;
    if ('image' in page) {
      const image = add(
        '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray ' +
          '/BitsPerComponent 8 /Length 4 >>\nstream\n\u0010\u0080\u00c0\u00f0\nendstream',
      );
      resources = `<< /XObject << /Im1 ${String(image)} 0 R >> >>`;
      stream = 'q 612 0 0 792 0 0 cm /Im1 Do Q';
    } else {
      resources = `<< /Font << /F1 ${String(font)} 0 R >> >>`;
      const ops = ['BT', '/F1 12 Tf', '14 TL', '72 720 Td'];
      for (const line of page) {
        if (line === '') ops.push('T* T* T*');
        else ops.push(`(${line.replace(/[\\()]/g, (c) => `\\${c}`)}) Tj T*`);
      }
      ops.push('ET');
      stream = ops.join('\n');
    }
    const content = add(
      `<< /Length ${String(Buffer.byteLength(stream, 'latin1'))} >>\nstream\n${stream}\nendstream`,
    );
    kids.push(
      add(
        `<< /Type /Page /Parent ${String(pagesObject)} 0 R /MediaBox [0 0 612 792] ` +
          `/Resources ${resources} /Contents ${String(content)} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${String(pagesObject)} 0 R >>`;
  objects[pagesObject - 1] =
    `<< /Type /Pages /Kids [${kids.map((k) => `${String(k)} 0 R`).join(' ')}] ` +
    `/Count ${String(kids.length)} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${String(index + 1)} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${String(objects.length + 1)} /Root ${String(catalog)} 0 R >>\n`;
  out += `startxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
