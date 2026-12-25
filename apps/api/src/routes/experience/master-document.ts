/**
 * The master document: a person's scope, compiled, read as one controlled document (ADR 0040
 * decision 3; KF-SAS-RQ-267; KF-ADR-0045).
 *
 * WHAT IT HAS NO OTHER INPUT THAN. The reader's latest master record (§57). Its members are read
 * again, live, under the reader's row security and the permitted set's own rule — the one grant
 * coverage, less the reader's unreleased entitlement exclusions and every unreleased retention
 * hold (`readPermittedSubtractions`, which `enumeratePermittedSet` reads too): a record whose grant
 * was revoked, or that was excluded or held, after compiling is not shown — not its title, not its
 * id — and is counted as no longer in scope. The organization overview
 * stands at its head when, and only when, the reader's grants reach the overview record; it is
 * generated over the reader's own corpus (`readOrganizationOverview`) and labelled as generated.
 *
 * HOW IT READS. The readable members are placed by the outline (`projectOutline`): under the
 * company, a product or a project, by the typed fields and relations `MASTER_DOCUMENT_SUBJECTS`
 * declares, and within each subject by the parts the `master_document` projection declares. Each
 * shown record is a citation: a link, its kind and state in words, who verified it and when, its
 * revision and its date, and its hand-written fields as their authors wrote them. Open items are
 * marked where they stand, and so is anything that waits on the reader (Needs you, an assignment).
 *
 * AT THE SIZE OF AN ORGANIZATION. The outline is evaluated over every readable member, so it is
 * bounded by the definition's member budget. A claim larger than that is refused as an outline,
 * never truncated, and read as v1 read it: a catalogue by kind, one page of one kind at a time by
 * the items' own index (SAS §100.43). Currency is asked of the database's record of writes, as
 * before; when that cannot show the claim current the page says "unknown" and offers to compile.
 */

import { coveringGrants, enumerateAccessCoverage, type AccessCoverage } from '@kf/authorization';
import type { Tx } from '@kf/database';
import {
  countPermitted,
  currencyFromRecord,
  latestMasterRecordClaim,
  MASTER_DOCUMENT_FORMAT,
  MASTER_DOCUMENT_SUBJECTS,
  readAssignedTo,
  readOrganizationOverview,
  readParentCandidates,
  readPermittedSubtractions,
  readRecordWords,
  type CatalogueSection,
  type CitationChange,
  type MasterDocumentCitation,
  type CitationNeed,
  type MasterDocumentReading,
  type OutlinePart,
  type OutlineSubject,
} from '@kf/documents';
import { displayTitle, humanize, plainLabel, recordVerification } from '@kf/domain';
import {
  COMPANY,
  projectOutline,
  ProjectionRefused,
  type ProjectionDefinitionSet,
  type ProjectionMember,
} from '@kf/projections';
import type { Caller } from '../actions.js';
import { needsYou } from '../needs-you.js';
import { readableExtractionSources, titleList } from '../record-titles.js';
import { AT_REST } from './dashboard.js';

export { MASTER_DOCUMENT_FORMAT };
export const MASTER_DOCUMENT_PAGE_LIMIT = 50;
/** Items each part shows before "Show all". */
const PART_PAGE = 25;
const CATALOGUE_PAGE = 8;
/** The part whose in-flight items are open items (KF-ADR-0045). */
const OPEN_PART = 'open_issues';

/**
 * Whether the reader may read a record now: the permitted set's own rule (`enumeratePermittedSet`)
 * — a live grant covers it at its classification, and no unreleased exclusion of this reader or
 * retention hold subtracts it. Every record this reading shows or names passes it.
 */
interface Reach {
  readonly coverage: AccessCoverage;
  readonly subtracted: ReadonlySet<string>;
}

function reaches(reach: Reach, id: string, classification: string): boolean {
  return !reach.subtracted.has(id) && coveringGrants(reach.coverage, id, classification).length > 0;
}

export interface MasterDocumentQuery {
  /** One part of one subject, paged: the subject's key and the part's id. */
  readonly subject?: string;
  readonly part?: string;
  /** Over budget only: one kind of the catalogue, paged by position in the claim's index. */
  readonly objectType?: string;
  readonly from?: number;
  readonly after?: string;
  readonly limit?: number;
  /** Every item of every part, unpaged: the exports. Refused over the budget like the page. */
  readonly whole?: boolean;
  /** The reader's cursor, an instant their client keeps: marks what changed since it. */
  readonly since?: string;
}

interface LiveRow extends Record<string, unknown> {
  readonly id: string;
  readonly object_type: string;
  readonly organization_id: string;
  readonly title: string;
  readonly lifecycle_state: string;
  readonly classification: string;
  readonly row_version: string;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly content_digest: string;
  readonly basis: 'reviewed_individually' | 'promoted_in_bulk' | 'verified_by_policy' | null;
  readonly verified_at: Date | null;
  readonly verified_by: string | null;
  readonly policy_id: string | null;
}

const HOW: Readonly<Record<string, string>> = {
  reviewed_individually: 'reviewed individually',
  promoted_in_bulk: 'promoted in bulk',
  verified_by_policy: 'verified by policy',
};

function verificationOf(row: LiveRow) {
  return recordVerification(
    row.basis === null || row.verified_at === null || row.verified_by === null
      ? undefined
      : {
          basis: row.basis,
          verifiedAt: new Date(row.verified_at).toISOString(),
          verifiedBy: row.verified_by,
          policyId: row.policy_id,
        },
  );
}

/** Every included member of the claim, read live: what row security shows and a grant covers. */
async function liveMembers(
  tx: Tx,
  reach: Reach,
  claimId: string,
  only?: readonly string[],
): Promise<{ readonly rows: readonly LiveRow[]; readonly claimed: number }> {
  const claimed = await tx.one<{ n: string }>(
    `select /* master-document.claimed */ count(*)::text as n from content.master_record_item
      where master_record_id = $1 and item_state = 'included'
        ${only === undefined ? '' : 'and object_id = any($2::uuid[])'}`,
    only === undefined ? [claimId] : [claimId, [...only]],
  );
  const rows = await tx.query<LiveRow>(
    `select /* master-document.members */ o.id, o.object_type, o.organization_id, o.title,
            o.lifecycle_state, o.classification, o.row_version::text as row_version,
            o.created_at, o.updated_at, i.content_digest,
            v.basis, v.verified_at, v.verified_by, v.policy_id
       from content.master_record_item i
       join core.object o on o.id = i.object_id
       left join core.object_verification v on v.object_id = o.id
      where i.master_record_id = $1 and i.item_state = 'included'
        ${only === undefined ? '' : 'and i.object_id = any($2::uuid[])'}
      order by o.id`,
    only === undefined ? [claimId] : [claimId, [...only]],
  );
  return {
    rows: rows.filter((row) => reaches(reach, row.id, row.classification)),
    claimed: Number(claimed.n),
  };
}

interface Marks {
  readonly openStates: ReadonlySet<string>;
  readonly needs: ReadonlyMap<string, CitationNeed>;
  /** What happened to a record since the reader's cursor; empty when no cursor was given. */
  readonly changes: ReadonlyMap<string, CitationChange>;
}

interface Since {
  readonly cursor: string;
  readonly changed: number;
  readonly added: number;
  readonly left: number;
}

/**
 * What changed since the reader's cursor, for the records shown now (KF-ADR-0045 decision 6).
 *
 *   new      created after the cursor;
 *   changed  written after it by an act that moves the record's `updated_at`, or held with other
 *            content by the latest claim than by the claim the reader had at the cursor;
 *   added    in the latest claim and not in the one the reader had at the cursor.
 *
 * `left` is how many records the claim at the cursor held that the reader cannot read now: a
 * count, never which. Without a claim the reader had at the cursor (one compiled, or reused, at
 * or before it), only `new` and the row's own `changed` can be said.
 */
async function sinceCursor(
  tx: Tx,
  caller: Caller,
  claimId: string,
  rows: readonly LiveRow[],
  cursor: string,
): Promise<{ readonly changes: ReadonlyMap<string, CitationChange>; readonly since: Since }> {
  const at = new Date(cursor);
  // The claim that was the reader's latest at the cursor: a compilation then may have reused one.
  const earlier = await tx.maybeOne<{ id: string }>(
    `select /* master-document.claim-at-cursor */ id
       from (select content.latest_master_record($1, $2, null, $3) as id) claim
      where id is not null`,
    [caller.actorId, caller.organizationId, at],
  );
  const ids = rows.map((row) => row.id);
  const before = new Map<string, string>();
  let left = 0;
  if (earlier !== undefined) {
    const held = await tx.query<{ object_id: string; then: string; now: string | null }>(
      `select /* master-document.claim-compare */ b.object_id::text, b.content_digest as then,
              n.content_digest as now
         from content.master_record_item b
         left join content.master_record_item n
           on n.master_record_id = $2 and n.object_id = b.object_id and n.item_state = 'included'
        where b.master_record_id = $1 and b.item_state = 'included'
          and b.object_id = any($3::uuid[])`,
      [earlier.id, claimId, ids],
    );
    for (const row of held) before.set(row.object_id, row.now === row.then ? '' : 'moved');
    const gone = await tx.one<{ n: string }>(
      `select /* master-document.left */ count(*)::text as n from content.master_record_item
        where master_record_id = $1 and item_state = 'included'
          and not (object_id = any($2::uuid[]))`,
      [earlier.id, ids],
    );
    left = Number(gone.n);
  }
  const changes = new Map<string, CitationChange>();
  for (const row of rows) {
    const then = before.get(row.id);
    if (new Date(row.created_at) > at) changes.set(row.id, 'new');
    else if (new Date(row.updated_at) > at || then === 'moved') changes.set(row.id, 'changed');
    else if (earlier !== undefined && then === undefined) changes.set(row.id, 'added');
  }
  const values = [...changes.values()];
  return {
    changes,
    since: {
      cursor: at.toISOString(),
      changed: values.filter((c) => c === 'new' || c === 'changed').length,
      added: values.filter((c) => c === 'added').length,
      left,
    },
  };
}

async function openStates(tx: Tx): Promise<ReadonlySet<string>> {
  const rows = await tx.query<{ object_type: string; from_state: string }>(
    `select /* master-document.ways-onward */ distinct object_type, from_state
       from registry.state_transition`,
  );
  const rest = new Set(AT_REST.map(([type, state]) => `${type}:${state}`));
  return new Set(
    rows.map((row) => `${row.object_type}:${row.from_state}`).filter((pair) => !rest.has(pair)),
  );
}

/** Names of verifiers the reader may read; anyone else is "someone outside your view". */
async function verifierNames(
  tx: Tx,
  reach: Reach,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.query<{ id: string; display_name: string; classification: string }>(
    `select /* master-document.verifiers */ p.id::text, p.display_name, o.classification
       from org.person p join core.object o on o.id = p.id
      where p.id = any($1::uuid[])`,
    [[...new Set(ids)]],
  );
  return new Map(
    rows
      .filter((row) => reaches(reach, row.id, row.classification))
      .map((row) => [row.id, row.display_name]),
  );
}

function citation(
  row: LiveRow,
  inOpenPart: boolean,
  marks: Marks,
  names: ReadonlyMap<string, string>,
  words:
    | {
        readonly text: MasterDocumentCitation['text'];
        readonly facts: MasterDocumentCitation['facts'];
      }
    | undefined,
): Omit<MasterDocumentCitation, 'displayTitle' | 'extractedText' | 'extractedFrom'> {
  const verification = verificationOf(row);
  return {
    objectId: row.id,
    objectType: row.object_type,
    kind: plainLabel('kind', row.object_type),
    title: row.title,
    lifecycleState: row.lifecycle_state,
    state: plainLabel('state', row.lifecycle_state),
    classification: row.classification,
    verification,
    checked: verification.verified
      ? {
          verified: true,
          by: names.get(verification.verifiedBy) ?? null,
          on: verification.verifiedAt,
          how: HOW[verification.basis] ?? null,
        }
      : { verified: false, by: null, on: null, how: null },
    revision: Number(row.row_version),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    text: words?.text ?? [],
    facts: words?.facts ?? [],
    open: inOpenPart && marks.openStates.has(`${row.object_type}:${row.lifecycle_state}`),
    needs: marks.needs.get(row.id) ?? null,
    change: marks.changes.get(row.id) ?? null,
  };
}

/** Citations for `rows`, words and verifier names read once for all of them, texts folded. */
async function cite(
  tx: Tx,
  reach: Reach,
  rows: readonly LiveRow[],
  inOpenPart: (row: LiveRow) => boolean,
  marks: Marks,
): Promise<MasterDocumentCitation[]> {
  const words = await readRecordWords(
    tx,
    rows.map((row) => ({ objectId: row.id, title: row.title })),
  );
  const verifiers = rows
    .map((row) => row.verified_by)
    .filter((id): id is string => typeof id === 'string');
  const names = await verifierNames(tx, reach, verifiers);
  const items = rows.map((row) => citation(row, inOpenPart(row), marks, names, words.get(row.id)));
  const sources = await readableExtractionSources(
    tx,
    items.map((item) => item.objectId),
    (objectId, classification) => reaches(reach, objectId, classification),
  );
  return titleList(items, (item) => item.objectId, sources);
}

function displayOrder(a: LiveRow & { open: boolean }, b: LiveRow & { open: boolean }): number {
  if (a.open !== b.open) return a.open ? -1 : 1;
  const ta = displayTitle(a.title);
  const tb = displayTitle(b.title);
  if (ta !== tb) return ta < tb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

async function readerHeader(tx: Tx, caller: Caller): Promise<MasterDocumentReading['reader']> {
  const person = await tx.maybeOne<{ display_name: string }>(
    `select /* master-document.reader */ display_name from org.person where id = $1`,
    [caller.actorId],
  );
  // The acting assignment's role, in words; shown, never branched on (KF-SAS-RQ-262).
  const acting = await tx.maybeOne<{ role_id: string }>(
    `select /* master-document.role */ role_id from org.role_assignment where id = $1`,
    [caller.actingRoleId],
  );
  const organization = await tx.maybeOne<{ legal_name: string }>(
    `select /* master-document.organization */ legal_name from org.organization where id = $1`,
    [caller.organizationId],
  );
  return {
    name: person?.display_name ?? null,
    role: acting === undefined ? null : humanize(acting.role_id),
    organization: organization?.legal_name ?? null,
  };
}

/** One count: what row security shows the reader in the organization that no grant reaches. */
async function withheldCount(tx: Tx, caller: Caller, coverage: AccessCoverage): Promise<number> {
  const visible = await tx.one<{ n: string }>(
    `select /* master-document.visible-count */ count(*)::text as n from core.object
      where organization_id = $1`,
    [caller.organizationId],
  );
  const permitted = await countPermitted(
    tx,
    { personId: caller.actorId, organizationId: caller.organizationId },
    coverage,
  );
  return Math.max(0, Number(visible.n) - permitted);
}

async function needsOf(tx: Tx, caller: Caller, ids: readonly string[]) {
  const waiting = await needsYou(tx, caller);
  const needs = new Map<string, CitationNeed>();
  for (const id of await readAssignedTo(tx, caller.actorId, ids)) needs.set(id, 'assigned');
  for (const proposal of waiting.proposals.items) {
    for (const id of proposal.targetIds) needs.set(id, 'proposal');
  }
  for (const record of waiting.toVerify.items) needs.set(record.id, 'verify');
  return needs;
}

function member(row: LiveRow): ProjectionMember {
  return {
    objectId: row.id,
    objectType: row.object_type,
    organizationId: row.organization_id,
    classification: row.classification as ProjectionMember['classification'],
    contentDigest: row.content_digest,
    lifecycleState: row.lifecycle_state,
    itemState: 'included',
    title: row.title,
    verification: verificationOf(row),
  };
}

/** The catalogue by kind (v1's reading), for a claim the outline's budget refuses. */
async function catalogue(
  tx: Tx,
  reach: Reach,
  claimId: string,
  marks: Marks,
  query: MasterDocumentQuery,
): Promise<CatalogueSection[]> {
  const counts = await tx.query<{ object_type: string; n: string }>(
    `select /* master-document.counts */ object_type, count(*)::text as n
       from content.master_record_item
      where master_record_id = $1 and item_state = 'included'
      group by object_type order by object_type`,
    [claimId],
  );
  const limit = Math.min(Math.max(query.limit ?? CATALOGUE_PAGE, 1), MASTER_DOCUMENT_PAGE_LIMIT);
  const wanted =
    query.objectType === undefined
      ? counts
      : counts.filter((row) => row.object_type === query.objectType);
  const sections: CatalogueSection[] = [];
  for (const row of wanted) {
    // Paged by position, not by id: the claim's next id may be a record the reader can no longer
    // read, and a cursor is shown (in a link) where its record is not.
    const from = query.objectType === undefined ? 0 : (query.from ?? 0);
    const ids = await tx.query<{ object_id: string }>(
      `select /* master-document.page */ object_id from content.master_record_item
        where master_record_id = $1 and item_state = 'included' and object_type = $2
        order by object_id
        offset $3 limit $4`,
      [claimId, row.object_type, from, limit + 1],
    );
    const page = ids.slice(0, limit).map((r) => r.object_id);
    const next = ids.length > limit ? String(from + limit) : null;
    const live = page.length === 0 ? [] : (await liveMembers(tx, reach, claimId, page)).rows;
    const items = await cite(tx, reach, live, () => false, marks);
    sections.push({
      objectType: row.object_type,
      title: plainLabel('kind', row.object_type),
      count: Number(row.n),
      items,
      noLongerInScope: page.length - live.length,
      next,
    });
  }
  return sections;
}

export async function readMasterDocument(
  tx: Tx,
  caller: Caller,
  projections: ProjectionDefinitionSet | undefined,
  query: MasterDocumentQuery = {},
): Promise<MasterDocumentReading> {
  const asOf = new Date().toISOString();
  // One coverage for the whole document: the overview and every record are read through it.
  const coverage = await enumerateAccessCoverage(tx, caller.actorId, caller.organizationId);
  const reach: Reach = {
    coverage,
    subtracted: await readPermittedSubtractions(tx, caller.actorId, caller.organizationId),
  };
  const reader = await readerHeader(tx, caller);
  const overviewDefinition = projections?.byId('organization_overview');
  const overviewAnswer =
    overviewDefinition === undefined
      ? undefined
      : await readOrganizationOverview(
          tx,
          { personId: caller.actorId, organizationId: caller.organizationId },
          overviewDefinition,
          coverage,
        );
  const overview = overviewAnswer?.status === 'ready' ? overviewAnswer : null;
  const withheld = await withheldCount(tx, caller, coverage);
  const claim = await latestMasterRecordClaim(tx, caller.actorId, caller.organizationId);
  if (claim === undefined) {
    return {
      format: MASTER_DOCUMENT_FORMAT,
      asOf,
      reader,
      claim: { status: 'missing' },
      scope: { covers: 0, readable: 0, noLongerInScope: 0, withheld },
      needsYou: 0,
      open: 0,
      since: null,
      overview,
      outline: null,
      catalogue: [],
    };
  }
  const header = await tx.one<{ compiled_at: Date }>(
    `select /* master-document.header */ compiled_at from content.master_record where id = $1`,
    [claim.id],
  );
  const known = await currencyFromRecord(
    tx,
    { personId: caller.actorId, organizationId: caller.organizationId },
    claim,
  );
  const covers = Number(
    (
      await tx.one<{ n: string }>(
        `select /* master-document.covers */ count(*)::text as n from content.master_record_item
          where master_record_id = $1 and item_state = 'included'`,
        [claim.id],
      )
    ).n,
  );
  const claimHeader = {
    status: 'compiled' as const,
    id: claim.id,
    compiledAt: new Date(header.compiled_at).toISOString(),
    corpusDigest: claim.corpusDigest,
    memberCount: covers,
    currency: known?.status === 'current' ? ('current' as const) : ('unknown' as const),
  };
  const definition = projections?.byId('master_document');
  const budget = definition?.budgets.maxMembers ?? 0;

  if (definition === undefined || covers > budget) {
    // Refused as an outline, not truncated: the catalogue by kind, a page of a kind at a time.
    const marks: Marks = {
      openStates: new Set(),
      needs: await needsOf(tx, caller, []),
      changes: new Map(),
    };
    return {
      format: MASTER_DOCUMENT_FORMAT,
      asOf,
      reader,
      claim: claimHeader,
      scope: { covers, readable: covers, noLongerInScope: 0, withheld },
      needsYou: 0,
      open: 0,
      since: null,
      overview,
      outline: definition === undefined ? null : { status: 'over_budget', budget, members: covers },
      catalogue: await catalogue(tx, reach, claim.id, marks, query),
    };
  }

  const live = await liveMembers(tx, reach, claim.id);
  const rows = live.rows;
  const cursor =
    query.since === undefined
      ? undefined
      : await sinceCursor(tx, caller, claim.id, rows, query.since);
  const marks: Marks = {
    openStates: await openStates(tx),
    needs: await needsOf(
      tx,
      caller,
      rows.map((row) => row.id),
    ),
    changes: cursor?.changes ?? new Map(),
  };
  const parents = await readParentCandidates(
    tx,
    rows.map((row) => row.id),
  );
  let outline;
  try {
    outline = projectOutline({
      definition,
      subjects: MASTER_DOCUMENT_SUBJECTS,
      corpus: {
        personId: caller.actorId,
        organizationId: caller.organizationId,
        corpusDigest: claim.corpusDigest,
        members: rows.map(member),
      },
      parents,
    });
  } catch (error: unknown) {
    if (error instanceof ProjectionRefused && error.reason === 'budget_exceeded') {
      return {
        format: MASTER_DOCUMENT_FORMAT,
        asOf,
        reader,
        claim: claimHeader,
        scope: {
          covers,
          readable: rows.length,
          noLongerInScope: live.claimed - rows.length,
          withheld,
        },
        needsYou: 0,
        open: 0,
        since: cursor?.since ?? null,
        overview,
        outline: { status: 'over_budget', budget, members: covers },
        catalogue: await catalogue(tx, reach, claim.id, marks, query),
      };
    }
    throw error;
  }

  const byId = new Map(rows.map((row) => [row.id, row]));
  const isOpen = (row: LiveRow, part: string): boolean =>
    part === OPEN_PART && marks.openStates.has(`${row.object_type}:${row.lifecycle_state}`);
  // Which rows are shown: every part's first page, or one part's page, or everything.
  const limit = Math.min(Math.max(query.limit ?? PART_PAGE, 1), MASTER_DOCUMENT_PAGE_LIMIT);
  const paging = query.subject !== undefined && query.part !== undefined;
  interface Planned {
    readonly key: string;
    readonly subject: LiveRow | null;
    readonly parts: {
      readonly id: string;
      readonly title: string;
      readonly ordered: (LiveRow & { open: boolean })[];
      readonly shown: (LiveRow & { open: boolean })[];
      readonly next: string | null;
    }[];
    readonly count: number;
    readonly open: number;
  }
  const planned: Planned[] = [];
  let openTotal = 0;
  for (const group of outline.groups) {
    const parts: Planned['parts'] = [];
    let count = 0;
    let open = 0;
    for (const section of group.parts.sections) {
      if (section.members.length === 0) continue;
      const ordered = section.members
        .map((m) => {
          const row = byId.get(m.objectId)!;
          return { ...row, open: isOpen(row, section.id) };
        })
        .sort(displayOrder);
      const opens = ordered.filter((row) => row.open).length;
      count += ordered.length;
      open += opens;
      let shown = ordered;
      let next: string | null = null;
      if (query.whole !== true) {
        const start =
          paging && group.key === query.subject && section.id === query.part && query.after
            ? ordered.findIndex((row) => row.id === query.after) + 1
            : 0;
        shown = ordered.slice(start, start + limit);
        next = start + limit < ordered.length ? shown[shown.length - 1]!.id : null;
      }
      parts.push({ id: section.id, title: section.title, ordered, shown, next });
    }
    openTotal += open;
    planned.push({
      key: group.key,
      subject: group.subject === null ? null : byId.get(group.subject.objectId)!,
      parts,
      count,
      open,
    });
  }
  const selected = paging
    ? planned
        .filter((group) => group.key === query.subject)
        .map((group) => ({ ...group, parts: group.parts.filter((p) => p.id === query.part) }))
    : planned;

  // Read words and names once, for every record the reading shows.
  const shownRows = new Map<string, LiveRow & { open: boolean }>();
  for (const group of selected) {
    if (group.subject !== null) shownRows.set(group.subject.id, { ...group.subject, open: false });
    for (const part of group.parts) for (const row of part.shown) shownRows.set(row.id, row);
  }
  const openIds = new Set([...shownRows.values()].filter((row) => row.open).map((row) => row.id));
  const cited = await cite(tx, reach, [...shownRows.values()], (row) => openIds.has(row.id), marks);
  const citations = new Map(cited.map((c) => [c.objectId, c]));
  // A text folded under its file leaves the list it was in; it is still in scope and counted.
  const folded = new Set(
    cited.flatMap((c) => (c.extractedText === undefined ? [] : [c.extractedText.objectId])),
  );

  const subjects: OutlineSubject[] = selected.map((group) => {
    const subject = group.subject === null ? null : (citations.get(group.subject.id) ?? null);
    const parts: OutlinePart[] = group.parts.map((part) => ({
      id: part.id,
      title: part.title,
      count: part.ordered.length,
      open: part.ordered.filter((row) => row.open).length,
      items: part.shown
        .filter((row) => !folded.has(row.id))
        .map((row) => citations.get(row.id))
        .filter((c): c is MasterDocumentCitation => c !== undefined),
      next: part.next,
    }));
    return {
      key: group.key,
      kind: group.key === COMPANY ? ('company' as const) : ('subject' as const),
      title:
        group.key === COMPANY
          ? (reader.organization ?? subject?.displayTitle ?? 'Your organization')
          : (subject?.displayTitle ?? ''),
      subject,
      count: group.count,
      open: group.open,
      parts,
    };
  });

  const needsYouCount = rows.filter((row) => marks.needs.has(row.id)).length;
  return {
    format: MASTER_DOCUMENT_FORMAT,
    asOf,
    reader,
    claim: claimHeader,
    scope: {
      covers,
      readable: rows.length,
      noLongerInScope: live.claimed - rows.length,
      withheld,
    },
    needsYou: needsYouCount,
    open: openTotal,
    since: cursor?.since ?? null,
    overview,
    outline: {
      status: 'ready',
      definition: outline.definition,
      subjectsVersion: MASTER_DOCUMENT_SUBJECTS.version,
      digest: outline.outlineDigest,
      subjects,
    },
    catalogue: [],
  };
}
