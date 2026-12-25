-- migrate:up

-- A notification reads by the one rule: an excluded or held record is not disclosed (SAS §18–§19,
-- KF-SAS-RQ-039, RQ-042, RQ-274).
--
-- `core.notification_person_reads` decides, for the e-mail digest (`core.needs_you_digest`) and the
-- urgent push (`core.urgent_pushes`), whether a person may read one record now, "as Needs you
-- decides it". It applied clearance and grant coverage, and not the permitted set's last two
-- steps: an unreleased entitlement exclusion of the person, and an unreleased retention hold on the
-- record. Needs you read through the API's read gate, which until the same change applied only the
-- first two as well, so the two agreed — and both were wrong where the access explainer
-- (`explainAccess`) and the master record were right: a person excluded from a record, or a record
-- under hold, still had its title sent to the person's mailbox or phone.
--
-- Now the function subtracts exactly what `readPermittedSubtractions` (`@kf/authorization`)
-- subtracts: the person's own unreleased exclusions in the organization, and every unreleased hold
-- on the record. A record so subtracted is not listed for the person at all — no title, no
-- identifier and no count — as Needs you no longer lists it. Nothing else moves: the signature,
-- the owner, the definer rights and the grants are the ones `20261007300000` made, and
-- `create or replace` keeps them.

create or replace function core.notification_person_reads(
  p_person uuid, p_organization uuid, p_object uuid, p_classification text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, core, org, registry
as $$
  with rank as (select c.rank from registry.classification c where c.id = p_classification)
  select exists (
           select 1
             from org.person_clearance pc
             join registry.classification cleared on cleared.id = pc.max_classification
            where pc.subject_id = p_person
              and pc.organization_id = p_organization
              and pc.valid_from <= now()
              and (pc.valid_to is null or pc.valid_to > now())
              and not exists (select 1 from org.person_clearance_retirement r
                               where r.clearance_id = pc.id)
              and cleared.rank >= (select rank from rank))
     and exists (
           select 1
             from org.effective_access_grant g
             left join registry.classification ceiling on ceiling.id = g.classification_ceiling
            where g.organization_id = p_organization
              and g.capability = 'read'
              and g.scope_object_id in (p_organization, p_object)
              and g.valid_from <= now()
              and (g.valid_to is null or g.valid_to > now())
              and (g.classification_ceiling is null or ceiling.rank >= (select rank from rank))
              and ((g.principal_kind = 'person' and g.principal_id = p_person)
                or (g.principal_kind = 'role_assignment' and exists (
                      select 1 from org.role_assignment ra
                       where ra.id = g.principal_id and ra.subject_id = p_person
                         and ra.valid_from <= now()
                         and (ra.valid_to is null or ra.valid_to > now())))))
     -- The permitted set's subtractions (readPermittedSubtractions): the person's own unreleased
     -- exclusion of this record, and any unreleased hold on it.
     and not exists (
           select 1 from content.person_entitlement_exclusion x
            where x.subject_id = p_person
              and x.organization_id = p_organization
              and x.object_id = p_object
              and x.released_at is null)
     and not exists (
           select 1 from core.retention_hold h
            where h.object_id = p_object
              and h.released_at is null)
$$;

comment on function core.notification_person_reads(uuid, uuid, uuid, text) is
  'Whether a person may read one record now, by the one rule: a live clearance at or above its '
  'classification, a live read grant reaching it, and no unreleased exclusion of the person or '
  'hold on it. Read by the digest and the urgent push only.';

-- migrate:down

-- The previous definition (20261007300000), which disclosed an excluded or held record.
create or replace function core.notification_person_reads(
  p_person uuid, p_organization uuid, p_object uuid, p_classification text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, core, org, registry
as $$
  with rank as (select c.rank from registry.classification c where c.id = p_classification)
  select exists (
           select 1
             from org.person_clearance pc
             join registry.classification cleared on cleared.id = pc.max_classification
            where pc.subject_id = p_person
              and pc.organization_id = p_organization
              and pc.valid_from <= now()
              and (pc.valid_to is null or pc.valid_to > now())
              and not exists (select 1 from org.person_clearance_retirement r
                               where r.clearance_id = pc.id)
              and cleared.rank >= (select rank from rank))
     and exists (
           select 1
             from org.effective_access_grant g
             left join registry.classification ceiling on ceiling.id = g.classification_ceiling
            where g.organization_id = p_organization
              and g.capability = 'read'
              and g.scope_object_id in (p_organization, p_object)
              and g.valid_from <= now()
              and (g.valid_to is null or g.valid_to > now())
              and (g.classification_ceiling is null or ceiling.rank >= (select rank from rank))
              and ((g.principal_kind = 'person' and g.principal_id = p_person)
                or (g.principal_kind = 'role_assignment' and exists (
                      select 1 from org.role_assignment ra
                       where ra.id = g.principal_id and ra.subject_id = p_person
                         and ra.valid_from <= now()
                         and (ra.valid_to is null or ra.valid_to > now())))))
$$;

comment on function core.notification_person_reads(uuid, uuid, uuid, text) is null;
