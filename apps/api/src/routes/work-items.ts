/**
 * Work items over HTTP (KF-ADR-0044; the contract the CLI, the MCP tools and the web pages share).
 *
 *   GET  /work-lists                      the lists the caller may read, with counts
 *   GET  /work-lists/:key/items           ?state=open|closed|all &category=A|B|C
 *                                         &assignee=me|<uuid> &changedSince=<iso> &full=1
 *                                         (full: each row's evidence, close and latest text,
 *                                         so every item is read in one request)
 *   GET  /work-items/:ref                 one item (KEY-N or uuid), its history as sentences
 *   GET  /work-lists/:key/report          markdown, or ?format=json
 *   POST /work-lists/:key/post            { text } in the post grammar (@kf/work-post)
 *
 * Identity as on every route; the acting assignment is derived when the caller holds exactly one
 * (as the capture route derives it), so `x-kf-acting-role` is optional here and an agent acting
 * for a person needs no more than its delegated token and the organization.
 *
 * READS ARE SIDE-EFFECT FREE. They read the typed tables, the envelope and the acts, under the
 * caller's bind and the same read gate as every other read (row security, then a grant that
 * reaches the record, ADR 0027): no act is recorded, no master record is compiled or refreshed,
 * and no search index is consulted, so a change is visible to the next read with no lag. A list
 * or item the caller cannot read is 404, exactly as one that does not exist.
 *
 * Writes are the post: each line dispatched as the caller through the transactional dispatcher
 * (work-items/post.ts). Lists are created with `POST /actions/create_work_list`.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TransactionalActionDispatcher } from '@kf/actions';
import {
  IdentityRejected,
  reaches,
  readCoverage,
  readGranted,
  type ReadCoverage,
  type LiveAssignment,
} from '@kf/authorization';
import { bindPrincipal, PrincipalRefused, withTransaction, type Pool, type Tx } from '@kf/database';
import { parseWorkItemRef, WORK_LIST_KEY, workItemRef } from '@kf/work-control';
import {
  MAX_POST_CHARS,
  type Category,
  type WorkItemDetail,
  type WorkItemFullRow,
  type WorkItemRow,
  type WorkItemsResponse,
  type WorkItemState,
  type WorkListsResponse,
  type WorkPerson,
} from '@kf/work-post';
import { refuseUnidentified } from './actions/auth.js';
import type { Caller, IdentifyCaller } from './actions/contracts.js';
import { applyPost } from './work-items/post.js';
import {
  itemDetail,
  itemHistory,
  listByKey,
  listItems,
  listSummaries,
  reportRows,
  type HistoryRow,
  type ItemFilters,
  type ListRow,
} from './work-items/queries.js';
import { buildReport, latestOf, reportMarkdown } from './work-items/report.js';
import { actSentence, lastChangeSentence, type ActFacts } from './work-items/sentences.js';

export interface WorkItemRoutesOptions {
  readonly pool: Pool;
  readonly identify: IdentifyCaller;
  readonly executeInTransaction: TransactionalActionDispatcher;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;
const NOT_FOUND = { error: 'not_found' } as const;

class QueryRefused extends Error {}

const person = (id: string | null, name: string | null): WorkPerson | null =>
  id === null || name === null ? null : { id, name };

/** The caller, with the assignment derived when they hold one; the reply already sent if not. */
async function identifyFor(
  options: WorkItemRoutesOptions,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<Caller | undefined> {
  try {
    return await options.identify({
      headers: request.headers as Record<string, unknown>,
      deriveAssignment: true,
    });
  } catch (err: unknown) {
    if (err instanceof IdentityRejected && err.failure === 'assignment_ambiguous') {
      await reply.code(422).send({
        error: 'acting_assignment_ambiguous',
        message: err.message,
        assignments: (err.assignments ?? []) satisfies readonly LiveAssignment[],
      });
      return undefined;
    }
    if (err instanceof IdentityRejected && err.failure === 'no_live_assignment') {
      await reply.code(422).send({ error: 'no_live_assignment', message: err.message });
      return undefined;
    }
    await refuseUnidentified(reply, err);
    return undefined;
  }
}

/** Bind the caller; false when the database refuses them this scope, which reads as 404. */
async function bind(tx: Tx, caller: Caller): Promise<boolean> {
  try {
    await bindPrincipal(tx, caller);
    return true;
  } catch (error: unknown) {
    if (error instanceof PrincipalRefused) return false;
    throw error;
  }
}

/** A list key as typed (`soma` is SOMA), or undefined when it cannot be one. */
function listKeyOf(raw: string): string | undefined {
  const key = raw.trim().toUpperCase();
  return WORK_LIST_KEY.test(key) ? key : undefined;
}

/** The list, if the caller may read it by the one rule: row security, a grant, no subtraction. */
async function readableList(
  tx: Tx,
  caller: Caller,
  rawKey: string,
): Promise<{ list: ListRow; coverage: ReadCoverage } | undefined> {
  const key = listKeyOf(rawKey);
  if (key === undefined || !(await bind(tx, caller))) return undefined;
  const list = await listByKey(tx, key);
  if (list === undefined) return undefined;
  const coverage = await readCoverage(tx, caller);
  return reaches(coverage, list) ? { list, coverage } : undefined;
}

/** `full=1` (or true) asks for every row's evidence, close and latest text; `0` or absent not. */
function fullOf(query: Record<string, unknown>): boolean {
  const value = query['full'];
  if (value === undefined) return false;
  if (typeof value !== 'string') throw new QueryRefused('full is given more than once.');
  const word = value.trim().toLowerCase();
  if (word === '1' || word === 'true') return true;
  if (word === '0' || word === 'false') return false;
  throw new QueryRefused('full is 1 or 0.');
}

function filtersOf(query: Record<string, unknown>, caller: Caller): ItemFilters {
  const one = (name: string): string | undefined => {
    const value = query[name];
    if (value === undefined) return undefined;
    if (typeof value !== 'string') throw new QueryRefused(`${name} is given more than once.`);
    return value.trim();
  };
  const known = new Set(['state', 'category', 'assignee', 'changedSince', 'full']);
  for (const name of Object.keys(query)) {
    if (!known.has(name)) {
      throw new QueryRefused(
        `${name} is not a filter here; filters are state, category, assignee and changedSince ` +
          '(and full=1).',
      );
    }
  }
  const filters: { -readonly [K in keyof ItemFilters]: ItemFilters[K] } = {};
  const state = one('state')?.toLowerCase();
  if (state !== undefined && state !== 'all') {
    if (state !== 'open' && state !== 'closed') {
      throw new QueryRefused('state is open, closed or all.');
    }
    filters.state = state as WorkItemState;
  }
  const category = one('category')?.toUpperCase();
  if (category !== undefined) {
    if (!['A', 'B', 'C'].includes(category)) throw new QueryRefused('category is A, B or C.');
    filters.category = category as Category;
  }
  const assignee = one('assignee');
  if (assignee !== undefined) {
    if (assignee.toLowerCase() === 'me') filters.assigneeId = caller.actorId;
    else if (UUID.test(assignee)) filters.assigneeId = assignee;
    else throw new QueryRefused('assignee is me or the id of a person.');
  }
  const changedSince = one('changedSince');
  if (changedSince !== undefined) {
    if (!ISO_INSTANT.test(changedSince) || Number.isNaN(Date.parse(changedSince))) {
      throw new QueryRefused('changedSince is an ISO-8601 time, such as a cursor this answered.');
    }
    filters.changedSince = changedSince;
  }
  return filters;
}

function historyFacts(row: HistoryRow, key: string): ActFacts {
  const parameters = row.parameters ?? {};
  const raw = parameters['duplicate_of'];
  let duplicateRef: string | null = null;
  if (row.duplicate_key !== null && row.duplicate_number !== null) {
    duplicateRef = workItemRef(row.duplicate_key, row.duplicate_number);
  } else if (typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw.trim()))) {
    duplicateRef = `${key}-${String(raw).trim()}`;
  } else if (typeof raw === 'string' && parseWorkItemRef(raw.toUpperCase()) !== undefined) {
    duplicateRef = raw.trim().toUpperCase();
  }
  return {
    actionType: row.action_type,
    actorName: row.actor_name,
    parameters,
    reason: row.reason,
    agent: row.agent_participation,
    assigneeName: row.assignee_name,
    duplicateRef,
  };
}

export function registerWorkItemRoutes(app: FastifyInstance, options: WorkItemRoutesOptions): void {
  app.get('/work-lists', async (request, reply) => {
    const caller = await identifyFor(options, request, reply);
    if (caller === undefined) return reply;
    return withTransaction(options.pool, async (tx) => {
      if (!(await bind(tx, caller))) return reply.send({ lists: [] });
      const [rows, coverage] = await Promise.all([
        listSummaries(tx, caller.actorId),
        readCoverage(tx, caller),
      ]);
      const body: WorkListsResponse = {
        lists: rows
          .filter((row) => reaches(coverage, row))
          .map((row) => ({
            key: row.key,
            title: row.title,
            classification: row.classification,
            open: row.open,
            closed: row.closed,
            independentClose: row.independent_close,
            changedAt: new Date(row.changed_at).toISOString(),
          })),
      };
      return reply.send(body);
    });
  });

  app.get<{ Params: { key: string }; Querystring: Record<string, unknown> }>(
    '/work-lists/:key/items',
    async (request, reply) => {
      const caller = await identifyFor(options, request, reply);
      if (caller === undefined) return reply;
      let filters: ItemFilters;
      let full: boolean;
      try {
        filters = filtersOf(request.query, caller);
        full = fullOf(request.query);
      } catch (err: unknown) {
        if (err instanceof QueryRefused) {
          return reply.code(400).send({ error: 'invalid_query', message: err.message });
        }
        throw err;
      }
      return withTransaction(options.pool, async (tx) => {
        const readable = await readableList(tx, caller, request.params.key);
        if (readable === undefined) return reply.code(404).send(NOT_FOUND);
        const { list, coverage } = readable;
        const rows = (await listItems(tx, list.id, filters, full)).filter((row) =>
          reaches(coverage, row),
        );
        // The newest change answered; with nothing newer, what was asked (or the list's own).
        // Every row is newer than changedSince, so the newest row is never older than it.
        const newest = rows.reduce(
          (max, row) => (row.changed_at_exact > max ? row.changed_at_exact : max),
          '',
        );
        const cursor = newest !== '' ? newest : (filters.changedSince ?? list.changed_at_exact);
        const items: WorkItemRow[] = rows.map((row) => {
          const short: WorkItemRow = {
            ref: workItemRef(list.key, row.number),
            number: row.number,
            title: row.title,
            category: row.category,
            state: row.state,
            resolution: row.resolution,
            location: row.location,
            assignee: person(row.assignee_id, row.assignee_name),
            filedBy: person(row.filed_by_id, row.filed_by_name),
            changedAt: new Date(row.changed_at).toISOString(),
            lastChange:
              row.last_act === null
                ? ''
                : lastChangeSentence({
                    actionType: row.last_act,
                    actorName: row.last_actor_name,
                    parameters: row.last_parameters ?? {},
                    reason: row.last_reason,
                    agent: row.last_agent,
                    assigneeName: row.last_assignee_name,
                    duplicateRef:
                      row.duplicate_number === null
                        ? null
                        : workItemRef(list.key, row.duplicate_number),
                  }),
          };
          if (!full) return short;
          const whole: WorkItemFullRow = {
            ...short,
            evidence: row.evidence ?? null,
            closingEvidence: row.closing_evidence ?? null,
            closingReason: row.closing_reason ?? null,
            duplicateOf:
              row.duplicate_number === null ? null : workItemRef(list.key, row.duplicate_number),
            closedBy: person(row.closed_by_id ?? null, row.closed_by_name ?? null),
            latest: latestOf(row),
          };
          return whole;
        });
        const body: WorkItemsResponse = {
          list: { key: list.key, title: list.title },
          cursor,
          items,
        };
        return reply.send(body);
      });
    },
  );

  app.get<{ Params: { ref: string } }>('/work-items/:ref', async (request, reply) => {
    const caller = await identifyFor(options, request, reply);
    if (caller === undefined) return reply;
    const raw = request.params.ref.trim();
    const parsed = UUID.test(raw) ? { id: raw.toLowerCase() } : parseWorkItemRef(raw.toUpperCase());
    if (parsed === undefined) return reply.code(404).send(NOT_FOUND);
    return withTransaction(options.pool, async (tx) => {
      if (!(await bind(tx, caller))) return reply.code(404).send(NOT_FOUND);
      const row = await itemDetail(tx, parsed);
      if (row === undefined || !(await readGranted(tx, caller, row.id))) {
        return reply.code(404).send(NOT_FOUND);
      }
      const ref = workItemRef(row.key, row.number);
      const history = await itemHistory(tx, row.id);
      const independent =
        row.independent_close.includes(row.category) && row.filed_by_id === caller.actorId;
      const closeBlockedReason =
        row.state !== 'open'
          ? `${ref} is closed (${row.resolution ?? 'closed'}); reopen it first.`
          : independent
            ? `Category ${row.category} needs someone other than ${row.filed_by_name ?? 'its filer'} ` +
              'to close it as fixed.'
            : null;
      const body: WorkItemDetail = {
        ref,
        list: { key: row.key, title: row.list_title },
        number: row.number,
        title: row.title,
        body: row.body,
        category: row.category,
        state: row.state,
        resolution: row.resolution,
        location: row.location,
        evidence: row.evidence,
        closingEvidence: row.closing_evidence,
        closingReason: row.closing_reason,
        duplicateOf:
          row.duplicate_number === null ? null : workItemRef(row.key, row.duplicate_number),
        assignee: person(row.assignee_id, row.assignee_name),
        filedBy: person(row.filed_by_id, row.filed_by_name),
        closedBy: person(row.closed_by_id, row.closed_by_name),
        closedAt: row.closed_at === null ? null : new Date(row.closed_at).toISOString(),
        createdAt: new Date(row.created_at).toISOString(),
        changedAt: new Date(row.changed_at).toISOString(),
        history: history.map((entry) => ({
          at: new Date(entry.recorded_at).toISOString(),
          actor: person(entry.actor_id, entry.actor_name),
          act: entry.action_type,
          sentence: actSentence(historyFacts(entry, row.key)),
        })),
        canClose: closeBlockedReason === null,
        closeBlockedReason,
      };
      return reply.send(body);
    });
  });

  app.get<{ Params: { key: string }; Querystring: { format?: string } }>(
    '/work-lists/:key/report',
    async (request, reply) => {
      const caller = await identifyFor(options, request, reply);
      if (caller === undefined) return reply;
      const format = request.query.format ?? 'markdown';
      if (format !== 'markdown' && format !== 'json') {
        return reply
          .code(400)
          .send({ error: 'invalid_query', message: 'format is markdown (the default) or json.' });
      }
      return withTransaction(options.pool, async (tx) => {
        const readable = await readableList(tx, caller, request.params.key);
        if (readable === undefined) return reply.code(404).send(NOT_FOUND);
        const { list, coverage } = readable;
        const rows = (await reportRows(tx, list.id)).filter((row) => reaches(coverage, row));
        const report = buildReport(list, rows, new Date());
        if (format === 'json') return reply.send(report);
        return reply.type('text/markdown; charset=utf-8').send(reportMarkdown(report));
      });
    },
  );

  app.post<{ Params: { key: string } }>('/work-lists/:key/post', async (request, reply) => {
    const body = request.body;
    const text =
      typeof body === 'object' && body !== null && !Array.isArray(body)
        ? (body as Record<string, unknown>)['text']
        : undefined;
    if (typeof text !== 'string') {
      return reply
        .code(400)
        .send({ error: 'invalid_body', message: 'The body is { "text": "<one line per item>" }.' });
    }
    const extra = Object.keys(body as Record<string, unknown>).filter((name) => name !== 'text');
    if (extra.length > 0) {
      return reply.code(400).send({
        error: 'invalid_body',
        message: `A post carries only text; not accepted: ${extra.join(', ')}.`,
      });
    }
    if (text.length > MAX_POST_CHARS) {
      return reply.code(400).send({
        error: 'invalid_body',
        message:
          `This post is ${text.length.toLocaleString('en')} characters; the most is ` +
          `${MAX_POST_CHARS.toLocaleString('en')}. Post it in parts.`,
      });
    }
    const caller = await identifyFor(options, request, reply);
    if (caller === undefined) return reply;
    const list = await withTransaction(options.pool, async (tx) => {
      const readable = await readableList(tx, caller, request.params.key);
      return readable?.list;
    });
    if (list === undefined) return reply.code(404).send(NOT_FOUND);
    const answer = await applyPost(
      {
        pool: options.pool,
        executeInTransaction: options.executeInTransaction,
        logFault: (err, line) => request.log.error({ err, line }, 'a posted line failed'),
      },
      caller,
      { id: list.id, key: list.key },
      text,
      String(request.id),
    );
    return reply.send(answer);
  });
}
