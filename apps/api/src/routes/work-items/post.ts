/**
 * `POST /work-lists/:key/post` — many operations, one request (KF-ADR-0044, the post grammar in
 * @kf/work-post). Each line is applied in order, as the caller, through the same transactional
 * dispatcher every write uses, and stands alone: a bad line never blocks the others.
 *
 * A line is one transaction. An update line becomes at most one `update_work_item` (its fields
 * and note together) and then one `close_work_item` or `reopen_work_item`; when the close is
 * refused the update is rolled back with it, so a line either happened or did not.
 *
 * A finding is never lost over a name. An `@name` that matches nobody, or several people, leaves
 * the item unassigned and the line ok, with a warning that says so; only an update line whose one
 * operation is that assignment is refused, because it would do nothing.
 *
 * Saying again what is already so costs nothing. Closing an item already closed the same way
 * (`fixed` on a fixed item, `dup SOMA-2` on a duplicate of SOMA-2) or reopening an open one is ok
 * and records no outcome act: `SOMA-4 already closed (fixed)`. Closing a closed item another way
 * is refused with how to reopen it first, as the act would refuse it.
 *
 * The answer ends with the list after the post in one line (`listStatus`), so nobody reads the
 * list again just to see where it stands. Every act is
 * the caller's own — a person's, or their agent's under a delegated token (ADR 0035), whose
 * participation the database records from the attestation the caller carries.
 */

import { randomUUID } from 'node:crypto';
import type { ActionRequest, ActionResult, TransactionalActionDispatcher } from '@kf/actions';
import { reaches, readCoverage, readGranted } from '@kf/authorization';
import type { JsonValue } from '@kf/canonicalization';
import { bindPrincipal, PrincipalRefused, withTransaction, type Pool, type Tx } from '@kf/database';
import {
  formatListStatus,
  parsePost,
  truncate,
  ROW_TITLE_CHARS,
  type ItemRef,
  type Op,
  type ParsedLine,
  type PostLineResult,
  type PostResponse,
} from '@kf/work-post';
import type { Caller } from '../actions/contracts.js';
import { actionRejectionBody } from '../actions/errors.js';
import { resolvePerson, type KnownPerson, type Resolution } from './people.js';
import { itemCountRows, itemStateByRef, visiblePeople, type ItemStateRow } from './queries.js';

export interface PostDependencies {
  readonly pool: Pool;
  readonly executeInTransaction: TransactionalActionDispatcher;
  /** Where a line that failed for a reason other than a refusal is logged; never the caller. */
  readonly logFault: (error: unknown, line: number) => void;
}

/** A line refused here, before any act: the message is the caller's answer. */
class LineRefused extends Error {}

type Payload = Record<string, JsonValue>;

interface PlannedAct {
  readonly actionType: string;
  readonly targetIds: readonly string[];
  readonly payload: Payload;
  readonly reason?: string;
}

const refText = (ref: ItemRef): string => `${ref.listKey ?? ''}-${String(ref.number)}`;

/** The outcome op of an update line as the close or reopen act it becomes. */
function outcomeAct(op: Op, itemId: string): PlannedAct {
  switch (op.op) {
    case 'close':
    case 'fixed':
      return {
        actionType: 'close_work_item',
        targetIds: [itemId],
        payload: { evidence: op.evidence },
      };
    case 'wontfix':
      return {
        actionType: 'close_work_item',
        targetIds: [itemId],
        payload: { resolution: 'wont_fix', evidence: op.evidence },
      };
    case 'dup':
      return {
        actionType: 'close_work_item',
        targetIds: [itemId],
        payload: { resolution: 'duplicate', duplicate_of: refText(op.ref) },
      };
    case 'withdraw':
      return {
        actionType: 'close_work_item',
        targetIds: [itemId],
        payload: { resolution: 'withdrawn' },
        reason: op.reason,
      };
    case 'reopen':
      return {
        actionType: 'reopen_work_item',
        targetIds: [itemId],
        payload: {},
        reason: op.reason,
      };
    default:
      throw new Error(`not an outcome: ${op.op}`);
  }
}

/** What an outcome did, said first in the line's answer. */
function outcomeSummary(op: Op, ref: string): string {
  switch (op.op) {
    case 'close':
    case 'fixed':
      return `Closed ${ref} as fixed`;
    case 'wontfix':
      return `Closed ${ref} as won't fix`;
    case 'dup':
      return `Closed ${ref} as duplicate of ${refText(op.ref)}`;
    case 'withdraw':
      return `Withdrew ${ref}`;
    case 'reopen':
      return `Reopened ${ref}`;
    default:
      return `Updated ${ref}`;
  }
}

/** How a closed item stands, in words: `fixed`, `won't fix`, `duplicate of SOMA-2`, `withdrawn`. */
function closedAs(item: ItemStateRow): string {
  switch (item.resolution) {
    case 'fixed':
      return 'fixed';
    case 'wont_fix':
      return "won't fix";
    case 'duplicate':
      return `duplicate of ${item.duplicate_ref ?? 'another item'}`;
    case 'withdrawn':
      return 'withdrawn';
    default:
      return 'closed';
  }
}

/** How a close op would leave the item, in the same words. */
function closingAs(op: Op): string {
  switch (op.op) {
    case 'wontfix':
      return "won't fix";
    case 'dup':
      return `duplicate of ${refText(op.ref)}`;
    case 'withdraw':
      return 'withdrawn';
    default:
      return 'fixed';
  }
}

/**
 * When the outcome is already so, what to answer instead of acting: `SOMA-4 already closed
 * (fixed)` or `SOMA-4 already open`. Undefined when the outcome has work to do. A close of a
 * closed item another way is refused here, with how to reopen it.
 */
function alreadySo(op: Op, item: ItemStateRow, ref: string): string | undefined {
  if (op.op === 'reopen') return item.state === 'open' ? `${ref} already open` : undefined;
  if (item.state !== 'closed') return undefined;
  const now = closedAs(item);
  const asked = closingAs(op);
  if (now === asked) return `${ref} already closed (${now})`;
  throw new LineRefused(
    `${ref} is already closed (${now}); to close it as ${asked}, reopen it first with ` +
      `${ref} reopen: <reason>.`,
  );
}

const OUTCOMES: ReadonlySet<Op['op']> = new Set([
  'close',
  'fixed',
  'wontfix',
  'dup',
  'withdraw',
  'reopen',
]);

export async function applyPost(
  deps: PostDependencies,
  caller: Caller,
  list: { readonly id: string; readonly key: string },
  text: string,
  requestId: string,
): Promise<PostResponse> {
  const parsed = parsePost(text, { defaultListKey: list.key });
  const counts = { opened: 0, updated: 0, closed: 0, reopened: 0, failed: 0 };
  const results: PostLineResult[] = [];

  // The people an @name may mean, read once, and only when a line names somebody but the caller.
  let people: { readonly all: readonly KnownPerson[]; readonly me: string } | undefined;
  const named = (p: ParsedLine): string[] =>
    p.kind === 'open'
      ? p.assignee === undefined
        ? []
        : [p.assignee]
      : p.kind === 'update'
        ? p.ops.flatMap((op) => (op.op === 'assign' ? [op.person] : []))
        : [];
  const needsPeople = parsed.some((p) => named(p).some((name) => name.toLowerCase() !== 'me'));
  const loadPeople = async () => {
    if (people !== undefined) return people;
    const all = needsPeople
      ? await withTransaction(deps.pool, async (tx) => {
          await bindPrincipal(tx, caller);
          return visiblePeople(tx, caller.organizationId);
        })
      : [];
    people = { all, me: all.find((p) => p.id === caller.actorId)?.name ?? 'you' };
    return people;
  };
  const person = async (raw: string): Promise<Resolution> => {
    const known = await loadPeople();
    return resolvePerson(raw, known.all, { id: caller.actorId, name: known.me });
  };
  const notAssigned = (who: Resolution & { ok: false }): string => `not assigned: ${who.reason}`;

  const request = (act: PlannedAct): ActionRequest => ({
    actionType: act.actionType,
    actorId: caller.actorId,
    actingRoleId: caller.actingRoleId,
    organizationId: caller.organizationId,
    maxClassification: caller.maxClassification,
    attestation: caller.attestation,
    targetIds: act.targetIds,
    payload: act.payload,
    ...(act.reason === undefined ? {} : { reason: act.reason }),
    idempotencyKey: `work-post-${randomUUID()}`,
    requestId,
  });

  /** One line's acts in one transaction: all of them, or none. */
  const inOneTransaction = (
    plan: (tx: Tx) => Promise<readonly PlannedAct[]>,
  ): Promise<ActionResult[]> =>
    withTransaction(deps.pool, async (tx) => {
      const acts = await plan(tx);
      const done: ActionResult[] = [];
      for (const act of acts) done.push(await deps.executeInTransaction(tx, request(act)));
      return done;
    });

  for (const line of parsed) {
    try {
      if (line.kind === 'error') throw new LineRefused(line.message);
      const warnings: string[] = [];
      if (line.kind === 'open') {
        const payload: Payload = { title: line.title };
        if (line.category !== undefined) payload['category'] = line.category;
        if (line.location !== undefined) payload['location'] = line.location;
        if (line.evidence !== undefined) payload['evidence'] = line.evidence;
        if (line.assignee !== undefined) {
          const who = await person(line.assignee);
          if (who.ok) payload['assignee'] = who.id;
          else warnings.push(notAssigned(who));
        }
        const [opened] = await inOneTransaction(async () => [
          { actionType: 'open_work_item', targetIds: [list.id], payload },
        ]);
        const ref = String(opened!.receipt?.['ref'] ?? '');
        counts.opened += 1;
        results.push({
          line: line.line,
          ok: true,
          ref,
          summary: `Opened ${ref} · ${line.category ?? 'B'} · ${truncate(line.title, ROW_TITLE_CHARS)}`,
          warnings,
        });
        continue;
      }

      // An update line: its fields and note in one update act, then its outcome, if any.
      const ref = refText(line.ref);
      const payload: Payload = {};
      const parts: string[] = [];
      let outcome: Op | undefined;
      for (const op of line.ops) {
        switch (op.op) {
          case 'assign': {
            const who = await person(op.person);
            if (who.ok) {
              payload['assignee'] = who.id;
              parts.push(`assigned ${who.name}`);
            } else if (line.ops.length === 1) {
              throw new LineRefused(who.message);
            } else {
              warnings.push(notAssigned(who));
            }
            break;
          }
          case 'category':
            payload['category'] = op.category;
            parts.push(`category ${op.category}`);
            break;
          case 'location':
            payload['location'] = op.text;
            parts.push('location set');
            break;
          case 'evidence':
            payload['evidence'] = op.text;
            parts.push('evidence set');
            break;
          case 'note':
            payload['note'] = op.text;
            parts.push('noted');
            break;
          default:
            if (OUTCOMES.has(op.op)) outcome = op;
        }
      }
      const decided = outcome;
      let already: string | undefined;
      await inOneTransaction(async (tx) => {
        await bindPrincipal(tx, caller);
        // Not found and not granted read alike, or a line would tell which items exist.
        const item = await itemStateByRef(tx, line.ref.listKey!, line.ref.number);
        if (item === undefined || !(await readGranted(tx, caller, item.id))) {
          throw new LineRefused(`No item ${ref} is visible to you.`);
        }
        already = decided === undefined ? undefined : alreadySo(decided, item, ref);
        return [
          ...(Object.keys(payload).length === 0
            ? []
            : [{ actionType: 'update_work_item', targetIds: [item.id], payload }]),
          ...(decided === undefined || already !== undefined ? [] : [outcomeAct(decided, item.id)]),
        ];
      });
      if (Object.keys(payload).length > 0) counts.updated += 1;
      const acted = already === undefined ? decided : undefined;
      if (acted?.op === 'reopen') counts.reopened += 1;
      else if (acted !== undefined) counts.closed += 1;
      const fields = parts.length === 0 ? '' : ` · ${parts.join(', ')}`;
      const summary =
        already !== undefined
          ? `${already}${fields}`
          : decided !== undefined
            ? `${outcomeSummary(decided, ref)}${fields}`
            : parts.length === 1 && parts[0] === 'noted'
              ? `Noted ${ref}`
              : `Updated ${ref} · ${parts.join(', ')}`;
      results.push({ line: line.line, ok: true, ref, summary, warnings });
    } catch (error: unknown) {
      counts.failed += 1;
      results.push({ line: line.line, ok: false, error: lineError(error, line.line, deps) });
    }
  }
  return { results, ...counts, listStatus: await listStatus(deps.pool, caller, list) };
}

/** The list after the post, in one line: what the caller can read of it, counted. */
async function listStatus(
  pool: Pool,
  caller: Caller,
  list: { readonly id: string; readonly key: string },
): Promise<string> {
  return withTransaction(pool, async (tx) => {
    await bindPrincipal(tx, caller);
    const [rows, coverage] = await Promise.all([
      itemCountRows(tx, list.id),
      readCoverage(tx, caller),
    ]);
    const open = { A: 0, B: 0, C: 0 };
    let closed = 0;
    for (const row of rows) {
      if (!reaches(coverage, row)) continue;
      if (row.state === 'open') open[row.category] += 1;
      else closed += 1;
    }
    return formatListStatus({ key: list.key, open, closed });
  });
}

function lineError(error: unknown, line: number, deps: PostDependencies): string {
  if (error instanceof LineRefused) return error.message;
  const refusal = actionRejectionBody(error);
  if (refusal !== undefined && typeof refusal.body['message'] === 'string') {
    return refusal.body['message'];
  }
  if (error instanceof PrincipalRefused) {
    return 'You could not be identified for this line; post it again.';
  }
  deps.logFault(error, line);
  return 'This line could not be applied because of a fault on the server; post it again.';
}
