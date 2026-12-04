/**
 * The Object View's "Overview" in words a reader uses, and the rest under "Technical details".
 *
 * The API sends a record's typed content as tables of columns (`content.artifact_version` →
 * `storage_uri`, `created_by`, …). The page used to print each as `table.column` beside its raw
 * value, so a person read `content.artifact_version.created_by` and a bare UUID. Nothing is
 * dropped here: every field the API sent is still on the page, either as a plain row or, with
 * its raw key and value, in the technical list.
 *
 * A UUID value is shown as the record's title only when the API sent that record in the same
 * view (the subject or a related member, which the reader may read). This module does not look
 * people up: when the creator is not in the view, their id goes to the technical list rather
 * than being dressed up as a name.
 */

import type { ObjectViewMember } from '../../../lib/api';

export interface FieldRow {
  /** The raw `table.column` key, as the API sent it. */
  readonly key: string;
  readonly label: string;
  readonly value: string;
  /** Set when the value names another record the view carries. */
  readonly href?: string;
}

export interface OverviewFields {
  readonly plain: readonly FieldRow[];
  readonly technical: readonly FieldRow[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Columns a reader has no use for in the overview: addresses, fingerprints, internal links. */
const TECHNICAL = /(^uri$|_uri$|^sha256$|digest|^storage_|_action$|^idempotency|_key$)/;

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
};

/** `revision_label` → "Revision label"; `source_uri` → "Source URI". */
export function fieldLabel(field: string): string {
  const known = LABELS[field];
  if (known !== undefined) return known;
  const words = field
    .split('_')
    .filter((word) => word !== '')
    .map((word) =>
      ['id', 'ids', 'uri', 'url', 'pdf', 'ml'].includes(word) ? word.toUpperCase() : word,
    );
  const sentence = words.join(' ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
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

function valueText(field: string, value: unknown): string {
  if (field === 'size_bytes' && typeof value === 'number') return sizeText(value);
  if (typeof value === 'string')
    return /_kind$|_state$|_class$/.test(field) ? value.replace(/_/g, ' ') : value;
  return JSON.stringify(value);
}

/**
 * Split a member's typed content into plain and technical rows. `titles` maps the ids of records
 * the view carries to their titles.
 */
export function overviewFields(
  member: ObjectViewMember,
  titles: ReadonlyMap<string, string>,
): OverviewFields {
  const plain: FieldRow[] = [];
  const technical: FieldRow[] = [];
  for (const [table, value] of Object.entries(member.content ?? {})) {
    if (table === 'core.object') continue;
    const entries = Array.isArray(value) ? value : [value];
    for (const entry of entries) {
      if (typeof entry !== 'object' || entry === null) continue;
      for (const [field, fieldValue] of Object.entries(entry as Record<string, unknown>)) {
        if (field === 'id' || fieldValue === null || fieldValue === undefined) continue;
        const key = `${table}.${field}`;
        const raw = typeof fieldValue === 'string' ? fieldValue : JSON.stringify(fieldValue);
        const label = fieldLabel(field);
        if (typeof fieldValue === 'string' && UUID.test(fieldValue)) {
          const title = titles.get(fieldValue);
          if (title === undefined) {
            technical.push({ key, label, value: raw });
          } else {
            plain.push({
              key,
              label,
              value: title,
              href: `/objects/${encodeURIComponent(fieldValue)}`,
            });
          }
          continue;
        }
        if (TECHNICAL.test(field)) {
          technical.push({ key, label, value: raw });
          continue;
        }
        plain.push({ key, label, value: valueText(field, fieldValue) });
      }
    }
  }
  return { plain, technical };
}
