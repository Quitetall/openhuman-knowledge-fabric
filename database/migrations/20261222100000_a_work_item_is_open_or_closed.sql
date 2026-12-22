-- migrate:up

-- KF-ADR-0044: work items. A team files findings on a work list and moves each one open ⇄ closed,
-- one act per move, in fewer steps than posting to a chat channel.
--
-- The ontology declares `work_list` (no lifecycle; key, independent_close, next_number) and
-- `work_item` (open ⇄ closed, nothing terminal), and five acts, none institutional. These are their
-- typed rows, laid out so that a read route can answer from them directly: the item's reference is
-- its list's key and its number (`SOMA-12`), and everything a list view, an item page or the
-- generated report shows is a column here or on the envelope — no master record, no search index.
--
-- THE ROWS ARE THE OBJECTS, as for every typed table: visibility defers to the envelope, row
-- security is forced, and the act write guard covers every write (install_action_context_guards,
-- below). The application inserts a list and an item and updates only the columns an act changes;
-- an item never moves to another list and is never renumbered, so neither column is updatable.
--
-- NUMBERING. `next_number` is the list's counter. open_work_item takes it with
--   update work.work_list set next_number = next_number + 1 where id = $1 returning next_number - 1
-- which row-locks the list until the act commits: a second open on the same list waits there and
-- then reads the committed counter, so two opens never draw one number. unique (list_id, number) is
-- the backstop the test plants against.
--
-- TWO GUARDS, named so a refusal reaches the caller as a 422 and not a 500 (asActionRefusal):
--   KF-WORK-001  a list is created by a person: an insert under an agent's attestation is refused,
--                whatever the API allowed (ADR 0035 makes the act the person's; ADR 0044 keeps
--                creating a list, and the grant it carries, theirs alone);
--   KF-WORK-002  an item takes its list's classification and organization. A grant on a list covers
--                its items (below), so an item classified below its list would leak to whoever an
--                organization-wide grant reaches at the lower classification.
-- @kf/work-control refuses both first, in plain words; these are what holds if it did not.
--
-- A GRANT ON A LIST COVERS ITS ITEMS. That is decided in @kf/authorization (enumerateAccessCoverage),
-- not in `org.effective_access_grant`: the view is unchanged. One thing here follows from it. A
-- compiled master record that holds a list's items for a reader is re-checked, when something is
-- written, only for the records the write names (20261011300000), and a grant names only its scope.
-- So a grant or revocation on a work list also names every item of the list
-- (`work_list_grant_names_items`, beside the plan's own triggers): a revoked list grant drops its
-- items from every compiled reading at the next read, exactly as it drops the list.

create table work.work_list (
  id                uuid primary key references core.object (id) on delete restrict,
  organization_id   uuid not null references org.organization (id) on delete restrict,
  key               text not null check (key ~ '^[A-Z][A-Z0-9]{1,9}$'),
  independent_close text[] not null default '{A}'
                    check (independent_close <@ array['A', 'B', 'C']::text[]),
  next_number       integer not null default 1 check (next_number >= 1),
  constraint work_list_key_unique unique (organization_id, key)
);

alter table work.work_list
  add column object_type text generated always as ('work_list') stored,
  add constraint work_list_is_work_list
    foreign key (id, object_type) references core.object (id, object_type);

comment on table work.work_list is
  'KF-ADR-0044: a work list, the typed row of a work_list object. Its key is unique in the '
  'organization and starts every item reference (KEY-N); next_number is the number the next item '
  'filed into it receives, drawn under the row lock of the update that advances it.';

create table work.work_item (
  id               uuid primary key references core.object (id) on delete restrict,
  list_id          uuid not null references work.work_list (id) on delete restrict,
  number           integer not null check (number >= 1),
  body             text check (body is null or length(btrim(body)) between 1 and 20000),
  category         text not null default 'B' check (category in ('A', 'B', 'C')),
  location         text check (location is null or length(btrim(location)) between 1 and 500),
  assignee_id      uuid references org.person (id) on delete restrict,
  evidence         text check (evidence is null or length(btrim(evidence)) between 1 and 4000),
  resolution       text check (resolution in ('fixed', 'duplicate', 'withdrawn', 'wont_fix')),
  closing_evidence text check (closing_evidence is null
                               or length(btrim(closing_evidence)) between 1 and 4000),
  closing_reason   text check (closing_reason is null
                               or length(btrim(closing_reason)) between 1 and 4000),
  duplicate_of     uuid,
  closed_by        uuid references org.person (id) on delete restrict,
  closed_at        timestamptz,
  constraint work_item_number_unique unique (list_id, number),
  constraint work_item_in_list unique (list_id, id),
  -- A duplicate repeats an item of the same list. Deferrable only so a restore may insert in id
  -- order; every act writes it immediate.
  constraint work_item_duplicate_in_list foreign key (list_id, duplicate_of)
    references work.work_item (list_id, id) deferrable initially immediate,
  constraint work_item_not_its_own_duplicate check (duplicate_of is null or duplicate_of <> id),
  -- The close is whole or absent: a closed item says how and by whom, and what each resolution
  -- needs is present (KF-ADR-0044). An open item carries none of it.
  constraint work_item_close_is_whole check (
    case
      when resolution is null then
        closing_evidence is null and closing_reason is null and duplicate_of is null
        and closed_by is null and closed_at is null
      else
        closed_by is not null and closed_at is not null
        and (resolution = 'duplicate') = (duplicate_of is not null)
        and (resolution not in ('fixed', 'wont_fix') or closing_evidence is not null)
        and (resolution <> 'withdrawn' or closing_reason is not null)
    end
  )
);

alter table work.work_item
  add column object_type text generated always as ('work_item') stored,
  add constraint work_item_is_work_item
    foreign key (id, object_type) references core.object (id, object_type);

comment on table work.work_item is
  'KF-ADR-0044: one finding on a work list, the typed row of a work_item object, referred to as '
  'its list''s key and its number. Whether it is open or closed is the envelope''s lifecycle '
  'state; the close (resolution, closing_evidence, closing_reason, duplicate_of, closed_by, '
  'closed_at) is whole while it is closed and cleared when it is reopened. Who filed it is the '
  'envelope''s created_by; notes live in the update acts.';

create index work_item_by_assignee on work.work_item (assignee_id) where assignee_id is not null;
create index work_item_duplicates on work.work_item (duplicate_of) where duplicate_of is not null;

-- KF-WORK-001 ---------------------------------------------------------------------------------

create function work.work_list_created_by_a_person() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, core
as $$
declare
  v_agent text := core.current_agent_or_null();
begin
  if v_agent is not null and not core.session_is_administrator() then
    raise exception 'KF-WORK-001: creating a work list is a person''s own act; agent % acting '
      'for this person may open, update, close and reopen items, and may not create a list',
      v_agent
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

revoke all on function work.work_list_created_by_a_person() from public;

create trigger work_list_created_by_a_person
  before insert on work.work_list
  for each row execute function work.work_list_created_by_a_person();

-- KF-WORK-002 ---------------------------------------------------------------------------------

-- Definer: the comparison must see both envelopes whatever the session may see; the session saw
-- the list already, or it could not have named it.
create function work.work_item_follows_its_list() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, core, work
as $$
declare
  v_item core.object%rowtype;
  v_list core.object%rowtype;
begin
  select * into v_item from core.object where id = new.id;
  select * into v_list from core.object where id = new.list_id;
  if v_item.id is null or v_list.id is null
     or v_item.classification is distinct from v_list.classification
     or v_item.organization_id is distinct from v_list.organization_id then
    raise exception 'KF-WORK-002: a work item takes its list''s classification and organization; '
      'item % is %, list % is %', new.id, coalesce(v_item.classification, 'absent'),
      new.list_id, coalesce(v_list.classification, 'absent')
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

revoke all on function work.work_item_follows_its_list() from public;

create trigger work_item_follows_its_list
  before insert on work.work_item
  for each row execute function work.work_item_follows_its_list();

-- Row security --------------------------------------------------------------------------------

alter table work.work_list enable row level security;
alter table work.work_list force row level security;
create policy work_list_scoped_read on work.work_list for select using (
    organization_id = (select core.current_organization())
    and exists (select 1 from core.object envelope where envelope.id = work_list.id)
  );
create policy work_list_scoped_insert on work.work_list for insert with check (
    organization_id = (select core.current_organization())
    and exists (select 1 from core.object envelope where envelope.id = work_list.id)
  );
create policy work_list_scoped_update on work.work_list for update
  using (
    organization_id = (select core.current_organization())
    and exists (select 1 from core.object envelope where envelope.id = work_list.id)
  )
  with check (
    organization_id = (select core.current_organization())
    and exists (select 1 from core.object envelope where envelope.id = work_list.id)
  );
create policy work_list_backup_read on work.work_list for select to kf_backup using (true);

alter table work.work_item enable row level security;
alter table work.work_item force row level security;
create policy work_item_scoped_read on work.work_item for select using (
    exists (select 1 from core.object envelope where envelope.id = work_item.id)
  );
create policy work_item_scoped_insert on work.work_item for insert with check (
    exists (select 1 from core.object envelope where envelope.id = work_item.id)
  );
create policy work_item_scoped_update on work.work_item for update
  using (
    exists (select 1 from core.object envelope where envelope.id = work_item.id)
  )
  with check (
    exists (select 1 from core.object envelope where envelope.id = work_item.id)
  );
create policy work_item_backup_read on work.work_item for select to kf_backup using (true);

grant select on work.work_list, work.work_item
  to kf_app, kf_worker, kf_readonly, kf_auditor, kf_backup;
grant insert (id, organization_id, key, independent_close) on work.work_list to kf_app;
grant update (next_number) on work.work_list to kf_app;
grant insert (id, list_id, number, body, category, location, assignee_id, evidence)
  on work.work_item to kf_app;
grant update (body, category, location, assignee_id, evidence, resolution, closing_evidence,
              closing_reason, duplicate_of, closed_by, closed_at)
  on work.work_item to kf_app;

-- Search text ---------------------------------------------------------------------------------

-- A work item is found by its reference and what it says; a list by its key. Everything else
-- about search.text_for is 20260926000100's, unchanged.
create or replace function search.text_for(p_object uuid) returns text
language sql
stable
security definer
set search_path = core, quality, content, search, pg_catalog
as $$
  select concat_ws(' ',
    search.text_for_structured_record(p_object),
    (
      select string_agg(a.text_content, ' ' order by a.ordinal)
        from quality.controlled_document d
        join content.document_parse p on p.artifact_version_id = d.content_version
        join content.document_atom a on a.parse_id = p.id
       where d.id = p_object
    ),
    (
      select string_agg(a.text_content, ' ' order by a.ordinal)
        from content.document_atom a
       where a.parse_id = (
         select p.id
           from content.artifact_version v
           join content.document_parse p on p.artifact_version_id = v.id
          where v.artifact_id = p_object
          order by v.version_no desc, p.created_at desc, p.id desc
          limit 1
       )
    ),
    (
      select concat_ws(' ', l.key || '-' || i.number, i.body, i.location, i.evidence,
                       i.closing_evidence, i.closing_reason)
        from work.work_item i
        join work.work_list l on l.id = i.list_id
       where i.id = p_object
    ),
    (select l.key from work.work_list l where l.id = p_object)
  )
$$;

comment on function search.text_for(uuid) is
  'What the search index holds for a record: its structured fields, a controlled document''s '
  'current content, an artifact''s newest parsed text (20260926000100), and a work item''s '
  'reference and text or a work list''s key (KF-ADR-0044).';

-- A grant on a list names its items -----------------------------------------------------------

-- What a master-record reading must re-check after a grant on a work list is written: the list (the
-- plan's own trigger names it) and every item of it, which the grant covers too. Definer: the items
-- are named whatever the writing session may see. Row-level, because a trigger with transition
-- tables answers one event and a grant is written by insert and revoked by update.
create function work.work_list_grant_names_items() returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  insert into content.master_record_input_write (organization_id, object_id)
  select case when core.session_is_administrator() then null
              else core.current_organization() end,
         item.id
    from work.work_item item
   where item.list_id = new.scope_object_id
  on conflict do nothing;
  return null;
end
$$;

revoke all on function work.work_list_grant_names_items() from public;

create trigger work_list_grant_names_items
  after insert or update on org.access_grant
  for each row execute function work.work_list_grant_names_items();

-- The act write guard on the new tables, and the master-record input triggers (both idempotent).
select core.install_action_context_guards();
select content.install_master_record_input_triggers();

-- migrate:down

drop trigger work_list_grant_names_items on org.access_grant;
drop function work.work_list_grant_names_items();

create or replace function search.text_for(p_object uuid) returns text
language sql
stable
security definer
set search_path = core, quality, content, search, pg_catalog
as $$
  select concat_ws(' ',
    search.text_for_structured_record(p_object),
    (
      select string_agg(a.text_content, ' ' order by a.ordinal)
        from quality.controlled_document d
        join content.document_parse p on p.artifact_version_id = d.content_version
        join content.document_atom a on a.parse_id = p.id
       where d.id = p_object
    ),
    (
      select string_agg(a.text_content, ' ' order by a.ordinal)
        from content.document_atom a
       where a.parse_id = (
         select p.id
           from content.artifact_version v
           join content.document_parse p on p.artifact_version_id = v.id
          where v.artifact_id = p_object
          order by v.version_no desc, p.created_at desc, p.id desc
          limit 1
       )
    )
  )
$$;

drop table work.work_item;
drop table work.work_list;
drop function work.work_item_follows_its_list();
drop function work.work_list_created_by_a_person();
