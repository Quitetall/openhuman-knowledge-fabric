/**
 * A record's own fields in words a reader uses, each once; everything else under Technical details.
 *
 * The API sends a record's typed content as rows keyed by where they came from
 * (`content.master_record_payloads`):
 *
 *   `schema.table`         the record's own 1:1 row (`engineering.risk`): its fields
 *   `schema.table.column`  every row of that table whose `column` names this record, as a list —
 *                          access grants on it (`org.access_grant.scope_object_id`), links to it,
 *                          and, because a typed row's `id` is itself a reference to its record,
 *                          the record's own row a second time (`engineering.risk.id`)
 *   `content.artifact_version` and its siblings, as lists: the file versions it references
 *
 * The page used to print every one of these as the record's fields, so each field appeared twice
 * and access grants read as part of the record (the 2026-12-22 review). Only the record's own rows
 * are its fields now. The repeat of its own row is dropped, because it IS the row already shown;
 * every other row goes to the technical list with its raw key and value, so nothing the API sent is
 * hidden from someone who asks.
 *
 * What this does not do: rows that belong to a record without being its 1:1 row (a decision's
 * alternatives, a baseline's items) are listed raw under Technical details too, because nothing in
 * the payload tells them apart from a grant or a link. Showing them as part of the document needs
 * the API to say which rows are the record's own.
 *
 * A UUID value is shown as a record's title only when the API sent that record in the same view
 * (the subject or a related member, which the reader may read). This module does not look people
 * up: when a referenced record is not in the view, its id goes to the technical list rather than
 * being dressed up as a name.
 */

import type { ObjectViewMember } from '../../../lib/api';
import { isInstant } from '../../../lib/date-time';
import { humanize } from '../../../lib/vocabulary';

export interface FieldRow {
  /** Where the value came from, as the API sent it: `table.column`, or `table[n].column`. */
  readonly key: string;
  readonly label: string;
  readonly value: string;
  /** Set when the value names another record the view carries. */
  readonly href?: string;
  /** Set when the value is an instant: the exact ISO string, written for the reader by `<DateTime>`. */
  readonly dateTime?: string;
}

export interface OverviewFields {
  /** The record's own fields, each once, in plain words. */
  readonly plain: readonly FieldRow[];
  /** Everything else, raw: ids, addresses, digests, and rows of other tables that name this record. */
  readonly technical: readonly FieldRow[];
}

/** The envelope: title, kind, state and classification, which the page's header already shows. */
const ENVELOPE = 'core.object';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Columns a reader has no use for: addresses, fingerprints, internal links, the kind's code. */
const TECHNICAL =
  /(^uri$|_uri$|^sha256$|digest|^storage_|_action$|^idempotency|_key$|^object_type$)/;

/** A short lower-case code such as `business` or `high`, which reads better capitalized. */
const CODE = /^[a-z][a-z0-9_]{0,39}$/;

const LABELS: Readonly<Record<string, string>> = {
  created_at: 'Created',
  created_by: 'Created by',
  updated_at: 'Last changed',
  updated_by: 'Last changed by',
  recorded_at: 'Recorded',
  recorded_by: 'Recorded by',
  observed_at: 'Observed',
  media_type: 'File type',
  size_bytes: 'Size',
  version_no: 'Version',
  revision_label: 'Revision',
  artifact_kind: 'Kind of file',
  display_name: 'Name',
  generated_by: 'Made by',
  sha256: 'Fingerprint (SHA-256)',
  storage_uri: 'Stored at',
  storage_version: 'Stored version',
  uri: 'Address',
  object_type: 'Kind',
};

/** `revision_label` → "Revision"; `source_uri` → "Source URI". */
export function fieldLabel(field: string): string {
  return LABELS[field] ?? humanize(field);
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? '1 byte' : `${bytes} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

function rawText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `engineering.risk.id` beside `engineering.risk`: the list of that table's rows whose `id` names
 * this record, which is the record's own row again. Dropped only when every row in it is that row.
 */
function repeatsOwnRow(
  key: string,
  value: unknown,
  own: ReadonlyMap<string, Record<string, unknown>>,
): boolean {
  const lastDot = key.lastIndexOf('.');
  if (lastDot === -1 || key.slice(lastDot + 1) !== 'id') return false;
  const ownRow = own.get(key.slice(0, lastDot));
  if (ownRow === undefined) return false;
  const rows = Array.isArray(value) ? value : [value];
  return rows.every((candidate) => isRow(candidate) && candidate['id'] === ownRow['id']);
}

/** One of the record's own fields as the reader sees it, or undefined when it is technical. */
function plainRow(
  key: string,
  field: string,
  value: unknown,
  titles: ReadonlyMap<string, string>,
): FieldRow | undefined {
  const label = fieldLabel(field);
  if (typeof value === 'string' && UUID.test(value)) {
    const title = titles.get(value);
    return title === undefined
      ? undefined
      : { key, label, value: title, href: `/objects/${encodeURIComponent(value)}` };
  }
  // A structured value printed as JSON is a data dump, not a field.
  if (TECHNICAL.test(field) || typeof value === 'object') return undefined;
  if (typeof value === 'string' && isInstant(value)) return { key, label, value, dateTime: value };
  if (field === 'size_bytes' && typeof value === 'number') {
    return { key, label, value: sizeText(value) };
  }
  if (typeof value === 'boolean') return { key, label, value: value ? 'Yes' : 'No' };
  if (typeof value === 'string' && CODE.test(value)) return { key, label, value: humanize(value) };
  return { key, label, value: rawText(value) };
}

/**
 * Split a member's typed content into its own fields, in words, and the technical rest. `titles`
 * maps the ids of records the view carries to their titles.
 */
export function overviewFields(
  member: ObjectViewMember,
  titles: ReadonlyMap<string, string>,
): OverviewFields {
  const content = member.content ?? {};
  const own = new Map<string, Record<string, unknown>>();
  for (const [key, value] of Object.entries(content)) {
    if (key !== ENVELOPE && key.split('.').length === 2 && isRow(value)) own.set(key, value);
  }

  const plain: FieldRow[] = [];
  const technical: FieldRow[] = [];
  const shown = new Set<string>();
  for (const [table, ownRow] of own) {
    for (const [field, value] of Object.entries(ownRow)) {
      if (field === 'id' || value === null || value === undefined) continue;
      const key = `${table}.${field}`;
      const row = plainRow(key, field, value, titles);
      // Each field once: the same words with the same value say nothing the second time.
      const identity = row === undefined ? undefined : `${row.label}\u0000${row.value}`;
      if (row === undefined || identity === undefined || shown.has(identity)) {
        technical.push({ key, label: fieldLabel(field), value: rawText(value) });
        continue;
      }
      shown.add(identity);
      plain.push(row);
    }
  }

  for (const [key, value] of Object.entries(content)) {
    if (key === ENVELOPE || own.has(key) || repeatsOwnRow(key, value, own)) continue;
    const rows = Array.isArray(value) ? value : [value];
    rows.forEach((entry, index) => {
      const at = Array.isArray(value) ? `${key}[${String(index)}]` : key;
      if (!isRow(entry)) {
        technical.push({ key: at, label: humanize(key), value: rawText(entry) });
        return;
      }
      for (const [field, fieldValue] of Object.entries(entry)) {
        if (fieldValue === null || fieldValue === undefined) continue;
        technical.push({
          key: `${at}.${field}`,
          label: fieldLabel(field),
          value: rawText(fieldValue),
        });
      }
    });
  }
  return { plain, technical };
}
