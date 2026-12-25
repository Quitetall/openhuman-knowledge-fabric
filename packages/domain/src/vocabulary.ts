/**
 * Plain words for the codes a record carries: its kind, its lifecycle state, the acts in its
 * history, and how a work item was closed (SAS §24B: a person need not be technical, and sees no
 * code they did not ask for).
 *
 * It lives here, not in the web application, because the master document's API reading and its
 * Markdown and PDF exports name kinds and states in the same words the pages do (KF-ADR-0045).
 *
 * One module, four groups. A code with no entry is still shown, humanized (`plan_approved` →
 * "Plan approved"), so a kind, state or act added to the ontology appears in words the day it
 * lands; an entry is needed only where the humanized code reads wrong. The codes themselves belong
 * under a page's Technical details, never in place of the words.
 *
 * Kinds are the ontology's own titles (`ontology/object-types.yaml`, `title`), verbatim, and
 * `apps/web/src/lib/vocabulary.test.ts` holds this table and that file equal in both directions. The ontology names
 * no states or acts in words (`state-machines.yaml` and `action-types.yaml` carry ids only), so
 * those entries are written here, and the same test refuses an act this table names that the
 * ontology does not.
 */

export type VocabularyGroup = 'kind' | 'state' | 'act' | 'resolution';

/** Words that are read as letters, not as a word. */
const ACRONYMS = new Set(['id', 'ids', 'uri', 'url', 'pdf', 'ml', 'capa', 'cad', 'pcb', 'sha256']);

/** `plan_approved` → "Plan approved"; `close_capa` → "Close CAPA"; `av3000_programme` → "Av3000 programme". */
export function humanize(code: string): string {
  const words = code
    .split(/[_\s]+/)
    .filter((word) => word !== '')
    .map((word) => (ACRONYMS.has(word.toLowerCase()) ? word.toUpperCase() : word));
  if (words.length === 0) return code;
  const sentence = words.join(' ');
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
}

/** The ontology's object-type titles, verbatim. */
const KIND: Readonly<Record<string, string>> = {
  organization: 'Organization',
  person: 'Person',
  role_assignment: 'Role Assignment',
  engagement: 'Engagement',
  product_system: 'Product or System',
  initiative_project: 'Initiative or Project',
  work_package: 'Work Package',
  work_order: 'Work Order',
  work_execution: 'Work Execution Record',
  decision_record: 'Decision Record',
  change_record: 'Change Record',
  deliverable: 'Deliverable',
  artifact: 'Artifact',
  acceptance_record: 'Acceptance Record',
  invoice: 'Invoice',
  payment: 'Payment',
  requirement: 'Requirement',
  risk: 'Risk',
  test: 'Test',
  release: 'Release',
  baseline: 'Baseline',
  configuration_item: 'Configuration Item',
  interface_contract: 'Interface Contract',
  physical_binding: 'Physical Binding',
  controlled_document: 'Controlled Document',
  authored_fragment: 'Authored Fragment',
  document_composition: 'Document Composition',
  ml_promotion_decision: 'ML Promotion Decision',
  nonconformity: 'Nonconformity',
  capa: 'Corrective and Preventive Action',
  supplier: 'Supplier',
  equipment: 'Equipment',
  complaint: 'Complaint',
  risk_control: 'Risk Control',
  test_definition: 'Test Definition',
  test_execution: 'Test Execution',
  milestone: 'Milestone',
  work_order_amendment: 'Work Order Amendment',
  warrant: 'Warrant',
  observation: 'Observation',
  organization_overview: 'Organization overview',
  qualification_pack: 'Qualification pack',
  qualification_record: 'Qualification record',
  work_list: 'Work list',
  work_item: 'Work item',
};

/**
 * Every state the ontology declares today reads correctly humanized, so nothing is listed. An
 * entry belongs here when a state's code would mislead a reader if spelled out.
 */
const STATE: Readonly<Record<string, string>> = {};

/**
 * How a work item was closed (KF-ADR-0044). `wont_fix` humanized would read "Wont fix", so every
 * resolution is listed; @kf/work-control declares the same four codes.
 */
const RESOLUTION: Readonly<Record<string, string>> = {
  fixed: 'Fixed',
  wont_fix: 'Won’t fix',
  duplicate: 'Duplicate',
  withdrawn: 'Withdrawn',
};

/** An act as something that happened: its label, and the verb phrase a history sentence uses. */
interface ActWords {
  readonly label: string;
  readonly did: string;
}

/** `done('Raised')` is "Raised" and "… raised it"; a label that is not one verb names its phrase. */
function done(label: string, did: string = `${label.toLowerCase()} it`): ActWords {
  return { label, did };
}

const ACT: Readonly<Record<string, ActWords>> = {
  // The acts that bring each kind of record into being: the first line of its history.
  create_initiative: done('Created'),
  create_work_package: done('Created'),
  issue_work_order: done('Issued'),
  submit_work_execution: done('Submitted'),
  propose_decision: done('Proposed'),
  open_change: done('Opened'),
  submit_invoice: done('Submitted'),
  register_external_artifact: done('Registered'),
  add_controlled_document: done('Added'),
  record_observation: done('Recorded'),
  raise_nonconformity: done('Raised'),
  open_capa: done('Opened'),
  register_supplier: done('Registered'),
  register_equipment: done('Registered'),
  receive_complaint: done('Received'),
  propose_risk_control: done('Proposed'),
  define_test: done('Defined'),
  register_product_system: done('Registered'),
  define_requirement: done('Defined'),
  identify_risk: done('Identified'),
  register_test: done('Registered'),
  define_baseline: done('Defined'),
  define_release: done('Defined'),
  record_engagement: done('Recorded'),
  plan_milestone: done('Planned'),
  define_deliverable: done('Defined'),
  invite_person: done('Invited', 'invited them'),
  // Work items (KF-ADR-0044): a list's first line, then an item's moves.
  create_work_list: done('Created list', 'created the list'),
  open_work_item: done('Opened'),
  update_work_item: done('Updated'),
  close_work_item: done('Closed'),
  reopen_work_item: done('Reopened'),
  // What happens to any record afterwards.
  grant_access: done('Access granted', 'granted access'),
  revoke_access: done('Access revoked', 'revoked access'),
  verify_record: done('Verified'),
  correct_record: done('Corrected'),
  attach_evidence: done('Evidence attached', 'attached evidence'),
  compile_master_record: done('Master record compiled', 'compiled their master record'),
  // Quality and document lifecycles.
  contain_nonconformity: done('Contained'),
  investigate_nonconformity: done('Investigated'),
  disposition_nonconformity: done('Disposition decided', 'decided its disposition'),
  close_nonconformity: done('Closed'),
  approve_capa_plan: done('Plan approved', 'approved its plan'),
  implement_capa: done('Implemented'),
  check_capa_effectiveness: done('Effectiveness checked', 'checked its effectiveness'),
  close_capa: done('Closed'),
  submit_document_for_review: done('Submitted for review', 'submitted it for review'),
  approve_controlled_document: done('Approved'),
  make_document_effective: done('Made effective', 'made it effective'),
  supersede_controlled_document: done('Superseded'),
  withdraw_controlled_document: done('Withdrawn', 'withdrew it'),
  accept_decision: done('Accepted'),
  reject_decision: done('Rejected'),
  supersede_decision: done('Superseded'),
};

/** The plain word for a code: its entry, or the code humanized. */
export function plainLabel(group: VocabularyGroup, code: string): string {
  const known =
    group === 'kind'
      ? KIND[code]
      : group === 'state'
        ? STATE[code]
        : group === 'resolution'
          ? RESOLUTION[code]
          : ACT[code]?.label;
  return known ?? humanize(code);
}

/**
 * A history line's sentence: "Audrey Lescure identified it". An act with no entry still reads,
 * as the person and the act's humanized name ("Audrey Lescure: Close work package").
 */
export function actSentence(code: string, actor: string): string {
  const words = ACT[code];
  return words === undefined ? `${actor}: ${humanize(code)}` : `${actor} ${words.did}`;
}

/** The codes each group has an entry for, so a test can hold them to the ontology. */
export const VOCABULARY_CODES: Readonly<Record<VocabularyGroup, readonly string[]>> = {
  kind: Object.keys(KIND),
  state: Object.keys(STATE),
  act: Object.keys(ACT),
  resolution: Object.keys(RESOLUTION),
};
