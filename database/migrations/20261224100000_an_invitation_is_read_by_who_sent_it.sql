-- migrate:up

-- An invitation is read by the person who sent it and the contact it names, as well as by the
-- person invited (ADR 0040 decision 12; SAS §24B, §100.53).
--
-- `kf invite` is an owner-credential run (KF-SAS-RQ-236) and stays one: nothing here lets anybody
-- write an invitation. Until now only the invited person could read theirs, so the owner who sent
-- one, and the colleague named to help, could not see from the web whether it was still waiting,
-- had expired, or had led to a qualification. They now read the rows that name them, and nothing
-- else: the token's digest is in the row, but the token never is, and the digest opens nothing
-- (`GET /invitations/:token` answers only for the invited person, whoever else may read the row).
--
-- Each policy is one more permissive SELECT policy beside invitation_read, so the invited person's
-- reach is unchanged and each new reader is held to their own organization.

create policy invitation_inviter_read on org.invitation
  for select using (
    organization_id = (select core.current_organization())
    and invited_by = (select core.current_principal_or_null())
  );

create policy invitation_contact_read on org.invitation
  for select using (
    organization_id = (select core.current_organization())
    and contact_person_id = (select core.current_principal_or_null())
  );

comment on table org.invitation is
  'That the owner invited a person (ADR 0040 decision 12): the digest of the link''s token, the '
  'assignment and qualification record prepared, the contact. Written only by the owner '
  'credential (KF-SAS-RQ-236); read by the invited person, the person who sent it and the contact '
  'it names (20261224100000). The link carries no authority: it leads to sign-in as the account '
  'the owner already linked, and then to Start Here.';

-- migrate:down

drop policy if exists invitation_contact_read on org.invitation;
drop policy if exists invitation_inviter_read on org.invitation;

comment on table org.invitation is
  'That the owner invited a person (ADR 0040 decision 12): the digest of the link''s token, the '
  'assignment and qualification record prepared, the contact. Written only by the owner '
  'credential (KF-SAS-RQ-236); read by the invited person. The link carries no authority: it '
  'leads to sign-in as the account the owner already linked, and then to Start Here.';
