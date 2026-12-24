/**
 * Grant one person the authority to act: link their identity, assign a role, grant a clearance.
 *
 * WHY THIS IS A BOOTSTRAP ACT
 *
 * `grant_person_clearance` IS dispatchable in the ordinary case — an already-cleared person
 * clearing a colleague — and `@kf/authorization` owns that effect. What cannot be dispatched is
 * the FIRST grant in an organization: dispatch binds authoritative clearance before effects run,
 * so there would have to be a clearance already in order to grant one. That is the case this
 * command exists for.
 *
 * It runs on the OWNER connection, outside the dispatcher, and still records a real
 * `grant_person_clearance` action, still extends the audit chain through `appendAuditEvent`, and
 * still writes the clearance row through `insertPersonClearance` — the same three things the
 * dispatched path does, by the same code.
 *
 * It is deliberately not an HTTP route and never will be. `linkIdentity` says it plainly:
 * "somebody decides that this account is that person, and that decision is recorded with who
 * made it." This command is where a human records that decision; it is not a self-service path.
 *
 * Nothing that widens someone's authority is defaulted: every such value is stated by the
 * operator or the run is refused. The one default narrows it: the role assignment ends one year
 * from the run unless `--valid-to` names an earlier (or up to 366-day) end (ADR 0036).
 *
 * RENEWAL is a new assignment. `--renew` ends the live assignment of that role now and records a
 * new one, attributed to the grantor under this command's recorded act; without it, a live
 * assignment is "already held" and nothing is written.
 */

import { randomUUID } from 'node:crypto';
import { taggedDigest } from '@kf/canonicalization';
import { appendAuditEvent } from '@kf/actions';
import { insertPersonClearance, linkIdentity } from '@kf/authorization';
import {
  setAccessContext,
  setTransactionContext,
  withTransaction,
  type Pool,
  type Tx,
} from '@kf/database';
import { createControlledObject } from '@kf/record-atoms';
import { resolveAssignmentEnd } from './assignment-end.js';
import { assignmentTitle } from './role-words.js';

export interface GrantAuthorityRequest {
  readonly personId?: string;
  readonly organizationId?: string;
  readonly roleId?: string;
  readonly classification?: string;
  /**
   * What the ROLE lets them read organization-wide, when that is less than their clearance.
   * A customer's contact cleared to `confidential` for their own agreement must not read every
   * confidential record through the organization-wide grant a role assignment is; the ceiling
   * on the assignment caps that grant, and object-scoped grants reach the rest.
   */
  readonly roleCeiling?: string;
  readonly grantedBy?: string;
  readonly reason?: string;
  /** Both or neither: an issuer without a subject names no account. */
  readonly issuer?: string;
  readonly subject?: string;
  /** When the role assignment ends: its review date. Omitted, one year from the run. */
  readonly validTo?: string;
  /** End the live assignment of this role now and record a new one (ADR 0036). */
  readonly renew?: boolean;
}

export interface GrantAuthorityGrant {
  readonly personId: string;
  readonly organizationId: string;
  readonly roleId: string;
  readonly classification: string;
  readonly roleCeiling?: string;
  readonly grantedBy: string;
  readonly reason: string;
  readonly identity?: { readonly issuer: string; readonly subject: string };
  /** The end of any role assignment this grant writes (ADR 0036). */
  readonly validTo: Date;
  /** True when `--valid-to` was not given and the one-year default applies. */
  readonly validToDefaulted?: boolean;
  /** End the live assignment of this role now and record a new one. */
  readonly renew?: boolean;
}

export type GrantAuthorityPlan =
  | { readonly ok: true; readonly grant: GrantAuthorityGrant }
  | { readonly ok: false; readonly refusals: readonly string[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate an authority grant without touching a database, so every refusal is testable and the
 * operator learns all of their mistakes in one run rather than one per attempt.
 */
export function planGrantAuthority(
  request: GrantAuthorityRequest,
  now: Date = new Date(),
): GrantAuthorityPlan {
  const refusals: string[] = [];

  const uuidField = (value: string | undefined, flag: string, what: string): void => {
    if (value === undefined) {
      refusals.push(`no ${flag} given: ${what}`);
      return;
    }
    if (!UUID.test(value)) refusals.push(`${flag} must be a uuid, got ${JSON.stringify(value)}`);
  };

  uuidField(request.personId, '--person', 'which person is being granted authority');
  uuidField(
    request.organizationId,
    '--organization',
    'authority is organization-scoped (ADR 0011)',
  );
  uuidField(
    request.grantedBy,
    '--granted-by',
    'who decided this. An authority grant with no grantor is not auditable',
  );

  if (request.roleId === undefined || request.roleId.trim() === '') {
    refusals.push('no --role given: holding a role is not the same as acting under one');
  }

  if (request.classification === undefined || request.classification.trim() === '') {
    refusals.push(
      'no --clearance given. This is the ceiling on everything the person can ever see, and ' +
        'guessing it either over-discloses or locks them out of their own record.',
    );
  }

  if (request.reason === undefined || request.reason.trim() === '') {
    // org.person_clearance.reason has a non-blank CHECK. Refusing here names the reason instead
    // of surfacing a constraint violation the operator has to decode.
    refusals.push(
      'no --reason given. The record has to say why this authority was granted, and "because ' +
        'someone asked" a year later is not a record.',
    );
  }

  const roleCeiling = request.roleCeiling?.trim();
  if (roleCeiling !== undefined && roleCeiling === '') {
    refusals.push('--role-ceiling, when given, names a classification');
  }

  const hasIssuer = request.issuer !== undefined && request.issuer.trim() !== '';
  const hasSubject = request.subject !== undefined && request.subject.trim() !== '';
  if (hasIssuer !== hasSubject) {
    refusals.push(
      '--issuer and --subject must be given together: a subject is unique only within its ' +
        'issuer, so either alone identifies no account.',
    );
  }

  const end = resolveAssignmentEnd(request.validTo, now);
  if (!end.ok) refusals.push(end.refusal);

  if (refusals.length > 0 || !end.ok) return { ok: false, refusals };

  return {
    ok: true,
    grant: {
      personId: request.personId as string,
      organizationId: request.organizationId as string,
      roleId: (request.roleId as string).trim(),
      classification: (request.classification as string).trim(),
      ...(roleCeiling === undefined || roleCeiling === '' ? {} : { roleCeiling }),
      grantedBy: request.grantedBy as string,
      reason: (request.reason as string).trim(),
      ...(hasIssuer
        ? {
            identity: {
              issuer: (request.issuer as string).trim(),
              subject: (request.subject as string).trim(),
            },
          }
        : {}),
      validTo: end.validTo,
      validToDefaulted: end.defaulted,
      renew: request.renew === true,
    },
  };
}

/**
 * `--flag value` and `--flag=value`, both accepted; unknown flags are refused, not ignored.
 * `--renew` is the one switch: it takes no value.
 */
export function parseGrantAuthorityArgs(argv: readonly string[]): GrantAuthorityRequest {
  const known = new Map<string, Exclude<keyof GrantAuthorityRequest, 'renew'>>([
    ['--person', 'personId'],
    ['--organization', 'organizationId'],
    ['--role', 'roleId'],
    ['--clearance', 'classification'],
    ['--role-ceiling', 'roleCeiling'],
    ['--granted-by', 'grantedBy'],
    ['--reason', 'reason'],
    ['--issuer', 'issuer'],
    ['--subject', 'subject'],
    ['--valid-to', 'validTo'],
  ]);
  const out: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] as string;
    const eq = token.indexOf('=');
    const flag = eq === -1 ? token : token.slice(0, eq);
    if (flag === '--renew') {
      if (eq !== -1) throw new Error('--renew takes no value');
      out['renew'] = true;
      continue;
    }
    const key = known.get(flag);
    if (key === undefined)
      throw new Error(
        `unknown flag ${flag}; expected one of ${[...known.keys(), '--renew'].join(', ')}`,
      );
    if (eq !== -1) {
      out[key] = token.slice(eq + 1);
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    out[key] = value;
    index += 1;
  }
  return out as GrantAuthorityRequest;
}

export interface GrantAuthorityResult {
  /** Absent when nothing needed changing: no act happened, so none is recorded. */
  readonly actionId?: string;
  readonly auditDigest?: string;
  readonly clearanceId: string;
  readonly roleAssignmentId: string;
  readonly identityId?: string;
  readonly roleAssignmentReused: boolean;
  readonly clearanceReused: boolean;
  readonly identityReused: boolean;
  readonly changed: boolean;
  /** When the role assignment in `roleAssignmentId` ends; null only for a grandfathered one. */
  readonly roleAssignmentValidTo: Date | null;
  /** The assignment `--renew` ended, when it ended one. */
  readonly renewedAssignmentId?: string;
}

/**
 * Keyed on the GENERATION of clearance — how many this person has ever been granted in this
 * organization, retired ones included — not on the day. A same-day double-run of the same
 * grant still collides (and `currentAuthority` already writes nothing for it); a legitimate
 * re-grant after a retirement the same day is a new generation and a new key. The day-keyed
 * version refused exactly that: a contractor deactivated and re-engaged before lunch
 * (2026-09-11, the fixture workflow).
 */
function idempotencyKey(grant: GrantAuthorityGrant, generation: number): string {
  return `grant-clearance:${grant.personId}:${grant.organizationId}:${grant.classification}:g${String(generation)}`;
}

/**
 * A grant that only ADDS A ROLE to a person whose clearance already holds (ADR 0040: a person holds
 * as many preset roles as their work needs) grants no clearance, so the clearance generation does
 * not move and keying on it collided with the person's first grant — the second role was refused
 * as an idempotency conflict. It is keyed on the role instead: which role, at which scope, and the
 * how-many-th assignment of it this person has ever had there, ended ones included, so a role
 * granted again after it ended is a new key. A first grant, which also grants the clearance, keeps
 * the clearance key above, so every recorded act replays as it always did.
 */
function roleIdempotencyKey(grant: GrantAuthorityGrant, generation: number): string {
  return `grant-role:${grant.personId}:${grant.organizationId}:${grant.roleId}:g${String(generation)}`;
}

export async function runGrantAuthority(
  owner: Pool,
  grant: GrantAuthorityGrant,
): Promise<GrantAuthorityResult> {
  return withTransaction(owner, async (tx: Tx) => {
    await setAccessContext(tx, {
      organizationId: grant.organizationId,
      maxClassification: grant.classification,
    });

    await assertPersonInOrganization(tx, grant.personId, grant.organizationId, '--person');
    await assertPersonExists(tx, grant.grantedBy, '--granted-by');
    await assertClassificationExists(tx, grant.classification);
    if (grant.roleCeiling !== undefined) {
      await assertClassificationExists(tx, grant.roleCeiling);
      if (
        (await classificationRank(tx, grant.roleCeiling)) >
        (await classificationRank(tx, grant.classification))
      ) {
        throw new Error(
          `--role-ceiling ${grant.roleCeiling} is above --clearance ${grant.classification}. ` +
            'The clearance is the ceiling on everything; a role ceiling only ever lowers what ' +
            'the organization-wide grant reaches.',
        );
      }
    }

    // Decide what is actually missing BEFORE writing anything. Re-running this command after a
    // partial setup is the normal case — the first run of it here found the person already had a
    // clearance and only the identity link was missing — and blindly re-granting would stack a
    // second identical clearance row and record a decision nobody made. If everything asked for
    // already holds, no action is minted and the audit chain does not move: there was no act.
    const existing = await currentAuthority(tx, grant);
    // Renewal: the live assignment is ended below and a new one recorded, so the role counts as
    // missing. With nothing live, --renew is an ordinary grant.
    const renewing = grant.renew ? existing.roleAssignment : undefined;
    if (!existing.needsChange && renewing === undefined) {
      return {
        clearanceId: existing.clearanceId as string,
        roleAssignmentId: existing.roleAssignment?.id as string,
        roleAssignmentReused: true,
        clearanceReused: true,
        identityReused: existing.identityId !== undefined,
        changed: false,
        roleAssignmentValidTo: existing.roleAssignment?.validTo ?? null,
        ...(existing.identityId === undefined ? {} : { identityId: existing.identityId }),
      };
    }

    // The role the GRANTOR exercises, resolved rather than assumed. `core.action.acting_role_id`
    // is "the role EXERCISED, not every role held" — passing the grantor's person id would put a
    // person where every dispatched action puts a role assignment, and an auditor comparing
    // bootstrap-written and dispatcher-written events would find the column means two things.
    let grantorRole = await tx.maybeOne<{ id: string }>(
      `select id from org.role_assignment
        where subject_id = $1 and scope_id = $2
          and valid_from <= now() and (valid_to is null or valid_to > now())
        order by valid_from limit 1`,
      [grant.grantedBy, grant.organizationId],
    );

    // THE FIRST AUTHORITY IN AN ORGANIZATION.
    //
    // Every grant is made under a role the grantor exercises, so the record says which
    // authority was used. The first grant has no such role: nobody in a new organization holds
    // one, including its founder. The check below made that first grant impossible — the
    // founder could not grant themself, and nobody else could grant them — which was found
    // when the first fixture company could not get past its bootstrap.
    //
    // The one case admitted: the organization holds NO live role assignment at all, and the
    // grantor is the person being granted. The founder assigns themself the role FIRST, and
    // exercises that assignment for the clearance that follows — so the act is still recorded
    // under a real role assignment, held by the actor, in this organization. It is not "no
    // role": it is the role this act creates, and a later reader sees exactly that.
    let foundingAssignmentId: string | undefined;
    if (grantorRole === undefined) {
      // Serialised per organization: two founding grants racing would both see "no role
      // assignment yet" and both create one. The lock is transaction-scoped and keyed on the
      // organization, so ordinary grants elsewhere are untouched.
      await tx.query(
        "select pg_advisory_xact_lock(hashtextextended('kf:founding-grant:' || $1, 0))",
        [grant.organizationId],
      );
      const anyone = await tx.maybeOne<{ id: string }>(
        `select id from org.role_assignment
          where scope_id = $1
            and valid_from <= now() and (valid_to is null or valid_to > now())
          limit 1`,
        [grant.organizationId],
      );
      const isFounding = anyone === undefined && grant.grantedBy === grant.personId;
      if (!isFounding) {
        throw new Error(
          `--granted-by ${grant.grantedBy} holds no active role assignment in organization ` +
            `${grant.organizationId}. The record has to say which authority was exercised, and ` +
            'somebody with no role in this organization exercised none. (The only exception is ' +
            'the founding grant: an organization with no role assignment at all, where the ' +
            'person being granted is the grantor.)',
        );
      }
      // Minted here so the transaction context can name it BEFORE the row exists: the object
      // guard requires a context on every core.object write, and the context names the role
      // being exercised, which is this one.
      //
      // A UUIDv7, like every other object id (`core.object.id` defaults to uuidv7()). It was a
      // random v4 until 2026-09-24, and the web application's context picker — which validates
      // an assignment id as a UUIDv7 before it asks the API — could then never be given the
      // founder's own assignment: the first fixture company's CEO could not sign in to act.
      foundingAssignmentId = (await tx.one<{ id: string }>('select uuidv7()::text as id')).id;
      grantorRole = { id: foundingAssignmentId };
    }

    const actionId = randomUUID();
    const effectiveAt = new Date();
    const generation = Number(
      (
        await tx.one<{ n: string }>(
          `select count(*)::text as n from org.person_clearance
            where subject_id = $1 and organization_id = $2`,
          [grant.personId, grant.organizationId],
        )
      ).n,
    );
    const roleOnly = existing.clearanceId !== undefined && existing.roleAssignment === undefined;
    const roleGeneration = Number(
      (
        await tx.one<{ n: string }>(
          `select count(*)::text as n from org.role_assignment
            where subject_id = $1 and role_id = $2 and scope_id = $3`,
          [grant.personId, grant.roleId, grant.organizationId],
        )
      ).n,
    );

    await setTransactionContext(tx, {
      actorId: grant.grantedBy,
      actingRoleId: grantorRole.id,
      actionId,
      requestId: 'kf-grant-authority',
    });

    if (foundingAssignmentId !== undefined) {
      const { version } = await tx.one<{ version: string }>(
        'select version from registry.schema_release where is_current',
      );
      await tx.query(
        `insert into core.object
           (id, object_type, authority_domain, lifecycle_state, classification, retention_class,
            schema_version, organization_id, title, created_by, updated_by)
         values ($1, 'role_assignment', 'organization', 'active', 'internal', 'project_record',
                 $2, $3, $4, $5, $5)`,
        [
          foundingAssignmentId,
          version,
          grant.organizationId,
          `${assignmentTitle(grant.roleId)} (founding)`,
          grant.grantedBy,
        ],
      );
      await tx.query(
        `insert into org.role_assignment
           (id, subject_id, role_id, scope_id, classification_ceiling, valid_to)
         values ($1,$2,$3,$4,$5,$6)`,
        [
          foundingAssignmentId,
          grant.personId,
          grant.roleId,
          grant.organizationId,
          grant.roleCeiling ?? null,
          grant.validTo.toISOString(),
        ],
      );
    }

    // Tagged and canonical (KF-SAS-RQ-016, SAS §100.27). Acts recorded before carry an untagged
    // sha256 over JSON.stringify of the same values; nothing recomputes either.
    const requestDigest = taggedDigest('kf-grant-person-clearance-request-v1', {
      actionType: 'grant_person_clearance',
      personId: grant.personId,
      organizationId: grant.organizationId,
      roleId: grant.roleId,
      classification: grant.classification,
      grantedBy: grant.grantedBy,
      identityIssuer: grant.identity?.issuer ?? null,
      identitySubject: grant.identity?.subject ?? null,
      validTo: grant.validTo.toISOString(),
      renews: renewing?.id ?? null,
    });

    await tx.query(
      `insert into core.action
         (id, organization_id, request_digest, action_type, actor_id, acting_role_id,
          target_ids, parameters, preconditions, idempotency_key, effective_at,
          reason, result_status, result)
       values ($1,$2,$3,'grant_person_clearance',$4,$10,array[$5]::uuid[],$6::jsonb,'{}'::jsonb,
               $7,$8,$9,'applied','{}'::jsonb)`,
      [
        actionId,
        grant.organizationId,
        requestDigest,
        grant.grantedBy,
        grant.personId,
        JSON.stringify({
          role_id: grant.roleId,
          max_classification: grant.classification,
          valid_to: grant.validTo.toISOString(),
          ...(renewing === undefined ? {} : { renews: renewing.id }),
          ...(grant.identity === undefined ? {} : { issuer: grant.identity.issuer }),
        }),
        // A renewal grants no clearance, so the clearance generation does not move; the renewed
        // assignment keys it instead. Each assignment is renewed at most once: renewing ends it.
        renewing !== undefined
          ? `grant-renewal:${renewing.id}`
          : roleOnly
            ? roleIdempotencyKey(grant, roleGeneration)
            : idempotencyKey(grant, generation),
        effectiveAt.toISOString(),
        grant.reason,
        // The role EXERCISED. The first version wrote the grantor's person id here — the very
        // thing the comment above says not to do — and the audit event disagreed with it.
        grantorRole.id,
      ],
    );

    const auditDigest = await appendAuditEvent(tx, {
      actionId,
      actionType: 'grant_person_clearance',
      actorId: grant.grantedBy,
      actingRoleId: grantorRole.id,
      objectIds: [grant.personId],
      effectiveAt,
      requestId: 'kf-grant-authority',
      reason: grant.reason,
      // Null on purpose: this path materializes no object state, so there is no before/after to
      // record. The dispatcher computes them from PreparedActionState; claiming a digest here
      // would assert evidence that was never gathered.
      beforeDigest: null,
      afterDigest: null,
    });

    if (renewing !== undefined) {
      // Ended at the transaction's instant, and the new one starts at the same instant, so the
      // two never overlap (`role_assignment_no_overlap`) and there is no gap between them.
      await tx.query('update org.role_assignment set valid_to = now() where id = $1', [
        renewing.id,
      ]);
    }

    let roleAssignmentId =
      (renewing === undefined ? existing.roleAssignment?.id : undefined) ?? foundingAssignmentId;
    const roleAssignmentReused =
      roleAssignmentId !== undefined && roleAssignmentId !== foundingAssignmentId;
    let roleAssignmentValidTo: Date | null = roleAssignmentReused
      ? (existing.roleAssignment?.validTo ?? null)
      : grant.validTo;
    if (roleAssignmentId === undefined) {
      roleAssignmentId = await createControlledObject(tx, {
        objectType: 'role_assignment',
        authorityDomain: 'organization',
        lifecycleState: 'active',
        title: assignmentTitle(grant.roleId),
        organizationId: grant.organizationId,
        createdBy: grant.grantedBy,
      });
      await tx.query(
        `insert into org.role_assignment
           (id, subject_id, role_id, scope_id, classification_ceiling, valid_to)
         values ($1,$2,$3,$4,$5,$6)`,
        [
          roleAssignmentId,
          grant.personId,
          grant.roleId,
          grant.organizationId,
          grant.roleCeiling ?? null,
          grant.validTo.toISOString(),
        ],
      );
      roleAssignmentValidTo = grant.validTo;
    }

    let clearanceId = existing.clearanceId;
    const clearanceReused = clearanceId !== undefined;
    if (clearanceId === undefined) {
      // The SAME write the dispatched `grant_person_clearance` effect performs. This path exists
      // only because the first grant cannot be dispatched; it must not become a second way of
      // writing the row that decides what someone can see.
      clearanceId = await insertPersonClearance(tx, {
        personId: grant.personId,
        organizationId: grant.organizationId,
        classification: grant.classification,
        grantedBy: grant.grantedBy,
        grantedByAction: actionId,
        reason: grant.reason,
      });
    }

    let identityId = existing.identityId;
    const identityReused = identityId !== undefined;
    if (grant.identity !== undefined && identityId === undefined) {
      identityId = await linkExternalIdentity(tx, grant, grant.identity);
    }

    return {
      actionId,
      auditDigest,
      clearanceId,
      roleAssignmentId,
      roleAssignmentReused,
      clearanceReused,
      identityReused,
      changed: true,
      roleAssignmentValidTo,
      ...(renewing === undefined ? {} : { renewedAssignmentId: renewing.id }),
      ...(identityId === undefined ? {} : { identityId }),
    };
  });
}

interface CurrentAuthority {
  readonly clearanceId?: string;
  readonly roleAssignment?: { readonly id: string; readonly validTo: Date | null };
  readonly identityId?: string;
  readonly needsChange: boolean;
}

/**
 * What of this grant already holds. An active clearance at a DIFFERENT classification does not
 * count as holding: the model is effective-dated and changing someone's ceiling is a real act
 * that gets its own record.
 */
async function currentAuthority(tx: Tx, grant: GrantAuthorityGrant): Promise<CurrentAuthority> {
  // Live means effective-dated AND not retired: a clearance is append-only and ends through
  // `org.person_clearance_retirement`, which is what the resolver reads. Reading only
  // `valid_to` here would call a retired clearance "already held" and refuse to re-grant it.
  const clearance = await tx.maybeOne<{ id: string }>(
    `select id from org.person_clearance c
      where subject_id = $1 and organization_id = $2 and max_classification = $3
        and valid_from <= now() and (valid_to is null or valid_to > now())
        and not exists (
          select 1 from org.person_clearance_retirement r where r.clearance_id = c.id)
      order by valid_from limit 1`,
    [grant.personId, grant.organizationId, grant.classification],
  );
  // The same role at a DIFFERENT ceiling is a different grant, not "already held".
  const role = await tx.maybeOne<{ id: string; valid_to: Date | null }>(
    `select id, valid_to from org.role_assignment
      where subject_id = $1 and role_id = $2 and scope_id = $3
        and classification_ceiling is not distinct from $4
        and valid_from <= now() and (valid_to is null or valid_to > now())
      order by valid_from limit 1`,
    [grant.personId, grant.roleId, grant.organizationId, grant.roleCeiling ?? null],
  );

  // A clearance at a DIFFERENT classification is not "already held" — but neither can it simply
  // be added. `person_clearance_no_overlap` is a GiST exclusion constraint on
  // (subject_id, organization_id, tstzrange(valid_from, valid_to)), so inserting a second live
  // clearance fails, and it fails as a raw constraint violation an operator has to decode.
  // Changing somebody's ceiling means retiring the old grant deliberately, which is what
  // org.person_clearance_retirement is for.
  if (clearance === undefined) {
    const conflicting = await tx.maybeOne<{ max_classification: string }>(
      `select max_classification from org.person_clearance c
        where subject_id = $1 and organization_id = $2
          and valid_from <= now() and (valid_to is null or valid_to > now())
          and not exists (
            select 1 from org.person_clearance_retirement r where r.clearance_id = c.id)
        limit 1`,
      [grant.personId, grant.organizationId],
    );
    if (conflicting !== undefined) {
      throw new Error(
        `person ${grant.personId} already holds an active ${conflicting.max_classification} ` +
          `clearance in organization ${grant.organizationId}. Retire it deliberately before ` +
          `granting ${grant.classification}: two live clearances are refused by ` +
          'person_clearance_no_overlap, and silently replacing one would change what somebody ' +
          'can see without a record of the change.',
      );
    }
  }

  let identity: { id: string; person_id: string } | undefined;
  if (grant.identity !== undefined) {
    identity = await tx.maybeOne<{ id: string; person_id: string }>(
      `select id, person_id from org.external_identity
        where issuer = $1 and subject = $2 and revoked_at is null`,
      [grant.identity.issuer, grant.identity.subject],
    );
    if (identity !== undefined && identity.person_id !== grant.personId) {
      throw new Error(
        `identity ${grant.identity.issuer} / ${grant.identity.subject} is already linked to ` +
          `person ${identity.person_id}. Revoke that link deliberately before pointing it at ` +
          `${grant.personId}; silently repointing it would transfer everything that account reaches.`,
      );
    }
  }

  const identityNeeded = grant.identity !== undefined && identity === undefined;
  return {
    needsChange: clearance === undefined || role === undefined || identityNeeded,
    ...(clearance === undefined ? {} : { clearanceId: clearance.id }),
    ...(role === undefined
      ? {}
      : {
          roleAssignment: {
            id: role.id,
            validTo: role.valid_to === null ? null : new Date(role.valid_to),
          },
        }),
    ...(identity === undefined ? {} : { identityId: identity.id }),
  };
}

/**
 * Only reached when `currentAuthority` found no live link for this (issuer, subject) — it is
 * what refuses a link already pointing at a different person, so this does not re-check.
 */
async function linkExternalIdentity(
  tx: Tx,
  grant: GrantAuthorityGrant,
  identity: { readonly issuer: string; readonly subject: string },
): Promise<string> {
  return linkIdentity(tx, {
    issuer: identity.issuer,
    subject: identity.subject,
    personId: grant.personId,
    linkedBy: grant.grantedBy,
  });
}

async function assertPersonExists(tx: Tx, personId: string, flag: string): Promise<void> {
  const row = await tx.maybeOne<{ id: string }>('select id from org.person where id = $1', [
    personId,
  ]);
  if (row === undefined) throw new Error(`${flag} ${personId} is not a person in this system`);
}

async function assertPersonInOrganization(
  tx: Tx,
  personId: string,
  organizationId: string,
  flag: string,
): Promise<void> {
  const row = await tx.maybeOne<{ id: string }>(
    'select id from org.person where id = $1 and organization = $2',
    [personId, organizationId],
  );
  if (row === undefined) {
    throw new Error(
      `${flag} ${personId} is not a person in organization ${organizationId}. A clearance is ` +
        'organization-scoped, so granting one across organizations is meaningless.',
    );
  }
}

async function classificationRank(tx: Tx, classification: string): Promise<number> {
  const row = await tx.one<{ rank: number }>(
    'select rank from registry.classification where id = $1',
    [classification],
  );
  return Number(row.rank);
}

async function assertClassificationExists(tx: Tx, classification: string): Promise<void> {
  const row = await tx.maybeOne<{ id: string }>(
    'select id from registry.classification where id = $1',
    [classification],
  );
  if (row === undefined) {
    const known = await tx.query<{ id: string }>(
      'select id from registry.classification order by id',
    );
    const ids = known.map((row) => row.id).join(', ');
    throw new Error(`unknown --clearance ${classification}; registry.classification has: ${ids}`);
  }
}
