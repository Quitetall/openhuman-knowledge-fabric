import {
  ActionRejected,
  MINIMUM_REASON_LENGTH,
  type ActionEffect,
  type ActionMaterializer,
  type ActionReceiptReader,
  type ActionRequest,
} from '@kf/actions';
import { insertAccessGrant, readGranted, readGrantedSubset } from '@kf/authorization';
import type { Tx } from '@kf/database';
import { createControlledObject, objectTitleProblem } from '@kf/record-atoms';

/**
 * Work items — KF-ADR-0044. A team files findings on a work list and moves each open ⇄ closed,
 * one act per move, in no more steps than posting to a chat channel.
 *
 * Five acts, none institutional:
 *
 *   - `create_work_list` — a person's own act (an agent's is refused here and by the database,
 *     KF-WORK-001). It grants its creator `read` and `act` on the list in the same act, so a
 *     restricted list is readable and shareable by the person who made it the moment it exists.
 *   - `open_work_item` — targets the list; draws the next number under the list row's lock.
 *   - `update_work_item` — any of title, body, category, location, assignee, evidence, and/or a
 *     note. A note-only update is a comment: the note lives in the act.
 *   - `close_work_item` — resolution `fixed` (the default), `wont_fix`, `duplicate` or
 *     `withdrawn`, each with what it needs; and the independent close. A duplicate is recorded
 *     against the root of its target's duplicate chain, and one that would leave the defect with
 *     no open item (a cycle) is refused.
 *   - `reopen_work_item` — with a reason.
 *
 * Every refusal is `precondition_failed` (HTTP 422) with a sentence that names what is missing,
 * said here BEFORE the database is asked: a check the database would refuse surfaces as a 500
 * unless it carries a rule id, and only two do (KF-WORK-001, KF-WORK-002). A record the actor may
 * not read is `object_not_visible` (404), whether it exists elsewhere or nowhere. Every check runs
 * in the materializer, which the dispatcher calls before it locks anything; the close and reopen
 * checks that depend on the item's state are repeated by the state machine under the lock.
 */

export const WORK_ITEM_ACTION_IDS = [
  'create_work_list',
  'open_work_item',
  'update_work_item',
  'close_work_item',
  'reopen_work_item',
] as const;

export type WorkItemCategory = 'A' | 'B' | 'C';
export type WorkItemResolution = 'fixed' | 'duplicate' | 'withdrawn' | 'wont_fix';

const CATEGORIES: readonly WorkItemCategory[] = ['A', 'B', 'C'];
const RESOLUTIONS: readonly WorkItemResolution[] = ['fixed', 'duplicate', 'withdrawn', 'wont_fix'];
const CLASSIFICATION_RANK: Readonly<Record<string, number>> = {
  public: 0,
  internal: 1,
  confidential: 2,
  restricted: 3,
};

/** A list key: two to ten capital letters or digits, starting with a letter. */
export const WORK_LIST_KEY = /^[A-Z][A-Z0-9]{1,9}$/;
const ITEM_REF = /^([A-Z][A-Z0-9]{1,9})-([1-9][0-9]{0,8})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `SOMA-12`: how a person names a work item. */
export function workItemRef(key: string, number: number): string {
  return `${key}-${String(number)}`;
}

/** `SOMA-12` → `{ key: 'SOMA', number: 12 }`; anything else → undefined. */
export function parseWorkItemRef(ref: string): { key: string; number: number } | undefined {
  const match = ITEM_REF.exec(ref.trim());
  return match === null ? undefined : { key: match[1]!, number: Number(match[2]) };
}

function refuse(message: string, detail: Record<string, unknown> = {}): never {
  throw new ActionRejected('precondition_failed', message, detail);
}

function notVisible(what: string): never {
  throw new ActionRejected('object_not_visible', `No ${what} with that id is visible to you.`);
}

type Payload = Readonly<Record<string, unknown>> | undefined;

/** Refuse a payload field the act does not have: a misspelt field silently dropped is worse. */
function onlyFields(act: string, payload: Payload, allowed: readonly string[], hint = ''): void {
  for (const name of Object.keys(payload ?? {})) {
    if (!allowed.includes(name)) {
      refuse(`${act} has no field "${name}"; its fields are ${allowed.join(', ')}.${hint}`, {
        field: name,
      });
    }
  }
}

/**
 * A text field: absent → undefined; present → trimmed text, or null when blank (which clears
 * an optional field on update). PostgreSQL text cannot hold NUL, so it is refused here.
 */
function text(payload: Payload, name: string, max: number): string | null | undefined {
  const value = payload?.[name];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') refuse(`${name} must be text.`, { field: name });
  if (value.includes('\u0000')) refuse(`${name} must not contain NUL characters.`, { field: name });
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if ([...trimmed].length > max) {
    refuse(
      `${name} is at most ${String(max)} characters; this is ${String([...trimmed].length)}.`,
      {
        field: name,
      },
    );
  }
  return trimmed;
}

function titleOf(payload: Payload, required: boolean, what: string): string | undefined {
  const value = text(payload, 'title', 240);
  if (value === undefined && !required) return undefined;
  if (value === undefined || value === null) refuse(`${what} needs a title.`, { field: 'title' });
  const problem = objectTitleProblem(value);
  if (problem !== undefined) refuse(`${problem}.`, { field: 'title' });
  return value;
}

function categoryOf(payload: Payload): WorkItemCategory | undefined {
  const value = payload?.['category'];
  if (value === undefined || value === null) return undefined;
  const upper = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!CATEGORIES.includes(upper as WorkItemCategory)) {
    refuse(`category is A, B or C; ${JSON.stringify(value)} is none of them.`, {
      field: 'category',
    });
  }
  return upper as WorkItemCategory;
}

/** A reason or a piece of evidence must say something: the dispatcher's rule for a reason. */
function saysSomething(value: string | null | undefined): value is string {
  if (value === undefined || value === null) return false;
  const distinct = new Set(value.replace(/\s+/g, '').toLowerCase()).size;
  return value.length >= MINIMUM_REASON_LENGTH && distinct >= 3;
}

function reasonOf(request: ActionRequest): string | undefined {
  const reason = request.reason?.trim();
  return reason === undefined || reason === '' ? undefined : reason;
}

async function personInOrganization(
  tx: Tx,
  organizationId: string,
  value: unknown,
): Promise<string | null | undefined> {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !UUID.test(value)) {
    refuse('assignee must be the id of a person in this organization.', { field: 'assignee' });
  }
  const person = await tx.maybeOne<{ id: string }>(
    'select id from org.person where id = $1 and organization = $2',
    [value, organizationId],
  );
  if (person === undefined) {
    refuse(`There is no person ${value} in this organization to assign.`, { field: 'assignee' });
  }
  return value;
}

// ── Reading what an act is about ─────────────────────────────────────────────────────────────

interface ListRow extends Record<string, unknown> {
  readonly id: string;
  readonly key: string;
  readonly classification: string;
}

interface ItemRow extends Record<string, unknown> {
  readonly id: string;
  readonly list_id: string;
  readonly key: string;
  readonly number: number;
  readonly category: WorkItemCategory;
  readonly lifecycle_state: string;
  readonly resolution: WorkItemResolution | null;
  readonly created_by: string;
  readonly independent_close: readonly WorkItemCategory[];
}

const ITEM_COLUMNS = `i.id, i.list_id, l.key, i.number, i.category, o.lifecycle_state,
                      i.resolution, o.created_by, l.independent_close`;

/** The one item an item act names, if this actor may read it; refused as not found otherwise. */
async function targetItem(tx: Tx, request: ActionRequest, act: string): Promise<ItemRow> {
  if (request.targetIds.length !== 1) {
    refuse(`${act} names exactly one work item.`, { targets: request.targetIds.length });
  }
  const id = request.targetIds[0]!;
  const item = UUID.test(id)
    ? await tx.maybeOne<ItemRow>(
        `select ${ITEM_COLUMNS}
           from work.work_item i
           join work.work_list l on l.id = i.list_id
           join core.object o on o.id = i.id
          where i.id = $1`,
        [id],
      )
    : undefined;
  if (
    item === undefined ||
    !(await readGranted(
      tx,
      { actorId: request.actorId, organizationId: request.organizationId },
      id,
    ))
  ) {
    return notVisible('work item');
  }
  return item;
}

interface FoundItem extends Record<string, unknown> {
  readonly id: string;
  readonly list_id: string;
  readonly key: string;
  readonly number: number;
}

/**
 * The item a duplicate repeats: its id, `KEY-N`, or `N` within the same list. A different list's
 * item is refused by name; an item that does not exist, or that the actor cannot read, is "no
 * such item" either way.
 */
async function duplicateTarget(
  tx: Tx,
  request: ActionRequest,
  item: ItemRow,
  value: unknown,
): Promise<string> {
  const ref = workItemRef(item.key, item.number);
  if (value === undefined || value === null || value === '') {
    refuse(
      `Closing ${ref} as a duplicate needs duplicate_of: the item in ${item.key} it repeats ` +
        `(its id, ${item.key}-N or N).`,
      { field: 'duplicate_of' },
    );
  }
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
  const trimmed = raw.trim();
  let found: FoundItem | undefined;
  if (UUID.test(trimmed)) {
    found = await tx.maybeOne<FoundItem>(
      `select i.id, i.list_id, l.key, i.number
         from work.work_item i join work.work_list l on l.id = i.list_id where i.id = $1`,
      [trimmed],
    );
  } else {
    const parsed = /^[1-9][0-9]{0,8}$/.test(trimmed)
      ? { key: item.key, number: Number(trimmed) }
      : parseWorkItemRef(trimmed);
    if (parsed === undefined) {
      refuse(
        `duplicate_of is the item ${ref} repeats, as its id, ${item.key}-N or N; ` +
          `${JSON.stringify(value)} is none of them.`,
        { field: 'duplicate_of' },
      );
    }
    if (parsed.key !== item.key) {
      refuse(
        `${ref} can only duplicate an item in ${item.key}; ${workItemRef(parsed.key, parsed.number)} ` +
          'is in another list.',
        { field: 'duplicate_of' },
      );
    }
    found = await tx.maybeOne<FoundItem>(
      `select i.id, i.list_id, l.key, i.number
         from work.work_item i join work.work_list l on l.id = i.list_id
        where i.list_id = $1 and i.number = $2`,
      [item.list_id, parsed.number],
    );
  }
  if (
    found === undefined ||
    !(await readGranted(
      tx,
      { actorId: request.actorId, organizationId: request.organizationId },
      found.id,
    ))
  ) {
    refuse(`There is no item ${trimmed} to mark ${ref} a duplicate of.`, {
      field: 'duplicate_of',
    });
  }
  if (found.list_id !== item.list_id) {
    refuse(
      `${ref} can only duplicate an item in ${item.key}; ${workItemRef(found.key, found.number)} ` +
        'is in another list.',
      { field: 'duplicate_of' },
    );
  }
  if (found.id === item.id) refuse(`${ref} cannot be a duplicate of itself.`);
  return duplicateRoot(tx, request, item, found.id);
}

/** One step of a duplicate chain: an item, how it stands, and the item it repeats, if any. */
export interface DuplicateLink extends Record<string, unknown> {
  readonly id: string;
  readonly key: string;
  readonly number: number;
  readonly state: string;
  readonly resolution: WorkItemResolution | null;
  readonly duplicate_of: string | null;
}

/**
 * The duplicate chain from `startId`: the item, then the item each closed duplicate repeats, up to
 * the first that is not a closed duplicate (the root) or back to one already in the chain (a
 * loop). One statement; row security bounds it, so an item the actor cannot see ends it.
 */
export async function duplicateChain(tx: Tx, startId: string): Promise<DuplicateLink[]> {
  return tx.query<DuplicateLink>(
    `with recursive chain (id, key, number, state, resolution, duplicate_of, depth, path) as (
       select i.id, l.key, i.number, o.lifecycle_state, i.resolution, i.duplicate_of, 0,
              array[i.id]
         from work.work_item i
         join work.work_list l on l.id = i.list_id
         join core.object o on o.id = i.id
        where i.id = $1
       union all
       select n.id, c.key, n.number, no.lifecycle_state, n.resolution, n.duplicate_of,
              c.depth + 1, c.path || n.id
         from chain c
         join work.work_item n on n.id = c.duplicate_of
         join core.object no on no.id = n.id
        where c.state = 'closed' and c.resolution = 'duplicate'
          and not n.id = any(c.path) and c.depth < 1000
     )
     select id, key, number, state, resolution, duplicate_of from chain order by depth`,
    [startId],
  );
}

/** `SOMA-1`, `SOMA-1 and SOMA-2`, `SOMA-1, SOMA-2 and SOMA-3`. */
function andList(refs: readonly string[]): string {
  return refs.length <= 1
    ? (refs[0] ?? '')
    : `${refs.slice(0, -1).join(', ')} and ${refs[refs.length - 1]!}`;
}

/**
 * The item a duplicate of `targetId` is recorded against: the root of the target's duplicate
 * chain, so a duplicate of a duplicate points at the item that stands for the defect. Refused when
 * the root is the item being closed (closing it would leave the defect with no open item), or when
 * the chain loops among closed items. A root closed as fixed, won't fix or withdrawn is allowed.
 * An item the actor cannot read ends the chain where they can still see it.
 */
async function duplicateRoot(
  tx: Tx,
  request: ActionRequest,
  item: ItemRow,
  targetId: string,
): Promise<string> {
  const chain = await duplicateChain(tx, targetId);
  if (chain.length === 0) return targetId;
  const readable = new Set(
    (
      await readGrantedSubset(
        tx,
        { actorId: request.actorId, organizationId: request.organizationId },
        chain.slice(1),
      )
    ).map((link) => link.id),
  );
  const seen = [chain[0]!];
  for (const link of chain.slice(1)) {
    if (!readable.has(link.id)) break;
    seen.push(link);
  }
  const refOf = (link: DuplicateLink) => workItemRef(link.key, link.number);
  const root = seen[seen.length - 1]!;
  if (root.id === item.id) {
    const via = seen.slice(1, -1).map(refOf);
    refuse(
      `${refOf(seen[0]!)} is already closed as a duplicate of ${refOf(root)}` +
        `${via.length === 0 ? '' : ` (through ${andList(via)})`}; one of them must stay open.`,
      { field: 'duplicate_of', rule: 'duplicate_cycle' },
    );
  }
  if (root.state === 'closed' && root.resolution === 'duplicate') {
    const start = seen.findIndex((link) => link.id === root.duplicate_of);
    if (start >= 0) {
      refuse(
        `${andList(seen.slice(start).map(refOf))} are closed as duplicates of one another, so ` +
          'none of them is open; reopen one of them first.',
        { field: 'duplicate_of', rule: 'duplicate_cycle' },
      );
    }
  }
  return root.id;
}

// ── create_work_list ─────────────────────────────────────────────────────────────────────────

const CREATE_LIST_FIELDS = ['key', 'title', 'classification', 'independent_close'];

const createWorkList: ActionMaterializer = async (tx, request) => {
  if (request.targetIds.length > 0) refuse('create_work_list creates a list; it names no target.');
  const agent = await tx.one<{ agent: string | null }>(
    'select core.current_agent_or_null() as agent',
  );
  if (agent.agent !== null) {
    refuse(
      'Creating a work list is a person’s own act: an agent acting for you can open, update, ' +
        'close and reopen items, and cannot create a list.',
      { rule: 'KF-WORK-001', agent: agent.agent },
    );
  }
  const payload = request.payload;
  onlyFields('create_work_list', payload, CREATE_LIST_FIELDS);
  const rawKey = payload?.['key'];
  const key = typeof rawKey === 'string' ? rawKey.trim().toUpperCase() : '';
  if (key === '') refuse('A new work list needs a key, such as SOMA.', { field: 'key' });
  if (!WORK_LIST_KEY.test(key)) {
    refuse(
      `A list key is 2 to 10 capital letters or digits and starts with a letter; ` +
        `${JSON.stringify(rawKey)} is not one.`,
      { field: 'key' },
    );
  }
  const title = titleOf(payload, true, 'A new work list')!;
  const classification = await classificationOf(tx, payload);
  const independentClose = independentCloseOf(payload);
  const id = await createControlledObject(tx, {
    objectType: 'work_list',
    authorityDomain: 'project',
    lifecycleState: 'active',
    title,
    organizationId: request.organizationId,
    createdBy: request.actorId,
    classification,
  });
  // The key is unique in the organization, including lists this person cannot see; the index
  // answers for those, and `do nothing` keeps the transaction usable for the refusal.
  const inserted = await tx.query<{ id: string }>(
    `insert into work.work_list (id, organization_id, key, independent_close)
     values ($1, $2, $3, $4::text[])
     on conflict (organization_id, key) do nothing
     returning id`,
    [id, request.organizationId, key, independentClose],
  );
  if (inserted.length === 0) {
    refuse(`The key ${key} is already used by a list in this organization; choose another.`, {
      field: 'key',
    });
  }
  return [id];
};

async function classificationOf(tx: Tx, payload: Payload): Promise<string> {
  const value = payload?.['classification'];
  if (value === undefined || value === null) return 'public';
  if (typeof value !== 'string' || CLASSIFICATION_RANK[value] === undefined) {
    refuse(
      `classification is public, internal, confidential or restricted; ${JSON.stringify(value)} ` +
        'is none of them.',
      { field: 'classification' },
    );
  }
  const session = await tx.one<{ rank: number }>(
    'select core.current_classification_rank() as rank',
  );
  if (CLASSIFICATION_RANK[value]! > session.rank) {
    refuse(`You cannot classify a list ${value}: it is above what you are cleared to read.`, {
      field: 'classification',
    });
  }
  return value;
}

function independentCloseOf(payload: Payload): WorkItemCategory[] {
  const value = payload?.['independent_close'];
  if (value === undefined || value === null) return ['A'];
  if (
    !Array.isArray(value) ||
    value.some((c) => typeof c !== 'string' || !CATEGORIES.includes(c as WorkItemCategory))
  ) {
    refuse(
      'independent_close is a list of the categories (A, B, C) whose fixed close needs ' +
        'someone other than the filer; [] for none.',
      { field: 'independent_close' },
    );
  }
  return [...new Set(value as WorkItemCategory[])].sort();
}

/** The creator reads and acts on the list they made, from the act that made it (KF-ADR-0044). */
const grantListCreator: ActionEffect = async (tx, request, objects, ctx) => {
  const list = objects.find((o) => o.object_type === 'work_list');
  if (list === undefined) throw new Error('create_work_list created no work list');
  const key = await tx.one<{ key: string }>('select key from work.work_list where id = $1', [
    list.id,
  ]);
  for (const capability of ['read', 'act'] as const) {
    await insertAccessGrant(tx, {
      organizationId: request.organizationId,
      principalKind: 'person',
      principalId: request.actorId,
      capability,
      scopeObjectId: list.id,
      grantedBy: request.actorId,
      grantedByAction: ctx.actionId,
      reason: `created work list ${key.key}: its creator reads it and may share it (KF-ADR-0044)`,
    });
  }
};

// ── open_work_item ───────────────────────────────────────────────────────────────────────────

const OPEN_FIELDS = ['title', 'body', 'category', 'location', 'assignee', 'evidence'];

const openWorkItem: ActionMaterializer = async (tx, request) => {
  if (request.targetIds.length !== 1) {
    refuse('open_work_item names the one work list the item goes on.', {
      targets: request.targetIds.length,
    });
  }
  const listId = request.targetIds[0]!;
  const list = UUID.test(listId)
    ? await tx.maybeOne<ListRow>(
        `select l.id, l.key, o.classification
           from work.work_list l join core.object o on o.id = l.id where l.id = $1`,
        [listId],
      )
    : undefined;
  if (
    list === undefined ||
    !(await readGranted(
      tx,
      { actorId: request.actorId, organizationId: request.organizationId },
      listId,
    ))
  ) {
    return notVisible('work list');
  }
  const payload = request.payload;
  onlyFields(
    'open_work_item',
    payload,
    OPEN_FIELDS,
    ' A work item takes its list’s classification.',
  );
  const title = titleOf(payload, true, `A new item on ${list.key}`)!;
  const body = text(payload, 'body', 20000) ?? null;
  const category = categoryOf(payload) ?? 'B';
  const location = text(payload, 'location', 500) ?? null;
  const evidence = text(payload, 'evidence', 4000) ?? null;
  const assignee =
    (await personInOrganization(tx, request.organizationId, payload?.['assignee'])) ?? null;

  // The number: the list's counter, advanced under the list row's lock until this act commits.
  const drawn = await tx.one<{ number: number }>(
    `update work.work_list set next_number = next_number + 1 where id = $1
     returning next_number - 1 as number`,
    [list.id],
  );
  const id = await createControlledObject(tx, {
    objectType: 'work_item',
    authorityDomain: 'project',
    lifecycleState: 'open',
    title,
    organizationId: request.organizationId,
    createdBy: request.actorId,
    classification: list.classification,
  });
  await tx.query(
    `insert into work.work_item
       (id, list_id, number, body, category, location, assignee_id, evidence)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, list.id, drawn.number, body, category, location, assignee, evidence],
  );
  return [id];
};

// ── update_work_item ─────────────────────────────────────────────────────────────────────────

const UPDATE_FIELDS = ['title', 'body', 'category', 'location', 'assignee', 'evidence', 'note'];

interface ItemChanges {
  readonly title?: string;
  readonly body?: string | null;
  readonly category?: WorkItemCategory;
  readonly location?: string | null;
  readonly assignee?: string | null;
  readonly evidence?: string | null;
}

async function updateChanges(tx: Tx, request: ActionRequest): Promise<ItemChanges> {
  const item = await targetItem(tx, request, 'update_work_item');
  const payload = request.payload;
  onlyFields('update_work_item', payload, UPDATE_FIELDS);
  const title = titleOf(payload, false, workItemRef(item.key, item.number));
  const body = text(payload, 'body', 20000);
  const category = categoryOf(payload);
  const location = text(payload, 'location', 500);
  const evidence = text(payload, 'evidence', 4000);
  const assignee = await personInOrganization(tx, request.organizationId, payload?.['assignee']);
  const note = text(payload, 'note', 20000);
  const changes: ItemChanges = {
    ...(title === undefined ? {} : { title }),
    ...(body === undefined ? {} : { body }),
    ...(category === undefined ? {} : { category }),
    ...(location === undefined ? {} : { location }),
    ...(assignee === undefined ? {} : { assignee }),
    ...(evidence === undefined ? {} : { evidence }),
  };
  if (Object.keys(changes).length === 0 && (note === undefined || note === null)) {
    refuse(
      `Updating ${workItemRef(item.key, item.number)} needs something to change: a note, or one ` +
        'of title, body, category, location, assignee or evidence.',
    );
  }
  return changes;
}

const checkUpdate: ActionMaterializer = async (tx, request) => {
  await updateChanges(tx, request);
  return [];
};

const applyUpdate: ActionEffect = async (tx, request, objects) => {
  const item = objects.find((o) => o.object_type === 'work_item');
  if (item === undefined) refuse('update_work_item names exactly one work item.');
  const changes = await updateChanges(tx, request);
  const columns: [string, unknown][] = [];
  if (changes.body !== undefined) columns.push(['body', changes.body]);
  if (changes.category !== undefined) columns.push(['category', changes.category]);
  if (changes.location !== undefined) columns.push(['location', changes.location]);
  if (changes.assignee !== undefined) columns.push(['assignee_id', changes.assignee]);
  if (changes.evidence !== undefined) columns.push(['evidence', changes.evidence]);
  if (columns.length > 0) {
    await tx.query(
      `update work.work_item set ${columns.map(([name], i) => `${name} = $${String(i + 2)}`).join(', ')}
        where id = $1`,
      [item.id, ...columns.map(([, value]) => value)],
    );
  }
  // The envelope moves for every update, a note-only one too: "changed since" includes a comment.
  await tx.query(
    `update core.object
        set title = coalesce($2, title), row_version = row_version + 1,
            updated_at = now(), updated_by = $3
      where id = $1`,
    [item.id, changes.title ?? null, request.actorId],
  );
};

// ── close_work_item ──────────────────────────────────────────────────────────────────────────

const CLOSE_FIELDS = ['resolution', 'evidence', 'duplicate_of'];

interface Close {
  readonly resolution: WorkItemResolution;
  readonly evidence: string | null;
  readonly reason: string | null;
  readonly duplicateOf: string | null;
}

function resolutionOf(payload: Payload): WorkItemResolution {
  const value = payload?.['resolution'];
  if (value === undefined || value === null) return 'fixed';
  const spelled = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const resolution = (spelled === 'wontfix' ? 'wont_fix' : spelled) as WorkItemResolution;
  if (!RESOLUTIONS.includes(resolution)) {
    refuse(
      `resolution is fixed, wont_fix, duplicate or withdrawn; ${JSON.stringify(value)} is none ` +
        'of them.',
      { field: 'resolution' },
    );
  }
  return resolution;
}

/** Everything a close needs, checked; `item` as the act found it before any transition. */
async function closeOf(
  tx: Tx,
  request: ActionRequest,
  item: ItemRow,
  checkState: boolean,
): Promise<Close> {
  const ref = workItemRef(item.key, item.number);
  const payload = request.payload;
  onlyFields(
    'close_work_item',
    payload,
    CLOSE_FIELDS,
    ' A withdrawal’s reason is the act’s reason.',
  );
  if (checkState && item.lifecycle_state !== 'open') {
    refuse(
      `${ref} is already closed (${item.resolution ?? 'closed'}); reopen it first if it needs ` +
        'more work.',
    );
  }
  const resolution = resolutionOf(payload);
  const evidence = text(payload, 'evidence', 4000) ?? null;
  const reason = reasonOf(request) ?? null;
  if (resolution === 'fixed' || resolution === 'wont_fix') {
    if (evidence === null) {
      refuse(
        `Closing ${ref} as ${resolution === 'fixed' ? 'fixed' : 'won’t fix'} needs evidence: ` +
          'what someone else can re-check, such as MEASURED: …, DATASHEET: …, DESIGN: … or ' +
          'ASSUMED: ….',
        { field: 'evidence' },
      );
    }
    if (!saysSomething(evidence)) {
      refuse(
        `The evidence for closing ${ref} must say what someone else can re-check, in at least ` +
          `${String(MINIMUM_REASON_LENGTH)} characters.`,
        { field: 'evidence' },
      );
    }
  }
  if (resolution === 'withdrawn' && !saysSomething(reason)) {
    refuse(
      `Withdrawing ${ref} needs a reason of at least ${String(MINIMUM_REASON_LENGTH)} ` +
        'characters that says why it no longer applies.',
      { field: 'reason' },
    );
  }
  if (resolution === 'duplicate' && !checkState) {
    // Under the lock, duplicate closes on one list take turns, so two people closing each item as
    // a duplicate of the other at once cannot both pass: the second sees the first's close.
    await tx.query('select id from work.work_list where id = $1 for update', [item.list_id]);
  }
  const duplicateOf =
    resolution === 'duplicate'
      ? await duplicateTarget(tx, request, item, payload?.['duplicate_of'])
      : null;
  if (resolution !== 'duplicate' && payload?.['duplicate_of'] !== undefined) {
    refuse(`duplicate_of belongs to a duplicate close; ${ref} is being closed as ${resolution}.`, {
      field: 'duplicate_of',
    });
  }
  if (
    resolution === 'fixed' &&
    item.independent_close.includes(item.category) &&
    item.created_by === request.actorId
  ) {
    const filer = await tx.maybeOne<{ display_name: string }>(
      'select display_name from org.person where id = $1',
      [item.created_by],
    );
    refuse(
      `Category ${item.category} needs someone other than ${filer?.display_name ?? 'its filer'} ` +
        'to close it as fixed.',
      { rule: 'independent_close', category: item.category },
    );
  }
  return { resolution, evidence, reason: resolution === 'withdrawn' ? reason : null, duplicateOf };
}

const checkClose: ActionMaterializer = async (tx, request) => {
  const item = await targetItem(tx, request, 'close_work_item');
  await closeOf(tx, request, item, true);
  return [];
};

const applyClose: ActionEffect = async (tx, request) => {
  // Under the lock, after the transition: the state machine has already refused anything but an
  // open item, so the state is not asked again; everything else is.
  const item = await targetItem(tx, request, 'close_work_item');
  const close = await closeOf(tx, request, item, false);
  await tx.query(
    `update work.work_item
        set resolution = $2, closing_evidence = $3, closing_reason = $4, duplicate_of = $5,
            closed_by = $6, closed_at = now()
      where id = $1`,
    [item.id, close.resolution, close.evidence, close.reason, close.duplicateOf, request.actorId],
  );
};

// ── reopen_work_item ─────────────────────────────────────────────────────────────────────────

async function checkReopenOf(tx: Tx, request: ActionRequest, checkState: boolean) {
  const item = await targetItem(tx, request, 'reopen_work_item');
  const ref = workItemRef(item.key, item.number);
  onlyFields('reopen_work_item', request.payload, [], ' Its reason is the act’s reason.');
  if (checkState && item.lifecycle_state !== 'closed') {
    refuse(`${ref} is open; there is nothing to reopen.`);
  }
  if (!saysSomething(reasonOf(request))) {
    refuse(
      `Reopening ${ref} needs a reason of at least ${String(MINIMUM_REASON_LENGTH)} characters ` +
        'that says what is still wrong.',
      { field: 'reason' },
    );
  }
  return item;
}

const checkReopen: ActionMaterializer = async (tx, request) => {
  await checkReopenOf(tx, request, true);
  return [];
};

const applyReopen: ActionEffect = async (tx, request) => {
  const item = await checkReopenOf(tx, request, false);
  await tx.query(
    `update work.work_item
        set resolution = null, closing_evidence = null, closing_reason = null,
            duplicate_of = null, closed_by = null, closed_at = null
      where id = $1`,
    [item.id],
  );
};

// ── Receipts ─────────────────────────────────────────────────────────────────────────────────

/**
 * What an item act did, read back from what it wrote: the item's reference and state, so a
 * surface can answer one line per act (`SOMA-12 closed`) without a second read. A list's
 * receipt is its key.
 */
const itemReceipt: ActionReceiptReader = async (tx, actionId) => {
  const row = await tx.maybeOne<{
    key: string;
    number: number | null;
    item_id: string | null;
    list_id: string;
    lifecycle_state: string | null;
  }>(
    `select l.key, i.number, i.id as item_id, l.id as list_id, o.lifecycle_state
       from core.action a
       join work.work_list l on l.id = any(a.target_ids)
                             or l.id = (select w.list_id from work.work_item w
                                         where w.id = any(a.target_ids) limit 1)
       left join work.work_item i on i.id = any(a.target_ids)
       left join core.object o on o.id = i.id
      where a.id = $1
      limit 1`,
    [actionId],
  );
  if (row === undefined) return {};
  return {
    key: row.key,
    listId: row.list_id,
    ...(row.item_id === null || row.number === null
      ? {}
      : {
          itemId: row.item_id,
          ref: workItemRef(row.key, row.number),
          state: row.lifecycle_state,
        }),
  };
};

/**
 * A close's receipt adds, for a duplicate, the item it was recorded against and how that stands,
 * so a surface can say when the duplicate was followed to its root or its root is closed:
 * `duplicateOf: 'SOMA-12'`, `duplicateOfState: 'closed'`, `duplicateOfResolution: 'fixed'`.
 */
const closeReceipt: ActionReceiptReader = async (tx, actionId) => {
  const receipt = await itemReceipt(tx, actionId);
  const itemId = receipt['itemId'];
  if (typeof itemId !== 'string') return receipt;
  const root = await tx.maybeOne<{
    key: string;
    number: number;
    state: string;
    resolution: string | null;
  }>(
    `select l.key, d.number, o.lifecycle_state as state, d.resolution
       from work.work_item i
       join work.work_item d on d.id = i.duplicate_of
       join work.work_list l on l.id = d.list_id
       join core.object o on o.id = d.id
      where i.id = $1`,
    [itemId],
  );
  if (root === undefined) return receipt;
  return {
    ...receipt,
    duplicateOf: workItemRef(root.key, root.number),
    duplicateOfState: root.state,
    duplicateOfResolution: root.resolution,
  };
};

export const WORK_ITEM_MATERIALIZERS: Readonly<Record<string, ActionMaterializer>> = {
  create_work_list: createWorkList,
  open_work_item: openWorkItem,
  update_work_item: checkUpdate,
  close_work_item: checkClose,
  reopen_work_item: checkReopen,
};

export const WORK_ITEM_EFFECTS: Readonly<Record<string, ActionEffect>> = {
  create_work_list: grantListCreator,
  update_work_item: applyUpdate,
  close_work_item: applyClose,
  reopen_work_item: applyReopen,
};

export const WORK_ITEM_RECEIPTS: Readonly<Record<string, ActionReceiptReader>> = {
  create_work_list: itemReceipt,
  open_work_item: itemReceipt,
  update_work_item: itemReceipt,
  close_work_item: closeReceipt,
  reopen_work_item: itemReceipt,
};
