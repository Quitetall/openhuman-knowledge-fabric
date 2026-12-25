/**
 * What a record belongs under, in the master document's outline (KF-ADR-0045).
 *
 * The outline places every record of a reader's corpus under one subject: the company, a product,
 * or a project. Products and projects are their own subjects; every other record goes under the
 * subject its PARENTS lead to (`projectOutline` in @kf/projections). This module declares what a
 * parent is — the typed fields and the relations that say a record is part of another — and reads
 * them, under the reader's row security, for the records the outline places.
 *
 * WHY HERE, AND NOT IN THE PROJECTION GRAMMAR. The parts a record reads in are a projection
 * definition (`master_document`, ontology/projections.yaml) and the compiler checks every type it
 * names. Field links are different: they name STORAGE. The ontology's field `work_package.project`
 * is stored as `work.work_package.project_id`; a nonconformity's subject is stored
 * (`quality.nonconformity.subject_id`) and declared by no ontology field at all; a CAPA reaches its
 * nonconformity through a join table. A link the compiler could not check would read as checked,
 * so the links are declared here, next to the one query that reads them, and two tests check them
 * against what each names: `master-document-subjects.test.ts` against the ontology (types and
 * relations exist), `tests/database/master-document.test.ts` against the database catalog (each
 * table and column exists and holds a uuid).
 *
 * NO PER-TYPE CODE. Nothing below branches on a record's type; every type-specific fact is a row
 * of `MASTER_DOCUMENT_SUBJECTS`, read by one generic query.
 */

import type { Tx } from '@kf/database';
import { humanize } from '@kf/domain';
import type { OutlineSubjects } from '@kf/projections';

/** A typed column naming a record's parent: `select key, column from table where key = any(ids)`. */
export interface FieldLink {
  readonly kind: 'field';
  /** The type whose records the link places (documentation and the ontology test). */
  readonly objectType: string;
  readonly table: string;
  /** The column holding the record's own id: `id` for its 1:1 row, or a join table's column. */
  readonly key: string;
  readonly column: string;
}

/** A relation naming a record's parent: the record is one end; `parent` says which is the other. */
export interface RelationLink {
  readonly kind: 'relation';
  readonly relation: string;
  /** `source`: the record is the target and its parent the source; `target`: the reverse. */
  readonly parent: 'source' | 'target';
}

export type SubjectLink = FieldLink | RelationLink;

export interface MasterDocumentSubjects extends OutlineSubjects {
  /** In order: a record's candidate parents are its links' values, link by link. */
  readonly links: readonly SubjectLink[];
  /** Columns naming the person a record is assigned to: an open one needs that person. */
  readonly assignees: readonly FieldLink[];
}

const field = (objectType: string, table: string, column: string, key = 'id'): FieldLink => ({
  kind: 'field',
  objectType,
  table,
  key,
  column,
});
const relation = (name: string, parent: RelationLink['parent']): RelationLink => ({
  kind: 'relation',
  relation: name,
  parent,
});

/**
 * Version 1. Fields first (a record's own typed statement of what it belongs to), then relations
 * (an edge someone drew). Within a link, candidates are ordered by id, so placement never depends
 * on the order rows come back in.
 */
export const MASTER_DOCUMENT_SUBJECTS: MasterDocumentSubjects = {
  version: 1,
  types: ['organization', 'product_system', 'initiative_project'],
  maxDepth: 6,
  links: [
    field('work_package', 'work.work_package', 'project_id'),
    field('milestone', 'work.milestone', 'project_id'),
    field('work_order', 'work.work_order', 'project_id'),
    field('work_order_amendment', 'work.work_order_amendment', 'work_order_id'),
    field('deliverable', 'work.deliverable', 'work_package_id'),
    field('work_execution', 'work.work_execution', 'work_order_id'),
    field('acceptance_record', 'work.acceptance_record', 'work_execution_id'),
    field('work_item', 'work.work_item', 'list_id'),
    field('configuration_item', 'product.configuration_item', 'parent_system'),
    field('interface_contract', 'product.interface_contract', 'provider'),
    field('physical_binding', 'product.physical_binding', 'configuration_item'),
    field('baseline', 'product.baseline_item', 'configuration_item', 'baseline_id'),
    field('release', 'product.release_item', 'configuration_item', 'release_id'),
    field('nonconformity', 'quality.nonconformity', 'subject_id'),
    field('capa', 'quality.capa_nonconformity', 'nonconformity_id', 'capa_id'),
    field('complaint', 'quality.complaint', 'affected_binding'),
    field('risk_control', 'engineering.risk_control', 'mitigates'),
    field('test_definition', 'engineering.test_definition', 'verifies'),
    field('test_execution', 'engineering.test_execution', 'test_definition'),
    field('change_record', 'engineering.change_item', 'subject_id', 'change_id'),
    field('role_assignment', 'org.role_assignment', 'scope_id'),
    relation('contains', 'source'),
    relation('decomposes_into', 'source'),
    relation('baseline_contains', 'source'),
    relation('scoped_to', 'target'),
    relation('raised_against', 'target'),
    relation('remediated_by', 'source'),
    relation('mitigates', 'target'),
    relation('verifies', 'target'),
    relation('implements', 'source'),
    relation('concerns', 'target'),
    relation('evidences', 'target'),
    relation('derived_from', 'target'),
  ],
  assignees: [field('work_item', 'work.work_item', 'assignee_id')],
};

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function quoted(identifier: string): string {
  if (!IDENTIFIER.test(identifier)) throw new Error(`not a plain identifier: ${identifier}`);
  return `"${identifier}"`;
}

function qualified(table: string): string {
  const [schema, name, ...rest] = table.split('.');
  if (schema === undefined || name === undefined || rest.length > 0) {
    throw new Error(`a link names schema.table: ${table}`);
  }
  return `${quoted(schema)}.${quoted(name)}`;
}

function fieldArm(link: FieldLink, index: number): string {
  return `select ${String(index)} as link, ${quoted(link.key)}::text as child,
                 ${quoted(link.column)}::text as parent
            from ${qualified(link.table)}
           where ${quoted(link.key)} = any($1::uuid[]) and ${quoted(link.column)} is not null`;
}

/**
 * Each record's candidate parents, in declared order, for `ids`. Two statements, both under the
 * caller's row security: one union over the field links, one over the relation edges touching the
 * records. A parent the reader cannot see is never returned by either, and the outline skips any
 * that is not in the reader's corpus.
 */
export async function readParentCandidates(
  tx: Tx,
  ids: readonly string[],
  subjects: MasterDocumentSubjects = MASTER_DOCUMENT_SUBJECTS,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const found = new Map<string, { link: number; parent: string }[]>();
  const add = (child: string, link: number, parent: string): void => {
    if (child === parent) return;
    const list = found.get(child) ?? [];
    list.push({ link, parent });
    found.set(child, list);
  };
  if (ids.length === 0) return new Map();
  const unique = [...new Set(ids)];
  const fields = subjects.links
    .map((link, index) => ({ link, index }))
    .filter((entry): entry is { link: FieldLink; index: number } => entry.link.kind === 'field');
  if (fields.length > 0) {
    const rows = await tx.query<{ link: number; child: string; parent: string }>(
      `select /* master-document.field-links */ * from (
         ${fields.map(({ link, index }) => fieldArm(link, index)).join('\n         union all\n         ')}
       ) links`,
      [unique],
    );
    for (const row of rows) add(row.child, Number(row.link), row.parent);
  }
  const relations = subjects.links
    .map((link, index) => ({ link, index }))
    .filter(
      (entry): entry is { link: RelationLink; index: number } => entry.link.kind === 'relation',
    );
  if (relations.length > 0) {
    const index = new Map<string, { source: number[]; target: number[] }>();
    for (const { link, index: at } of relations) {
      const entry = index.get(link.relation) ?? { source: [], target: [] };
      entry[link.parent].push(at);
      index.set(link.relation, entry);
    }
    const edges = await tx.query<{ source_id: string; target_id: string; relation_type: string }>(
      `select /* master-document.relation-links */
              source_id::text, target_id::text, relation_type
         from core.relation
        where state = 'active' and relation_type = any($2::text[])
          and (source_id = any($1::uuid[]) or target_id = any($1::uuid[]))`,
      [unique, [...index.keys()]],
    );
    for (const edge of edges) {
      const entry = index.get(edge.relation_type);
      if (entry === undefined) continue;
      // `parent: source` — the record is the target; `parent: target` — the record is the source.
      for (const at of entry.source) add(edge.target_id, at, edge.source_id);
      for (const at of entry.target) add(edge.source_id, at, edge.target_id);
    }
  }
  const out = new Map<string, readonly string[]>();
  for (const [child, list] of found) {
    list.sort(
      (a, b) => a.link - b.link || (a.parent < b.parent ? -1 : a.parent > b.parent ? 1 : 0),
    );
    out.set(child, [...new Set(list.map((entry) => entry.parent))]);
  }
  return out;
}

/** Which of `ids` a declared assignee column names `personId` on, under the caller's row security. */
export async function readAssignedTo(
  tx: Tx,
  personId: string,
  ids: readonly string[],
  subjects: MasterDocumentSubjects = MASTER_DOCUMENT_SUBJECTS,
): Promise<ReadonlySet<string>> {
  if (ids.length === 0 || subjects.assignees.length === 0) return new Set();
  const rows = await tx.query<{ child: string }>(
    `select /* master-document.assignees */ child from (
       ${subjects.assignees
         .map(
           (link) =>
             `select ${quoted(link.key)}::text as child from ${qualified(link.table)}
               where ${quoted(link.key)} = any($1::uuid[]) and ${quoted(link.column)} = $2::uuid`,
         )
         .join('\n       union all\n       ')}
     ) assigned`,
    [[...new Set(ids)], personId],
  );
  return new Set(rows.map((row) => row.child));
}

// ── What a record says, in words ─────────────────────────────────────────────────────────────

/** One of a record's own fields as a reader reads it. */
export interface RecordField {
  readonly label: string;
  readonly value: string;
}

export interface RecordWords {
  /** Hand-written text: a field whose value is a sentence, as its author wrote it. */
  readonly text: readonly RecordField[];
  /** Short facts: a coded value in words, a date, yes or no. */
  readonly facts: readonly RecordField[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Columns a reader has no use for: ids, addresses, fingerprints, internal links, codes of kind. */
const TECHNICAL =
  /(^id$|_id$|^uri$|_uri$|^sha256$|digest|^storage_|_action$|^idempotency|_key$|^object_type$|^key$|_by$|^created_at$|^updated_at$)/;
const CODE = /^[a-z][a-z0-9_]{0,39}$/;
const DATE = /^(\d{4}-\d{2}-\d{2})(?:[T ][0-9:.]+(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

const LABELS: Readonly<Record<string, string>> = {
  display_name: 'Name',
  legal_name: 'Legal name',
  revision_label: 'Revision',
  media_type: 'File type',
};

function label(column: string): string {
  return LABELS[column] ?? humanize(column);
}

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A record's own fields in words, from its 1:1 typed rows (`schema.table` in its payload). The
 * envelope is not here: title, kind, state and verification are the citation's. Generic over the
 * payload: no column name below is a type's.
 */
export function recordWords(
  objectId: string,
  title: string,
  payload: Readonly<Record<string, unknown>>,
): RecordWords {
  const text: RecordField[] = [];
  const facts: RecordField[] = [];
  const keys = Object.keys(payload)
    .filter((key) => /^[a-z_]+\.[a-z_]+$/.test(key) && key !== 'core.object')
    .sort();
  for (const key of keys) {
    const row = payload[key];
    if (!isRow(row) || row['id'] !== objectId) continue;
    for (const [column, value] of Object.entries(row)) {
      if (TECHNICAL.test(column) || value === null || value === undefined) continue;
      if (typeof value === 'boolean') {
        facts.push({ label: label(column), value: value ? 'Yes' : 'No' });
      } else if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed === '' || UUID.test(trimmed) || trimmed === title.trim()) continue;
        const date = DATE.exec(trimmed);
        if (date !== null) facts.push({ label: label(column), value: date[1]! });
        else if (CODE.test(trimmed)) facts.push({ label: label(column), value: humanize(trimmed) });
        else if (/\s/.test(trimmed)) text.push({ label: label(column), value: trimmed });
      } else if (Array.isArray(value)) {
        const sentences = value.filter(
          (item): item is string => typeof item === 'string' && /\s/.test(item.trim()),
        );
        if (sentences.length > 0) {
          text.push({ label: label(column), value: sentences.map((s) => s.trim()).join('; ') });
        }
      }
    }
  }
  return { text, facts };
}

/**
 * The words of each of `ids`, read in one call of the master record's own payload reading
 * (`content.master_record_payloads`, current format) under the caller's row security. The caller
 * passes only records it has already re-checked the reader may read.
 */
export async function readRecordWords(
  tx: Tx,
  records: readonly { readonly objectId: string; readonly title: string }[],
): Promise<ReadonlyMap<string, RecordWords>> {
  const out = new Map<string, RecordWords>();
  if (records.length === 0) return out;
  const rows = await tx.query<{ object_id: string; payload: Record<string, unknown> }>(
    `select /* master-document.words */ object_id::text, payload
       from content.master_record_payloads($1::uuid[], 'kf-master-record-payload-v2')`,
    [[...new Set(records.map((r) => r.objectId))]],
  );
  const titles = new Map(records.map((r) => [r.objectId, r.title]));
  for (const row of rows) {
    out.set(
      row.object_id,
      recordWords(row.object_id, titles.get(row.object_id) ?? '', row.payload),
    );
  }
  return out;
}
