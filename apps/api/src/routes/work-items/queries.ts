/**
 * The work-item reads, from the typed tables (`work.work_list`, `work.work_item`), the envelope
 * (`core.object`) and the acts (`core.action`) — never the master record and never the search
 * index, so nothing waits on a compile or an indexer and nothing is recorded (KF-ADR-0044).
 * Every statement runs under the caller's bind, so row security bounds it; the route applies the
 * read gate's coverage to what comes back.
 *
 * An act's payload is its `parameters`, so a note is read where the update act keeps it. Only
 * applied acts are read.
 */

import { notSubtractedSql } from '@kf/authorization';
import type { Tx } from '@kf/database';
import type { Category, WorkItemResolution, WorkItemState } from '@kf/work-post';

/** A timestamp as text to the microsecond, so a cursor handed back never re-admits its own row. */
const EXACT = (column: string): string =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export interface ListRow extends Record<string, unknown> {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly classification: string;
  readonly independent_close: Category[];
  readonly changed_at_exact: string;
}

export async function listByKey(tx: Tx, key: string): Promise<ListRow | undefined> {
  return tx.maybeOne<ListRow>(
    `select /* work-items.list */ l.id, l.key, o.title, o.classification, l.independent_close,
            ${EXACT('o.updated_at')} as changed_at_exact
       from work.work_list l join core.object o on o.id = l.id
      where l.key = $1`,
    [key],
  );
}

export interface ListSummaryRow extends Record<string, unknown> {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly classification: string;
  readonly independent_close: Category[];
  readonly open: number;
  readonly closed: number;
  readonly changed_at: Date;
}

/**
 * Every list row security shows, with its counts: one statement. An item takes its list's
 * classification (KF-WORK-002), so a reader the list's grant reaches reaches its items; what the
 * counts must still leave out is what the one rule subtracts from this reader — their exclusions
 * and every hold (`notSubtractedSql`) — so an item they may not read is neither counted nor dates
 * the list. The route applies the read gate to the lists themselves.
 */
export async function listSummaries(tx: Tx, personId: string): Promise<ListSummaryRow[]> {
  return tx.query<ListSummaryRow>(
    `select /* work-items.lists */ l.id, l.key, o.title, o.classification, l.independent_close,
            (count(io.id) filter (where io.lifecycle_state = 'open'))::int as open,
            (count(io.id) filter (where io.lifecycle_state = 'closed'))::int as closed,
            greatest(o.updated_at, max(io.updated_at)) as changed_at
       from work.work_list l
       join core.object o on o.id = l.id
       left join work.work_item i on i.list_id = l.id
       left join core.object io
         on io.id = i.id and ${notSubtractedSql('io.id', '$1', 'io.organization_id')}
      group by l.id, l.key, o.title, o.classification, l.independent_close, o.updated_at
      order by l.key`,
    [personId],
  );
}

/** What a sentence about an act needs, as columns. */
interface LastActColumns {
  readonly last_act: string | null;
  readonly last_actor_name: string | null;
  readonly last_parameters: Record<string, unknown> | null;
  readonly last_reason: string | null;
  readonly last_agent: string | null;
  readonly last_assignee_name: string | null;
}

/** The act behind an item's `latest`: what `actSentence` needs to say it. Null with no such act. */
export interface NoteColumns {
  readonly note_at: Date | null;
  readonly note_actor_id: string | null;
  readonly note_actor_name: string | null;
  readonly note_act: string | null;
  readonly note_parameters: Record<string, unknown> | null;
  readonly note_reason: string | null;
  readonly note_agent: string | null;
  readonly note_assignee_name: string | null;
}

/** What `full` adds to a list row: the item's evidence, its close, and its latest text. */
export interface FullItemColumns extends NoteColumns {
  readonly evidence: string | null;
  readonly closing_evidence: string | null;
  readonly closing_reason: string | null;
  readonly closed_by_id: string | null;
  readonly closed_by_name: string | null;
}

export interface ItemRow extends LastActColumns, Partial<FullItemColumns>, Record<string, unknown> {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly category: Category;
  readonly state: WorkItemState;
  readonly resolution: WorkItemResolution | null;
  readonly location: string | null;
  readonly classification: string;
  readonly assignee_id: string | null;
  readonly assignee_name: string | null;
  readonly filed_by_id: string;
  readonly filed_by_name: string | null;
  readonly duplicate_number: number | null;
  readonly changed_at: Date;
  readonly changed_at_exact: string;
}

export interface ItemFilters {
  readonly state?: WorkItemState;
  readonly category?: Category;
  readonly assigneeId?: string;
  /** ISO-8601; items changed strictly after it. */
  readonly changedSince?: string;
}

/**
 * `full`: an item's evidence and close, and its latest act with text. On an open item that is the
 * newest note, reopen reason, withdraw reason or close evidence (as the report's `Latest`); on a
 * closed item, a note made at or after the close, because the close itself is in its columns.
 */
const FULL_COLUMNS = `,
            i.evidence, i.closing_evidence, i.closing_reason,
            i.closed_by as closed_by_id, cp.display_name as closed_by_name,
            n.recorded_at as note_at, n.actor_id as note_actor_id,
            np.display_name as note_actor_name, n.action_type as note_act,
            n.parameters as note_parameters, n.reason as note_reason,
            n.agent_participation as note_agent, nap.display_name as note_assignee_name`;
const FULL_JOINS = `
       left join org.person cp on cp.id = i.closed_by
       left join lateral (
         select a.recorded_at, a.actor_id, a.action_type, a.parameters, a.reason,
                a.agent_participation
           from core.action a
          where a.target_ids @> array[i.id] and a.result_status = 'applied'
            and ((a.action_type = 'update_work_item'
                  and nullif(btrim(a.parameters->>'note'), '') is not null)
              or (o.lifecycle_state = 'open' and a.action_type = 'reopen_work_item'
                  and nullif(btrim(a.reason), '') is not null)
              or (o.lifecycle_state = 'open' and a.action_type = 'close_work_item'
                  and nullif(btrim(a.parameters->>'evidence'), '') is not null))
            and (o.lifecycle_state = 'open' or a.recorded_at >= i.closed_at)
          order by a.recorded_at desc, a.id desc
          limit 1
       ) n on true
       left join org.person np on np.id = n.actor_id
       left join org.person nap on nap.id = case when n.action_type = 'update_work_item'
                                       then nullif(n.parameters->>'assignee', '')::uuid end`;

/**
 * A list's items with their names and last act, filtered and ordered: ONE statement, with `full`
 * too. The last act is the newest applied act naming the item (an open names its list and the
 * item it creates), by the `core.action.target_ids` index.
 */
export async function listItems(
  tx: Tx,
  listId: string,
  filters: ItemFilters,
  full = false,
): Promise<ItemRow[]> {
  return tx.query<ItemRow>(
    `select /* work-items.items */ i.id, i.number, o.title, i.category,
            o.lifecycle_state as state, i.resolution, i.location, o.classification,
            i.assignee_id, ap.display_name as assignee_name,
            o.created_by as filed_by_id, fp.display_name as filed_by_name,
            dup.number as duplicate_number,
            o.updated_at as changed_at, ${EXACT('o.updated_at')} as changed_at_exact,
            la.action_type as last_act, lp.display_name as last_actor_name,
            la.parameters as last_parameters, la.reason as last_reason,
            la.agent_participation as last_agent, lap.display_name as last_assignee_name
            ${full ? FULL_COLUMNS : ''}
       from work.work_item i
       join core.object o on o.id = i.id
       left join org.person ap on ap.id = i.assignee_id
       left join org.person fp on fp.id = o.created_by
       left join work.work_item dup on dup.id = i.duplicate_of
       left join lateral (
         select a.action_type, a.actor_id, a.parameters, a.reason, a.agent_participation
           from core.action a
          where a.target_ids @> array[i.id] and a.result_status = 'applied'
          order by a.recorded_at desc, a.id desc
          limit 1
       ) la on true
       left join org.person lp on lp.id = la.actor_id
       left join org.person lap on lap.id = case when la.action_type = 'update_work_item'
                                       then nullif(la.parameters->>'assignee', '')::uuid end
       ${full ? FULL_JOINS : ''}
      where i.list_id = $1
        and ($2::text is null or o.lifecycle_state = $2)
        and ($3::text is null or i.category = $3)
        and ($4::uuid is null or i.assignee_id = $4)
        and ($5::timestamptz is null or o.updated_at > $5::timestamptz)
      order by (o.lifecycle_state = 'open') desc, i.category, i.number`,
    [
      listId,
      filters.state ?? null,
      filters.category ?? null,
      filters.assigneeId ?? null,
      filters.changedSince ?? null,
    ],
  );
}

export interface ItemDetailRow extends Record<string, unknown> {
  readonly id: string;
  readonly list_id: string;
  readonly key: string;
  readonly list_title: string;
  readonly independent_close: Category[];
  readonly number: number;
  readonly title: string;
  readonly body: string | null;
  readonly category: Category;
  readonly state: WorkItemState;
  readonly resolution: WorkItemResolution | null;
  readonly location: string | null;
  readonly evidence: string | null;
  readonly closing_evidence: string | null;
  readonly closing_reason: string | null;
  readonly duplicate_number: number | null;
  readonly assignee_id: string | null;
  readonly assignee_name: string | null;
  readonly filed_by_id: string;
  readonly filed_by_name: string | null;
  readonly closed_by_id: string | null;
  readonly closed_by_name: string | null;
  readonly closed_at: Date | null;
  readonly created_at: Date;
  readonly changed_at: Date;
}

const DETAIL_COLUMNS = `i.id, l.id as list_id, l.key, lo.title as list_title, l.independent_close,
       i.number, o.title, i.body, i.category, o.lifecycle_state as state, i.resolution,
       i.location, i.evidence, i.closing_evidence, i.closing_reason, dup.number as duplicate_number,
       i.assignee_id, ap.display_name as assignee_name,
       o.created_by as filed_by_id, fp.display_name as filed_by_name,
       i.closed_by as closed_by_id, cp.display_name as closed_by_name, i.closed_at,
       o.created_at, o.updated_at as changed_at
  from work.work_item i
  join work.work_list l on l.id = i.list_id
  join core.object lo on lo.id = l.id
  join core.object o on o.id = i.id
  left join work.work_item dup on dup.id = i.duplicate_of
  left join org.person ap on ap.id = i.assignee_id
  left join org.person fp on fp.id = o.created_by
  left join org.person cp on cp.id = i.closed_by`;

/** One item by id, or by its list's key and number. */
export async function itemDetail(
  tx: Tx,
  ref: { readonly id: string } | { readonly key: string; readonly number: number },
): Promise<ItemDetailRow | undefined> {
  return 'id' in ref
    ? tx.maybeOne<ItemDetailRow>(`select /* work-items.item */ ${DETAIL_COLUMNS} where i.id = $1`, [
        ref.id,
      ])
    : tx.maybeOne<ItemDetailRow>(
        `select /* work-items.item */ ${DETAIL_COLUMNS} where l.key = $1 and i.number = $2`,
        [ref.key, ref.number],
      );
}

export interface ItemStateRow extends Record<string, unknown> {
  readonly id: string;
  readonly state: WorkItemState;
  readonly resolution: WorkItemResolution | null;
  /** The item a duplicate close named, as `KEY-N`. */
  readonly duplicate_ref: string | null;
}

/** An item's id and how it stands, from `KEY-N`, if row security shows it. */
export async function itemStateByRef(
  tx: Tx,
  key: string,
  number: number,
): Promise<ItemStateRow | undefined> {
  return tx.maybeOne<ItemStateRow>(
    `select /* work-items.ref */ i.id, o.lifecycle_state as state, i.resolution,
            case when d.id is null then null else dl.key || '-' || d.number end as duplicate_ref
       from work.work_item i
       join work.work_list l on l.id = i.list_id
       join core.object o on o.id = i.id
       left join work.work_item d on d.id = i.duplicate_of
       left join work.work_list dl on dl.id = d.list_id
      where l.key = $1 and i.number = $2`,
    [key, number],
  );
}

export interface HistoryRow extends Record<string, unknown> {
  readonly action_type: string;
  readonly actor_id: string;
  readonly actor_name: string | null;
  readonly recorded_at: Date;
  readonly parameters: Record<string, unknown> | null;
  readonly reason: string | null;
  readonly agent_participation: string | null;
  readonly assignee_name: string | null;
  readonly duplicate_key: string | null;
  readonly duplicate_number: number | null;
}

/** Every applied act naming the item, oldest first. */
export async function itemHistory(tx: Tx, itemId: string): Promise<HistoryRow[]> {
  return tx.query<HistoryRow>(
    `select /* work-items.history */ a.action_type, a.actor_id, p.display_name as actor_name,
            a.recorded_at, a.parameters, a.reason, a.agent_participation,
            ap.display_name as assignee_name, dl.key as duplicate_key, d.number as duplicate_number
       from core.action a
       left join org.person p on p.id = a.actor_id
       left join org.person ap on ap.id = case when a.action_type = 'update_work_item'
                                      then nullif(a.parameters->>'assignee', '')::uuid end
       left join work.work_item d on d.id = case
              when a.action_type = 'close_work_item'
               and (a.parameters->>'duplicate_of') ~*
                   '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then (a.parameters->>'duplicate_of')::uuid end
       left join work.work_list dl on dl.id = d.list_id
      where a.target_ids @> array[$1::uuid] and a.result_status = 'applied'
      order by a.recorded_at, a.id`,
    [itemId],
  );
}

export interface ReportRow extends NoteColumns, Record<string, unknown> {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly category: Category;
  readonly state: WorkItemState;
  readonly resolution: WorkItemResolution | null;
  readonly location: string | null;
  readonly evidence: string | null;
  readonly closing_evidence: string | null;
  readonly closing_reason: string | null;
  readonly duplicate_number: number | null;
  readonly classification: string;
  readonly assignee_id: string | null;
  readonly assignee_name: string | null;
  readonly closed_by_id: string | null;
  readonly closed_by_name: string | null;
}

/**
 * Every item of a list with what the report says of it, and an open item's latest act that
 * carries text a reader needs: a note, a reopen reason, a withdraw reason or close evidence.
 */
export async function reportRows(tx: Tx, listId: string): Promise<ReportRow[]> {
  return tx.query<ReportRow>(
    `select /* work-items.report */ i.id, i.number, o.title, i.category,
            o.lifecycle_state as state, i.resolution, i.location, i.evidence,
            i.closing_evidence, i.closing_reason, dup.number as duplicate_number, o.classification,
            i.assignee_id, ap.display_name as assignee_name,
            i.closed_by as closed_by_id, cp.display_name as closed_by_name,
            n.recorded_at as note_at, n.actor_id as note_actor_id,
            np.display_name as note_actor_name, n.action_type as note_act,
            n.parameters as note_parameters, n.reason as note_reason,
            n.agent_participation as note_agent, nap.display_name as note_assignee_name
       from work.work_item i
       join core.object o on o.id = i.id
       left join work.work_item dup on dup.id = i.duplicate_of
       left join org.person ap on ap.id = i.assignee_id
       left join org.person cp on cp.id = i.closed_by
       left join lateral (
         select a.recorded_at, a.actor_id, a.action_type, a.parameters, a.reason,
                a.agent_participation
           from core.action a
          where o.lifecycle_state = 'open'
            and a.target_ids @> array[i.id] and a.result_status = 'applied'
            and ((a.action_type = 'update_work_item'
                  and nullif(btrim(a.parameters->>'note'), '') is not null)
              or (a.action_type = 'reopen_work_item'
                  and nullif(btrim(a.reason), '') is not null)
              or (a.action_type = 'close_work_item'
                  and nullif(btrim(a.parameters->>'evidence'), '') is not null))
          order by a.recorded_at desc, a.id desc
          limit 1
       ) n on true
       left join org.person np on np.id = n.actor_id
       left join org.person nap on nap.id = case when n.action_type = 'update_work_item'
                                       then nullif(n.parameters->>'assignee', '')::uuid end
      where i.list_id = $1
      order by i.number`,
    [listId],
  );
}

export interface ItemStatusRow extends Record<string, unknown> {
  readonly id: string;
  readonly number: number;
  readonly classification: string;
  readonly category: Category;
  readonly state: WorkItemState;
  /** An open item's title and location, to compare with what a post filed; null when closed. */
  readonly title: string | null;
  readonly location: string | null;
}

/**
 * A list's items after a post: enough to count them under the read gate, and, for the open ones,
 * to find what a new or moved item may duplicate. One statement per post, not per line.
 */
export async function itemStatusRows(tx: Tx, listId: string): Promise<ItemStatusRow[]> {
  return tx.query<ItemStatusRow>(
    `select /* work-items.status */ i.id, i.number, o.classification, i.category,
            o.lifecycle_state as state,
            case when o.lifecycle_state = 'open' then o.title end as title,
            case when o.lifecycle_state = 'open' then i.location end as location
       from work.work_item i join core.object o on o.id = i.id
      where i.list_id = $1`,
    [listId],
  );
}

export interface PersonRow extends Record<string, unknown> {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
}

/** The people `@name` may resolve to: the organization's humans this caller can see. */
export async function visiblePeople(tx: Tx, organizationId: string): Promise<PersonRow[]> {
  return tx.query<PersonRow>(
    `select /* work-items.people */ p.id, p.display_name as name, p.email
       from org.person p
      where p.organization = $1 and p.person_kind = 'human'
      order by p.display_name, p.id`,
    [organizationId],
  );
}
