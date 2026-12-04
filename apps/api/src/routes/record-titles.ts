/**
 * How a list of records is titled for a reader: Home's lists, search hits, the master document.
 *
 * TWO THINGS, BOTH AT READ TIME, NEITHER WRITTEN BACK.
 *
 * 1. Every item gains `displayTitle`, the stored title as a person should read it (`displayTitle`
 *    in @kf/domain: file-path segments dropped, a bare file name turned into words). The stored
 *    `title` is returned unchanged beside it. A stored title is the name the record was given and
 *    may be fixed for good (KF-SAS-RQ-243), so it is projected, never rewritten; records ingested
 *    before readable titles existed read the same way as new ones without being re-ingested.
 *
 * 2. An extracted text — an artifact with a `derived_from` edge to the file it was extracted from
 *    (SAS §48: "a text derived outside the Fabric from a file it holds … names its source") — is
 *    not shown as a second record beside that file. It stays its own record: §52.4 says a PDF's
 *    text "reaches search only as the derived artifact", so it must exist to be searchable, and it
 *    keeps its own classification and grants. What changes is how a list presents it:
 *
 *      - its source in the SAME list   → the text is folded into the source's item, as
 *                                         `extractedText`, and leaves the list;
 *      - its source readable, elsewhere → it stays, titled "Text of <source>", with `extractedFrom`;
 *      - its source not readable        → it stays, titled from its own title. Nothing about a
 *                                         source the reader may not read is shown or implied.
 *
 *    "Readable" is the reader's row security (the edge and the source row are invisible otherwise:
 *    `relation_read` needs both endpoints visible) AND the caller's grant check, the same one each
 *    surface already applies to its own items.
 *
 * What this does not do: change any count. A list's `total`, a section's `count`, a search's
 * `withheldCount` still count records, and an extracted text is a record; only the items shown
 * are folded. Nor does it re-rank: a folded item keeps the place its source had.
 */

import type { Tx } from '@kf/database';
import { displayTitle, extractedTextTitle } from '@kf/domain';

export interface ExtractionSource {
  readonly objectId: string;
  readonly title: string;
}

/**
 * For each of `ids` that is an extracted text whose source the reader may read: that source.
 * One query, under the caller's row security, by the `relation_by_source` index.
 */
export async function readableExtractionSources(
  tx: Tx,
  ids: readonly string[],
  reaches: (id: string, classification: string) => boolean,
): Promise<ReadonlyMap<string, ExtractionSource>> {
  const out = new Map<string, ExtractionSource>();
  if (ids.length === 0) return out;
  const rows = await tx.query<{
    text_id: string;
    source_id: string;
    title: string;
    classification: string;
  }>(
    `select /* record-titles.sources */ r.source_id as text_id, s.id as source_id, s.title,
            s.classification
       from core.relation r
       join core.object s on s.id = r.target_id
      where r.relation_type = 'derived_from' and r.state = 'active'
        and r.source_id = any($1::uuid[]) and s.object_type = 'artifact'
      order by r.source_id, r.created_at, r.id`,
    [[...new Set(ids)]],
  );
  for (const row of rows) {
    if (out.has(row.text_id)) continue;
    if (!reaches(row.source_id, row.classification)) continue;
    out.set(row.text_id, { objectId: row.source_id, title: row.title });
  }
  return out;
}

export interface TitledFields {
  /** The stored title as a person should read it. */
  readonly displayTitle: string;
  /** Present on an extracted text shown on its own: the file it was extracted from. */
  readonly extractedFrom?: { readonly objectId: string; readonly displayTitle: string };
  /** Present on a file whose extracted text was in the same list and was folded into it. */
  readonly extractedText?: { readonly objectId: string; readonly displayTitle: string };
}

/**
 * The items of one list, titled and with each extracted text folded into its source when both
 * are in the list. Order is kept. `withExcerpt`, when given, lets a folded source with no passage
 * of its own show its text's (a PDF is found by its title, its words only through its text).
 */
export function titleList<T extends { readonly title: string }>(
  items: readonly T[],
  idOf: (item: T) => string,
  sources: ReadonlyMap<string, ExtractionSource>,
  withExcerpt?: (source: T, text: T) => T,
): Array<T & TitledFields> {
  const present = new Set(items.map(idOf));
  const folded = new Map<string, T>();
  for (const item of items) {
    const source = sources.get(idOf(item));
    if (source !== undefined && present.has(source.objectId) && !folded.has(source.objectId)) {
      folded.set(source.objectId, item);
    }
  }
  const foldedIds = new Set([...folded.values()].map(idOf));
  const out: Array<T & TitledFields> = [];
  for (const item of items) {
    const id = idOf(item);
    if (foldedIds.has(id)) continue;
    const text = folded.get(id);
    const source = sources.get(id);
    const base = text !== undefined && withExcerpt !== undefined ? withExcerpt(item, text) : item;
    if (text !== undefined) {
      const own = displayTitle(item.title);
      out.push({
        ...base,
        displayTitle: own,
        extractedText: { objectId: idOf(text), displayTitle: extractedTextTitle(own) },
      });
    } else if (source !== undefined) {
      const sourceTitle = displayTitle(source.title);
      out.push({
        ...base,
        displayTitle: extractedTextTitle(sourceTitle),
        extractedFrom: { objectId: source.objectId, displayTitle: sourceTitle },
      });
    } else {
      out.push({ ...base, displayTitle: displayTitle(item.title) });
    }
  }
  return out;
}
