/**
 * The compact text every text surface prints for the work-items contract: one short line per item,
 * per list and per posted line, no UUIDs. The CLI prints these; the MCP tools return them, because
 * an agent pays for every token it reads. Pure: data in, text out.
 */

import type {
  PostResponse,
  WorkListCounts,
  WorkItemDetail,
  WorkItemFullRow,
  WorkItemRow,
  WorkItemResolution,
  WorkItemState,
  WorkListSummary,
  WorkPerson,
} from './contract.js';

/** A title is cut here in a one-line row; the item page shows it whole. */
export const ROW_TITLE_CHARS = 72;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** At most `max` characters (code points), the last one an ellipsis when anything was cut. */
export function truncate(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  return `${chars
    .slice(0, Math.max(0, max - 1))
    .join('')
    .trimEnd()}…`;
}

const pad = (n: number): string => String(n).padStart(2, '0');

function utc(iso: string): Date {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) throw new RangeError(`not a time: ${iso}`);
  return date;
}

/** `22 Dec 13:58` (UTC). */
export function utcStamp(iso: string): string {
  const d = utc(iso);
  return `${String(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]!} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** `22 Dec 2026, 14:05 UTC`. */
export function utcFull(iso: string): string {
  const d = utc(iso);
  return (
    `${String(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]!} ${String(d.getUTCFullYear())}, ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`
  );
}

export function personName(person: WorkPerson | null | undefined): string {
  return person?.name ?? 'Someone';
}

const RESOLUTION_WORD: Readonly<Record<WorkItemResolution, string>> = {
  fixed: 'fixed',
  wont_fix: 'wontfix',
  duplicate: 'dup',
  withdrawn: 'withdrawn',
};

/** `open`, or how it was closed: `fixed`, `wontfix`, `dup`, `withdrawn`. */
export function stateWord(state: WorkItemState, resolution: WorkItemResolution | null): string {
  if (state === 'open') return 'open';
  return resolution === null ? 'closed' : RESOLUTION_WORD[resolution];
}

/** `SOMA-3  A  open  U55 OPA376 supply reversed  @Pauline Besson  · Sophie noted: …` */
export function formatItemLine(row: WorkItemRow): string {
  const parts = [
    row.ref,
    row.category,
    stateWord(row.state, row.resolution),
    truncate(row.title, ROW_TITLE_CHARS),
  ];
  if (row.assignee !== null) parts.push(`@${row.assignee.name}`);
  if (row.lastChange !== '') parts.push(`· ${row.lastChange}`);
  return parts.join('  ');
}

/** Whitespace runs, newlines included, become one space: a field is one line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** `fixed by Sébastien Bonnefoy: Rev B U35 open`, `duplicate of SOMA-2 by …`, `withdrawn by …: why`. */
function closedClause(row: WorkItemFullRow): string {
  const by = `by ${personName(row.closedBy)}`;
  const on = (text: string | null): string =>
    text === null || oneLine(text) === '' ? '' : `: ${oneLine(text)}`;
  switch (row.resolution) {
    case 'fixed':
      return `fixed ${by}${on(row.closingEvidence)}`;
    case 'wont_fix':
      return `won't fix ${by}${on(row.closingEvidence)}`;
    case 'duplicate':
      return `duplicate of ${row.duplicateOf ?? 'another item'} ${by}${on(row.closingEvidence)}`;
    case 'withdrawn':
      return `withdrawn ${by}${on(row.closingReason)}`;
    default:
      return by;
  }
}

/**
 * Every item, compactly, for `kf items --full`: the row line without its last change, then
 * indented, each only when present, `at:`, `ev:`, `closed: <how> by <who>: <evidence>` and
 * `latest: <who>: <text>`. The title is whole. No history beyond the latest.
 *
 *   SOMA-3  A  open  U55 OPA376 supply reversed  @Pauline Besson
 *     at: U55.2, U55.5
 *     ev: DATASHEET: OPA376 p3 pin 5 = V+
 *     latest: Sophie Pélissier: noted: Rev B unchanged
 */
export function formatItemFull(row: WorkItemFullRow): string {
  const head = [row.ref, row.category, stateWord(row.state, row.resolution), oneLine(row.title)];
  if (row.assignee !== null) head.push(`@${row.assignee.name}`);
  const lines = [head.join('  ')];
  const field = (label: string, value: string | null): void => {
    if (value !== null && oneLine(value) !== '') lines.push(`  ${label}: ${oneLine(value)}`);
  };
  field('at', row.location);
  field('ev', row.evidence);
  if (row.state === 'closed') lines.push(`  closed: ${closedClause(row)}`);
  if (row.latest !== null) {
    lines.push(`  latest: ${personName(row.latest.actor)}: ${oneLine(row.latest.text)}`);
  }
  return lines.join('\n');
}

/** `SOMA  Soma Rev B punch list  · 12 open, 9 closed` (and the classification when not public). */
export function formatListLine(list: WorkListSummary, current = false): string {
  const tail = [
    `${String(list.open)} open, ${String(list.closed)} closed`,
    ...(list.classification === 'public' ? [] : [list.classification]),
    ...(current ? ['current'] : []),
  ];
  return `${list.key}  ${list.title}  · ${tail.join(' · ')}`;
}

function closeLine(d: WorkItemDetail): string | undefined {
  if (d.state !== 'closed') return undefined;
  const by = `${personName(d.closedBy)}${d.closedAt === null ? '' : `, ${utcStamp(d.closedAt)}`}`;
  switch (d.resolution) {
    case 'fixed':
      return `fixed by ${by}: ${d.closingEvidence ?? ''}`;
    case 'wont_fix':
      return `won't fix, by ${by}: ${d.closingEvidence ?? ''}`;
    case 'duplicate':
      return `duplicate of ${d.duplicateOf ?? 'another item'}, by ${by}`;
    case 'withdrawn':
      return `withdrawn by ${by}: ${d.closingReason ?? ''}`;
    default:
      return `closed by ${by}`;
  }
}

/** An item page as text: its fields, then its history as sentences, oldest first. */
export function formatItemDetail(d: WorkItemDetail): string {
  const lines = [`${d.ref}  ${d.category}  ${stateWord(d.state, d.resolution)}  ${d.title}`];
  const field = (label: string, value: string | null | undefined): void => {
    if (value !== null && value !== undefined && value !== '') {
      lines.push(`${label.padEnd(9)} ${value}`);
    }
  };
  field('list', `${d.list.key} — ${d.list.title}`);
  field('assignee', d.assignee === null ? null : d.assignee.name);
  field('filed', `${personName(d.filedBy)}, ${utcStamp(d.createdAt)}`);
  field('at', d.location);
  field('evidence', d.evidence);
  field('closed', closeLine(d));
  if (d.state === 'open' && !d.canClose) field('close', `blocked: ${d.closeBlockedReason ?? ''}`);
  if (d.body !== null && d.body !== '') {
    lines.push('body');
    for (const line of d.body.split(/\r\n|\r|\n/)) lines.push(`  ${line}`);
  }
  lines.push('history');
  for (const entry of d.history) lines.push(`  ${utcStamp(entry.at)}  ${entry.sentence}`);
  return lines.join('\n');
}

/**
 * A list in one line: `SOMA: 12 open (A 4 · B 6 · C 2) · 3 closed`. A category with no open item
 * is left out; with none open at all, `SOMA: 0 open · 3 closed`.
 */
export function formatListStatus(counts: WorkListCounts): string {
  const byCategory = (['A', 'B', 'C'] as const)
    .filter((category) => counts.open[category] > 0)
    .map((category) => `${category} ${String(counts.open[category])}`);
  const open = counts.open.A + counts.open.B + counts.open.C;
  return (
    `${counts.key}: ${String(open)} open` +
    (byCategory.length === 0 ? '' : ` (${byCategory.join(' · ')})`) +
    ` · ${String(counts.closed)} closed`
  );
}

/**
 * One line per posted line, in order: `ok    Opened SOMA-13 · A · …` (with what it did not do in
 * parentheses: `  (not assigned: nobody called @E1)`) or
 * `FAIL  line 2 "SOMA-4 close:" — Closing SOMA-4 as fixed needs evidence …`. The posted text gives
 * each failure its line back, so the reader sees which one without counting. The last line is
 * the list after the post (`listStatus`).
 */
export function formatPostResults(text: string, response: PostResponse): string {
  const raw = text.split(/\r\n|\r|\n/);
  const lines = response.results.map((result) => {
    if (result.ok) {
      const warned = result.warnings.length === 0 ? '' : `  (${result.warnings.join('; ')})`;
      return `ok    ${result.summary}${warned}`;
    }
    const source = truncate((raw[result.line - 1] ?? '').trim(), 48);
    return `FAIL  line ${String(result.line)}${source === '' ? '' : ` "${source}"`} — ${result.error}`;
  });
  return [...lines, response.listStatus].join('\n');
}
