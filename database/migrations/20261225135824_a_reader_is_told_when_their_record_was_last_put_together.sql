-- migrate:up

-- A reader is told when their master record was last put together (SAS §58, §100.98; ADR 0013;
-- KF-SAS-RQ-111, RQ-112).
--
-- THE GAP. Since 20261225065821 a compilation that reuses a claim which is not the person's latest
-- records the reuse, and the claim is their latest again. What the reader was told of it was still
-- the claim's `compiled_at`, when it was FIRST compiled: the master document's header ("8 records,
-- put together …"), the dashboard's "Last put together", the document's Markdown and PDF, and
-- `GET /master-record`. After a corpus went X → Y → X the reader was told the day X was first
-- compiled, older than Y's, of a document put together that day.
--
-- WHAT DECIDES IT. `content.latest_master_compilation(person, organization, rank, as_of)`: the
-- person's newest compilation, whether it inserted its claim (`master_record.compiled_at`) or
-- reused it (`master_record_reuse.compiled_at`), among the claims the caller can see: which claim,
-- and when. `content.latest_master_record` is now that function's claim, so which claim is latest
-- and when it was put together are one rule and cannot disagree. The selection is
-- 20261225065821's, unchanged: the same two branches, the same rank and `as_of` limits, the same
-- order and ties. Both functions are SECURITY INVOKER: under the caller's row security, whose
-- policies read the sealed context through wrapped accessors, they see what the caller sees and
-- nothing more. `search.record_context_disclosure`, a definer, still asks
-- `content.latest_master_record` with its bound rank.
--
-- WHAT IS NOT CHANGED. `content.master_record.compiled_at` keeps its meaning: when the claim was
-- compiled, as its manifest and record digest hold it. Which claim ranks latest and whether a claim
-- is current are decided as before. The time a reader is told is a second value beside it.
--
-- WHAT DOES NOT MOVE IT. A compilation that reuses the claim already latest records nothing
-- (20261225065821), so the time stays: a refresh over an unchanged corpus changes nothing the
-- document holds, and the page says nothing had changed since it was last put together.
--
-- NOTHING TO BACKFILL. A claim whose reuse went unrecorded before 20261225065821 is not the
-- person's latest, so no time of theirs is wrong: their latest claim is the one compiled in
-- between, told with its own time, and reported not known to be current until their next
-- compilation records the reuse (§100.98).

create function content.latest_master_compilation(
  p_person       uuid,
  p_organization uuid,
  p_max_rank     integer default null,
  p_as_of        timestamptz default null
) returns table (master_record_id uuid, compiled_at timestamptz)
language sql
stable
security invoker
-- At most one row, and the planner is told so: a reader joins the claim to it by its key.
rows 1
set search_path = pg_catalog
as $$
  select latest.id, latest.compiled_at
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

comment on function content.latest_master_compilation(uuid, uuid, integer, timestamptz) is
  'The person''s newest compilation in the organization, among the claims the caller can see: the '
  'claim it inserted or reused, and its time, which is what the reader is told as when their '
  'master record was last put together. content.latest_master_record is its claim. SECURITY '
  'INVOKER; p_max_rank and p_as_of as content.latest_master_record takes them.';

revoke all on function content.latest_master_compilation(uuid, uuid, integer, timestamptz)
  from public;
grant execute on function content.latest_master_compilation(uuid, uuid, integer, timestamptz)
  to kf_app, kf_worker;

/**
 * The id of the person's latest claim in the organization: the claim of their newest compilation,
 * as `content.latest_master_compilation` chooses it. Arguments and grants as 20261225065821's.
 */
create or replace function content.latest_master_record(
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
  select latest.master_record_id
    from content.latest_master_compilation(p_person, p_organization, p_max_rank, p_as_of) latest
$$;

-- migrate:down

create or replace function content.latest_master_record(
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

drop function content.latest_master_compilation(uuid, uuid, integer, timestamptz);
