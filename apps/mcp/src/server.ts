/**
 * The KF MCP server: thirteen tools, one closed list of acts, no authority of its own
 * (ADR 0040 decisions 1, 5 and 6; SAS §24B, §82; KF-SAS-RQ-020, RQ-150, RQ-263 to RQ-266).
 *
 * READ, as the person reads (every answer is the API's, under their grants and row security,
 * each record labelled verified or unverified as every other read labels it, KF-SAS-RQ-229):
 *
 *   search            fused, lexical and semantic rankings, and how many matches were withheld
 *   read_record       one record's Object View
 *   master_record     the person's master record (their scope, compiled)
 *   context_retrieve  the context source's retrieval (SourceRefs, no text)
 *   context_read      one SourceRef's text, re-checked against current authority
 *   list_needs_you    what waits on the person
 *
 * WRITE, through a closed list (`AGENT_ACTS` in @kf/domain): no tool takes an act type outside
 * it, and none reaches a general write.
 *
 *   list_actions      the acts this agent may write, and how each lands
 *   draft_act         the form a person would fill for one of them, filled; writes nothing
 *   submit_act        writes it: a `submit` act is performed for the person and lands UNVERIFIED
 *                     (unless a verification policy in force verifies it, which the answer
 *                     names); a `propose` act is institutional, so it is proposed and waits in the
 *                     person's Needs you
 *
 * WORK ITEMS (KF-ADR-0044), thin wrappers over the work-item routes, answering in the same short
 * lines `kf items` prints rather than JSON, because tokens are an agent's main cost:
 *
 *   items             a list's items, one line each (and a cursor for changedSince); with full,
 *                     every item with its location, evidence, close and latest note, in one call
 *   item              one item and its history
 *   items_post        many operations in one call, in the post grammar (@kf/work-post): file,
 *                     assign, note, close and reopen, each line its own act of the person's, with
 *                     this agent's participation — the four item acts on the closed list
 *   items_report      the list's status, written for a newcomer (markdown)
 *
 * Nothing here can verify, confirm a proposal, set a verification policy or perform an
 * institutional act. The API refuses an agent's token each of those by name, and the database
 * refuses them again (KF-AGENT-001, KF-AGENT-002). The log carries tool names, outcomes and
 * refusal codes, never record content or a token.
 */

import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { AGENT_ACT_NAMES, AGENT_ACTS, agentAct, draftAgentAct, type AgentAct } from '@kf/domain';
// The submit subpath only: the MCP server shares the in-app agent's landing of a draft, and never
// loads its model backends.
import { submitDraft } from '@kf/agent/submit';
import {
  HELP_TEXT,
  formatItemDetail,
  formatItemFull,
  formatItemLine,
  formatListLine,
  formatPostResults,
  type PostResponse,
  type WorkItemDetail,
  type WorkItemsFullResponse,
  type WorkItemsResponse,
  type WorkListsResponse,
} from '@kf/work-post';
import type { ApiAnswer, FabricApi } from './api.js';

export const SERVER_NAME = 'knowledge-fabric';
export const SERVER_VERSION = '0.1.0';

/** The tool names, closed. A test pins this list. */
export const KF_MCP_TOOLS = [
  'search',
  'read_record',
  'master_record',
  'context_retrieve',
  'context_read',
  'list_actions',
  'draft_act',
  'submit_act',
  'list_needs_you',
  'items',
  'item',
  'items_post',
  'items_report',
] as const;

/** An answer the agent's context can hold; a longer one says where the rest is. */
const MAX_ANSWER_CHARACTERS = 200_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GESTURE = /^[A-Za-z0-9._:-]{8,48}$/;
const LIST_KEY = /^[A-Za-z][A-Za-z0-9]{1,9}$/;
const ITEM_REF =
  /^([A-Za-z][A-Za-z0-9]{1,9}-[1-9][0-9]{0,8}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export interface Log {
  (entry: {
    tool: string;
    outcome: 'ok' | 'refused' | 'error';
    status?: number;
    code?: string;
  }): void;
}

const stderrLog: Log = (entry) => {
  process.stderr.write(`${JSON.stringify({ service: 'kf-mcp', ...entry })}\n`);
};

interface ToolResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function text(value: unknown): string {
  const json = JSON.stringify(value, null, 2);
  return json.length <= MAX_ANSWER_CHARACTERS
    ? json
    : `${json.slice(0, MAX_ANSWER_CHARACTERS)}\n… truncated at ${String(MAX_ANSWER_CHARACTERS)} ` +
        'characters; narrow the request (search, then read_record one record)';
}

function ok(value: unknown): ToolResult {
  return {
    content: [{ type: 'text', text: text(value) }],
    ...(typeof value === 'object' && value !== null && !Array.isArray(value)
      ? { structuredContent: value as Record<string, unknown> }
      : {}),
  };
}

function refused(value: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: 'text', text: text(value) }],
    structuredContent: value,
    isError: true,
  };
}

function codeOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const error = (body as Record<string, unknown>)['error'];
  return typeof error === 'string' ? error : undefined;
}

/** Map one API answer to a tool result: 2xx is the answer, anything else the API's refusal. */
function answer(log: Log, tool: string, response: ApiAnswer): ToolResult {
  if (response.status >= 200 && response.status < 300) {
    log({ tool, outcome: 'ok', status: response.status });
    return ok(response.body);
  }
  const code = codeOf(response.body);
  log({
    tool,
    outcome: response.status >= 500 ? 'error' : 'refused',
    status: response.status,
    ...(code === undefined ? {} : { code }),
  });
  return refused({
    status: response.status,
    refusal: response.body,
  });
}

/** A work-item answer: the compact text itself, no JSON around it. */
function lines(log: Log, tool: string, text: string, isError = false): ToolResult {
  log({ tool, outcome: isError ? 'refused' : 'ok' });
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

/** A refused work-item call in one line: status, code and the API's sentence. */
function refusedLine(log: Log, tool: string, response: ApiAnswer, what: string): ToolResult {
  const body =
    typeof response.body === 'object' && response.body !== null
      ? (response.body as Record<string, unknown>)
      : {};
  const code = codeOf(body) ?? 'error';
  const message =
    response.status === 404
      ? `No ${what} is visible to your person.`
      : typeof body['message'] === 'string'
        ? body['message']
        : '';
  log({
    tool,
    outcome: response.status >= 500 ? 'error' : 'refused',
    status: response.status,
    code,
  });
  return {
    content: [
      { type: 'text', text: `${String(response.status)} ${code}${message ? `: ${message}` : ''}` },
    ],
    isError: true,
  };
}

function catalogEntry(entry: AgentAct) {
  return {
    act: entry.act,
    disposition: entry.disposition,
    title: entry.title,
    description: entry.description,
    targets: entry.targets,
    ...(entry.targetKind === undefined ? {} : { targetKind: entry.targetKind }),
    ...(entry.creates === undefined ? {} : { creates: entry.creates }),
    reasonRequired: entry.reasonRequired,
    fields: entry.fields,
    lands:
      entry.disposition === 'submit'
        ? 'performed for your person, recorded with this agent’s participation, UNVERIFIED until ' +
          'a person with authority verifies it (or a verification policy in force does)'
        : 'institutional: proposed only; it waits in your person’s Needs you and only they perform it',
  };
}

const actSchema = z.enum(AGENT_ACT_NAMES as [string, ...string[]]);
const writeInput = z.object({
  act: actSchema.describe('One act from list_actions; there is no other way to write'),
  targetIds: z
    .array(z.string().regex(UUID))
    .max(1)
    .optional()
    .describe('The one record it acts on, for an act with targets "one"'),
  fields: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('The form’s fields, by name, as list_actions describes them'),
  reason: z.string().max(4000).optional().describe('Why — required where the act requires it'),
});

/** Build the server over one person's API client. Tools are registered once, here. */
export function createKfMcpServer(api: FabricApi, log: Log = stderrLog): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'Knowledge Fabric, for the person whose delegated token this server holds. Reads return ' +
        'only what that person may read, each record labelled verified or UNVERIFIED. Writes go ' +
        'through a closed list of acts (list_actions): what you submit is recorded as the ' +
        'person’s act with your participation and is UNVERIFIED until someone with authority ' +
        'verifies it; institutional acts can only be proposed, and wait for the person. Show the ' +
        'person a draft (draft_act) before you submit it.',
    },
  );

  server.registerTool(
    'search',
    {
      title: 'Search the record',
      description:
        'Search what the person may read: the fused ranking first, the lexical and semantic ' +
        'rankings it came from, and withheldCount — how many matches within their clearance no ' +
        'grant of theirs reaches (ADR 0037).',
      inputSchema: z.object({
        query: z.string().min(1).max(512),
        limit: z.number().int().min(1).max(50).optional(),
        objectType: z
          .string()
          .regex(/^[a-z][a-z0-9_]{0,62}$/)
          .optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, limit, objectType }) =>
      answer(
        log,
        'search',
        await api.call('GET', '/search', {
          query: {
            q: query,
            limit: String(limit ?? 10),
            ...(objectType === undefined ? {} : { objectType }),
          },
        }),
      ),
  );

  server.registerTool(
    'read_record',
    {
      title: 'Read one record',
      description:
        'One record as the person’s Object View shows it, with its verification label. A record ' +
        'they may not read is not found, whether or not it exists. When their master record is ' +
        'out of date this compiles it first, which is recorded as their act with your ' +
        'participation.',
      inputSchema: z.object({ id: z.string().regex(UUID) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const path = `/objects/${encodeURIComponent(id)}`;
      const first = await api.call('GET', path);
      // A view reads over the person's master record. Stale, the API's way forward is the refresh,
      // which compiles it — a recorded act of the person, with this agent's participation.
      if (first.status === 409 && codeOf(first.body) === 'master_record_stale') {
        return answer(log, 'read_record', await api.call('POST', `${path}/refresh`));
      }
      return answer(log, 'read_record', first);
    },
  );

  server.registerTool(
    'master_record',
    {
      title: 'The person’s master record',
      description:
        'The person’s scope, compiled: every record their grants reach, sectioned, each labelled. ' +
        'Large; prefer search and read_record for one question.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => answer(log, 'master_record', await api.call('GET', '/master-record')),
  );

  server.registerTool(
    'context_retrieve',
    {
      title: 'Retrieve context references',
      description:
        'The context source’s retrieval: SourceRefs for the records most relevant to a query, ' +
        'under the person’s current authority. Read each with context_read.',
      inputSchema: z.object({
        query: z.string().min(1).max(512),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, limit }) =>
      answer(
        log,
        'context_retrieve',
        await api.call('POST', '/context-source/retrieve', {
          body: { query, limit: limit ?? 10 },
        }),
      ),
  );

  server.registerTool(
    'context_read',
    {
      title: 'Read one context reference',
      description:
        'The text of one SourceRef from context_retrieve, re-checked against the person’s current ' +
        'authority and the revision named; a moved or withdrawn record is refused.',
      inputSchema: z.object({
        record: z.string().regex(UUID),
        revision: z.string().min(1).max(128),
        digest: z.string().min(1).max(128),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ record, revision, digest }) =>
      answer(
        log,
        'context_read',
        await api.call('POST', '/context-source/read', {
          body: { adapter: 'knowledge-fabric', record, revision, digest },
        }),
      ),
  );

  server.registerTool(
    'list_needs_you',
    {
      title: 'What waits on the person',
      description:
        'Unverified records the person may verify, what their agents submitted that waits for ' +
        'someone else, and institutional acts proposed for them. Only the person answers these, in ' +
        'the web application; this agent cannot verify or confirm.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => answer(log, 'list_needs_you', await api.call('GET', '/needs-you')),
  );

  server.registerTool(
    'list_actions',
    {
      title: 'What this agent may write',
      description:
        'The closed list of acts this agent may write for the person, the fields a person would ' +
        'fill for each, and how each lands (submitted unverified, or proposed). With recordId, ' +
        'also the transitions that record’s state allows the person.',
      inputSchema: z.object({ recordId: z.string().regex(UUID).optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ recordId }) => {
      const catalog = AGENT_ACTS.map(catalogEntry);
      if (recordId === undefined) {
        log({ tool: 'list_actions', outcome: 'ok' });
        return ok({ acts: catalog });
      }
      const response = await api.call(
        'GET',
        `/objects/${encodeURIComponent(recordId)}/available-actions`,
      );
      if (response.status !== 200) return answer(log, 'list_actions', response);
      const available = response.body as { actions?: { actionType: string }[] };
      const allowed = new Set((available.actions ?? []).map((a) => a.actionType));
      log({ tool: 'list_actions', outcome: 'ok', status: 200 });
      return ok({
        recordId,
        acts: catalog.filter((entry) => entry.targets === 'none' || allowed.has(entry.act)),
        stateAllows: available.actions ?? [],
      });
    },
  );

  server.registerTool(
    'draft_act',
    {
      title: 'Draft an act for the person',
      description:
        'The form a person would fill for one act, filled with your values, and what is missing. ' +
        'Writes nothing. Show it to the person before submit_act.',
      inputSchema: writeInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ act, targetIds, fields, reason }) => {
      const entry = agentAct(act)!;
      const draft = draftAgentAct(entry, {
        ...(targetIds === undefined ? {} : { targetIds }),
        ...(fields === undefined ? {} : { fields }),
        ...(reason === undefined ? {} : { reason }),
      });
      log({ tool: 'draft_act', outcome: 'ok' });
      return ok({ draft, lands: catalogEntry(entry).lands });
    },
  );

  server.registerTool(
    'submit_act',
    {
      title: 'Submit an act for the person',
      description:
        'Write one act from the closed list for the person. A submitted act is recorded as their ' +
        'act with your participation and is UNVERIFIED until someone with authority verifies it ' +
        '(the answer names a verification policy if one verified it on arrival). An institutional ' +
        'act is only proposed: it waits in the person’s Needs you.',
      inputSchema: writeInput.extend({
        idempotencyKey: z
          .string()
          .regex(GESTURE)
          .optional()
          .describe('Retry the same submission with the same key and it replays, never repeats'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ act, targetIds, fields, reason, idempotencyKey }) => {
      // One landing for both agent surfaces (@kf/agent submitDraft): the draft is rebuilt from
      // the fields, a submit act is performed and read back for its verification, and an
      // institutional act is only proposed. What follows is this surface's wording.
      const outcome = await submitDraft(api, {
        act,
        ...(targetIds === undefined ? {} : { targetIds }),
        ...(fields === undefined ? {} : { fields }),
        ...(reason === undefined ? {} : { reason }),
        idempotencyKey: idempotencyKey ?? `mcp-${randomUUID()}`,
        proposer: 'an agent',
      });
      if (outcome.disposition === 'refused') {
        if (outcome.code === 'draft_incomplete') {
          log({ tool: 'submit_act', outcome: 'refused', code: 'draft_incomplete' });
          return refused({
            error: 'draft_incomplete',
            problems: outcome.problems ?? [],
            draft: outcome.draft,
          });
        }
        log({
          tool: 'submit_act',
          outcome: outcome.status >= 500 ? 'error' : 'refused',
          status: outcome.status,
          code: outcome.code,
        });
        return refused({ status: outcome.status, refusal: outcome.body ?? null });
      }
      if (outcome.disposition === 'proposed') {
        log({ tool: 'submit_act', outcome: 'ok', status: 200 });
        return ok({
          disposition: 'proposed',
          act: outcome.act,
          proposalId: outcome.proposalId,
          performed: false,
          message:
            `${outcome.act} is institutional, so it was proposed, not performed. It waits in your ` +
            'person’s Needs you; only they can perform it.',
        });
      }
      log({ tool: 'submit_act', outcome: 'ok', status: 200 });
      return ok({
        disposition: 'submitted',
        act: outcome.act,
        actionId: outcome.actionId,
        replayed: outcome.replayed,
        recordIds: outcome.recordIds,
        verification: outcome.verification,
        message:
          'Recorded as your person’s act with this agent’s participation. It is UNVERIFIED until ' +
          'someone with authority verifies it, unless the verification above names a policy.',
      });
    },
  );

  // ── Work items (KF-ADR-0044) ───────────────────────────────────────────────────────────────

  const listKey = z.string().regex(LIST_KEY).describe('The list key, such as SOMA');

  server.registerTool(
    'items',
    {
      title: 'Work items on a list',
      description:
        'A work list, one line per item: KEY-N, category, state, title, @assignee, last change. ' +
        'full: true reads EVERYTHING in this one call: each item with at:, ev:, how it was closed ' +
        '(by whom, on what evidence) and its latest note; use it instead of reading items one ' +
        'by one. Without key: your only list, or the lists to choose from. The last line is a ' +
        'cursor; pass it as changedSince to see only what changed since.',
      inputSchema: z.object({
        key: listKey.optional(),
        state: z.enum(['open', 'closed', 'all']).optional(),
        changedSince: z.string().min(10).max(40).optional(),
        full: z.boolean().optional().describe('Every item with location, evidence, close, latest'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ key, state, changedSince, full }) => {
      let chosen = key?.toUpperCase();
      if (chosen === undefined) {
        const response = await api.call('GET', '/work-lists');
        if (response.status !== 200) return refusedLine(log, 'items', response, 'list');
        const readable = (response.body as WorkListsResponse).lists;
        if (readable.length !== 1) {
          return lines(
            log,
            'items',
            readable.length === 0
              ? 'No work list is visible to your person.'
              : `Pass key; the lists:\n${readable.map((l) => formatListLine(l)).join('\n')}`,
          );
        }
        chosen = readable[0]!.key;
      }
      const response = await api.call('GET', `/work-lists/${chosen}/items`, {
        query: {
          ...(state === undefined ? {} : { state }),
          ...(changedSince === undefined ? {} : { changedSince }),
          ...(full === true ? { full: '1' } : {}),
        },
      });
      if (response.status !== 200) return refusedLine(log, 'items', response, `list ${chosen}`);
      const body = response.body as WorkItemsResponse;
      const rows =
        full === true
          ? (body as WorkItemsFullResponse).items.map(formatItemFull)
          : body.items.map(formatItemLine);
      return lines(
        log,
        'items',
        [...(rows.length === 0 ? [`${chosen}: no items.`] : rows), `cursor ${body.cursor}`].join(
          '\n',
        ),
      );
    },
  );

  server.registerTool(
    'item',
    {
      title: 'One work item',
      description: 'One work item (KEY-N) with its fields and its history as sentences.',
      inputSchema: z.object({ ref: z.string().regex(ITEM_REF).describe('KEY-N, such as SOMA-3') }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ ref }) => {
      const response = await api.call(
        'GET',
        `/work-items/${encodeURIComponent(ref.toUpperCase())}`,
      );
      if (response.status !== 200) return refusedLine(log, 'item', response, `item ${ref}`);
      return lines(log, 'item', formatItemDetail(response.body as WorkItemDetail));
    },
  );

  server.registerTool(
    'items_post',
    {
      title: 'Post to a work list',
      description:
        'File, assign, note, close or reopen work items: one operation per line, many lines in ' +
        'one call, each its own act of your person (with your participation). Answers one line ' +
        'per input line, ok or the reason it was refused; a bad line never blocks the others. ' +
        'The last line is the list after the post (open by category, closed): no need to read ' +
        'the list again.\n' +
        HELP_TEXT,
      inputSchema: z.object({
        key: listKey,
        text: z.string().min(1).max(64_000).describe('The lines'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ key, text }) => {
      const response = await api.call('POST', `/work-lists/${key.toUpperCase()}/post`, {
        body: { text },
      });
      if (response.status !== 200) return refusedLine(log, 'items_post', response, `list ${key}`);
      const body = response.body as PostResponse;
      return lines(
        log,
        'items_post',
        formatPostResults(text, body),
        body.failed > 0 && body.failed === body.results.length,
      );
    },
  );

  server.registerTool(
    'items_report',
    {
      title: 'Work list status',
      description:
        'The status of a work list in one call, as markdown: counts, open items by category ' +
        'with location, evidence and latest note, closed items with their evidence.',
      inputSchema: z.object({ key: listKey }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ key }) => {
      const response = await api.call('GET', `/work-lists/${key.toUpperCase()}/report`);
      if (response.status !== 200) {
        return refusedLine(log, 'items_report', response, `list ${key}`);
      }
      return lines(log, 'items_report', typeof response.body === 'string' ? response.body : '');
    },
  );

  return server;
}
