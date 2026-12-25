/**
 * Start Here and the qualification gestures, as the API states them (ADR 0038; ADR 0040
 * decision 12; KF-SAS-RQ-275).
 *
 *   GET  /start-here                        kf-start-here-list-v1: the reader's records in force
 *   GET  /qualification/records/:id         one record's Start Here, for its person, contact or
 *                                           reviewers
 *   POST /qualification/records/:id/submit  the person names evidence; it credits nothing
 *   POST /qualification/records/:id/credit  a reviewer credits (the last credit closes the record),
 *                                           or the person acknowledges a self-acknowledged item
 *   GET  /invitations/:token                where the signed-in invited person goes next
 *   GET  /qualification/packs               kf-qualification-pack-list-v1: the packs the reader
 *                                           may read
 *   GET  /qualification/packs/:id           kf-qualification-pack-review-v1: one pack, what it
 *                                           requires, and whether the reader may approve it
 *   GET  /qualification/packs/references    each record the reader may read, at the revision a
 *                                           pack would reference it
 *
 * The page renders what these return and decides nothing: every status resolves to a
 * requirement and its evidence, and parsing fails closed (a body off contract is an error, never
 * a page guessed from part of it). Nothing here reads a role or a title.
 */

import {
  apiBaseUrl,
  callerHeaders,
  decodeSuccessfulResponse,
  get,
  parseResponse,
  type Caller,
} from './client';
import { nonNegativeInteger, record } from './validation';

export const STAGE_IDS = [
  'read_in',
  'role_read_in',
  'references',
  'execution',
  'first_contribution',
] as const;
export type StageId = (typeof STAGE_IDS)[number];

export type RequirementStatus =
  'satisfied' | 'gap_revised' | 'submitted' | 'open' | 'blocked_on_organization';

const STATUSES: readonly RequirementStatus[] = [
  'satisfied',
  'gap_revised',
  'submitted',
  'open',
  'blocked_on_organization',
];

export type Blocker =
  | { readonly kind: 'resource_not_granted'; readonly resourceId: string }
  | { readonly kind: 'resource_missing'; readonly resourceId: string }
  | { readonly kind: 'reviewer_unavailable'; readonly authority: string };

export interface StartHereItem {
  readonly key: string;
  readonly outcome: string;
  readonly mode: 'acknowledge' | 'locate' | 'demonstrate';
  readonly mandatory: boolean;
  readonly consequence: { readonly kind: string; readonly statement: string } | null;
  readonly acceptedBy: string;
  readonly status: RequirementStatus;
  readonly revision: number;
  readonly evidence: {
    readonly creditId: string;
    readonly revision: number;
    readonly evidenceObjectId: string | null;
    readonly creditedBy: string;
    readonly creditedAt: string;
  } | null;
  readonly submitted: readonly { readonly id: string; readonly evidenceObjectId: string }[];
  readonly blockers: readonly Blocker[];
  readonly resources: readonly {
    readonly id: string;
    readonly revision: string;
    readonly authorityClass: string;
    readonly label: string | null;
    readonly reach: string;
  }[];
  readonly awaiting: readonly string[];
}

export interface StartHereStage {
  readonly id: StageId;
  readonly title: string;
  readonly question: string;
  readonly items: readonly StartHereItem[];
  readonly done: number;
  readonly total: number;
}

export interface StartHere {
  readonly recordId: string;
  readonly personId: string;
  readonly contact: { readonly personId: string; readonly name: string | null };
  readonly scope: { readonly objectId: string | null; readonly title: string | null };
  readonly pack: { readonly title: string; readonly revision: number };
  readonly state: 'assigned' | 'qualified' | 'withdrawn' | 'superseded';
  readonly currency: 'qualified' | 'qualified_with_gap' | 'open' | 'withdrawn' | 'superseded';
  readonly complete: boolean;
  readonly missing: readonly string[];
  readonly gaps: readonly string[];
  readonly blocked: readonly string[];
  readonly stages: readonly StartHereStage[];
  readonly digest: string;
}

class ContractViolation extends Error {}

function fail(what: string): never {
  throw new ContractViolation(`start here: ${what}`);
}

function str(value: unknown, what: string): string {
  return typeof value === 'string' && value !== '' ? value : fail(what);
}

function list(value: unknown, what: string): readonly unknown[] {
  return Array.isArray(value) ? value : fail(what);
}

function strings(value: unknown, what: string): readonly string[] {
  return list(value, what).map((v) => str(v, what));
}

function count(value: unknown, what: string): number {
  return nonNegativeInteger(value) ? value : fail(what);
}

function oneOf<T extends string>(value: unknown, options: readonly T[], what: string): T {
  return options.includes(value as T) ? (value as T) : fail(what);
}

function parseBlocker(value: unknown): Blocker {
  const b = record(value) ?? fail('blocker');
  switch (b['kind']) {
    case 'resource_not_granted':
    case 'resource_missing':
      return { kind: b['kind'], resourceId: str(b['resourceId'], 'blocker.resourceId') };
    case 'reviewer_unavailable':
      return { kind: 'reviewer_unavailable', authority: str(b['authority'], 'blocker.authority') };
    default:
      return fail('blocker.kind');
  }
}

function parseItem(value: unknown): StartHereItem {
  const i = record(value) ?? fail('item');
  const consequence = record(i['consequence']);
  const evidence = record(i['evidence']);
  return {
    key: str(i['key'], 'item.key'),
    outcome: str(i['outcome'], 'item.outcome'),
    mode: oneOf(i['mode'], ['acknowledge', 'locate', 'demonstrate'] as const, 'item.mode'),
    mandatory: i['mandatory'] === true,
    consequence:
      consequence === undefined
        ? null
        : {
            kind: str(consequence['kind'], 'consequence.kind'),
            statement: str(consequence['statement'], 'consequence.statement'),
          },
    acceptedBy: str(i['acceptedBy'], 'item.acceptedBy'),
    status: oneOf(i['status'], STATUSES, 'item.status'),
    revision: count(i['revision'], 'item.revision'),
    evidence:
      evidence === undefined
        ? null
        : {
            creditId: str(evidence['creditId'], 'evidence.creditId'),
            revision: count(evidence['revision'], 'evidence.revision'),
            evidenceObjectId:
              typeof evidence['evidenceObjectId'] === 'string'
                ? evidence['evidenceObjectId']
                : null,
            creditedBy: str(evidence['creditedBy'], 'evidence.creditedBy'),
            creditedAt: str(evidence['creditedAt'], 'evidence.creditedAt'),
          },
    submitted: list(i['submitted'], 'item.submitted').map((s) => {
      const r = record(s) ?? fail('submitted');
      return {
        id: str(r['id'], 'submitted.id'),
        evidenceObjectId: str(r['evidenceObjectId'], 'submitted.evidence'),
      };
    }),
    blockers: list(i['blockers'], 'item.blockers').map(parseBlocker),
    resources: list(i['resources'], 'item.resources').map((r) => {
      const x = record(r) ?? fail('resource');
      return {
        id: str(x['id'], 'resource.id'),
        revision: str(x['revision'], 'resource.revision'),
        authorityClass: str(x['authorityClass'], 'resource.authorityClass'),
        label: typeof x['label'] === 'string' ? x['label'] : null,
        reach: str(x['reach'], 'resource.reach'),
      };
    }),
    awaiting: strings(i['awaiting'], 'item.awaiting'),
  };
}

/** kf-start-here-v1. */
export function parseStartHere(value: unknown): StartHere {
  const p = record(value) ?? fail('page');
  if (p['format'] !== 'kf-start-here-v1') fail('format');
  const contact = record(p['contact']) ?? fail('contact');
  const scope = record(p['scope']) ?? fail('scope');
  const pack = record(p['pack']) ?? fail('pack');
  const stages = list(p['stages'], 'stages').map((candidate, index): StartHereStage => {
    const s = record(candidate) ?? fail('stage');
    if (s['id'] !== STAGE_IDS[index]) fail('stage order');
    return {
      id: STAGE_IDS[index]!,
      title: str(s['title'], 'stage.title'),
      question: str(s['question'], 'stage.question'),
      items: list(s['items'], 'stage.items').map(parseItem),
      done: count(s['done'], 'stage.done'),
      total: count(s['total'], 'stage.total'),
    };
  });
  if (stages.length !== STAGE_IDS.length) fail('five stages');
  return {
    recordId: str(p['recordId'], 'recordId'),
    personId: str(p['personId'], 'personId'),
    contact: {
      personId: str(contact['personId'], 'contact.personId'),
      name: typeof contact['name'] === 'string' ? contact['name'] : null,
    },
    scope: {
      objectId: typeof scope['objectId'] === 'string' ? scope['objectId'] : null,
      title: typeof scope['title'] === 'string' ? scope['title'] : null,
    },
    pack: {
      title: str(pack['title'], 'pack.title'),
      revision: count(pack['revision'], 'pack.revision'),
    },
    state: oneOf(
      p['state'],
      ['assigned', 'qualified', 'withdrawn', 'superseded'] as const,
      'state',
    ),
    currency: oneOf(
      p['currency'],
      ['qualified', 'qualified_with_gap', 'open', 'withdrawn', 'superseded'] as const,
      'currency',
    ),
    complete: p['complete'] === true,
    missing: strings(p['missing'], 'missing'),
    gaps: strings(p['gaps'], 'gaps'),
    blocked: strings(p['blocked'], 'blocked'),
    stages,
    digest: str(p['digest'], 'digest'),
  };
}

export function parseStartHereList(value: unknown): readonly StartHere[] {
  const body = record(value) ?? fail('list');
  if (body['format'] !== 'kf-start-here-list-v1') fail('list.format');
  return list(body['pages'], 'list.pages').map(parseStartHere);
}

export function getStartHere(caller: Caller): Promise<readonly StartHere[]> {
  return get('/start-here', caller, parseStartHereList);
}

export function getQualificationRecord(caller: Caller, recordId: string): Promise<StartHere> {
  return get(`/qualification/records/${encodeURIComponent(recordId)}`, caller, parseStartHere);
}

async function post(caller: Caller, path: string, body: Record<string, unknown>) {
  const response = await fetch(`${apiBaseUrl()}${path}`, {
    method: 'POST',
    headers: callerHeaders(caller),
    body: JSON.stringify(body),
  });
  return decodeSuccessfulResponse(await parseResponse(response), (value) => ({
    actionType: String(record(value)?.['actionType'] ?? ''),
  }));
}

export function submitEvidence(
  caller: Caller,
  recordId: string,
  input: {
    readonly requirementKey: string;
    readonly evidenceObjectId: string;
    readonly note?: string;
    readonly idempotencyKey: string;
  },
) {
  return post(caller, `/qualification/records/${encodeURIComponent(recordId)}/submit`, input);
}

export function creditEvidence(
  caller: Caller,
  recordId: string,
  input: {
    readonly credits: readonly Record<string, string>[];
    readonly idempotencyKey: string;
  },
) {
  return post(caller, `/qualification/records/${encodeURIComponent(recordId)}/credit`, input);
}

export interface InvitationAnswer {
  readonly organizationId: string;
  readonly recordId: string | null;
  readonly expired: boolean;
  readonly next: string;
}

export function getInvitation(caller: Caller, token: string): Promise<InvitationAnswer> {
  return get(`/invitations/${encodeURIComponent(token)}`, caller, (value) => {
    const v = record(value) ?? fail('invitation');
    if (v['format'] !== 'kf-invitation-v1') fail('invitation.format');
    const next = str(v['next'], 'invitation.next');
    return {
      organizationId: str(v['organizationId'], 'invitation.organizationId'),
      recordId: typeof v['recordId'] === 'string' ? v['recordId'] : null,
      expired: v['expired'] === true,
      // Only ever a path on this site.
      next: /^\/[a-z-]*$/.test(next) ? next : '/start-here',
    };
  });
}

/** How a status reads: words, never colour alone (ADR 0040 decision 11). */
export function statusLabel(status: RequirementStatus): string {
  switch (status) {
    case 'satisfied':
      return 'Done';
    case 'gap_revised':
      return 'Changed since you did it';
    case 'submitted':
      return 'Submitted, waiting for a reviewer';
    case 'open':
      return 'To do';
    case 'blocked_on_organization':
      return 'Blocked on the organization';
  }
}

/** How an evidence mode reads. */
export function modeLabel(mode: StartHereItem['mode']): string {
  return mode === 'acknowledge'
    ? 'Acknowledge: received and reviewed'
    : mode === 'locate'
      ? 'Locate: know where it lives and when to use it'
      : 'Demonstrate: accepted work that shows it';
}

// ── Institutional gestures on a record, and drafting a pack (§100.62) ────────────────────────
//
//   GET  /qualification/records/:id/gestures   kf-qualification-record-gestures-v1
//   GET  /qualification/packs/drafting         kf-qualification-pack-drafting-v1
//   POST /actions/withdraw_qualification | supersede_qualification | draft_qualification_pack
//
// Whether a gesture is offered is the API's answer — the dispatcher's own preflight for this
// reader — and never this application's reading of a role. An answer off contract offers nothing.

export interface SupersedeCandidate {
  readonly recordId: string;
  readonly pack: { readonly title: string; readonly revision: number };
  readonly state: string;
  readonly assignedAt: string;
}

export interface RecordGestures {
  readonly recordId: string;
  readonly state: string;
  readonly withdraw: boolean;
  readonly supersede: boolean;
  readonly candidates: readonly SupersedeCandidate[];
  /** Accepting the qualification, for a pack that closes on acceptance and nothing missing. */
  readonly accept: boolean;
}

export function parseRecordGestures(value: unknown): RecordGestures {
  const v = record(value) ?? fail('gestures');
  if (v['format'] !== 'kf-qualification-record-gestures-v1') fail('gestures.format');
  const withdraw = record(v['withdraw']) ?? fail('gestures.withdraw');
  const supersede = record(v['supersede']) ?? fail('gestures.supersede');
  const candidates = list(supersede['candidates'], 'gestures.candidates').map((c) => {
    const x = record(c) ?? fail('candidate');
    const pack = record(x['pack']) ?? fail('candidate.pack');
    return {
      recordId: str(x['recordId'], 'candidate.recordId'),
      pack: {
        title: str(pack['title'], 'candidate.pack.title'),
        revision: count(pack['revision'], 'candidate.pack.revision'),
      },
      state: str(x['state'], 'candidate.state'),
      assignedAt: str(x['assignedAt'], 'candidate.assignedAt'),
    };
  });
  // Only `true` offers anything: a missing or malformed flag is no gesture.
  const supersedeAvailable = supersede['available'] === true && candidates.length > 0;
  return {
    recordId: str(v['recordId'], 'gestures.recordId'),
    state: str(v['state'], 'gestures.state'),
    withdraw: withdraw['available'] === true,
    supersede: supersedeAvailable,
    candidates: supersedeAvailable ? candidates : [],
    accept: record(v['accept'])?.['available'] === true,
  };
}

export function getRecordGestures(caller: Caller, recordId: string): Promise<RecordGestures> {
  return get(
    `/qualification/records/${encodeURIComponent(recordId)}/gestures`,
    caller,
    parseRecordGestures,
  );
}

/** A part the API resolved, in the shape `validatePackDocument`'s resolver returns. */
export interface DraftingPart {
  readonly key: string;
  readonly revision: number;
  readonly approved: boolean;
  readonly composesParts: boolean;
  readonly requirements: readonly {
    readonly key: string;
    readonly revision: number;
    readonly part: 'common' | 'role' | 'scope';
    readonly via?: { readonly pack: string; readonly revision: number };
    readonly definition: Record<string, unknown>;
    readonly digest: string;
  }[];
}

export interface PackDrafting {
  readonly available: boolean;
  readonly parts: readonly (DraftingPart & { readonly title: string | null })[];
  readonly roles: readonly string[];
  /** The acts a requirement may gate: those that declare `requires_qualification`. */
  readonly gatedActs: readonly string[];
}

export function parsePackDrafting(value: unknown): PackDrafting {
  const v = record(value) ?? fail('drafting');
  if (v['format'] !== 'kf-qualification-pack-drafting-v1') fail('drafting.format');
  const draft = record(v['draft']) ?? fail('drafting.draft');
  const parts = list(v['parts'], 'drafting.parts').map((p) => {
    const x = record(p) ?? fail('part');
    return {
      title: typeof x['title'] === 'string' ? x['title'] : null,
      key: str(x['key'], 'part.key'),
      revision: count(x['revision'], 'part.revision'),
      approved: x['approved'] === true,
      composesParts: x['composesParts'] === true,
      requirements: list(x['requirements'], 'part.requirements').map((r) => {
        const q = record(r) ?? fail('part.requirement');
        const via = record(q['via']);
        return {
          key: str(q['key'], 'requirement.key'),
          revision: count(q['revision'], 'requirement.revision'),
          part: oneOf(q['part'], ['common', 'role', 'scope'] as const, 'requirement.part'),
          ...(via === undefined
            ? {}
            : {
                via: {
                  pack: str(via['pack'], 'requirement.via.pack'),
                  revision: count(via['revision'], 'requirement.via.revision'),
                },
              }),
          definition: record(q['definition']) ?? fail('requirement.definition'),
          digest: str(q['digest'], 'requirement.digest'),
        };
      }),
    };
  });
  return {
    available: draft['available'] === true,
    parts,
    roles: strings(v['roles'], 'drafting.roles'),
    gatedActs: v['gatedActs'] === undefined ? [] : strings(v['gatedActs'], 'drafting.gatedActs'),
  };
}

export function getPackDrafting(caller: Caller): Promise<PackDrafting> {
  return get('/qualification/packs/drafting', caller, parsePackDrafting);
}

// ── Packs, for the people who review and approve them (ADR 0038 decisions 3 and 13) ───────────

/** A person as the reader may know them; `name` is null where the reader may not read it. */
export interface PackPerson {
  readonly personId: string;
  readonly name: string | null;
}

export interface PackSummary {
  readonly packId: string;
  readonly title: string;
  readonly state: string;
  readonly revision: number;
  readonly requirements: number;
  readonly ownerRole: string;
  readonly closing: 'on_evidence' | 'on_acceptance';
  readonly acceptorRole: string | null;
  readonly draftedBy: PackPerson;
  readonly draftedAt: string;
  readonly draftedByReader: boolean;
  readonly approvedBy: PackPerson | null;
  readonly approvedAt: string | null;
}

export interface PackList {
  readonly draftAvailable: boolean;
  readonly packs: readonly PackSummary[];
}

function packPerson(value: unknown, what: string): PackPerson {
  const v = record(value) ?? fail(what);
  return {
    personId: str(v['personId'], `${what}.personId`),
    name: typeof v['name'] === 'string' ? v['name'] : null,
  };
}

function nullableIso(value: unknown, what: string): string | null {
  return value === null ? null : str(value, what);
}

const CLOSING = ['on_evidence', 'on_acceptance'] as const;

export function parsePackList(value: unknown): PackList {
  const v = record(value) ?? fail('packs');
  if (v['format'] !== 'kf-qualification-pack-list-v1') fail('packs.format');
  return {
    draftAvailable: record(v['draft'])?.['available'] === true,
    packs: list(v['packs'], 'packs.packs').map((p): PackSummary => {
      const x = record(p) ?? fail('pack');
      return {
        packId: str(x['packId'], 'pack.packId'),
        title: str(x['title'], 'pack.title'),
        state: str(x['state'], 'pack.state'),
        revision: count(x['revision'], 'pack.revision'),
        requirements: count(x['requirements'], 'pack.requirements'),
        ownerRole: str(x['ownerRole'], 'pack.ownerRole'),
        closing: oneOf(x['closing'], CLOSING, 'pack.closing'),
        acceptorRole: x['acceptorRole'] === null ? null : str(x['acceptorRole'], 'pack.acceptor'),
        draftedBy: packPerson(x['draftedBy'], 'pack.draftedBy'),
        draftedAt: str(x['draftedAt'], 'pack.draftedAt'),
        draftedByReader: x['draftedByReader'] === true,
        approvedBy:
          x['approvedBy'] === null ? null : packPerson(x['approvedBy'], 'pack.approvedBy'),
        approvedAt: nullableIso(x['approvedAt'], 'pack.approvedAt'),
      };
    }),
  };
}

export function getPackList(caller: Caller): Promise<PackList> {
  return get('/qualification/packs', caller, parsePackList);
}

export interface PackRevision {
  readonly revision: number;
  readonly title: string;
  readonly ownerRole: string;
  readonly closing: 'on_evidence' | 'on_acceptance';
  readonly acceptorRole: string | null;
  readonly draftedBy: PackPerson;
  readonly draftedAt: string;
  readonly draftedByReader: boolean;
  readonly approvedBy: PackPerson | null;
  readonly approvedAt: string | null;
  readonly approvedByItsDrafter: boolean;
  readonly digest: string;
}

export interface PackRequirement {
  readonly key: string;
  readonly revision: number;
  readonly part: 'common' | 'role' | 'scope';
  readonly stage: StageId;
  readonly outcome: string;
  readonly mode: StartHereItem['mode'];
  readonly acceptedBy: string;
  readonly mandatory: boolean;
  readonly consequence: { readonly kind: string; readonly statement: string } | null;
  readonly resources: readonly {
    readonly id: string;
    readonly revision: string;
    readonly authorityClass: string;
    readonly label: string | null;
    readonly title: string | null;
  }[];
  readonly scope: { readonly objectId: string; readonly title: string | null } | null;
  readonly gates: readonly string[];
  readonly prerequisites: readonly string[];
  readonly equivalentTo: readonly string[];
  readonly formats: readonly string[];
  readonly via: { readonly key: string; readonly title: string | null } | null;
}

/** Why approving is not offered, in the API's words: one a page can say plainly. */
export type ApproveWithheld = 'not_a_draft' | 'agent' | 'drafted_by_reader' | 'not_permitted';

export interface PackReview {
  readonly packId: string;
  readonly key: string;
  readonly title: string;
  readonly state: string;
  readonly revisions: readonly PackRevision[];
  readonly parts: readonly {
    readonly key: string;
    readonly revision: number;
    readonly title: string | null;
  }[];
  readonly requirements: readonly PackRequirement[];
  readonly approve: { readonly available: boolean; readonly reason: ApproveWithheld | null };
  /** Whether the reader may assign a person this pack now (`assign_qualification`). */
  readonly assign: boolean;
}

const MODES = ['acknowledge', 'locate', 'demonstrate'] as const;
const WITHHELD = ['not_a_draft', 'agent', 'drafted_by_reader', 'not_permitted'] as const;

function packRevision(value: unknown): PackRevision {
  const x = record(value) ?? fail('revision');
  return {
    revision: count(x['revision'], 'revision.revision'),
    title: str(x['title'], 'revision.title'),
    ownerRole: str(x['ownerRole'], 'revision.ownerRole'),
    closing: oneOf(x['closing'], CLOSING, 'revision.closing'),
    acceptorRole: x['acceptorRole'] === null ? null : str(x['acceptorRole'], 'revision.acceptor'),
    draftedBy: packPerson(x['draftedBy'], 'revision.draftedBy'),
    draftedAt: str(x['draftedAt'], 'revision.draftedAt'),
    draftedByReader: x['draftedByReader'] === true,
    approvedBy:
      x['approvedBy'] === null ? null : packPerson(x['approvedBy'], 'revision.approvedBy'),
    approvedAt: nullableIso(x['approvedAt'], 'revision.approvedAt'),
    approvedByItsDrafter: x['approvedByItsDrafter'] === true,
    digest: str(x['digest'], 'revision.digest'),
  };
}

function packRequirement(value: unknown): PackRequirement {
  const x = record(value) ?? fail('requirement');
  const consequence = record(x['consequence']);
  const scope = record(x['scope']);
  const via = record(x['via']);
  const title = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    key: str(x['key'], 'requirement.key'),
    revision: count(x['revision'], 'requirement.revision'),
    part: oneOf(x['part'], ['common', 'role', 'scope'] as const, 'requirement.part'),
    stage: oneOf(x['stage'], STAGE_IDS, 'requirement.stage'),
    outcome: str(x['outcome'], 'requirement.outcome'),
    mode: oneOf(x['mode'], MODES, 'requirement.mode'),
    acceptedBy: str(x['acceptedBy'], 'requirement.acceptedBy'),
    mandatory: x['mandatory'] === true,
    consequence:
      consequence === undefined
        ? null
        : {
            kind: str(consequence['kind'], 'consequence.kind'),
            statement: str(consequence['statement'], 'consequence.statement'),
          },
    resources: list(x['resources'], 'requirement.resources').map((r) => {
      const y = record(r) ?? fail('resource');
      return {
        id: str(y['id'], 'resource.id'),
        revision: str(y['revision'], 'resource.revision'),
        authorityClass: str(y['authorityClass'], 'resource.authorityClass'),
        label: title(y['label']),
        title: title(y['title']),
      };
    }),
    scope:
      scope === undefined
        ? null
        : { objectId: str(scope['objectId'], 'scope.objectId'), title: title(scope['title']) },
    gates: strings(x['gates'], 'requirement.gates'),
    prerequisites: strings(x['prerequisites'], 'requirement.prerequisites'),
    equivalentTo: strings(x['equivalentTo'], 'requirement.equivalentTo'),
    formats: strings(x['formats'], 'requirement.formats'),
    via: via === undefined ? null : { key: str(via['key'], 'via.key'), title: title(via['title']) },
  };
}

export function parsePackReview(value: unknown): PackReview {
  const v = record(value) ?? fail('review');
  if (v['format'] !== 'kf-qualification-pack-review-v1') fail('review.format');
  const revisions = list(v['revisions'], 'review.revisions').map(packRevision);
  if (revisions.length === 0) fail('review.revisions');
  const approve = record(v['approve']) ?? fail('review.approve');
  return {
    packId: str(v['packId'], 'review.packId'),
    key: str(v['key'], 'review.key'),
    title: str(v['title'], 'review.title'),
    state: str(v['state'], 'review.state'),
    revisions,
    parts: list(v['parts'], 'review.parts').map((p) => {
      const x = record(p) ?? fail('part');
      return {
        key: str(x['key'], 'part.key'),
        revision: count(x['revision'], 'part.revision'),
        title: typeof x['title'] === 'string' ? x['title'] : null,
      };
    }),
    requirements: list(v['requirements'], 'review.requirements').map(packRequirement),
    approve: {
      // Only `true` offers the gesture; anything else offers nothing.
      available: approve['available'] === true,
      reason:
        approve['reason'] === null || approve['reason'] === undefined
          ? null
          : oneOf(approve['reason'], WITHHELD, 'review.approve.reason'),
    },
    assign: record(v['assign'])?.['available'] === true,
  };
}

export function getPackReview(caller: Caller, packId: string): Promise<PackReview> {
  return get(`/qualification/packs/${encodeURIComponent(packId)}`, caller, parsePackReview);
}

/** A record a pack may reference, at the revision the pack validator reads it at. */
export interface PackReference {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly state: string;
  readonly revision: string;
}

export function parsePackReferences(value: unknown): readonly PackReference[] {
  const v = record(value) ?? fail('references');
  if (v['format'] !== 'kf-qualification-pack-references-v1') fail('references.format');
  return list(v['records'], 'references.records').map((r) => {
    const x = record(r) ?? fail('reference');
    return {
      id: str(x['id'], 'reference.id'),
      title: str(x['title'], 'reference.title'),
      kind: str(x['kind'], 'reference.kind'),
      state: str(x['state'], 'reference.state'),
      revision: str(x['revision'], 'reference.revision'),
    };
  });
}

export function getPackReferences(
  caller: Caller,
  ids: readonly string[],
): Promise<readonly PackReference[]> {
  const query = new URLSearchParams(ids.map((id) => ['id', id]));
  return get(`/qualification/packs/references?${query.toString()}`, caller, parsePackReferences);
}
