/**
 * `GET /objects/:id/text` — the text the Fabric read out of a file when it was added.
 *
 * `attach_evidence` parses what its parser reads (Markdown, plain text, Word and OpenDocument, and
 * whatever else the configured parser takes) and keeps the result as the parse's atoms: that text
 * is what search finds the file by (`search.text_for`, 20260926000100). The record page had no way
 * to show it, so a PDF or a Word file was a download link and nothing else, and a person could not
 * tell whether its text had been read at all.
 *
 *   200  { recordId, text: string, truncated }   the newest version's parsed text
 *   200  { recordId, text: null, truncated: false }  that version has no parse: its text was not
 *        read — the parser does not read this kind of file, or it could not (a scan with no text
 *        layer, a damaged file, a limit hit). The page says which in words, by the file's kind.
 *   404  absent, not an artifact, or not readable by this caller — one answer for all three.
 *
 * Only the NEWEST version is read, never an older version's text: a page that showed last
 * year's text under this year's file would be quoting a document nobody has in front of them.
 * Read under the caller's row security and read grant, exactly as the file itself is.
 */

import type { FastifyInstance } from 'fastify';
import { bindPrincipal, withTransaction } from '@kf/database';
import { readGranted } from '@kf/authorization';
import { refuseUnidentified } from '../actions.js';
import type { DocumentRoutesOptions } from './contracts.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Enough for any page a person reads on screen; the rest is in the file. */
export const PARSED_TEXT_LIMIT_BYTES = 200 * 1024;

/**
 * The atoms as one text, a blank line between each, cut at `limit` UTF-8 bytes on a character
 * boundary (never inside a character, so the cut text is still valid UTF-8).
 */
export function joinParsedText(
  atoms: readonly string[],
  limit = PARSED_TEXT_LIMIT_BYTES,
): { readonly text: string; readonly truncated: boolean } {
  const text = atoms.filter((atom) => atom.trim() !== '').join('\n\n');
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= limit) return { text, truncated: false };
  let end = limit;
  // Back up over UTF-8 continuation bytes (10xxxxxx) to the start of the cut character.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return { text: bytes.subarray(0, end).toString('utf8'), truncated: true };
}

export function registerParsedTextRoute(
  app: FastifyInstance,
  options: DocumentRoutesOptions,
): void {
  app.get<{ Params: { id: string } }>('/objects/:id/text', async (request, reply) => {
    let identity;
    try {
      identity = await options.identify({ headers: request.headers as Record<string, unknown> });
    } catch (error: unknown) {
      return refuseUnidentified(reply, error);
    }
    const id = request.params.id;
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' });
    const found = await withTransaction(options.pool, async (tx) => {
      await bindPrincipal(tx, identity);
      if (!(await readGranted(tx, identity, id))) return undefined;
      const artifact = await tx.maybeOne<{ version_id: string | null }>(
        `select /* artifact.parsed-text.version */
                (select v.id from content.artifact_version v
                  where v.artifact_id = a.id
                  order by v.version_no desc limit 1) as version_id
           from content.artifact a
          where a.id = $1`,
        [id],
      );
      if (artifact === undefined) return undefined;
      if (artifact.version_id === null) return { text: null, truncated: false };
      const parse = await tx.maybeOne<{ id: string }>(
        `select /* artifact.parsed-text.parse */ p.id
           from content.document_parse p
          where p.artifact_version_id = $1
          order by p.created_at desc, p.id desc
          limit 1`,
        [artifact.version_id],
      );
      if (parse === undefined) return { text: null, truncated: false };
      const atoms = await tx.query<{ text_content: string }>(
        `select /* artifact.parsed-text.atoms */ text_content
           from content.document_atom
          where parse_id = $1
          order by ordinal`,
        [parse.id],
      );
      const joined = joinParsedText(atoms.map((atom) => atom.text_content));
      // A parse that read nothing is, to a reader, the same as no text read.
      return joined.text === '' ? { text: null, truncated: false } : joined;
    });
    if (found === undefined) return reply.code(404).send({ error: 'not_found' });
    return reply.header('cache-control', 'private, no-store').send({ recordId: id, ...found });
  });
}
