/**
 * `GET /work-lists/:key/report`: the status a newcomer would otherwise write by reading every item
 * (KF-ADR-0044) — counts, the open items by category with where, who and why, what was closed and
 * on what evidence, and the duplicates and withdrawals in one line. Pure: rows in, report out.
 */

import {
  personName,
  truncate,
  utcFull,
  utcStamp,
  type Category,
  type WorkItemLatest,
  type WorkItemResolution,
  type WorkListReport,
  type WorkPerson,
} from '@kf/work-post';
import type { NoteColumns, ReportRow } from './queries.js';
import { actClause, oneLine } from './sentences.js';

/** A note in the report is one line, cut here. */
const NOTE_CHARS = 280;

const person = (id: string | null, name: string | null): WorkPerson | null =>
  id === null || name === null ? null : { id, name };

/** An item's `latest` from its note columns, cut to one line of `NOTE_CHARS`; null with none. */
export function latestOf(row: Partial<NoteColumns>): WorkItemLatest | null {
  const at = row.note_at ?? null;
  if (row.note_act === null || row.note_act === undefined || at === null) return null;
  return {
    at: new Date(at).toISOString(),
    actor: person(row.note_actor_id ?? null, row.note_actor_name ?? null),
    text: truncate(
      actClause({
        actionType: row.note_act,
        actorName: row.note_actor_name ?? null,
        parameters: row.note_parameters ?? {},
        reason: row.note_reason ?? null,
        agent: row.note_agent ?? null,
        assigneeName: row.note_assignee_name ?? null,
        duplicateRef: null,
      }),
      NOTE_CHARS,
    ),
  };
}

export function buildReport(
  list: { readonly key: string; readonly title: string },
  rows: readonly ReportRow[],
  at: Date,
): WorkListReport {
  const ref = (n: number) => `${list.key}-${String(n)}`;
  const open = rows.filter((r) => r.state === 'open');
  const closed = rows.filter((r) => r.state === 'closed');
  const byCategory: Record<Category, number> = { A: 0, B: 0, C: 0 };
  for (const r of open) byCategory[r.category] += 1;
  const byResolution: Record<WorkItemResolution, number> = {
    fixed: 0,
    wont_fix: 0,
    duplicate: 0,
    withdrawn: 0,
  };
  for (const r of closed) if (r.resolution !== null) byResolution[r.resolution] += 1;
  return {
    list: { key: list.key, title: list.title },
    at: at.toISOString(),
    open: { total: open.length, byCategory },
    closed: { total: closed.length, byResolution },
    openItems: [...open]
      .sort((a, b) => a.category.localeCompare(b.category) || a.number - b.number)
      .map((r) => ({
        ref: ref(r.number),
        category: r.category,
        title: r.title,
        location: r.location,
        assignee: person(r.assignee_id, r.assignee_name),
        evidence: r.evidence,
        latest: latestOf(r),
      })),
    closedItems: closed
      .filter((r) => r.resolution === 'fixed' || r.resolution === 'wont_fix')
      .map((r) => ({
        ref: ref(r.number),
        category: r.category,
        title: r.title,
        resolution: r.resolution as 'fixed' | 'wont_fix',
        closedBy: person(r.closed_by_id, r.closed_by_name),
        closingEvidence: r.closing_evidence,
      })),
    duplicates: closed
      .filter((r) => r.resolution === 'duplicate')
      .map((r) => ({
        ref: ref(r.number),
        duplicateOf: r.duplicate_number === null ? null : ref(r.duplicate_number),
      })),
    withdrawn: closed
      .filter((r) => r.resolution === 'withdrawn')
      .map((r) => ({ ref: ref(r.number), reason: r.closing_reason })),
  };
}

function counts(entries: readonly [string, number][]): string {
  const shown = entries.filter(([, n]) => n > 0).map(([label, n]) => `${label} ${String(n)}`);
  return shown.length === 0 ? '' : ` (${shown.join(' · ')})`;
}

/** The report as markdown: one heading, one status line, three sections. */
export function reportMarkdown(report: WorkListReport): string {
  const r = report;
  const lines = [
    `# ${r.list.key} — ${r.list.title}`,
    `Status at ${utcFull(r.at)} · ${String(r.open.total)} open` +
      counts([
        ['A', r.open.byCategory.A],
        ['B', r.open.byCategory.B],
        ['C', r.open.byCategory.C],
      ]) +
      ` · ${String(r.closed.total)} closed` +
      counts([
        ['fixed', r.closed.byResolution.fixed],
        ["won't fix", r.closed.byResolution.wont_fix],
        ['duplicate', r.closed.byResolution.duplicate],
        ['withdrawn', r.closed.byResolution.withdrawn],
      ]),
    '',
    '## Open',
  ];
  if (r.openItems.length === 0) lines.push('- none');
  for (const item of r.openItems) {
    const where = [
      ...(item.location === null ? [] : [`at ${oneLine(item.location)}`]),
      ...(item.assignee === null ? [] : [`@${item.assignee.name}`]),
    ];
    lines.push(
      `- **${item.ref}** · ${item.category} · ${oneLine(item.title)}` +
        (where.length === 0 ? '' : ` — ${where.join(' · ')}`),
    );
    if (item.evidence !== null) lines.push(`  Evidence: ${oneLine(item.evidence)}`);
    if (item.latest !== null) {
      lines.push(
        `  Latest: ${personName(item.latest.actor)}, ${utcStamp(item.latest.at)} — ${item.latest.text}`,
      );
    }
  }
  lines.push('', '## Closed');
  if (r.closedItems.length === 0) lines.push('- none');
  for (const item of r.closedItems) {
    const how = item.resolution === 'fixed' ? 'fixed by' : "won't fix, by";
    lines.push(
      `- **${item.ref}** · ${item.category} · ${oneLine(item.title)} — ${how} ` +
        `${personName(item.closedBy)}: ${oneLine(item.closingEvidence ?? '')}`,
    );
  }
  lines.push('', '## Duplicates and withdrawn');
  const rest = [
    ...r.duplicates.map((d) => `${d.ref} → duplicate of ${d.duplicateOf ?? 'another item'}`),
    ...r.withdrawn.map((w) => `${w.ref} withdrawn: ${oneLine(w.reason ?? '')}`),
  ];
  lines.push(rest.length === 0 ? '- none' : `- ${rest.join(' · ')}`);
  return `${lines.join('\n')}\n`;
}
