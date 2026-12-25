/**
 * The master document, `kf-master-document-v2` (KF-ADR-0045): the reader's scope compiled, read as
 * one document — by subject, then by part, every record a citation.
 *
 * Parsing fails closed, as every experience read does: a body that does not match is a 502
 * `invalid_api_response`, never a page guessed from part of it. A verification goes through
 * `parseVerification`, which can only read a record as less checked than claimed; the words a
 * citation shows for it (`checked`) are believed only when they agree with it.
 */

import { get, type Caller } from './client';
import { parseOverview, type ClaimHeader, type OverviewReading } from './experience';
import { nonNegativeInteger, record } from './validation';
import { parseVerification, type Verification } from './verification';

export interface RecordField {
  readonly label: string;
  readonly value: string;
}

export interface Citation {
  readonly objectId: string;
  readonly kind: string;
  readonly title: string;
  readonly state: string;
  readonly verification: Verification;
  /** Who verified it, when and how, in words; `by` only when the reader may read the verifier. */
  readonly checked: {
    readonly verified: boolean;
    readonly by: string | null;
    readonly on: string | null;
    readonly how: string | null;
  };
  readonly revision: number;
  readonly updatedAt: string;
  readonly text: readonly RecordField[];
  readonly facts: readonly RecordField[];
  readonly open: boolean;
  readonly needs: 'verify' | 'proposal' | 'assigned' | null;
  readonly change: 'new' | 'changed' | 'added' | null;
  readonly extractedText: { readonly objectId: string; readonly title: string } | null;
}

export interface OutlinePart {
  readonly id: string;
  readonly title: string;
  readonly count: number;
  readonly open: number;
  readonly items: readonly Citation[];
  readonly next: string | null;
}

export interface OutlineSubject {
  readonly key: string;
  readonly kind: 'company' | 'subject';
  readonly title: string;
  readonly subject: Citation | null;
  readonly count: number;
  readonly open: number;
  readonly parts: readonly OutlinePart[];
}

export interface CatalogueSection {
  readonly objectType: string;
  readonly title: string;
  readonly count: number;
  readonly items: readonly Citation[];
  readonly noLongerInScope: number;
  readonly next: string | null;
}

export interface MasterDocument {
  readonly asOf: string;
  readonly reader: {
    readonly name: string | null;
    readonly role: string | null;
    readonly organization: string | null;
  };
  readonly claim: ClaimHeader;
  readonly scope: {
    readonly covers: number;
    readonly readable: number;
    readonly noLongerInScope: number;
    readonly withheld: number;
  };
  readonly needsYou: number;
  readonly open: number;
  readonly since: null | {
    readonly cursor: string;
    readonly changed: number;
    readonly added: number;
    readonly left: number;
  };
  readonly overview: OverviewReading | null;
  readonly outline:
    | null
    | { readonly status: 'ready'; readonly subjects: readonly OutlineSubject[] }
    | { readonly status: 'over_budget'; readonly budget: number; readonly members: number };
  readonly catalogue: readonly CatalogueSection[];
}

class ContractViolation extends Error {}

function fail(what: string): never {
  throw new ContractViolation(what);
}

function str(value: unknown, what: string): string {
  return typeof value === 'string' ? value : fail(what);
}

function maybeStr(value: unknown, what: string): string | null {
  return value === null || value === undefined ? null : str(value, what);
}

function list(value: unknown, what: string): readonly unknown[] {
  return Array.isArray(value) ? value : fail(what);
}

function count(value: unknown, what: string): number {
  return nonNegativeInteger(value) ? value : fail(what);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T | null {
  if (value === null || value === undefined) return null;
  return (allowed as readonly unknown[]).includes(value) ? (value as T) : fail(what);
}

function fields(value: unknown, what: string): RecordField[] {
  return list(value, what).map((candidate) => {
    const f = record(candidate) ?? fail(what);
    return { label: str(f['label'], `${what}.label`), value: str(f['value'], `${what}.value`) };
  });
}

function parseCitation(value: unknown): Citation {
  const c = record(value) ?? fail('citation');
  const verification = parseVerification(c['verification']);
  const checked = record(c['checked']) ?? fail('citation.checked');
  // The words agree with the contract or say less: never "verified" beside an unverified label.
  const verified = verification.verified && checked['verified'] === true;
  const folded = record(c['extractedText']);
  const title =
    typeof c['displayTitle'] === 'string' && c['displayTitle'].trim() !== ''
      ? c['displayTitle']
      : str(c['title'], 'citation.title');
  return {
    objectId: str(c['objectId'], 'citation.objectId'),
    kind: str(c['kind'], 'citation.kind'),
    title,
    state: str(c['state'], 'citation.state'),
    verification,
    checked: verified
      ? {
          verified: true,
          by: maybeStr(checked['by'], 'checked.by'),
          on: maybeStr(checked['on'], 'checked.on'),
          how: maybeStr(checked['how'], 'checked.how'),
        }
      : { verified: false, by: null, on: null, how: null },
    revision: count(c['revision'], 'citation.revision'),
    updatedAt: str(c['updatedAt'], 'citation.updatedAt'),
    text: fields(c['text'], 'citation.text'),
    facts: fields(c['facts'], 'citation.facts'),
    open: c['open'] === true,
    needs: oneOf(c['needs'], ['verify', 'proposal', 'assigned'], 'citation.needs'),
    change: oneOf(c['change'], ['new', 'changed', 'added'], 'citation.change'),
    extractedText:
      folded === undefined
        ? null
        : {
            objectId: str(folded['objectId'], 'extractedText.objectId'),
            title: str(folded['displayTitle'], 'extractedText.displayTitle'),
          },
  };
}

function parseClaim(value: unknown): ClaimHeader {
  const c = record(value) ?? fail('claim');
  if (c['status'] === 'missing') return { status: 'missing' };
  if (c['status'] !== 'compiled') fail('claim.status');
  const currency = c['currency'];
  if (currency !== 'current' && currency !== 'unknown') fail('claim.currency');
  return {
    status: 'compiled',
    id: str(c['id'], 'claim.id'),
    compiledAt: str(c['compiledAt'], 'claim.compiledAt'),
    lastCompiledAt: str(c['lastCompiledAt'], 'claim.lastCompiledAt'),
    corpusDigest: str(c['corpusDigest'], 'claim.corpusDigest'),
    memberCount: count(c['memberCount'], 'claim.memberCount'),
    currency,
  };
}

function parsePart(value: unknown): OutlinePart {
  const p = record(value) ?? fail('part');
  return {
    id: str(p['id'], 'part.id'),
    title: str(p['title'], 'part.title'),
    count: count(p['count'], 'part.count'),
    open: count(p['open'], 'part.open'),
    items: list(p['items'], 'part.items').map(parseCitation),
    next: maybeStr(p['next'], 'part.next'),
  };
}

function parseSubject(value: unknown): OutlineSubject {
  const s = record(value) ?? fail('subject');
  const kind = s['kind'];
  if (kind !== 'company' && kind !== 'subject') fail('subject.kind');
  return {
    key: str(s['key'], 'subject.key'),
    kind,
    title: str(s['title'], 'subject.title'),
    subject: s['subject'] === null ? null : parseCitation(s['subject']),
    count: count(s['count'], 'subject.count'),
    open: count(s['open'], 'subject.open'),
    parts: list(s['parts'], 'subject.parts').map(parsePart),
  };
}

function parseOutline(value: unknown): MasterDocument['outline'] {
  if (value === null || value === undefined) return null;
  const o = record(value) ?? fail('outline');
  if (o['status'] === 'over_budget') {
    return {
      status: 'over_budget',
      budget: count(o['budget'], 'outline.budget'),
      members: count(o['members'], 'outline.members'),
    };
  }
  if (o['status'] !== 'ready') fail('outline.status');
  return {
    status: 'ready',
    subjects: list(o['subjects'], 'outline.subjects').map(parseSubject),
  };
}

/** kf-master-document-v2. */
export function parseMasterDocument(value: unknown): MasterDocument {
  const body = record(value) ?? fail('master document');
  if (body['format'] !== 'kf-master-document-v2') fail('master document.format');
  const reader = record(body['reader']) ?? fail('reader');
  const scope = record(body['scope']) ?? fail('scope');
  const since = record(body['since']);
  return {
    asOf: str(body['asOf'], 'asOf'),
    reader: {
      name: maybeStr(reader['name'], 'reader.name'),
      role: maybeStr(reader['role'], 'reader.role'),
      organization: maybeStr(reader['organization'], 'reader.organization'),
    },
    claim: parseClaim(body['claim']),
    scope: {
      covers: count(scope['covers'], 'scope.covers'),
      readable: count(scope['readable'], 'scope.readable'),
      noLongerInScope: count(scope['noLongerInScope'], 'scope.noLongerInScope'),
      withheld: count(scope['withheld'], 'scope.withheld'),
    },
    needsYou: count(body['needsYou'], 'needsYou'),
    open: count(body['open'], 'open'),
    since:
      since === undefined
        ? null
        : {
            cursor: str(since['cursor'], 'since.cursor'),
            changed: count(since['changed'], 'since.changed'),
            added: count(since['added'], 'since.added'),
            left: count(since['left'], 'since.left'),
          },
    overview:
      body['overview'] === null || body['overview'] === undefined
        ? null
        : parseOverview({ status: 'ready', ...(record(body['overview']) ?? {}) }),
    outline: parseOutline(body['outline']),
    catalogue: list(body['catalogue'], 'catalogue').map((candidate) => {
      const s = record(candidate) ?? fail('section');
      return {
        objectType: str(s['objectType'], 'section.objectType'),
        title: str(s['title'], 'section.title'),
        count: count(s['count'], 'section.count'),
        items: list(s['items'], 'section.items').map(parseCitation),
        noLongerInScope: count(s['noLongerInScope'], 'section.noLongerInScope'),
        next: maybeStr(s['next'], 'section.next'),
      };
    }),
  };
}

export interface MasterDocumentPage {
  /** One part of one subject, paged. */
  readonly subject?: string;
  readonly part?: string;
  /** One kind of the catalogue, paged by position (over budget only). */
  readonly type?: string;
  readonly from?: string;
  readonly after?: string;
  /** The reader's cursor: marks what changed since it (KF-ADR-0045 decision 6). */
  readonly since?: string;
}

export function getMasterDocument(
  caller: Caller,
  page: MasterDocumentPage = {},
): Promise<MasterDocument> {
  const query = new URLSearchParams();
  if (page.subject !== undefined && page.part !== undefined) {
    query.set('subject', page.subject);
    query.set('part', page.part);
    query.set('limit', '50');
    if (page.after !== undefined) query.set('after', page.after);
  } else if (page.type !== undefined) {
    query.set('type', page.type);
    query.set('limit', '50');
    if (page.from !== undefined) query.set('from', page.from);
  }
  if (page.since !== undefined) query.set('since', page.since);
  const suffix = query.size === 0 ? '' : `?${query.toString()}`;
  return get(`/master-document${suffix}`, caller, parseMasterDocument);
}
