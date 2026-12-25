/**
 * The master document's outline: a reader's corpus placed under subjects, then read by parts
 * (KF-ADR-0045).
 *
 * A projection partitions a corpus into sections. An outline partitions it twice: first into
 * SUBJECTS — the company, then each product, then each project — and then each subject's members
 * into the PARTS a projection definition declares (purpose, current state, requirements, …, and
 * its mandatory remainder). Each subject's parts are one evaluation of the ordinary engine
 * (`project`) over that subject's members, so everything `project` guarantees holds per subject:
 * every member came from the corpus, every member lands in exactly one part, every member carries
 * its verification label, and the member budget refuses rather than truncates.
 *
 * WHERE A RECORD GOES. A member of a subject type is its own subject; the reader's own organization
 * record is the company's, and another organization's record is an ordinary member. Every other member goes
 * under the subject its PARENTS lead to: the caller supplies, for each member, its candidate
 * parents in a declared order (the typed fields and relations that say what a record belongs to,
 * read under the reader's row security). The first candidate whose own placement is a subject —
 * not the company — decides; candidates outside the corpus are skipped, so a record is never
 * placed by a record its reader cannot read, and nothing about such a parent is said. A member no
 * parent leads to a subject from, within `maxDepth` hops, belongs to the company. Nothing is
 * dropped: the company is the outline's remainder, as a projection's remainder is its own.
 *
 * WHAT IT IS NOT. It reads no database and no clock but the injected one; the same input gives the
 * same bytes and the same digest. It does not decide what a reader may read: its corpus is the
 * caller's, already re-checked live.
 */

import { taggedDigest } from '@kf/canonicalization';
import type { ProjectionDefinition } from '@kf/ontology-compiler';
import { assertMemberBudget, project, ProjectionRefused, type ProjectOptions } from './engine.js';
import type { ProjectionCorpus, ProjectionMember, ProjectionResult } from './types.js';

export const OUTLINE_RESULT_FORMAT = 'kf-outline-result-v1' as const;

/** The company's group key. Every other group is keyed by its subject's object id. */
export const COMPANY = 'organization' as const;

export interface OutlineSubjects {
  /** Changes when placement changes meaning; part of the outline digest. */
  readonly version: number;
  /**
   * The subject types, ordered. The first is the organization: the company, which is also where
   * every record that no parent leads to a subject from is placed. Products, then projects.
   */
  readonly types: readonly string[];
  /** How many parent hops placement follows from a member before it settles on the company. */
  readonly maxDepth: number;
}

export interface OutlineInput {
  /** The parts: an ordinary person-anchored projection definition with no traversal. */
  readonly definition: ProjectionDefinition;
  readonly subjects: OutlineSubjects;
  readonly corpus: ProjectionCorpus;
  /**
   * For each member id, its candidate parent ids, in the declared order of the links that name
   * them. Ids outside the corpus may be present; they are skipped.
   */
  readonly parents: ReadonlyMap<string, readonly string[]>;
}

export interface OutlineGroup {
  /** `organization` for the company, else the subject's object id. */
  readonly key: string;
  /** The subject record, when the reader's corpus holds it; the company's may be absent. */
  readonly subject: ProjectionMember | null;
  /** The group's parts: one `project` Result over the group's members. */
  readonly parts: ProjectionResult;
}

export interface OutlineResult {
  readonly format: typeof OUTLINE_RESULT_FORMAT;
  readonly definition: { readonly id: string; readonly version: number };
  readonly subjects: { readonly version: number; readonly types: readonly string[] };
  readonly source: ProjectionResult['source'];
  /** The company first, then subjects in type order, each type by title then id. */
  readonly groups: readonly OutlineGroup[];
  /** Covers which member sits under which subject and in which part, and how each was labelled. */
  readonly outlineDigest: string;
  readonly measurements: {
    readonly memberCount: number;
    readonly groupCount: number;
    /** Members placed under a subject other than the company by following parents. */
    readonly placedByParent: number;
  };
}

function refuseDefinition(definition: ProjectionDefinition, why: string): never {
  throw new ProjectionRefused('coverage', `outline over ${definition.id}: ${why}`);
}

/**
 * Where each member goes: its own id if it is a subject, `organization` for the company, or the
 * id of the subject its first fruitful parent leads to.
 */
export function placeMembers(
  subjects: OutlineSubjects,
  organizationId: string,
  members: readonly ProjectionMember[],
  parents: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, string> {
  const byId = new Map(members.map((member) => [member.objectId, member]));
  // The organization type is the company's, and only the reader's own organization is the company:
  // another organization's record (a supplier's, a customer's) is an ordinary member.
  const subjectTypes = new Set(subjects.types.slice(1));
  const companyType = subjects.types[0];
  const isSubject = (member: ProjectionMember): boolean => subjectTypes.has(member.objectType);
  // A member's placement depends only on the member and the hops left, so it is memoised on both.
  // A cycle needs no special case: every hop spends depth, so a walk round one ends at the ceiling.
  const memo = new Map<string, string>();
  const resolve = (id: string, remaining: number): string => {
    const key = `${String(remaining)}:${id}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    const member = byId.get(id)!;
    let home: string = COMPANY;
    if (member.objectId === organizationId && member.objectType === companyType) {
      home = COMPANY;
    } else if (isSubject(member)) {
      home = id;
    } else if (remaining > 0) {
      for (const parent of parents.get(id) ?? []) {
        if (!byId.has(parent)) continue;
        const next = resolve(parent, remaining - 1);
        // The first fruitful candidate decides, whatever a later one would say.
        if (next !== COMPANY) {
          home = next;
          break;
        }
      }
    }
    memo.set(key, home);
    return home;
  };

  const out = new Map<string, string>();
  for (const member of members)
    out.set(member.objectId, resolve(member.objectId, subjects.maxDepth));
  return out;
}

function compareSubjects(order: readonly string[]) {
  return (a: ProjectionMember, b: ProjectionMember): number => {
    const ta = order.indexOf(a.objectType);
    const tb = order.indexOf(b.objectType);
    if (ta !== tb) return ta - tb;
    const ka = `${a.title ?? ''} ${a.objectId}`;
    const kb = `${b.title ?? ''} ${b.objectId}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  };
}

/**
 * Evaluate the outline. Refuses a definition that walks relations (placement is the outline's
 * walk, not relevance's) or that narrows the corpus with a definition-level filter (an outline is
 * the whole document; nothing may leave it uncounted), and a corpus over the definition's member
 * budget.
 */
export function projectOutline(input: OutlineInput, options: ProjectOptions = {}): OutlineResult {
  const { definition, subjects, corpus } = input;
  if (definition.anchor !== 'person') refuseDefinition(definition, 'it must be person-anchored');
  if (definition.traverse !== undefined) refuseDefinition(definition, 'it must not traverse');
  if (definition.filter !== undefined) refuseDefinition(definition, 'it must not filter');
  if (subjects.types.length === 0 || subjects.types[0] !== 'organization') {
    refuseDefinition(definition, 'the first subject type must be the organization');
  }
  if (!Number.isInteger(subjects.maxDepth) || subjects.maxDepth < 1 || subjects.maxDepth > 8) {
    refuseDefinition(definition, 'placement depth must be 1 to 8');
  }
  assertMemberBudget(definition, corpus.members.length);
  const now = options.now ?? (() => performance.now());
  const deadline = now() + definition.budgets.maxRuntimeMs;

  const homes = placeMembers(subjects, corpus.organizationId, corpus.members, input.parents);
  const grouped = new Map<string, ProjectionMember[]>();
  for (const member of corpus.members) {
    const home = homes.get(member.objectId)!;
    const list = grouped.get(home) ?? [];
    list.push(member);
    grouped.set(home, list);
  }
  const byId = new Map(corpus.members.map((member) => [member.objectId, member]));
  const subjectKeys = [...grouped.keys()]
    .filter((key) => key !== COMPANY)
    .map((key) => byId.get(key)!)
    .sort(compareSubjects(subjects.types))
    .map((member) => member.objectId);
  const keys = [...(grouped.has(COMPANY) ? [COMPANY] : []), ...subjectKeys];

  const groups: OutlineGroup[] = keys.map((key) => {
    if (now() > deadline) {
      throw new ProjectionRefused(
        'budget_exceeded',
        `outline over ${definition.id} exceeded its runtime budget of ` +
          `${String(definition.budgets.maxRuntimeMs)} ms. Refusing rather than truncating.`,
      );
    }
    const members = grouped.get(key)!;
    const parts = project(
      {
        definition,
        parameters: {},
        corpus: { ...corpus, members },
        graph: { edges: [], policies: [] },
      },
      options,
    );
    const subject =
      key === COMPANY
        ? (members.find(
            (m) => m.objectId === corpus.organizationId && m.objectType === subjects.types[0],
          ) ?? null)
        : byId.get(key)!;
    return { key, subject, parts };
  });

  // The partition, asserted: every member under exactly one subject and in exactly one part.
  const seen = new Set<string>();
  for (const group of groups) {
    for (const section of group.parts.sections) {
      for (const member of section.members) {
        if (seen.has(member.objectId)) {
          throw new ProjectionRefused('coverage', `${member.objectId} is placed twice`);
        }
        seen.add(member.objectId);
      }
    }
  }
  if (seen.size !== corpus.members.length) {
    throw new ProjectionRefused(
      'coverage',
      `the outline placed ${String(seen.size)} of ${String(corpus.members.length)} members`,
    );
  }

  const placedByParent = corpus.members.filter((member) => {
    const home = homes.get(member.objectId)!;
    return home !== COMPANY && home !== member.objectId;
  }).length;
  const body = {
    format: OUTLINE_RESULT_FORMAT,
    definition: { id: definition.id, version: definition.version },
    subjects: { version: subjects.version, types: [...subjects.types] },
    source: {
      personId: corpus.personId,
      organizationId: corpus.organizationId,
      corpusDigest: corpus.corpusDigest,
    },
  };
  const { format: _format, ...preimage } = body;
  const outlineDigest = taggedDigest(OUTLINE_RESULT_FORMAT, {
    ...preimage,
    groups: groups.map((group) => [group.key, group.parts.projectionDigest]),
  });
  return {
    ...body,
    groups,
    outlineDigest,
    measurements: {
      memberCount: corpus.members.length,
      groupCount: groups.length,
      placedByParent,
    },
  };
}
