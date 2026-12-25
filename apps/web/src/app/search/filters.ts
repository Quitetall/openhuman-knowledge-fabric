/**
 * The search page's filters as choices a person picks, never codes they type (SAS §24B): every
 * kind of record by the ontology's own title, and every lifecycle state in words.
 *
 * `STATES_BY_KIND` is each kind's state machine as `generated/state-machines/` declares it: the
 * initial state, then the order transitions reach them. filters.test.ts holds this table and that
 * file equal in both directions, as vocabulary.test.ts holds the kind titles to the ontology, so a
 * state added to the ontology fails the suite until it is offered here.
 */

import { plainLabel, VOCABULARY_CODES } from '../../lib/vocabulary';

export interface FilterChoice {
  readonly value: string;
  readonly label: string;
}

export const STATES_BY_KIND: Readonly<Record<string, readonly string[]>> = {
  authored_fragment: ['active', 'retired'],
  capa: ['open', 'plan_approved', 'implementing', 'effectiveness_check', 'closed', 'cancelled'],
  change_record: [
    'proposed',
    'impact_assessment',
    'approved',
    'rejected',
    'implementing',
    'verified',
    'effective',
    'closed',
  ],
  complaint: ['received', 'triaged', 'investigated', 'closed'],
  configuration_item: ['proposed', 'active', 'superseded', 'retired'],
  controlled_document: ['draft', 'in_review', 'approved', 'effective', 'superseded', 'withdrawn'],
  decision_record: ['draft', 'proposed', 'accepted', 'rejected', 'withdrawn', 'superseded'],
  engagement: ['draft', 'active', 'suspended', 'closed', 'terminated'],
  equipment: ['in_service', 'out_of_service', 'quarantined', 'retired'],
  initiative_project: [
    'captured',
    'triage',
    'evaluating',
    'authorized',
    'active',
    'technically_complete',
    'administratively_closed',
    'parked',
    'rejected',
    'cancelled',
  ],
  interface_contract: ['draft', 'published', 'deprecated', 'withdrawn'],
  invoice: ['draft', 'submitted', 'approved', 'disputed', 'partially_paid', 'paid', 'void'],
  nonconformity: ['open', 'contained', 'investigated', 'dispositioned', 'closed'],
  observation: ['captured', 'promoted', 'withdrawn'],
  organization: ['active', 'inactive', 'retired'],
  organization_overview: ['active', 'retired'],
  payment: ['planned', 'authorized', 'initiated', 'settled', 'reconciled', 'failed', 'reversed'],
  person: ['active', 'inactive'],
  physical_binding: ['planned', 'installed', 'removed'],
  qualification_pack: ['draft', 'approved', 'retired'],
  qualification_record: ['assigned', 'qualified', 'withdrawn', 'superseded'],
  risk_control: ['proposed', 'implemented', 'verified', 'retired'],
  supplier: ['prospective', 'qualified', 'conditional', 'disqualified'],
  test_definition: ['draft', 'approved', 'superseded'],
  test_execution: ['planned', 'executed', 'passed', 'failed', 'invalidated'],
  warrant: ['draft', 'proposed', 'authorized', 'ready', 'executing', 'verifying', 'resolved'],
  work_execution: [
    'draft',
    'submitted',
    'under_review',
    'accepted',
    'partially_accepted',
    'rejected',
    'superseded',
  ],
  work_item: ['open', 'closed'],
  work_order: [
    'draft',
    'offered',
    'accepted',
    'active',
    'suspended',
    'completed',
    'closed',
    'cancelled',
    'terminated',
  ],
  work_package: [
    'planned',
    'ready',
    'active',
    'blocked',
    'submitted',
    'accepted',
    'cancelled',
    'waived',
  ],
};

function byLabel(a: FilterChoice, b: FilterChoice): number {
  return a.label.localeCompare(b.label, 'en');
}

/** Every kind of record, by its title, alphabetically. */
export const KIND_CHOICES: readonly FilterChoice[] = VOCABULARY_CODES.kind
  .map((value) => ({ value, label: plainLabel('kind', value) }))
  .sort(byLabel);

/**
 * The states to offer: the chosen kinds' own, or every state any kind has when none is chosen.
 * A state already chosen is always offered, so a shared link never loses its filter.
 */
export function stateChoices(
  kinds: readonly string[] | undefined,
  chosen: readonly string[] = [],
): readonly FilterChoice[] {
  const machines =
    kinds === undefined || kinds.length === 0
      ? Object.values(STATES_BY_KIND)
      : kinds.map((kind) => STATES_BY_KIND[kind] ?? []);
  const states = new Set([...machines.flat(), ...chosen]);
  return [...states].map((value) => ({ value, label: plainLabel('state', value) })).sort(byLabel);
}
