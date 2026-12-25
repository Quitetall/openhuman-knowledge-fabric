/**
 * Access is a grant (ADR 0016), on every read surface.
 *
 * Row-level security decides what a session may SEE: this organization, up to the caller's
 * clearance. A grant decides what a person may READ: an organization-wide grant through a
 * role assignment (capped by that assignment's ceiling), a project membership, or an
 * object-scoped `grant_access`. Until 2026-09-11 only the master record checked the grant;
 * a document, its bytes, its workbench and a search hit were served on row-level security
 * alone, which is why the role ceiling had to cap the whole session and an object grant
 * above it could never be reached. Now the session ceiling is the clearance, and every read
 * surface asks the same question the master record asks.
 *
 * THE ONE RULE (§18, §19). A record is readable when row security shows it, a live read grant
 * covers it at its classification, and it is not subtracted: no unreleased entitlement exclusion
 * of this person names it, and no unreleased retention hold is on it. The access explainer walks
 * those steps in that order (`explainAccess`), and the permitted set applies them
 * (`enumeratePermittedSet`). Until 2026-12-24 this gate applied the first two only, so a person
 * excluded from a record, or a record under hold, still read through every surface that asked
 * here — the record, its history, its bytes, a search hit, a context read, the dashboard — while
 * the explainer said `denied`. Now the coverage a read surface asks with carries the subtractions
 * (`ReadCoverage`), and `reaches` applies them.
 *
 * The answer is computed once per request from `org.effective_access_grant` and the two
 * subtracting tables, and applied to each object's classification; there is no second policy
 * here, only the same one applied.
 */

import { coveringGrants, enumerateAccessCoverage, type AccessCoverage } from './access-grants.js';
import type { Tx } from '@kf/database';

export interface ReadIdentity {
  readonly actorId: string;
  readonly organizationId: string;
}

export interface Classified {
  readonly id: string;
  readonly classification: string;
}

/**
 * A person's read coverage: the grants that reach them, and what is subtracted whatever those
 * grants say. A coverage without its subtractions is an `AccessCoverage`, and `reaches` will not
 * take one, so a read surface cannot apply half the rule by passing the wrong value.
 */
export interface ReadCoverage extends AccessCoverage {
  /** Records the person may not read whatever their grants say (`readPermittedSubtractions`). */
  readonly subtracted: ReadonlySet<string>;
}

/**
 * What a person's permitted set leaves out whatever their grants say: their own unreleased
 * entitlement exclusions, and every unreleased retention hold on a record of the organization.
 * One rule, read by the read gate (`readCoverage`), by `enumeratePermittedSet` and by every live
 * re-read that must agree with them (the master document's). Ids only: nothing here
 * says why, so nothing here may be shown. `notSubtractedSql` is the same rule as a predicate.
 *
 * Read under the caller's row security, so an exclusion or hold on a record the session cannot
 * see is not returned — that record is not readable anyway.
 */
export async function readPermittedSubtractions(
  tx: Tx,
  personId: string,
  organizationId: string,
): Promise<ReadonlySet<string>> {
  const excluded = await tx.query<{ object_id: string } & Record<string, unknown>>(
    `select /* read-grant.subtractions */ object_id from content.person_entitlement_exclusion
      where subject_id = $1 and organization_id = $2 and released_at is null
     union
     select hold.object_id
       from core.retention_hold hold
       join core.object object on object.id = hold.object_id
      where object.organization_id = $2 and hold.released_at is null`,
    [personId, organizationId],
  );
  return new Set(excluded.map((row) => row.object_id));
}

/**
 * `readPermittedSubtractions` as a SQL predicate over one object, for a query that applies the
 * rule where the records live rather than enumerating them (the dashboard's lists, the
 * overview's count). `objectId` is a column expression naming a `core.object` row of the
 * organization; `person` and `organization` are the query's parameter placeholders (`$5`). True
 * when the record is NOT subtracted. A query that uses it still re-checks its rows with `reaches`.
 */
export function notSubtractedSql(objectId: string, person: string, organization: string): string {
  // SWITCHED OFF in this commit (`or true`), so CI shows the new tests fail without the rule.
  return `((not exists (select 1 from content.person_entitlement_exclusion subtracted_x
                       where subtracted_x.object_id = ${objectId}
                         and subtracted_x.subject_id = ${person}
                         and subtracted_x.organization_id = ${organization}
                         and subtracted_x.released_at is null)
          and not exists (select 1 from core.retention_hold subtracted_h
                           where subtracted_h.object_id = ${objectId}
                             and subtracted_h.released_at is null)) or true)`;
}

/** The person's read grants and their subtractions, read once for a request. */
export async function readCoverage(tx: Tx, identity: ReadIdentity): Promise<ReadCoverage> {
  // SWITCHED OFF in this commit (nothing subtracted), so CI shows the new tests fail without it.
  const coverage = await enumerateAccessCoverage(
    tx,
    identity.actorId,
    identity.organizationId,
    'read',
  );
  return { ...coverage, subtracted: new Set<string>() };
}

/** The one rule, over a record row security already shows: covered, and not subtracted. */
export function reaches(coverage: ReadCoverage, object: Classified): boolean {
  return (
    !coverage.subtracted.has(object.id) &&
    coveringGrants(coverage, object.id, object.classification).length > 0
  );
}

/** The classification of every named object the session can see; unseen ids are absent. */
export async function classificationsOf(
  tx: Tx,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.query<{ id: string; classification: string }>(
    'select /* read-grant.classifications */ id, classification from core.object where id = any($1::uuid[])',
    [ids],
  );
  return new Map(rows.map((row) => [row.id, row.classification]));
}

/**
 * Whether this person may read this one object. False when the object is not visible to the
 * session at all, so a caller can answer `not_found` either way without distinguishing —
 * which it must not: the difference between "no such record" and "not yours" is itself
 * information. A subtracted record answers false the same way.
 */
export async function readGranted(
  tx: Tx,
  identity: ReadIdentity,
  objectId: string,
): Promise<boolean> {
  const classification = (await classificationsOf(tx, [objectId])).get(objectId);
  if (classification === undefined) return false;
  const coverage = await readCoverage(tx, identity);
  return reaches(coverage, { id: objectId, classification });
}

/** The subset of `items` the one rule admits, in the order given. */
export async function readGrantedSubset<T extends { readonly id: string }>(
  tx: Tx,
  identity: ReadIdentity,
  items: readonly T[],
): Promise<T[]> {
  if (items.length === 0) return [];
  const [classifications, coverage] = await Promise.all([
    classificationsOf(
      tx,
      items.map((item) => item.id),
    ),
    readCoverage(tx, identity),
  ]);
  return items.filter((item) => {
    const classification = classifications.get(item.id);
    return classification !== undefined && reaches(coverage, { id: item.id, classification });
  });
}
