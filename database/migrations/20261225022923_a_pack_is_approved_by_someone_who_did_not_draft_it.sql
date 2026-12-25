-- migrate:up

-- A qualification pack is approved by someone other than the person who drafted it (ADR 0038
-- decisions 3 and 13; SAS §24A, §23; KF-SAS-RQ-047).
--
-- Approving a pack revision is an institutional act (`requires: act`), and it judges the draft:
-- whether its requirements are the right ones, its consequences true, its resources the
-- authoritative ones. Until now the person who drafted a revision could approve it in the next
-- act, so an approved pack could have had no second reader at all, and nothing said so. Now the
-- approval is refused to the revision's drafter, here and in the dispatcher (`separation_of_duty`,
-- which names the refusal first), and its preflight, so the web offers the gesture only to someone
-- else who holds the authority.
--
-- Not changed: `supersede_qualification_pack` still writes a later revision approved in the same
-- act by the person who wrote it, so a revision after the first still has one reader. Whether to
-- split supersession into a draft and an approval is the owner's decision (SAS §100). An
-- administrator session (the owner credential) is unchanged: it bypasses this trigger as before.
--
-- The function is replaced whole; only the approval branch gains the check (KF-QUAL-005).

create or replace function org.qualification_pack_bounded() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, core, org
as $$
begin
  if core.session_is_administrator() then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'KF-QUAL-004: % is retired, never deleted (Law 6)', tg_table_name
      using errcode = 'check_violation';
  end if;
  if tg_table_name = 'qualification_pack_revision' and tg_op = 'UPDATE' then
    if old.approved_at is not null
       or (to_jsonb(new) - array['approved_by', 'approved_by_action', 'approved_at'])
          is distinct from (to_jsonb(old) - array['approved_by', 'approved_by_action', 'approved_at'])
       or core.current_action_type() is distinct from 'approve_qualification_pack' then
      raise exception 'KF-QUAL-004: a pack revision is approved once, by approve_qualification_pack, '
        'and never otherwise changed'
        using errcode = 'check_violation';
    end if;
    -- KF-SAS-RQ-047: approving a revision judges its drafting, so it is refused to whoever drafted
    -- it. The dispatcher refuses it first, by name (separation_of_duty); this is the authority.
    if core.current_actor_or_null() = old.drafted_by then
      raise exception 'KF-QUAL-005: the person who drafted revision % of a pack does not approve it; '
        'another person with the authority to approve packs does (KF-SAS-RQ-047)', old.revision
        using errcode = 'check_violation';
    end if;
    new.approved_by := core.current_actor_or_null();
    new.approved_by_action := core.current_action_id();
    new.approved_at := now();
    return new;
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'KF-QUAL-004: % is append-only', tg_table_name
      using errcode = 'check_violation';
  end if;
  if coalesce(core.current_action_type(), '') not in ('draft_qualification_pack',
                                                     'supersede_qualification_pack') then
    raise exception 'KF-QUAL-002: % is written only by draft_qualification_pack or '
      'supersede_qualification_pack; this transaction recorded %', tg_table_name,
      coalesce(core.current_action_type(), 'no act')
      using errcode = 'check_violation';
  end if;
  if tg_table_name = 'qualification_pack_revision' then
    new.organization_id := core.current_organization();
    new.drafted_by := core.current_actor_or_null();
    new.drafted_by_action := core.current_action_id();
    new.drafted_at := now();
    -- A superseding revision is approved by the act that writes it; a draft is not.
    if core.current_action_type() = 'supersede_qualification_pack' then
      new.approved_by := core.current_actor_or_null();
      new.approved_by_action := core.current_action_id();
      new.approved_at := now();
    else
      new.approved_by := null;
      new.approved_by_action := null;
      new.approved_at := null;
    end if;
  elsif tg_table_name = 'qualification_requirement_revision' then
    -- KF-QUAL-003: a requirement at a revision means one thing.
    if exists (select 1 from org.qualification_requirement_revision rr
                where rr.organization_id = new.organization_id
                  and rr.requirement_key = new.requirement_key
                  and rr.revision = new.revision) then
      raise exception 'KF-QUAL-003: requirement % revision % is already defined; a changed '
        'requirement is a new revision, and an unchanged one is referenced, not redefined',
        new.requirement_key, new.revision
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end
$$;


-- migrate:down

create or replace function org.qualification_pack_bounded() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, core, org
as $$
begin
  if core.session_is_administrator() then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'KF-QUAL-004: % is retired, never deleted (Law 6)', tg_table_name
      using errcode = 'check_violation';
  end if;
  if tg_table_name = 'qualification_pack_revision' and tg_op = 'UPDATE' then
    if old.approved_at is not null
       or (to_jsonb(new) - array['approved_by', 'approved_by_action', 'approved_at'])
          is distinct from (to_jsonb(old) - array['approved_by', 'approved_by_action', 'approved_at'])
       or core.current_action_type() is distinct from 'approve_qualification_pack' then
      raise exception 'KF-QUAL-004: a pack revision is approved once, by approve_qualification_pack, '
        'and never otherwise changed'
        using errcode = 'check_violation';
    end if;
    new.approved_by := core.current_actor_or_null();
    new.approved_by_action := core.current_action_id();
    new.approved_at := now();
    return new;
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'KF-QUAL-004: % is append-only', tg_table_name
      using errcode = 'check_violation';
  end if;
  if coalesce(core.current_action_type(), '') not in ('draft_qualification_pack',
                                                     'supersede_qualification_pack') then
    raise exception 'KF-QUAL-002: % is written only by draft_qualification_pack or '
      'supersede_qualification_pack; this transaction recorded %', tg_table_name,
      coalesce(core.current_action_type(), 'no act')
      using errcode = 'check_violation';
  end if;
  if tg_table_name = 'qualification_pack_revision' then
    new.organization_id := core.current_organization();
    new.drafted_by := core.current_actor_or_null();
    new.drafted_by_action := core.current_action_id();
    new.drafted_at := now();
    -- A superseding revision is approved by the act that writes it; a draft is not.
    if core.current_action_type() = 'supersede_qualification_pack' then
      new.approved_by := core.current_actor_or_null();
      new.approved_by_action := core.current_action_id();
      new.approved_at := now();
    else
      new.approved_by := null;
      new.approved_by_action := null;
      new.approved_at := null;
    end if;
  elsif tg_table_name = 'qualification_requirement_revision' then
    -- KF-QUAL-003: a requirement at a revision means one thing.
    if exists (select 1 from org.qualification_requirement_revision rr
                where rr.organization_id = new.organization_id
                  and rr.requirement_key = new.requirement_key
                  and rr.revision = new.revision) then
      raise exception 'KF-QUAL-003: requirement % revision % is already defined; a changed '
        'requirement is a new revision, and an unchanged one is referenced, not redefined',
        new.requirement_key, new.revision
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end
$$;

