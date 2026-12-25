/**
 * A person reads what they themselves added (REQ-280).
 *
 * New records default to `internal`, and a person whose grants reach only `public` records — an
 * entity-scoped member, or anyone on a host whose roles carry no preset grants — could add a
 * record and then be told there is no such record. The rule that fixes it is an ordinary grant,
 * recorded by the act that created the record, and only when nothing already reaches it:
 *
 *   to whom       the act's actor, and nobody else (an agent's act is its person's, ADR 0035)
 *   what          `read`; never `act`, so the author cannot share or change it by this grant
 *   on what       each observation or artifact the act's materializer created with the actor as
 *                 `created_by` (AUTHOR_READ_TYPES, below)
 *   how high      a ceiling at the record's own classification, which the insert policy already
 *                 holds at or below the author's clearance: a record later raised above it is
 *                 not read by this grant
 *   how long      open-ended, and revocable by `revoke_access` like any grant
 *
 * It is a row in `org.access_grant`, so every reader — the read gate, search and its withheld
 * count, the master document, Ask, the dashboard, the explanation — sees it through
 * `org.effective_access_grant` as it sees any direct grant, with no rule of its own. A standing
 * "the author reads their own records" clause in that coverage would have been simpler and
 * implicit: no row to revoke, and every reader that applies coverage in SQL would need the clause
 * added (SAS §18).
 *
 * Not `grant_access`: that act is institutional (`requires: act`), and the person this exists for
 * holds no act authority on what they add (the same reason as KF-ADR-0044's list creator grant).
 */

import type { CreatedRecordsEffect } from '@kf/actions';
import { insertAccessGrant } from './access-grants.js';
import { classificationsOf, reaches, readCoverage } from './read-grant.js';

/** The reason every author grant carries; the explanation and the record's history show it. */
export const AUTHOR_READ_REASON = 'its author reads what they added (REQ-280)';

/**
 * The records whose author reads them by this grant: what a person captures and what they upload.
 * Each holds only what its author put in it — a note, a photo, a file — and links only what they
 * could already see (a capture's subjects, an upload's `derived_from`, both checked by their act).
 *
 * Nothing that gathers other records: a document composition renders its inputs, and
 * `add_document_composition` checks their classification but not that its author may read each
 * one; a qualification pack, an organization overview or a baseline gathers records the same way.
 * A grant on such a record could let its author read through it what their own grants withhold,
 * so its author reads it only as anyone else does, by their reach or by `grant_access`. The list
 * is closed: a new type is not granted until it is named here and in the database's check
 * (20261224233000), which refuses an author grant on any other type.
 */
export const AUTHOR_READ_TYPES: ReadonlySet<string> = new Set(['observation', 'artifact']);

export const grantAuthorRead: CreatedRecordsEffect = async (tx, request, created, ctx) => {
  const authored = created.filter(
    (record) => record.created_by === request.actorId && AUTHOR_READ_TYPES.has(record.object_type),
  );
  if (authored.length === 0) return;
  const identity = { actorId: request.actorId, organizationId: request.organizationId };
  const classifications = await classificationsOf(
    tx,
    authored.map((record) => record.id),
  );
  const coverage = await readCoverage(tx, identity);
  for (const record of authored) {
    const classification = classifications.get(record.id);
    // The insert policy keeps a created record at or below the session's ceiling, so its author
    // always sees it; if that ever stops being true, say so rather than leave it unreadable.
    if (classification === undefined) {
      throw new Error(`${request.actionType} created ${record.id}, which its author cannot see`);
    }
    if (reaches(coverage, { id: record.id, classification })) continue;
    await insertAccessGrant(tx, {
      organizationId: request.organizationId,
      principalKind: 'person',
      principalId: request.actorId,
      capability: 'read',
      scopeObjectId: record.id,
      classificationCeiling: classification,
      grantedBy: request.actorId,
      grantedByAction: ctx.actionId,
      reason: AUTHOR_READ_REASON,
    });
  }
};
