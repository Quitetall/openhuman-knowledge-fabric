-- migrate:up

-- A compilation that reuses an older claim makes it the person's latest (SAS §100.71, §100.98;
-- ADR 0013; KF-SAS-RQ-111, RQ-112).
--
-- THE DEFECT. A master record's identity is its corpus (ADR 0013): `content.master_record` is
-- unique on (person, organization, corpus digest), append-only, and a compilation that finds its
-- corpus already claimed returns that claim instead of inserting. The latest claim was chosen by
-- `compiled_at`. So after a reader's corpus went X → Y → X — an exclusion or a hold withheld one
-- of their records, then was released — the third compilation reused claim A (corpus X) and
-- inserted nothing, and claim B (corpus Y), compiled in between, stayed latest. Every view then
-- read B, found it stale, and answered `409 master_record_stale`, straight after
-- `POST /objects/:id/refresh` too; the master document, the dashboard and the context source read
-- B's members, so the released record stayed hidden until the corpus changed again.
--
-- WHAT IS RECORDED. `content.master_record_reuse`: one row each time a compilation reuses a claim
-- that is not already the person's latest — the claim, the person and organization it belongs to
-- (held to the claim's own by a foreign key), the compilation's time, and who recorded it under
-- which act. Written under the act like the claim itself, by the same insert rule; append-only;
-- one per act. A compilation that reuses the claim that is already latest, the common case of a
-- refresh over an unchanged corpus, records nothing.
--
-- WHAT DECIDES "LATEST". `content.latest_master_record(person, organization, rank, as_of)`: the
-- claim of the newest compilation, whether that compilation inserted it (`master_record.
-- compiled_at`) or reused it (`master_record_reuse.compiled_at`), among the claims the caller can
-- see; ties go to the later recording, then the larger id, exactly as the order it replaces. Every
-- reader of "the latest claim" now asks it: the Object View, `GET /master-record`, the master
-- document (and its claim at a cursor, `as_of`), the dashboard, the context source, and
-- `search.record_context_disclosure`, a definer, which passes its bound rank because row security
-- does not apply to it. It is SECURITY INVOKER: under the caller's row security it sees what the
-- caller sees and nothing more, and with `p_max_rank` it also refuses claims above that rank.
--
-- WHY NOT THE CURRENCY ROWS. `content.master_record_currency` already has a row per compilation
-- of a person's own record, naming the claim it produced or reused. It is a transient observation
-- (§64B, 20260926110100): swept after 7 days, excluded from the export and from backup data,
-- dropped on restore, and recorded only for a person's OWN compilation. Choosing the latest claim
-- by it would make the answer change when the sweep runs and after every restore. The reuse is a
-- fact about the person's record, so it is kept like the claim: exported, restored, backed up.
--
-- WHY NOT A SECOND CLAIM ROW. One claim per corpus is ADR 0013's decision, held by the unique key
-- and the append-only trigger; neither is touched. A reuse row is not a claim and carries none of
-- one: no manifest, no digest, no items.
--
-- NOT AN INPUT. A reuse row changes which claim is latest, never what any permitted set reads: the
-- payload walk skips every `master_record%` table by name, and no input's row security reads it.
-- It is exempt from the record of input writes, as `content.master_record` is. The currency
-- shortcut stays sound because it answers for one claim at a time: a compilation that reuses a
-- claim also records that claim current (`content.record_master_record_currency`), and a view asks
-- currency of whichever claim is latest.
--
-- NOTHING EXISTING IS BACKFILLED. Which claim an earlier compilation reused was never recorded: the
-- act's ledger row does not name it. A person left with a stale latest claim is mended by their
-- next compilation, which now records the reuse. Reverting this migration drops the reuses and
-- returns to choosing by `compiled_at`, the defect included.

-- The composite key the reuse's foreign key names, so that a reuse can only name a claim of the
-- person and organization it says it belongs to, on every path, the owner's restore included.
alter table content.master_record
  add constraint master_record_claim_key unique (id, person_id, organization_id);

create table content.master_record_reuse (
  id                 uuid primary key default uuidv7(),
  master_record_id   uuid not null,
  person_id          uuid not null,
  organization_id    uuid not null,
  compiled_at        timestamptz not null,
  recorded_at        timestamptz not null default now(),
  recorded_by        uuid not null,
  recorded_by_action uuid not null references core.action (id) on delete restrict,
  constraint master_record_reuse_claim
    foreign key (master_record_id, person_id, organization_id)
    references content.master_record (id, person_id, organization_id) on delete restrict,
  constraint master_record_reuse_once_per_act unique (recorded_by_action)
);

-- The latest reuse per person and organization, in the order content.latest_master_record reads.
create index master_record_reuse_latest
  on content.master_record_reuse
    (person_id, organization_id, compiled_at desc, recorded_at desc, id desc);
create index master_record_reuse_by_claim on content.master_record_reuse (master_record_id);

comment on table content.master_record_reuse is
  'A compilation that reused an existing claim (same corpus, ADR 0013) that was not the person''s '
  'latest, which makes it their latest again. Append-only; written under the compiling act like '
  'the claim; read through content.latest_master_record. Not a claim and not an input.';

create trigger master_record_reuse_append_only
  before update or delete or truncate on content.master_record_reuse
  for each statement execute function core.refuse_mutation();

alter table content.master_record_reuse enable row level security;
alter table content.master_record_reuse force row level security;

-- Visible exactly when its claim is: in the bound organization, at or below the bound ceiling.
create policy master_record_reuse_scope on content.master_record_reuse
  for select using (
    organization_id = (select core.current_organization())
    and exists (
      select 1 from content.master_record master
       where master.id = master_record_reuse.master_record_id
    )
  );

-- Written as the claim is (master_record_insert): in the bound organization, by the bound actor,
-- under the act in progress before its audit link, and only of a claim the writer can see.
create policy master_record_reuse_insert on content.master_record_reuse
  for insert with check (
    organization_id = (select core.current_organization())
    and recorded_by = (select core.current_actor())
    and recorded_by_action = (select core.current_action_id())
    and not exists (
      select 1 from core.audit_event event
       where event.action_id = master_record_reuse.recorded_by_action
    )
    and exists (
      select 1 from content.master_record master
       where master.id = master_record_reuse.master_record_id
         and master.person_id = master_record_reuse.person_id
         and master.organization_id = master_record_reuse.organization_id
    )
  );

create policy master_record_reuse_backup_read on content.master_record_reuse
  for select to kf_backup using (true);

revoke all on content.master_record_reuse from public;
grant select, insert on content.master_record_reuse to kf_app, kf_worker;
grant select on content.master_record_reuse to kf_readonly, kf_auditor, kf_backup;

-- Every write by kf_app or kf_worker belongs to a recorded act (20260925011000).
select core.install_action_context_guards();

insert into content.master_record_input_exemption (table_name, reason) values
  ('content.master_record_reuse',
   'Which existing claim a compilation reused; it chooses the latest claim, never what a '
   'permitted set reads, and the payload walk excludes every master_record table by name.');

/**
 * The id of the person's latest claim in the organization: the claim of the newest compilation,
 * whether that compilation inserted it or reused it. Ties go to the later recording, then the
 * larger id. `p_max_rank` (null: no limit beyond the caller's row security) leaves out claims
 * above that classification rank; `p_as_of` (null: now) leaves out compilations after it, which
 * is "the claim that was latest then". SECURITY INVOKER: it reads under the caller's row security.
 */
create function content.latest_master_record(
  p_person       uuid,
  p_organization uuid,
  p_max_rank     integer default null,
  p_as_of        timestamptz default null
) returns uuid
language sql
stable
security invoker
set search_path = pg_catalog
as $$
  select latest.id
    from (
      (select claim.id, claim.compiled_at, claim.recorded_at, claim.id as tiebreak
         from content.master_record claim
         join registry.classification c on c.id = claim.effective_classification
        where claim.person_id = p_person
          and claim.organization_id = p_organization
          and (p_max_rank is null or c.rank <= p_max_rank)
          and (p_as_of is null or claim.compiled_at <= p_as_of)
        order by claim.compiled_at desc, claim.recorded_at desc, claim.id desc
        limit 1)
      union all
      (select reuse.master_record_id, reuse.compiled_at, reuse.recorded_at, reuse.id
         from content.master_record_reuse reuse
         join content.master_record claim on claim.id = reuse.master_record_id
         join registry.classification c on c.id = claim.effective_classification
        where reuse.person_id = p_person
          and reuse.organization_id = p_organization
          and (p_max_rank is null or c.rank <= p_max_rank)
          and (p_as_of is null or reuse.compiled_at <= p_as_of)
        order by reuse.compiled_at desc, reuse.recorded_at desc, reuse.id desc
        limit 1)
    ) latest
   order by latest.compiled_at desc, latest.recorded_at desc, latest.tiebreak desc
   limit 1
$$;

revoke all on function content.latest_master_record(uuid, uuid, integer, timestamptz) from public;
grant execute on function content.latest_master_record(uuid, uuid, integer, timestamptz)
  to kf_app, kf_worker;

-- The context source binds a disclosure to the person's latest claim at the bound ceiling. Same
-- function as 20261224204600, one statement changed: that claim is content.latest_master_record's.
create or replace function search.record_context_disclosure(
  p_operation         text,
  p_refusal           text,
  p_corpus_digest     text,
  p_object            uuid,
  p_revision          text,
  p_text_digest       text,
  p_references_digest text,
  p_reference_count   integer,
  p_omitted_count     integer,
  p_model_recipient   text default null
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, core, search, content, registry
as $$
declare
  v_principal text := core.sealed_setting('kf.principal', true);
  v_org       uuid := core.current_organization();
  v_rank      integer := core.current_classification_rank();
  v_latest    text;
  v_claim     uuid;
  v_id        uuid;
begin
  if v_principal is null or v_org is null then
    raise exception 'a context disclosure is recorded only for a bound person'
      using errcode = 'insufficient_privilege';
  end if;

  if p_model_recipient is not null and p_model_recipient <> 'reader_device' then
    raise exception 'model recipient % is not one a disclosure records', p_model_recipient
      using errcode = 'check_violation';
  end if;

  if p_corpus_digest is not null then
    -- A definer reads past row security, so the bound rank is passed: the latest claim at or
    -- below it, by the one rule every reader of "the latest claim" uses.
    select m.id, m.corpus_digest into v_claim, v_latest
      from content.master_record m
     where m.id = content.latest_master_record(v_principal::uuid, v_org, v_rank);
    if v_latest is distinct from p_corpus_digest then
      raise exception 'corpus digest % is not the bound person''s current master record', p_corpus_digest
        using errcode = 'insufficient_privilege';
    end if;
    -- A read, or a revision check, is bound to the claim only if the claim included that record
    -- at that revision: the record is then a member of the person's agent_context, exactly as
    -- disclosed (a revision check discloses that it still is).
    if p_operation in ('read', 'revision') and p_refusal is null and not exists (
      select 1 from content.master_record_item i
       where i.master_record_id = v_claim
         and i.object_id = p_object
         and i.item_state = 'included'
         and i.content_digest = p_revision) then
      raise exception 'record % at revision % is not in the master record it is bound to',
        p_object, p_revision
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  if p_refusal = 'KF-CTX-001' and p_object is not null then
    raise exception 'a record that was not found is not named'
      using errcode = 'insufficient_privilege';
  end if;

  if p_object is not null then
    if p_refusal = 'KF-CTX-002' then
      if not exists (
        select 1
          from content.master_record m
          join registry.classification c on c.id = m.effective_classification
          join content.master_record_item i on i.master_record_id = m.id
         where m.person_id = v_principal::uuid
           and m.organization_id = v_org
           and c.rank <= v_rank
           and i.object_id = p_object
           and i.item_state = 'included') then
        raise exception 'record % was never in the bound person''s master record', p_object
          using errcode = 'insufficient_privilege';
      end if;
    elsif not exists (
      select 1
        from core.object o
        join registry.classification c on c.id = o.classification
       where o.id = p_object
         and o.organization_id = v_org
         and c.rank <= v_rank) then
      raise exception 'record % is not within the bound context', p_object
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  insert into search.context_disclosure
    (organization_id, operation, refusal, corpus_digest, object_id, revision, text_digest,
     references_digest, reference_count, omitted_count, agent_participation, model_recipient,
     asker_rank, asker_key)
  values (
    v_org, p_operation, p_refusal, p_corpus_digest, p_object, p_revision, p_text_digest,
    p_references_digest, p_reference_count, p_omitted_count,
    core.sealed_setting('kf.agent_participation', true),
    p_model_recipient,
    v_rank,
    public.hmac(convert_to(v_principal, 'UTF8'), search.current_asker_key(), 'sha256')
  )
  returning id into v_id;
  return v_id;
end
$$;

-- migrate:down

create or replace function search.record_context_disclosure(
  p_operation         text,
  p_refusal           text,
  p_corpus_digest     text,
  p_object            uuid,
  p_revision          text,
  p_text_digest       text,
  p_references_digest text,
  p_reference_count   integer,
  p_omitted_count     integer,
  p_model_recipient   text default null
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, core, search, content, registry
as $$
declare
  v_principal text := core.sealed_setting('kf.principal', true);
  v_org       uuid := core.current_organization();
  v_rank      integer := core.current_classification_rank();
  v_latest    text;
  v_claim     uuid;
  v_id        uuid;
begin
  if v_principal is null or v_org is null then
    raise exception 'a context disclosure is recorded only for a bound person'
      using errcode = 'insufficient_privilege';
  end if;

  if p_model_recipient is not null and p_model_recipient <> 'reader_device' then
    raise exception 'model recipient % is not one a disclosure records', p_model_recipient
      using errcode = 'check_violation';
  end if;

  if p_corpus_digest is not null then
    select m.id, m.corpus_digest into v_claim, v_latest
      from content.master_record m
      join registry.classification c on c.id = m.effective_classification
     where m.person_id = v_principal::uuid
       and m.organization_id = v_org
       and c.rank <= v_rank
     order by m.compiled_at desc, m.recorded_at desc, m.id desc
     limit 1;
    if v_latest is distinct from p_corpus_digest then
      raise exception 'corpus digest % is not the bound person''s current master record', p_corpus_digest
        using errcode = 'insufficient_privilege';
    end if;
    -- A read, or a revision check, is bound to the claim only if the claim included that record
    -- at that revision: the record is then a member of the person's agent_context, exactly as
    -- disclosed (a revision check discloses that it still is).
    if p_operation in ('read', 'revision') and p_refusal is null and not exists (
      select 1 from content.master_record_item i
       where i.master_record_id = v_claim
         and i.object_id = p_object
         and i.item_state = 'included'
         and i.content_digest = p_revision) then
      raise exception 'record % at revision % is not in the master record it is bound to',
        p_object, p_revision
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  if p_refusal = 'KF-CTX-001' and p_object is not null then
    raise exception 'a record that was not found is not named'
      using errcode = 'insufficient_privilege';
  end if;

  if p_object is not null then
    if p_refusal = 'KF-CTX-002' then
      if not exists (
        select 1
          from content.master_record m
          join registry.classification c on c.id = m.effective_classification
          join content.master_record_item i on i.master_record_id = m.id
         where m.person_id = v_principal::uuid
           and m.organization_id = v_org
           and c.rank <= v_rank
           and i.object_id = p_object
           and i.item_state = 'included') then
        raise exception 'record % was never in the bound person''s master record', p_object
          using errcode = 'insufficient_privilege';
      end if;
    elsif not exists (
      select 1
        from core.object o
        join registry.classification c on c.id = o.classification
       where o.id = p_object
         and o.organization_id = v_org
         and c.rank <= v_rank) then
      raise exception 'record % is not within the bound context', p_object
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  insert into search.context_disclosure
    (organization_id, operation, refusal, corpus_digest, object_id, revision, text_digest,
     references_digest, reference_count, omitted_count, agent_participation, model_recipient,
     asker_rank, asker_key)
  values (
    v_org, p_operation, p_refusal, p_corpus_digest, p_object, p_revision, p_text_digest,
    p_references_digest, p_reference_count, p_omitted_count,
    core.sealed_setting('kf.agent_participation', true),
    p_model_recipient,
    v_rank,
    public.hmac(convert_to(v_principal, 'UTF8'), search.current_asker_key(), 'sha256')
  )
  returning id into v_id;
  return v_id;
end
$$;

drop function content.latest_master_record(uuid, uuid, integer, timestamptz);
delete from content.master_record_input_exemption where table_name = 'content.master_record_reuse';
drop table content.master_record_reuse;
alter table content.master_record drop constraint master_record_claim_key;
