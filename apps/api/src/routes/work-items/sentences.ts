/**
 * A work item's acts as sentences (KF-ADR-0044): what a list row's `lastChange`, an item's history
 * and the report say. Pure — the facts come from `core.action` (the act's payload is its
 * `parameters`; a note lives there) and the names from what the reader can see.
 */

import { truncate } from '@kf/work-post';

/** A list row's `lastChange` is one sentence of at most this many characters. */
export const LAST_CHANGE_CHARS = 140;

export interface ActFacts {
  readonly actionType: string;
  /** Null when the reader cannot see the actor: "Someone". */
  readonly actorName: string | null;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly reason: string | null;
  /** The declared agent that acted for the person (ADR 0035), if one did. */
  readonly agent: string | null;
  /** The person an update assigned, by name; null when unseen. */
  readonly assigneeName: string | null;
  /** The item a duplicate close named, as `KEY-N`. */
  readonly duplicateRef: string | null;
}

/** Whitespace runs, newlines included, become one space: a sentence is one line. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function textParam(parameters: Readonly<Record<string, unknown>>, name: string) {
  if (!(name in parameters)) return { present: false as const };
  const value = parameters[name];
  const text = typeof value === 'string' ? oneLine(value) : '';
  return { present: true as const, text };
}

/** "assigned Pauline Besson, set category A" — the fields an update changed, in a fixed order. */
function fieldClauses(facts: ActFacts): string[] {
  const p = facts.parameters;
  const clauses: string[] = [];
  const title = textParam(p, 'title');
  if (title.present && title.text !== '') clauses.push(`renamed it “${title.text}”`);
  const assignee = textParam(p, 'assignee');
  if (assignee.present) {
    clauses.push(
      assignee.text === '' ? 'unassigned it' : `assigned ${facts.assigneeName ?? 'Someone'}`,
    );
  }
  const category = textParam(p, 'category');
  if (category.present && category.text !== '') {
    clauses.push(`set category ${category.text.toUpperCase()}`);
  }
  const location = textParam(p, 'location');
  if (location.present) {
    clauses.push(location.text === '' ? 'cleared the location' : `set location ${location.text}`);
  }
  const body = textParam(p, 'body');
  if (body.present) {
    clauses.push(body.text === '' ? 'cleared the description' : 'edited the description');
  }
  const evidence = textParam(p, 'evidence');
  if (evidence.present) {
    clauses.push(evidence.text === '' ? 'cleared the evidence' : `set evidence: ${evidence.text}`);
  }
  return clauses;
}

function joinClauses(clauses: readonly string[]): string {
  if (clauses.length <= 1) return clauses.join('');
  return `${clauses.slice(0, -1).join(', ')} and ${clauses[clauses.length - 1]!}`;
}

function closeClause(facts: ActFacts): string {
  const p = facts.parameters;
  const raw = typeof p['resolution'] === 'string' ? p['resolution'].trim().toLowerCase() : 'fixed';
  const resolution = raw === 'wontfix' ? 'wont_fix' : raw;
  const evidence = textParam(p, 'evidence');
  const reason = facts.reason === null ? '' : oneLine(facts.reason);
  switch (resolution) {
    case 'wont_fix':
      return `closed it as won't fix: ${evidence.present ? evidence.text : ''}`.trimEnd();
    case 'duplicate':
      return `closed it as a duplicate of ${facts.duplicateRef ?? 'another item'}`;
    case 'withdrawn':
      return reason === '' ? 'withdrew it' : `withdrew it: ${reason}`;
    default:
      return `closed it as fixed: ${evidence.present ? evidence.text : ''}`.trimEnd();
  }
}

const OTHER_ACTS: Readonly<Record<string, string>> = {
  verify_record: 'verified it',
  grant_access: 'shared it',
  revoke_access: 'withdrew a share of it',
};

/** "Sophie Pélissier closed it as fixed: Rev B U55.5 on +5V_ISO" */
export function actSentence(facts: ActFacts): string {
  return `${facts.actorName ?? 'Someone'} ${actClause(facts)}`;
}

/** What an act says without its actor: "closed it as fixed: Rev B U55.5 on +5V_ISO". */
export function actClause(facts: ActFacts): string {
  let what: string;
  switch (facts.actionType) {
    case 'open_work_item':
      what = 'opened it';
      break;
    case 'update_work_item': {
      const clauses = fieldClauses(facts);
      const note = textParam(facts.parameters, 'note');
      if (note.present && note.text !== '') {
        what =
          clauses.length === 0
            ? `noted: ${note.text}`
            : `${clauses.join(', ')} and noted: ${note.text}`;
      } else {
        what = clauses.length === 0 ? 'updated it' : joinClauses(clauses);
      }
      break;
    }
    case 'close_work_item':
      what = closeClause(facts);
      break;
    case 'reopen_work_item': {
      const reason = facts.reason === null ? '' : oneLine(facts.reason);
      what = reason === '' ? 'reopened it' : `reopened it: ${reason}`;
      break;
    }
    default:
      what = OTHER_ACTS[facts.actionType] ?? `recorded ${facts.actionType.replace(/_/g, ' ')}`;
  }
  const via = facts.agent === null ? '' : ` (via ${facts.agent})`;
  return `${what}${via}`;
}

/** The sentence a list row carries: the last act, cut to `LAST_CHANGE_CHARS`. */
export function lastChangeSentence(facts: ActFacts): string {
  return truncate(actSentence(facts), LAST_CHANGE_CHARS);
}
