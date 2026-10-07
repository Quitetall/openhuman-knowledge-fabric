-- migrate:up

-- An off-site copy in an S3 bucket records WHICH OBJECT VERSION it is (ADR 0039).
--
-- An rsync copy is a path: the drill pulls back whatever is at that path and compares its digest
-- with the one recorded. An object in a versioned bucket is more precise than that, and the
-- ledger must be too: a later upload to the same key makes a new version and leaves the old one
-- where it was, so "the object at this key" is not the copy that was verified. The drill pulls
-- back exactly the recorded version id, and refuses any other by name.
--
-- Recorded by scripts/backup-offsite.sh from what it observed, never typed:
--
--   object_endpoint      the S3 endpoint the copy was written to, normalised, never carrying a
--                        credential
--   object_bucket, object_key
--   object_version_id    the version the PUT returned and the read-back re-measured
--   object_size_bytes    the size the read-back measured
--   object_retention_mode, object_retain_until
--                        the object-lock retention the bucket reported on that version, or null
--                        when the bucket holds it under no lock
--
-- And a fifth reason a copy can count as off-site, `remote-object`: the destination is an S3
-- bucket whose endpoint resolved to no address on this host when the copy was made. A bucket on
-- this host's own object store is not off-site and is recorded `local-unattested` like any
-- other local destination.

alter table ops.backup_copy
  add column object_endpoint text,
  add column object_bucket text,
  add column object_key text,
  add column object_version_id text,
  add column object_size_bytes bigint check (object_size_bytes >= 0),
  add column object_retention_mode text
    check (object_retention_mode in ('GOVERNANCE', 'COMPLIANCE')),
  add column object_retain_until timestamptz,
  drop constraint backup_copy_offsite_basis_check,
  drop constraint backup_copy_offsite_matches_basis,
  add constraint backup_copy_offsite_basis_check
    check (offsite_basis in
           ('remote-host', 'remote-object', 'attested-domain', 'same-host', 'local-unattested')),
  add constraint backup_copy_offsite_matches_basis
    check (offsite_basis is null
           or offsite = (offsite_basis in ('remote-host', 'remote-object', 'attested-domain'))),
  -- An object identity is whole or absent: a key without a version cannot select the copy the
  -- drill must restore, and a version without its bucket names nothing.
  add constraint backup_copy_object_identity_whole
    check ((object_endpoint is null) = (object_bucket is null)
           and (object_bucket is null) = (object_key is null)
           and (object_key is null) = (object_version_id is null)
           and (object_version_id is null) = (object_size_bytes is null)),
  add constraint backup_copy_object_endpoint_has_no_credentials
    check (object_endpoint is null or object_endpoint ~ '^https?://[^/@?#]+(/[^@?#]*)?$'),
  add constraint backup_copy_object_version_is_text
    check (object_version_id is null or (object_version_id <> '' and object_version_id <> 'null')),
  -- A retention is a mode and a date together.
  add constraint backup_copy_object_retention_whole
    check ((object_retention_mode is null) = (object_retain_until is null)
           and (object_retention_mode is null or object_version_id is not null)),
  -- `remote-object` is a claim about an object, so it names one, with the digest the drill
  -- will hold the pulled bytes to.
  add constraint backup_copy_remote_object_names_version
    check (offsite_basis is distinct from 'remote-object'
           or (object_version_id is not null and ciphertext_sha256 is not null));

comment on column ops.backup_copy.offsite_basis is
  'Why offsite is true or false, as determined by scripts/backup-offsite.sh: remote-host (rsync '
  'to another host), remote-object (an S3 bucket whose endpoint is not this host), '
  'attested-domain, same-host, local-unattested. Null only for rows recorded before 20260923100100.';
comment on column ops.backup_copy.object_version_id is
  'The S3 version id of the copy, as returned by the PUT and re-measured by reading that version '
  'back. The restore drill pulls exactly this version. Null for rsync copies.';
comment on column ops.backup_copy.object_retain_until is
  'Object-lock retention the bucket reported on this version after the copy, or null when the '
  'bucket holds it under no lock.';

-- migrate:down

-- Dropping these columns would erase which object version each S3 copy is, and with it the only
-- way the drill can select the copy that was verified. Refused while any exists; a rollback of a
-- host that has made one is a forward fix, not a down migration.
do $$
begin
  if exists (select 1 from ops.backup_copy where object_version_id is not null) then
    raise exception 'refusing to roll back 20261003000100: ops.backup_copy holds S3 object copies whose version ids would be lost';
  end if;
end
$$;

alter table ops.backup_copy
  drop constraint if exists backup_copy_remote_object_names_version,
  drop constraint if exists backup_copy_object_retention_whole,
  drop constraint if exists backup_copy_object_version_is_text,
  drop constraint if exists backup_copy_object_endpoint_has_no_credentials,
  drop constraint if exists backup_copy_object_identity_whole,
  drop constraint backup_copy_offsite_matches_basis,
  drop constraint backup_copy_offsite_basis_check,
  add constraint backup_copy_offsite_basis_check
    check (offsite_basis in ('remote-host', 'attested-domain', 'same-host', 'local-unattested')),
  add constraint backup_copy_offsite_matches_basis
    check (offsite_basis is null
           or offsite = (offsite_basis in ('remote-host', 'attested-domain'))),
  drop column if exists object_retain_until,
  drop column if exists object_retention_mode,
  drop column if exists object_size_bytes,
  drop column if exists object_version_id,
  drop column if exists object_key,
  drop column if exists object_bucket,
  drop column if exists object_endpoint;
