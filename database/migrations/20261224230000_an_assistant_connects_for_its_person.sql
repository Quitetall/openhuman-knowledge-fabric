-- migrate:up

-- KF-ADR-0047: a person connects an assistant to the hosted MCP server with a token made in the
-- app. These are the two tables behind that, and the one role that reads them.
--
-- WHAT IS HERE, AND WHAT IS NOT. A connection is a name, the context it acts in (organization,
-- assignment, ceiling) and the SHA-256 of its token's secret; never the token. A delegation is the
-- person's offline grant for the MCP server's agent client: its refresh token, SEALED with
-- AES-256-GCM under a key only kf-mcp holds, bound to the row (`apps/mcp/src/hosted/sealing.ts`).
-- Neither table holds a record, an act, or anything a person could read in the Fabric: what an
-- assistant reads and writes, it reads and writes through the API on the person's delegated token,
-- and the database binds the person there as for any other caller (ADR 0033, ADR 0035).
--
-- ONE DELEGATION PER PERSON AND CLIENT while it lives (partial unique index below): Keycloak keeps
-- one offline session per browser session and client, and a refresh token reused after rotation
-- ends that session for every grant in it (measured on 26.4.7, docs/deployment/identity-and-login.md).
-- So the person's connections share one refresh token, refreshed under this row's lock.
--
-- WHO READS IT. kf_mcp, kf-mcp's login, and nothing else of this system's; kf_backup for the
-- operational backup, which carries the sealed column as it carries a push destination's
-- (20261011500000): the key is not in the backup. The API's login (kf_app) has no grant, so the
-- write guards (20260925011000) do not apply: nothing here is an act.

do $$
begin
  if not exists (select from pg_roles where rolname = 'kf_mcp') then
    create role kf_mcp nologin;
  end if;
end
$$;

comment on role kf_mcp is
  'kf-mcp''s login inherits this and nothing else: read and write org.agent_delegation and '
  'org.agent_connection, which hold no record. It reaches the Fabric only through the API '
  '(KF-ADR-0047).';

grant usage on schema org to kf_mcp;

create table org.agent_delegation (
  id               uuid primary key,
  subject          text not null check (length(subject) between 1 and 255),
  agent_client_id  text not null check (agent_client_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$'),
  -- `kfmd1.<nonce>.<ciphertext and tag>`: never a bare token (a plaintext one fails the shape).
  sealed           text not null
                   check (sealed ~ '^kfmd1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$'
                          and length(sealed) <= 16384),
  session_id       text check (session_id is null or length(session_id) between 1 and 255),
  expires_at       timestamptz not null,
  created_at       timestamptz not null default now(),
  ended_at         timestamptz,
  end_reason       text check (end_reason in ('revoked', 'expired', 'replaced')),
  constraint agent_delegation_end_complete
    check ((ended_at is null) = (end_reason is null))
);

create unique index agent_delegation_one_live
  on org.agent_delegation (subject, agent_client_id) where ended_at is null;

comment on table org.agent_delegation is
  'A person''s offline grant for the MCP server''s agent client, its refresh token sealed '
  '(KF-ADR-0047). One live per person and client; shared by their connections.';

create table org.agent_connection (
  id               uuid primary key,
  delegation_id    uuid not null references org.agent_delegation (id),
  subject          text not null check (length(subject) between 1 and 255),
  name             text not null check (length(name) between 1 and 80 and name = btrim(name)),
  organization_id  uuid not null,
  acting_role_id   uuid not null,
  classification   text not null references registry.classification (id),
  -- SHA-256 over the token's id and secret (`connection-token.ts`); compared in constant time.
  secret_hash      bytea not null check (octet_length(secret_hash) = 32),
  created_at       timestamptz not null default now(),
  last_used_at     timestamptz,
  revoked_at       timestamptz,
  constraint agent_connection_revoked_after_created
    check (revoked_at is null or revoked_at >= created_at)
);

create index agent_connection_by_subject on org.agent_connection (subject, created_at desc);
create index agent_connection_by_delegation on org.agent_connection (delegation_id)
  where revoked_at is null;

comment on table org.agent_connection is
  'Something a person connected to the hosted MCP server: a name, the context it acts in, and '
  'the hash of its token (KF-ADR-0047). A revoked one is kept, and refused at once.';

-- A revoked connection stays revoked, and what it was made for never changes.
create function org.agent_connection_is_append_only() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'a revoked connection stays revoked' using errcode = 'check_violation';
  end if;
  if (new.id, new.subject, new.name, new.organization_id, new.acting_role_id, new.classification,
      new.secret_hash, new.created_at)
     is distinct from
     (old.id, old.subject, old.name, old.organization_id, old.acting_role_id, old.classification,
      old.secret_hash, old.created_at) then
    raise exception 'a connection''s name, context and token never change; make another'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger agent_connection_is_append_only
  before update on org.agent_connection
  for each row execute function org.agent_connection_is_append_only();

-- An ended delegation stays ended, and is never handed to another person.
create function org.agent_delegation_ends_once() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if old.ended_at is not null and (new.ended_at is distinct from old.ended_at
                                   or new.sealed is distinct from old.sealed) then
    raise exception 'an ended delegation stays ended' using errcode = 'check_violation';
  end if;
  if (new.id, new.subject, new.agent_client_id, new.created_at)
     is distinct from (old.id, old.subject, old.agent_client_id, old.created_at) then
    raise exception 'a delegation belongs to one person and client' using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger agent_delegation_ends_once
  before update on org.agent_delegation
  for each row execute function org.agent_delegation_ends_once();

-- A connection belongs to its delegation's person.
create function org.agent_connection_matches_delegation() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if not exists (select from org.agent_delegation d
                  where d.id = new.delegation_id and d.subject = new.subject) then
    raise exception 'a connection follows a delegation of its own person'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger agent_connection_matches_delegation
  before insert or update of delegation_id on org.agent_connection
  for each row execute function org.agent_connection_matches_delegation();

revoke all on org.agent_delegation, org.agent_connection from public;

alter table org.agent_delegation enable row level security;
alter table org.agent_delegation force row level security;
alter table org.agent_connection enable row level security;
alter table org.agent_connection force row level security;

-- kf-mcp reads a connection before it knows whose it is (the token names the row), so its policy
-- does not narrow by person: kf-mcp narrows by the verified subject in every management query.
create policy agent_delegation_mcp on org.agent_delegation
  for all to kf_mcp using (true) with check (true);
create policy agent_connection_mcp on org.agent_connection
  for all to kf_mcp using (true) with check (true);
create policy agent_delegation_backup_read on org.agent_delegation
  for select to kf_backup using (true);
create policy agent_connection_backup_read on org.agent_connection
  for select to kf_backup using (true);

-- No delete: a connection is revoked and a delegation ended, and both are kept.
grant select, insert, update on org.agent_delegation, org.agent_connection to kf_mcp;
grant select on org.agent_delegation, org.agent_connection to kf_backup;

insert into content.master_record_input_exemption (table_name, reason) values
  ('org.agent_delegation',
   'A person''s sealed offline grant for the hosted MCP server; read only by kf-mcp, never by a '
   'permitted-set enumeration.'),
  ('org.agent_connection',
   'A person''s assistant connection (a name, a context, a token hash); read only by kf-mcp, '
   'never by a permitted-set enumeration.');

-- migrate:down

delete from content.master_record_input_exemption
 where table_name in ('org.agent_delegation', 'org.agent_connection');
drop table org.agent_connection;
drop table org.agent_delegation;
drop function org.agent_connection_is_append_only();
drop function org.agent_delegation_ends_once();
drop function org.agent_connection_matches_delegation();
revoke usage on schema org from kf_mcp;
