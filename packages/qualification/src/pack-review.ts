/**
 * Reading qualification packs for people who review and approve them (ADR 0038 decisions 3, 4
 * and 13; SAS §24A).
 *
 * A pack is a controlled record: whoever may read its envelope (`core.object`, under the reader's
 * grants) reads its revisions and what they require, and nobody else learns that it exists. Every
 * query here runs as the bound reader, so a person, a resource or a scope the reader may not read
 * comes back without its name or title, never guessed. Nothing here reads a qualification RECORD:
 * a pack says what a scope requires; who is qualifying against it is personal (decision 12).
 *
 * Who may approve is not answered here. That is the dispatcher's preflight of
 * `approve_qualification_pack` for the reader, which the route asks, beside one fact this module
 * gives: whether the reader drafted the revision awaiting approval, which the act refuses
 * (KF-SAS-RQ-047, `KF-QUAL-005`).
 */

import type { Tx } from '@kf/database';
import type { RequirementDefinition } from './pack.js';

export const PACK_LIST_FORMAT = 'kf-qualification-pack-list-v1' as const;
export const PACK_REVIEW_FORMAT = 'kf-qualification-pack-review-v1' as const;
export const PACK_REFERENCES_FORMAT = 'kf-qualification-pack-references-v1' as const;

/** The most packs a list returns, newest first. */
export const PACK_LIST_LIMIT = 200;
/** The most records one references read resolves. */
export const PACK_REFERENCES_LIMIT = 25;

const iso = (value: Date | string): string => new Date(value).toISOString();

/** A person as the reader may know them: their name, or null where the reader may not read it. */
export interface PersonName {
  readonly personId: string;
  readonly name: string | null;
}

export interface PackSummary {
  readonly packId: string;
  readonly key: string;
  readonly title: string;
  /** The envelope's lifecycle state: draft, approved or retired. */
  readonly state: string;
  /** The newest revision, approved or not. */
  readonly revision: number;
  readonly requirements: number;
  readonly ownerRole: string;
  readonly closing: 'on_evidence' | 'on_acceptance';
  readonly acceptorRole: string | null;
  readonly draftedBy: PersonName;
  readonly draftedAt: string;
  readonly draftedByReader: boolean;
  readonly approvedBy: PersonName | null;
  readonly approvedAt: string | null;
}

export interface PackRevisionView {
  readonly revision: number;
  readonly title: string;
  readonly ownerRole: string;
  readonly closing: 'on_evidence' | 'on_acceptance';
  readonly acceptorRole: string | null;
  readonly draftedBy: PersonName;
  readonly draftedAt: string;
  readonly draftedByReader: boolean;
  readonly approvedBy: PersonName | null;
  readonly approvedAt: string | null;
  /** True when the person who drafted it also approved it: a supersession, written in one act. */
  readonly approvedByItsDrafter: boolean;
  readonly digest: string;
}

export interface PackResourceView {
  readonly id: string;
  readonly revision: string;
  readonly authorityClass: string;
  readonly label: string | null;
  /** The record's title, where the reader may read it; null otherwise. */
  readonly title: string | null;
}

export interface PackRequirementView {
  readonly key: string;
  readonly revision: number;
  readonly part: 'common' | 'role' | 'scope';
  readonly stage: string;
  readonly outcome: string;
  readonly mode: string;
  readonly acceptedBy: string;
  readonly mandatory: boolean;
  readonly consequence: { readonly kind: string; readonly statement: string } | null;
  readonly resources: readonly PackResourceView[];
  /** The record the requirement applies to, or null for the whole organization. */
  readonly scope: { readonly objectId: string; readonly title: string | null } | null;
  /** The acts that wait for this requirement (`requires_qualification`). */
  readonly gates: readonly string[];
  readonly prerequisites: readonly string[];
  readonly equivalentTo: readonly string[];
  readonly formats: readonly string[];
  /** The approved pack this requirement was composed from; null for the pack's own. */
  readonly via: { readonly key: string; readonly title: string | null } | null;
}

export interface PackReview {
  readonly packId: string;
  readonly key: string;
  readonly title: string;
  readonly state: string;
  /** Every revision, oldest first. The last is the one shown. */
  readonly revisions: readonly PackRevisionView[];
  /** The approved packs the shown revision composes, each once. */
  readonly parts: readonly {
    readonly key: string;
    readonly revision: number;
    readonly title: string | null;
  }[];
  readonly requirements: readonly PackRequirementView[];
}

interface RevisionRow extends Record<string, unknown> {
  pack_id: string;
  pack_key: string;
  pack_title: string;
  state: string;
  revision: number;
  title: string;
  owner_role: string;
  closing: 'on_evidence' | 'on_acceptance';
  acceptor_role: string | null;
  drafted_by: string;
  drafted_by_name: string | null;
  drafted_at: Date;
  approved_by: string | null;
  approved_by_name: string | null;
  approved_at: Date | null;
  document_digest: string;
}

const REVISION_COLUMNS = `p.id::text as pack_id, p.pack_key, o.title as pack_title,
       o.lifecycle_state as state, r.revision, r.title, r.owner_role, r.closing, r.acceptor_role,
       r.drafted_by::text as drafted_by, drafter.display_name as drafted_by_name, r.drafted_at,
       r.approved_by::text as approved_by, approver.display_name as approved_by_name,
       r.approved_at, r.document_digest`;

const REVISION_JOINS = `from org.qualification_pack p
  join core.object o on o.id = p.id
  join org.qualification_pack_revision r on r.pack_id = p.id
  left join org.person drafter on drafter.id = r.drafted_by
  left join org.person approver on approver.id = r.approved_by`;

function person(id: string, name: string | null): PersonName {
  return { personId: id, name };
}

function revisionView(row: RevisionRow, readerId: string): PackRevisionView {
  return {
    revision: row.revision,
    title: row.title,
    ownerRole: row.owner_role,
    closing: row.closing,
    acceptorRole: row.acceptor_role,
    draftedBy: person(row.drafted_by, row.drafted_by_name),
    draftedAt: iso(row.drafted_at),
    draftedByReader: row.drafted_by === readerId,
    approvedBy: row.approved_by === null ? null : person(row.approved_by, row.approved_by_name),
    approvedAt: row.approved_at === null ? null : iso(row.approved_at),
    approvedByItsDrafter: row.approved_by !== null && row.approved_by === row.drafted_by,
    digest: row.document_digest,
  };
}

/**
 * Every pack the bound reader may read in the organization, newest revision first by when it was
 * drafted, with that revision's standing rule and who drafted and approved it.
 */
export async function listPacks(
  tx: Tx,
  organizationId: string,
  readerId: string,
): Promise<PackSummary[]> {
  const rows = await tx.query<RevisionRow & { requirements: number }>(
    `select /* qualification.pack-list */ ${REVISION_COLUMNS},
            (select count(*)::int from org.qualification_pack_requirement pr
              where pr.pack_id = p.id and pr.pack_revision = r.revision) as requirements
       ${REVISION_JOINS}
      where p.organization_id = $1
        and r.revision = (select max(x.revision) from org.qualification_pack_revision x
                           where x.pack_id = p.id)
      order by r.drafted_at desc, p.pack_key
      limit ${String(PACK_LIST_LIMIT)}`,
    [organizationId],
  );
  return rows.map((row) => {
    const view = revisionView(row, readerId);
    return {
      packId: row.pack_id,
      key: row.pack_key,
      title: row.pack_title,
      state: row.state,
      revision: view.revision,
      requirements: row.requirements,
      ownerRole: view.ownerRole,
      closing: view.closing,
      acceptorRole: view.acceptorRole,
      draftedBy: view.draftedBy,
      draftedAt: view.draftedAt,
      draftedByReader: view.draftedByReader,
      approvedBy: view.approvedBy,
      approvedAt: view.approvedAt,
    };
  });
}

/**
 * One pack for its reviewer: every revision, and what the newest requires — its own requirements
 * and those it composes from approved parts — with each resource and scope named by its title
 * where the reader may read it. `undefined` when the reader may not read the pack, whether or not
 * it exists.
 */
export async function reviewPack(
  tx: Tx,
  organizationId: string,
  packId: string,
  readerId: string,
): Promise<PackReview | undefined> {
  const rows = await tx.query<RevisionRow>(
    `select /* qualification.pack-review */ ${REVISION_COLUMNS}
       ${REVISION_JOINS}
      where p.organization_id = $1 and p.id = $2
      order by r.revision`,
    [organizationId, packId],
  );
  const latest = rows.at(-1);
  if (latest === undefined) return undefined;
  const composition = await tx.query<{
    requirement_key: string;
    requirement_revision: number;
    part: 'common' | 'role' | 'scope';
    via_key: string | null;
    via_title: string | null;
    via_revision: number | null;
    definition: RequirementDefinition;
  }>(
    `select /* qualification.pack-review-composition */ pr.requirement_key,
            pr.requirement_revision, pr.part, vp.pack_key as via_key, vr.title as via_title,
            pr.via_revision, rr.definition
       from org.qualification_pack_requirement pr
       join org.qualification_requirement_revision rr
         on rr.organization_id = pr.organization_id and rr.requirement_key = pr.requirement_key
        and rr.revision = pr.requirement_revision
       left join org.qualification_pack vp on vp.id = pr.via_pack
       left join org.qualification_pack_revision vr
         on vr.pack_id = pr.via_pack and vr.revision = pr.via_revision
      where pr.pack_id = $1 and pr.pack_revision = $2
      order by pr.requirement_key`,
    [packId, latest.revision],
  );
  // Titles of every resource and scope named, as far as the reader may read them.
  const ids = new Set<string>();
  for (const row of composition) {
    for (const resource of row.definition.resources ?? []) ids.add(resource.id);
    const scope = row.definition.scope;
    if (scope !== undefined && scope !== 'organization') ids.add(scope.object);
  }
  const titles = new Map<string, string>();
  if (ids.size > 0) {
    for (const row of await tx.query<{ id: string; title: string }>(
      `select id::text as id, title from core.object
        where id = any($1::uuid[]) and organization_id = $2`,
      [[...ids], organizationId],
    )) {
      titles.set(row.id, row.title);
    }
  }
  const parts = new Map<string, { key: string; revision: number; title: string | null }>();
  const requirements = composition.map((row): PackRequirementView => {
    const d = row.definition;
    if (row.via_key !== null) {
      parts.set(`${row.via_key}@${String(row.via_revision ?? 0)}`, {
        key: row.via_key,
        revision: row.via_revision ?? 0,
        title: row.via_title,
      });
    }
    const scope = d.scope === undefined || d.scope === 'organization' ? null : d.scope.object;
    return {
      key: row.requirement_key,
      revision: row.requirement_revision,
      part: row.part,
      stage: d.stage,
      outcome: d.outcome,
      mode: d.evidence_mode,
      acceptedBy: d.accepted_by,
      mandatory: d.mandatory,
      consequence:
        d.consequence === undefined
          ? null
          : { kind: d.consequence.kind, statement: d.consequence.statement },
      resources: (d.resources ?? []).map((resource) => ({
        id: resource.id,
        revision: resource.revision,
        authorityClass: resource.authority_class,
        label: resource.label ?? null,
        title: titles.get(resource.id) ?? null,
      })),
      scope: scope === null ? null : { objectId: scope, title: titles.get(scope) ?? null },
      gates: [...(d.gates ?? [])],
      prerequisites: [...(d.prerequisites ?? [])],
      equivalentTo: [...(d.equivalent_to ?? [])],
      formats: [...(d.formats ?? [])],
      via: row.via_key === null ? null : { key: row.via_key, title: row.via_title },
    };
  });
  return {
    packId: latest.pack_id,
    key: latest.pack_key,
    title: latest.pack_title,
    state: latest.state,
    revisions: rows.map((row) => revisionView(row, readerId)),
    parts: [...parts.values()],
    requirements,
  };
}

/** A record a pack may reference, as the pack validator will read its revision. */
export interface PackReference {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly state: string;
  /**
   * The revision a resource reference names today: a controlled document's revision, else its
   * newest artifact version, else the record's own version — the first the validator accepts
   * (`checkPackReferences`).
   */
  readonly revision: string;
}

/**
 * What a drafting surface needs to reference records by identifier and revision without a person
 * typing either: each of `ids` the bound reader may read, with its title, kind, state and current
 * revision. A record the reader may not read is absent.
 */
export async function packReferences(
  tx: Tx,
  organizationId: string,
  ids: readonly string[],
): Promise<PackReference[]> {
  if (ids.length === 0) return [];
  const rows = await tx.query<{
    id: string;
    title: string;
    object_type: string;
    state: string;
    revision: string;
  }>(
    `select /* qualification.pack-references */ o.id::text as id, o.title, o.object_type,
            o.lifecycle_state as state,
            coalesce(cd.revision,
                     (select v.version_no::text from content.artifact_version v
                       where v.artifact_id = o.id order by v.version_no desc limit 1),
                     o.row_version::text) as revision
       from core.object o
       left join quality.controlled_document cd on cd.id = o.id
      where o.id = any($1::uuid[]) and o.organization_id = $2`,
    [ids.slice(0, PACK_REFERENCES_LIMIT), organizationId],
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids
    .map((id) => byId.get(id))
    .filter((row): row is NonNullable<typeof row> => row !== undefined)
    .map((row) => ({
      id: row.id,
      title: row.title,
      kind: row.object_type,
      state: row.state,
      revision: row.revision,
    }));
}

/** The acts a requirement may gate: those that declare `requires_qualification`. */
export async function gatedActs(tx: Tx): Promise<string[]> {
  return (
    await tx.query<{ id: string }>(
      `select id from registry.action_type where requires_qualification order by id`,
    )
  ).map((row) => row.id);
}
