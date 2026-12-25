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
--   any other act       read for the act's own actor, on a record of the act that the actor
--                       created, capped at that record's classification and open-ended: the
--                       author's read grant (REQ-280), recorded when nothing else reaches the
--                       record. Never act, never to anyone else, never above the record.
--
-- Every grant names its act's target as its scope, and none is delegated. The owner's sessions
-- (`core.session_is_administrator()`) are not checked here: the admin commands and the fixtures
-- they share write grants as the owner credential, as they write people and role assignments.
--
-- What this does not check: that the record was created by THIS act rather than targeted by it.
-- A caller that bypasses the dispatcher could re-grant an author read on an earlier record of
-- theirs that an authority had revoked, by targeting it with some act of their own. It can grant
-- nothing beyond read on what they authored, at its classification (§100.84).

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

  select o.object_type, o.created_by, o.classification
    into v_scope_type, v_scope_creator, v_scope_classification
    from core.object o where o.id = new.scope_object_id;
  if new.principal_kind <> 'person'
     or new.principal_id <> new.granted_by
     or v_scope_creator is distinct from new.granted_by
     or new.valid_to is not null then
    raise exception
      '% may grant only its own actor, open-ended, on a record that actor created; % % to % is '
      'grant_access''s to make', v_action_type, new.capability, new.scope_object_id,
      new.principal_id
      using errcode = 'check_violation';
  end if;
  if v_action_type = 'create_work_list' and v_scope_type = 'work_list' then
    return new;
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
  'actor''s read on a record of the act they created, at its classification (REQ-280, REQ-281).';

revoke all on function org.access_grant_made_by_its_act() from public;

create trigger access_grant_made_by_its_act
  before insert on org.access_grant
  for each row execute function org.access_grant_made_by_its_act();

-- migrate:down

drop trigger access_grant_made_by_its_act on org.access_grant;
drop function org.access_grant_made_by_its_act();
