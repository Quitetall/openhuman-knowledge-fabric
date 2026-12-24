-- migrate:up

-- A context disclosure says when its text was for a model on the reader's own computer
-- (KF-ADR-0046; KF-SAS-RQ-250, REQ-277).
--
-- Ask may be answered by a model on the reader's own computer, reached by the reader's browser
-- (ADR 0046). The web application then reads the context exactly as for any turn —
-- `POST /context-source/retrieve` and `/read`, as the person, under current authority — and hands
-- the prompt to the browser. Each of those reads is already a recorded disclosure (20260926000300);
-- this records, on the same row, who the text was for: `model_recipient = 'reader_device'`.
--
-- WHAT IT IS. The web application's declaration, made when the turn is prepared and before any
-- model is asked, that the text goes to the reader's own computer. The database cannot see the
-- reader's computer and does not claim to: like the rest of the row it says what the Fabric
-- served and to whom it said it was serving it. Null means not stated — LAMU's compiler, or the
-- in-app agent's server-side turn, whose model the router chooses after the reads (ADR 0040).
--
-- NOTHING ELSE MOVES. No text, no person, no model name, no address: the closed value is the whole
-- of what is added, so the row still names nobody and holds no record content. The seam takes the
-- value as a parameter and checks it against the same closed set as the column; who, where and
-- which agent still come from the sealed context, never from the caller.

alter table search.context_disclosure
  add column model_recipient text
    constraint context_disclosure_model_recipient check (model_recipient = 'reader_device');

comment on column search.context_disclosure.model_recipient is
  'Who the disclosed context was for, as the web application declared it when the turn was '
  'prepared: reader_device (a model on the reader''s own computer, ADR 0046), or null (not stated).';

grant select (model_recipient) on search.context_disclosure to kf_app;

drop function search.record_context_disclosure(text, text, text, uuid, text, text, text, integer, integer);

create function search.record_context_disclosure(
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

revoke all on function search.record_context_disclosure(text, text, text, uuid, text, text, text, integer, integer, text)
  from public;
grant execute on function search.record_context_disclosure(text, text, text, uuid, text, text, text, integer, integer, text)
  to kf_app;

-- migrate:down

drop function search.record_context_disclosure(text, text, text, uuid, text, text, text, integer, integer, text);

create function search.record_context_disclosure(
  p_operation         text,
  p_refusal           text,
  p_corpus_digest     text,
  p_object            uuid,
  p_revision          text,
  p_text_digest       text,
  p_references_digest text,
  p_reference_count   integer,
  p_omitted_count     integer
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
     references_digest, reference_count, omitted_count, agent_participation, asker_rank, asker_key)
  values (
    v_org, p_operation, p_refusal, p_corpus_digest, p_object, p_revision, p_text_digest,
    p_references_digest, p_reference_count, p_omitted_count,
    core.sealed_setting('kf.agent_participation', true),
    v_rank,
    public.hmac(convert_to(v_principal, 'UTF8'), search.current_asker_key(), 'sha256')
  )
  returning id into v_id;
  return v_id;
end
$$;

revoke all on function search.record_context_disclosure(text, text, text, uuid, text, text, text, integer, integer)
  from public;
grant execute on function search.record_context_disclosure(text, text, text, uuid, text, text, text, integer, integer)
  to kf_app;

alter table search.context_disclosure drop column model_recipient;
