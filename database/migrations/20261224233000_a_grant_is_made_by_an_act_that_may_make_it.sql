-- migrate:up

-- An access grant is recorded only by an act that may make it (REQ-281; ADR 0016, KF-ADR-0044,
-- REQ-280).
--
-- Three acts write `org.access_grant`, and the insert policy asked only that a grant name the
-- sealed actor and the act in progress. That left the shape of a grant to the application:
-- `grant_access` is institutional and the ledger row's trigger checks its act authority
-- (20260924000100), but nothing in the database stopped any other act's transaction from writing
-- a grant of any capability, to anyone, at any scope — a compromised API could record an
-- observation and grant itself organization-wide `act` in the same transaction, which is exactly
-- what `action_requires_act_authority` exists to refuse.
--
-- What each act may write, refused here otherwise:
--
--   grant_access        any grant, on a target of the act. Its authority was decided on the
--                       ledger row, over the same targets.
--   create_work_list    read and act for the act's own actor, on the work list it created
--                       (KF-ADR-0044: the creator reads the list and may share it).
--   any other act       read for the act's own actor, on an observation or artifact the actor
--                       created in this act, capped at that record's classification and
--                       open-ended: the author's read grant (REQ-280), recorded when nothing
--                       else reaches the record. Never act, never to anyone else, never above
--                       the record, and never on a record that shows other records (a
--                       composition, a pack, an overview), which could show what its author
--                       may not read.
--
-- Every grant names its act's target as its scope, in the act's organization, and none is
-- delegated. The owner's sessions (`core.session_is_administrator()`) are not checked here: the
-- admin commands and the fixtures they share write grants as the owner credential, as they write
-- people and role assignments.
--
-- "Created in this act" is read from the record itself, so the facts it rests on are made
-- permanent here too. On the application's logins a record's `created_at` is its transaction's
-- start, as the column's default already makes it, and `created_by`, `created_at` and
-- `object_type` never change afterwards (`object_guard_6_creation_facts`; `organization_id` is
-- held by the update policy). Until now an act could rewrite `created_by` on any record it could
-- see, and so claim another person's record as its own. A grant is then the creating act's only
-- when its record was created in the act's transaction: a later act, or one that rewrote who
-- created the record, is refused. Two acts share a transaction only when one dispatcher call
-- composes them, by one person (§100.89).

create function core.object_creation_facts_are_permanent() returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_changed text[] := array[]::text[];
begin
  if core.session_is_administrator() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.created_at is distinct from transaction_timestamp() then
      raise exception 'a record is created at its transaction''s start, not at %', new.created_at
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if new.created_by is distinct from old.created_by then
    v_changed := array_append(v_changed, 'created_by');
  end if;
  if new.created_at is distinct from old.created_at then
    v_changed := array_append(v_changed, 'created_at');
  end if;
  if new.object_type is distinct from old.object_type then
    v_changed := array_append(v_changed, 'object_type');
  end if;
  if new.organization_id is distinct from old.organization_id then
    v_changed := array_append(v_changed, 'organization_id');
  end if;
  if cardinality(v_changed) > 0 then
    raise exception '% %: % may not change; who created a record, when and as what is permanent',
      old.object_type, old.id, array_to_string(v_changed, ', ')
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

comment on function core.object_creation_facts_are_permanent() is
  'On the application''s logins a record is created at its transaction''s start, and its '
  'created_by, created_at, object_type and organization_id never change (REQ-281).';

revoke all on function core.object_creation_facts_are_permanent() from public;

-- After object_guard_1_context .. object_guard_5_closed_identity: BEFORE triggers fire in name
-- order, and a closed record's own refusal is the clearer message.
create trigger object_guard_6_creation_facts
  before insert or update on core.object
  for each row execute function core.object_creation_facts_are_permanent();

create function org.access_grant_made_by_its_act() returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_action_type text;
  v_targets uuid[];
  v_scope_type text;
  v_scope_creator uuid;
  v_scope_classification text;
  v_scope_organization uuid;
  v_scope_created_at timestamptz;
begin
  if core.session_is_administrator() then
    return new;
  end if;
  select a.action_type, a.target_ids into v_action_type, v_targets
    from core.action a
   where a.id = new.granted_by_action and a.organization_id = new.organization_id;
  if v_action_type is null then
    raise exception 'access grant names act %, which is not recorded in its organization',
      new.granted_by_action
      using errcode = 'check_violation';
  end if;
  if not (new.scope_object_id = any (v_targets)) then
    raise exception 'access grant scope % is not a target of the act that grants it (%)',
      new.scope_object_id, v_action_type
      using errcode = 'check_violation';
  end if;
  if new.delegated_from is not null and v_action_type <> 'grant_access' then
    raise exception '% may not record a delegated grant; only grant_access delegates', v_action_type
      using errcode = 'check_violation';
  end if;
  if v_action_type = 'grant_access' then
    return new;
  end if;

  select o.object_type, o.created_by, o.classification, o.organization_id, o.created_at
    into v_scope_type, v_scope_creator, v_scope_classification, v_scope_organization,
         v_scope_created_at
    from core.object o where o.id = new.scope_object_id;
  if new.principal_kind <> 'person'
     or new.principal_id <> new.granted_by
     or v_scope_creator is distinct from new.granted_by
     or v_scope_organization is distinct from new.organization_id
     or new.valid_to is not null then
    raise exception
      '% may grant only its own actor, open-ended, on a record that actor created; % % to % is '
      'grant_access''s to make', v_action_type, new.capability, new.scope_object_id,
      new.principal_id
      using errcode = 'check_violation';
  end if;
  -- The act that created the record, not a later one: the record was created in this
  -- transaction (object_guard_6_creation_facts keeps created_at and created_by what they were).
  if v_scope_created_at is distinct from transaction_timestamp() then
    raise exception
      '% did not create %, so it may not grant on it; a later grant is grant_access''s to make',
      v_action_type, new.scope_object_id
      using errcode = 'check_violation';
  end if;
  if v_action_type = 'create_work_list' and v_scope_type = 'work_list' then
    return new;
  end if;
  if v_scope_type not in ('observation', 'artifact') then
    raise exception
      'an author''s grant is on an observation or artifact they added; % shows other records, '
      'and its author reads it by grant_access', v_scope_type
      using errcode = 'check_violation';
  end if;
  if new.capability <> 'read'
     or new.classification_ceiling is distinct from v_scope_classification then
    raise exception
      'an author''s grant is read on the record they added, capped at its classification (%); '
      '% gave % capped at %', v_scope_classification, v_action_type, new.capability,
      coalesce(new.classification_ceiling, 'nothing')
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

comment on function org.access_grant_made_by_its_act() is
  'Refuses an access grant its act may not make: grant_access makes any on its targets; '
  'create_work_list read and act for its actor on the list it created; any other act only its '
  'actor''s read on an observation or artifact it created, at its classification (REQ-280, '
  'REQ-281).';

revoke all on function org.access_grant_made_by_its_act() from public;

create trigger access_grant_made_by_its_act
  before insert on org.access_grant
  for each row execute function org.access_grant_made_by_its_act();

-- migrate:down

drop trigger access_grant_made_by_its_act on org.access_grant;
drop function org.access_grant_made_by_its_act();
drop trigger object_guard_6_creation_facts on core.object;
drop function core.object_creation_facts_are_permanent();
