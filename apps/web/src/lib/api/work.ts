import {
  apiBaseUrl,
  callerHeaders,
  decodeSuccessfulResponse,
  get,
  parseResponse,
  type Caller,
} from './client';
import { nonNegativeInteger, nullableString, record } from './validation';

/**
 * Work lists and work items, as the API states them (KF-ADR-0044; the HTTP contract the API, CLI,
 * MCP tools and these pages share). Every read is side-effect free and reads typed tables, so a
 * page that shows a list or an item records nothing and never waits on a compiled master record.
 * Every write is one request to `POST /work-lists/:key/post` with lines of the post grammar
 * (`@kf/work-post`), so the web applies exactly the rules the CLI and an agent meet. A list is
 * created with the generic act route (`create_work_list`).
 *
 * People are `{ id, name }`, or null where the reader cannot see that person; a page writes
 * "Someone" for null and never shows the id.
 */

export type WorkCategory = 'A' | 'B' | 'C';
export type WorkState = 'open' | 'closed';
export type WorkResolution = 'fixed' | 'duplicate' | 'withdrawn' | 'wont_fix';

export const WORK_CATEGORIES: readonly WorkCategory[] = ['A', 'B', 'C'];
const RESOLUTIONS: readonly WorkResolution[] = ['fixed', 'duplicate', 'withdrawn', 'wont_fix'];

/** A list key: two to ten capital letters or digits, starting with a letter. */
export const WORK_LIST_KEY = /^[A-Z][A-Z0-9]{1,9}$/;

export interface WorkPerson {
  readonly id: string;
  readonly name: string;
}

export interface WorkListSummary {
  readonly key: string;
  readonly title: string;
  readonly classification: string;
  readonly open: number;
  readonly closed: number;
  readonly independentClose: readonly WorkCategory[];
  readonly changedAt: string | null;
}

export interface WorkItemRow {
  readonly ref: string;
  readonly number: number;
  readonly title: string;
  readonly category: WorkCategory;
  readonly state: WorkState;
  readonly resolution: WorkResolution | null;
  readonly location: string | null;
  readonly assignee: WorkPerson | null;
  readonly filedBy: WorkPerson | null;
  readonly changedAt: string | null;
  readonly lastChange: string | null;
}

export interface WorkItemsPage {
  readonly list: { readonly key: string; readonly title: string };
  readonly cursor: string | null;
  readonly items: readonly WorkItemRow[];
}

export interface WorkHistoryEntry {
  readonly at: string;
  readonly actor: WorkPerson | null;
  readonly act: string;
  readonly sentence: string;
}

export interface WorkItemDetail {
  readonly ref: string;
  readonly list: { readonly key: string; readonly title: string };
  readonly number: number;
  readonly title: string;
  readonly body: string | null;
  readonly category: WorkCategory;
  readonly state: WorkState;
  readonly resolution: WorkResolution | null;
  readonly location: string | null;
  readonly evidence: string | null;
  readonly closingEvidence: string | null;
  readonly closingReason: string | null;
  readonly duplicateOf: string | null;
  readonly assignee: WorkPerson | null;
  readonly filedBy: WorkPerson | null;
  readonly closedBy: WorkPerson | null;
  readonly closedAt: string | null;
  readonly createdAt: string | null;
  readonly changedAt: string | null;
  readonly history: readonly WorkHistoryEntry[];
  readonly canClose: boolean;
  readonly closeBlockedReason: string | null;
}

export interface WorkPostResult {
  readonly line: number;
  readonly ok: boolean;
  readonly ref: string | null;
  readonly summary: string | null;
  readonly error: string | null;
}

export interface WorkPostOutcome {
  readonly results: readonly WorkPostResult[];
  readonly opened: number;
  readonly updated: number;
  readonly closed: number;
  readonly reopened: number;
  readonly failed: number;
}

function broken(what: string): never {
  throw new Error(`${what} did not match the work-items contract`);
}

function str(value: unknown, what: string): string {
  if (typeof value !== 'string') broken(what);
  return value;
}

function optionalText(value: unknown, what: string): string | null {
  if (value === undefined) return null;
  if (!nullableString(value)) broken(what);
  return value;
}

function category(value: unknown, what: string): WorkCategory {
  if (!WORK_CATEGORIES.includes(value as WorkCategory)) broken(what);
  return value as WorkCategory;
}

function state(value: unknown, what: string): WorkState {
  if (value !== 'open' && value !== 'closed') broken(what);
  return value;
}

function resolution(value: unknown, what: string): WorkResolution | null {
  if (value === null || value === undefined) return null;
  if (!RESOLUTIONS.includes(value as WorkResolution)) broken(what);
  return value as WorkResolution;
}

function person(value: unknown, what: string): WorkPerson | null {
  if (value === null || value === undefined) return null;
  const p = record(value);
  if (p === undefined || typeof p['id'] !== 'string' || typeof p['name'] !== 'string') broken(what);
  return { id: p['id'], name: p['name'] };
}

function listRef(value: unknown, what: string): { key: string; title: string } {
  const l = record(value);
  if (l === undefined) broken(what);
  return { key: str(l['key'], `${what}.key`), title: str(l['title'], `${what}.title`) };
}

function count(value: unknown, what: string): number {
  if (!nonNegativeInteger(value)) broken(what);
  return value;
}

export function parseWorkLists(value: unknown): readonly WorkListSummary[] {
  const body = record(value);
  const lists = body?.['lists'];
  if (!Array.isArray(lists)) broken('work lists');
  return lists.map((entry: unknown, index) => {
    const l = record(entry);
    const at = `work list ${String(index)}`;
    if (l === undefined) broken(at);
    const independent = l['independentClose'];
    if (independent !== undefined && !Array.isArray(independent)) broken(`${at}.independentClose`);
    return {
      key: str(l['key'], `${at}.key`),
      title: str(l['title'], `${at}.title`),
      classification: str(l['classification'], `${at}.classification`),
      open: count(l['open'], `${at}.open`),
      closed: count(l['closed'], `${at}.closed`),
      independentClose: (independent ?? []).map((c: unknown) =>
        category(c, `${at}.independentClose`),
      ),
      changedAt: optionalText(l['changedAt'], `${at}.changedAt`),
    };
  });
}

function parseRow(entry: unknown, index: number): WorkItemRow {
  const at = `work item row ${String(index)}`;
  const i = record(entry);
  if (i === undefined) broken(at);
  const number = i['number'];
  if (!nonNegativeInteger(number) || number < 1) broken(`${at}.number`);
  return {
    ref: str(i['ref'], `${at}.ref`),
    number,
    title: str(i['title'], `${at}.title`),
    category: category(i['category'], `${at}.category`),
    state: state(i['state'], `${at}.state`),
    resolution: resolution(i['resolution'], `${at}.resolution`),
    location: optionalText(i['location'], `${at}.location`),
    assignee: person(i['assignee'], `${at}.assignee`),
    filedBy: person(i['filedBy'], `${at}.filedBy`),
    changedAt: optionalText(i['changedAt'], `${at}.changedAt`),
    lastChange: optionalText(i['lastChange'], `${at}.lastChange`),
  };
}

export function parseWorkItems(value: unknown): WorkItemsPage {
  const body = record(value);
  if (body === undefined || !Array.isArray(body['items'])) broken('work items');
  return {
    list: listRef(body['list'], 'work items list'),
    cursor: optionalText(body['cursor'], 'work items cursor'),
    items: body['items'].map(parseRow),
  };
}

export function parseWorkItem(value: unknown): WorkItemDetail {
  const i = record(value);
  if (i === undefined) broken('work item');
  const number = i['number'];
  if (!nonNegativeInteger(number) || number < 1) broken('work item number');
  const history = i['history'];
  if (!Array.isArray(history)) broken('work item history');
  if (typeof i['canClose'] !== 'boolean') broken('work item canClose');
  return {
    ref: str(i['ref'], 'work item ref'),
    list: listRef(i['list'], 'work item list'),
    number,
    title: str(i['title'], 'work item title'),
    body: optionalText(i['body'], 'work item body'),
    category: category(i['category'], 'work item category'),
    state: state(i['state'], 'work item state'),
    resolution: resolution(i['resolution'], 'work item resolution'),
    location: optionalText(i['location'], 'work item location'),
    evidence: optionalText(i['evidence'], 'work item evidence'),
    closingEvidence: optionalText(i['closingEvidence'], 'work item closingEvidence'),
    closingReason: optionalText(i['closingReason'], 'work item closingReason'),
    duplicateOf: optionalText(i['duplicateOf'], 'work item duplicateOf'),
    assignee: person(i['assignee'], 'work item assignee'),
    filedBy: person(i['filedBy'], 'work item filedBy'),
    closedBy: person(i['closedBy'], 'work item closedBy'),
    closedAt: optionalText(i['closedAt'], 'work item closedAt'),
    createdAt: optionalText(i['createdAt'], 'work item createdAt'),
    changedAt: optionalText(i['changedAt'], 'work item changedAt'),
    history: history.map((entry: unknown, index) => {
      const h = record(entry);
      const at = `work item history ${String(index)}`;
      if (h === undefined) broken(at);
      return {
        at: str(h['at'], `${at}.at`),
        actor: person(h['actor'], `${at}.actor`),
        act: str(h['act'], `${at}.act`),
        sentence: str(h['sentence'], `${at}.sentence`),
      };
    }),
    canClose: i['canClose'],
    closeBlockedReason: optionalText(i['closeBlockedReason'], 'work item closeBlockedReason'),
  };
}

export function parseWorkPostOutcome(value: unknown): WorkPostOutcome {
  const body = record(value);
  if (body === undefined || !Array.isArray(body['results'])) broken('post outcome');
  return {
    results: body['results'].map((entry: unknown, index) => {
      const r = record(entry);
      const at = `post result ${String(index)}`;
      if (r === undefined || typeof r['ok'] !== 'boolean') broken(at);
      const line = r['line'];
      if (!nonNegativeInteger(line) || line < 1) broken(`${at}.line`);
      return {
        line,
        ok: r['ok'],
        ref: optionalText(r['ref'], `${at}.ref`),
        summary: optionalText(r['summary'], `${at}.summary`),
        error: optionalText(r['error'], `${at}.error`),
      };
    }),
    opened: count(body['opened'] ?? 0, 'post outcome opened'),
    updated: count(body['updated'] ?? 0, 'post outcome updated'),
    closed: count(body['closed'] ?? 0, 'post outcome closed'),
    reopened: count(body['reopened'] ?? 0, 'post outcome reopened'),
    failed: count(body['failed'] ?? 0, 'post outcome failed'),
  };
}

/** What a board asks the API for: every parameter optional, `state` defaulting to all. */
export interface WorkItemsQuery {
  readonly state?: 'open' | 'closed' | 'all';
  readonly category?: WorkCategory;
  readonly assignee?: 'me';
}

/** `?state=open&category=A&assignee=me`, in that order, leaving out what is not asked. */
export function workItemsPath(key: string, query: WorkItemsQuery = {}): string {
  const params = new URLSearchParams();
  if (query.state !== undefined && query.state !== 'all') params.set('state', query.state);
  if (query.category !== undefined) params.set('category', query.category);
  if (query.assignee !== undefined) params.set('assignee', query.assignee);
  const search = params.toString();
  return `/work-lists/${encodeURIComponent(key)}/items${search === '' ? '' : `?${search}`}`;
}

export async function getWorkLists(caller: Caller): Promise<readonly WorkListSummary[]> {
  return get('/work-lists', caller, parseWorkLists);
}

export async function getWorkItems(
  caller: Caller,
  key: string,
  query: WorkItemsQuery = {},
): Promise<WorkItemsPage> {
  return get(workItemsPath(key, query), caller, parseWorkItems);
}

export async function getWorkItem(caller: Caller, ref: string): Promise<WorkItemDetail> {
  return get(`/work-items/${encodeURIComponent(ref)}`, caller, parseWorkItem);
}

/** The list's status report as markdown, exactly as the API wrote it. */
export async function getWorkReport(caller: Caller, key: string): Promise<string> {
  const response = await fetch(`${apiBaseUrl()}/work-lists/${encodeURIComponent(key)}/report`, {
    headers: { ...callerHeaders(caller), accept: 'text/markdown' },
    cache: 'no-store',
  });
  if (!response.ok) await parseResponse(response);
  return response.text();
}

/** One post: every line applied in order as the caller, one result per line. */
export async function postWork(
  caller: Caller,
  key: string,
  text: string,
): Promise<WorkPostOutcome> {
  const response = await fetch(`${apiBaseUrl()}/work-lists/${encodeURIComponent(key)}/post`, {
    method: 'POST',
    headers: callerHeaders(caller),
    body: JSON.stringify({ text }),
  });
  return decodeSuccessfulResponse(await parseResponse(response), parseWorkPostOutcome);
}
