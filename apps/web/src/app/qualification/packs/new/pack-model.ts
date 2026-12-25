/**
 * The pack-drafting form's model: what a person chooses, and the `kf-qualification-pack-v1`
 * document it spells (ADR 0038 decisions 3 to 5; KF-SAS-RQ-255, RQ-256, RQ-260).
 *
 * Pure and dependency-free, so the browser builds the document as the person chooses and the
 * server action validates exactly that with `@kf/qualification`'s own `validatePackDocument`.
 * Nothing here judges the document: the validator does, and the API again inside the act.
 *
 * A person types words and picks everything else. Records (a requirement's resources, its scope)
 * are found by searching and picked, carrying the identifier and revision the API read for them;
 * roles, gated acts and included packs are chosen from the API's own lists; what a requirement
 * waits on is chosen from the other requirements on the form. The keys a pack and its
 * requirements are stored under are derived from the pack's title and the requirement's place,
 * and may be changed under Technical details; a person never needs to.
 *
 * The field lists below are the document's closed vocabulary, repeated for the form's choices.
 * `pack-model.test.ts` holds them equal to the validator's own constants, so the form cannot offer
 * a value the validator refuses or omit one it accepts.
 */

export const DRAFT_STAGES = [
  'read_in',
  'role_read_in',
  'references',
  'execution',
  'first_contribution',
] as const;
export const DRAFT_MODES = ['acknowledge', 'locate', 'demonstrate'] as const;
export const DRAFT_PARTS = ['common', 'role', 'scope'] as const;
export const DRAFT_CONSEQUENCES = ['unsafe', 'unauthorized', 'unreliable'] as const;
export const DRAFT_CLOSING = ['on_evidence', 'on_acceptance'] as const;
export const DRAFT_AUTHORITY_CLASSES = ['normative', 'reference', 'learning'] as const;
/** How help is given. Reading, watching and listening are formats, never modes (decision 5). */
export const DRAFT_FORMATS = ['reading', 'watching', 'listening'] as const;

export const STAGE_LABELS: Readonly<Record<(typeof DRAFT_STAGES)[number], string>> = {
  read_in: 'Read-In: what have I joined',
  role_read_in: 'Role Read-In: what is my place in it',
  references: 'References: where authoritative truth lives',
  execution: 'Execution: how work moves here',
  first_contribution: 'First Contribution: bounded, useful work',
};

export const MODE_LABELS: Readonly<Record<(typeof DRAFT_MODES)[number], string>> = {
  acknowledge: 'Acknowledge: received and reviewed',
  locate: 'Locate: knows where it lives and when to use it',
  demonstrate: 'Demonstrate: accepted work shows it',
};

export const PART_LABELS: Readonly<Record<(typeof DRAFT_PARTS)[number], string>> = {
  common: 'Shared by everyone',
  role: 'This role’s own',
  scope: 'For one part of the organization',
};

export const CONSEQUENCE_LABELS: Readonly<Record<(typeof DRAFT_CONSEQUENCES)[number], string>> = {
  unsafe: 'Unsafe',
  unauthorized: 'Unauthorized',
  unreliable: 'Unreliable',
};

export const AUTHORITY_LABELS: Readonly<Record<(typeof DRAFT_AUTHORITY_CLASSES)[number], string>> =
  {
    normative: 'The rule to follow',
    reference: 'For reference',
    learning: 'To learn from',
  };

export const FORMAT_LABELS: Readonly<Record<(typeof DRAFT_FORMATS)[number], string>> = {
  reading: 'Reading',
  watching: 'Watching',
  listening: 'Listening',
};

/** Who accepts a requirement: the person themself, their contact, or holders of a role. */
export type AcceptedByKind = 'self' | 'contact' | 'role';

/** A record found by search and picked, as the API read it. */
export interface PickedRecord {
  readonly id: string;
  readonly title: string;
}

/** A resource: a picked record at the revision the API read it at, and how it is to be used. */
export interface ResourceDraft extends PickedRecord {
  readonly revision: string;
  readonly authorityClass: string;
  /** What the person sees it called on Start Here; empty uses the record's title. */
  readonly label: string;
}

export interface RequirementDraft {
  /** Empty: derived from the pack's key and the requirement's place (Technical details). */
  readonly key: string;
  readonly part: string;
  readonly stage: string;
  readonly outcome: string;
  readonly evidenceMode: string;
  readonly acceptedByKind: AcceptedByKind;
  readonly acceptedByRole: string;
  readonly mandatory: boolean;
  readonly consequenceKind: string;
  readonly consequenceStatement: string;
  readonly resources: readonly ResourceDraft[];
  /** The record the requirement applies to; null for the whole organization. */
  readonly scope: PickedRecord | null;
  /** The other requirements on this form it waits on, by their place (0-based). */
  readonly prerequisites: readonly number[];
  readonly gates: readonly string[];
  /** Requirements of approved packs whose credit counts for this one, by key. */
  readonly equivalentTo: readonly string[];
  readonly formats: readonly string[];
}

export interface PackDraft {
  /** Empty: derived from the title (Technical details). */
  readonly key: string;
  readonly title: string;
  readonly ownerRole: string;
  readonly closing: string;
  readonly acceptorRole: string;
  /** Included approved packs: `<key>@<revision>` to the part it is included as. */
  readonly parts: Readonly<Record<string, string>>;
  readonly requirements: readonly RequirementDraft[];
}

export function emptyRequirement(): RequirementDraft {
  return {
    key: '',
    part: 'role',
    stage: 'read_in',
    outcome: '',
    evidenceMode: 'acknowledge',
    acceptedByKind: 'self',
    acceptedByRole: '',
    mandatory: true,
    consequenceKind: 'unreliable',
    consequenceStatement: '',
    resources: [],
    scope: null,
    prerequisites: [],
    gates: [],
    equivalentTo: [],
    formats: [],
  };
}

export function emptyPack(): PackDraft {
  return {
    key: '',
    title: '',
    ownerRole: '',
    closing: 'on_evidence',
    acceptorRole: '',
    parts: {},
    requirements: [emptyRequirement()],
  };
}

/**
 * A key from words: lower case, accents dropped, anything else a hyphen. "Véracier — sales
 * engineer" is `veracier-sales-engineer`. Empty when the words hold no letter or digit.
 */
export function slug(text: string, max = 60): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+/u, '')
    .slice(0, max)
    .replace(/-+$/u, '');
}

/** The key the pack is drafted under: the person's, or the title's. */
export function packKey(draft: PackDraft): string {
  const typed = draft.key.trim();
  return typed !== '' ? typed : slug(draft.title);
}

/** The key requirement `index` is drafted under: the person's, or the pack's and its place. */
export function requirementKey(draft: PackDraft, index: number): string {
  const typed = draft.requirements[index]?.key.trim() ?? '';
  if (typed !== '') return typed;
  const base = packKey(draft);
  return `${base === '' ? 'pack' : base}.${String(index + 1)}`;
}

/**
 * The form without requirement `index`: what the others waited on is renumbered, and waiting on
 * the removed one is dropped, so no requirement is left waiting on a different one.
 */
export function removeRequirement(draft: PackDraft, index: number): PackDraft {
  return {
    ...draft,
    requirements: draft.requirements
      .filter((_, i) => i !== index)
      .map((r) => ({
        ...r,
        prerequisites: r.prerequisites
          .filter((p) => p !== index)
          .map((p) => (p > index ? p - 1 : p)),
      })),
  };
}

function role(id: string): string {
  return `role:${id.trim()}`;
}

/** One requirement as the document spells it. Optional fields left empty are omitted. */
export function requirementDocument(draft: PackDraft, index: number): Record<string, unknown> {
  const r = draft.requirements[index]!;
  const statement = r.consequenceStatement.trim();
  const prerequisites = r.prerequisites
    .filter((p) => p !== index && p >= 0 && p < draft.requirements.length)
    .map((p) => requirementKey(draft, p));
  const list = (name: string, items: readonly string[]) =>
    items.length === 0 ? {} : { [name]: [...items] };
  return {
    key: requirementKey(draft, index),
    revision: 1,
    part: r.part,
    stage: r.stage,
    outcome: r.outcome.trim(),
    evidence_mode: r.evidenceMode,
    accepted_by: r.acceptedByKind === 'role' ? role(r.acceptedByRole) : r.acceptedByKind,
    mandatory: r.mandatory,
    // A mandatory requirement names its consequence; an optional one may, if it says something.
    ...(r.mandatory || statement !== ''
      ? { consequence: { kind: r.consequenceKind, statement } }
      : {}),
    ...(r.scope === null ? {} : { scope: { object: r.scope.id } }),
    ...(r.resources.length === 0
      ? {}
      : {
          resources: r.resources.map((resource) => ({
            id: resource.id,
            revision: resource.revision,
            authority_class: resource.authorityClass,
            ...(resource.label.trim() === '' ? {} : { label: resource.label.trim() }),
          })),
        }),
    ...list('prerequisites', prerequisites),
    ...list('gates', r.gates),
    ...list('equivalent_to', r.equivalentTo),
    ...list('formats', r.formats),
  };
}

/** The whole document. A new pack is always revision 1: a later one is a supersession. */
export function packDocument(draft: PackDraft): Record<string, unknown> {
  const parts: Record<string, { pack: string; revision: number | string }[]> = {};
  for (const [ref, part] of Object.entries(draft.parts)) {
    if (!(DRAFT_PARTS as readonly string[]).includes(part)) continue;
    const at = ref.lastIndexOf('@');
    const revision = ref.slice(at + 1);
    (parts[part] ??= []).push({
      pack: ref.slice(0, at),
      revision: /^[0-9]{1,9}$/u.test(revision) ? Number(revision) : revision,
    });
  }
  return {
    format: 'kf-qualification-pack-v1',
    key: packKey(draft),
    revision: 1,
    title: draft.title.trim(),
    owner: role(draft.ownerRole),
    closing: draft.closing,
    ...(draft.closing === 'on_acceptance' ? { acceptor: role(draft.acceptorRole) } : {}),
    ...(Object.keys(parts).length === 0 ? {} : { parts }),
    requirements: draft.requirements.map((_, index) => requirementDocument(draft, index)),
  };
}

// ── What the validator found, in words ─────────────────────────────────────────────────────

/** One problem the validator named, as `{ code, path, message }`. */
export interface Problem {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

const REQUIREMENT_FIELDS: Readonly<Record<string, string>> = {
  key: 'its technical key',
  revision: 'its revision',
  part: 'whose part it is',
  stage: 'its stage',
  outcome: 'what must be true',
  evidence_mode: 'the evidence that counts',
  accepted_by: 'who accepts it',
  mandatory: 'whether it is mandatory',
  consequence: 'what goes wrong without it',
  behavioural_impact: 'whether it changes what people do',
  scope: 'what it applies to',
  resources: 'its resources',
  prerequisites: 'what comes first',
  gates: 'the acts that wait for it',
  equivalent_to: 'what counts instead',
  formats: 'how help is given',
};

const PACK_FIELDS: Readonly<Record<string, string>> = {
  // A pack's key is made from its title unless someone changed it under Technical details.
  key: 'its title, which its key is made from,',
  title: 'its title',
  owner: 'who maintains it',
  closing: 'how a person’s qualification closes',
  acceptor: 'who accepts a person’s qualification',
  parts: 'the packs it includes',
  requirements: 'its requirements',
  format: 'its form',
  revision: 'its revision',
};

const WHAT: Readonly<Record<string, string>> = {
  missing_field: 'is missing.',
  invalid_value: 'is not something a pack accepts.',
  missing_owner: 'names nobody who could hold it: choose a role that exists.',
  mandatory_without_consequence:
    'is mandatory, so it must say what becomes unsafe, unauthorized or unreliable without it. If nothing does, make it optional.',
  self_acceptance:
    'can be accepted by the person themself only when it is an acknowledgement. Choose their contact or a role.',
  duplicate_requirement: 'appears twice.',
  conflicting_requirement: 'is already defined differently in an included pack.',
  dead_reference: 'names something that does not exist here, or that you cannot read.',
  inaccessible_resource:
    'names a resource you cannot read, so nobody could meet it. Pick one you can open.',
  prerequisite_cycle: 'waits on itself through what comes first.',
  composition_cycle: 'includes a pack that includes this one.',
  nested_composition:
    'includes a pack that itself includes others. Include packs that stand alone.',
  undeclared_behavioural_impact: 'must say whether it changes what people do.',
  ungated_action: 'names an act that cannot wait for a qualification.',
  format: 'is not in the form a pack accepts.',
  unknown_key: 'holds something a pack does not have.',
};

/** Each problem once, in words: two that read the same are one thing for the person to fix. */
export function problemSentences(
  problems: readonly Problem[],
  draft: PackDraft,
): { readonly where: string; readonly what: string; readonly code: string }[] {
  const seen = new Set<string>();
  const out: { where: string; what: string; code: string }[] = [];
  for (const problem of problems) {
    const words = problemWords(problem, draft);
    const sentence = `${words.where} ${words.what}`;
    if (seen.has(sentence)) continue;
    seen.add(sentence);
    out.push({ ...words, code: problem.code });
  }
  return out;
}

/**
 * Where a problem is, and what it is, in words: "Requirement 2: what must be true" and "is
 * missing." The validator's own message is kept for Technical details.
 */
export function problemWords(problem: Problem, draft: PackDraft): { where: string; what: string } {
  const what = WHAT[problem.code] ?? 'is not accepted.';
  const indexed = /^\$\.requirements\[(\d+)\](?:\.([a-z_]+))?/u.exec(problem.path);
  if (indexed !== null) {
    const n = Number(indexed[1]) + 1;
    const field = indexed[2] === undefined ? undefined : REQUIREMENT_FIELDS[indexed[2]];
    return { where: `Requirement ${String(n)}${field === undefined ? '' : `: ${field}`}`, what };
  }
  // The record-checking problems name a requirement by its key: `requirement <key>.resources`.
  const keyed = /^requirement (\S+?)\.([a-z_]+)$/u.exec(problem.path);
  if (keyed !== null) {
    const index = draft.requirements.findIndex((_, i) => requirementKey(draft, i) === keyed[1]);
    const field = REQUIREMENT_FIELDS[keyed[2]!];
    const who = index < 0 ? 'A requirement it includes' : `Requirement ${String(index + 1)}`;
    return { where: `${who}${field === undefined ? '' : `: ${field}`}`, what };
  }
  if (problem.path.startsWith('role:')) return { where: 'A role it names', what };
  if (problem.path.startsWith('gates:')) return { where: 'An act a requirement gates', what };
  if (problem.path.startsWith('equivalent_to:')) {
    return { where: 'What counts instead of a requirement', what };
  }
  const top = /^\$\.([a-z_]+)/u.exec(problem.path);
  const field = top === null ? undefined : PACK_FIELDS[top[1]!];
  return { where: `The pack${field === undefined ? '' : `: ${field}`}`, what };
}
