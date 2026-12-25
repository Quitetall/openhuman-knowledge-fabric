import type { JsonValue } from '@kf/canonicalization';
import type { Tx } from '@kf/database';

/** Why an action was refused. Distinct codes let callers respond, not only log. */
export type ActionFailure =
  | 'unknown_action'
  | 'actor_not_authorized'
  | 'classification_not_granted'
  | 'role_not_held'
  | 'not_attested'
  | 'act_not_granted'
  | 'object_not_visible'
  | 'version_conflict'
  | 'illegal_transition'
  | 'precondition_failed'
  | 'idempotency_conflict'
  | 'separation_of_duty'
  | 'reason_required';

export class ActionRejected extends Error {
  readonly failure: ActionFailure;
  readonly detail: Readonly<Record<string, unknown>>;

  constructor(failure: ActionFailure, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ActionRejected';
    this.failure = failure;
    this.detail = detail;
  }
}

export interface ActionRequest {
  readonly actionType: string;
  readonly actorId: string;
  readonly actingRoleId: string;
  readonly targetIds: readonly string[];
  readonly payload?: Readonly<Record<string, JsonValue>>;
  readonly reason?: string;
  /**
   * Stable across retries of same logical attempt. Network-timeout retry replays first result
   * instead of applying twice.
   */
  readonly idempotencyKey: string;
  readonly requestId?: string;
  /**
   * Organization scope and highest visible classification. Required because row-level
   * security scopes every target read to these values.
   */
  readonly organizationId: string;
  readonly maxClassification: string;
  /**
   * kf-attestor's proof that the actor is present (20260924001000), carried from the caller.
   * The application login's bind is refused without one; service and administrator logins do
   * not need it. Not part of the action's semantics: a retry carries a fresh one and must still
   * replay, so the idempotency digest leaves it out.
   */
  readonly attestation?: string | undefined;
  /** When event occurred, which can differ from receipt time. */
  readonly effectiveAt?: Date;
  /** Row version caller read. Omit only for actions that create. */
  readonly expectedVersion?: number;
}

export interface ActionResult {
  readonly actionId: string;
  readonly status: 'applied';
  /** True when call replayed a previously recorded result. */
  readonly replayed: boolean;
  readonly objectIds: readonly string[];
  readonly auditDigest: string;
  /**
   * What the action produced, read back from durable state by the action's receipt reader
   * after it applied — and again on replay, so a retry returns the same receipt. Absent for
   * actions that declare no reader.
   */
  readonly receipt?: Readonly<Record<string, JsonValue>>;
}

/**
 * Reads an action's receipt from what it durably wrote, keyed by action id. Never computes
 * anything the database does not already hold: the receipt of an act is the record of it.
 */
export type ActionReceiptReader = (
  tx: Tx,
  actionId: string,
) => Promise<Readonly<Record<string, JsonValue>>>;

/** Public action execution seam over one caller-owned transaction. */
export type TransactionalActionDispatcher = (
  tx: Tx,
  request: ActionRequest,
) => Promise<ActionResult>;

/** Public action execution seam that owns transaction lifetime. */
export type ActionDispatcher = (request: ActionRequest) => Promise<ActionResult>;

/** Read-only rehearsal seam; successful preflight never grants write authority. */
export type TransactionalActionPreflight = (
  tx: Tx,
  request: ActionRequest,
  prospectiveObjects?: readonly ObjectRow[],
) => Promise<void>;

export interface ActionDefinition {
  readonly id: string;
  readonly transactional: boolean;
  readonly transitions: readonly { machine: string; from: string; to: string }[];
  /** ADR 0016: 'act' — a live act grant must reach every target (or the organization). */
  readonly requiresCapability: 'act' | null;
  /**
   * ADR 0038 decision 8: the act may be gated by a qualification requirement, and the actor's
   * current credit for every in-force requirement that gates it is checked at the moment of the
   * act, after act-grant coverage. Qualification never grants: this only adds a refusal.
   */
  readonly requiresQualification?: boolean;
}

/** Action-specific check beyond registry transition and authority. */
export type PreconditionCheck = (
  tx: Tx,
  request: ActionRequest,
  objects: readonly ObjectRow[],
) => Promise<void>;

export interface ObjectRow extends Record<string, unknown> {
  id: string;
  object_type: string;
  lifecycle_state: string;
  row_version: string;
  organization_id: string;
  created_by: string;
}

/** Context shared by materializer and effect surrounding one action. */
export interface EffectContext {
  readonly actionId: string;
  readonly effectiveAt: Date;
}

/**
 * Create records before target locking; returned ids join caller targets.
 *
 * Transaction context is bound, but core.action does not exist yet. Materializers therefore
 * insert only: lifecycle movement and action references belong in effects.
 */
export type ActionMaterializer = (
  tx: Tx,
  request: ActionRequest,
  ctx: EffectContext,
) => Promise<readonly string[]>;

/**
 * Apply typed writes after core.action exists and transitions are applied. Effect failure
 * rolls back whole action transaction.
 */
export type ActionEffect = (
  tx: Tx,
  request: ActionRequest,
  objects: readonly ObjectRow[],
  ctx: EffectContext,
) => Promise<void>;

/**
 * Runs once per applied act that created records, after the act's own effect, over the records
 * its materializer created (in target order). The same transaction, so a failure rolls the act
 * back. What may run here is the composition root's to say: `@kf/orchestrator` passes the
 * author's read grant (REQ-280), the one rule that applies to every create path alike.
 */
export type CreatedRecordsEffect = (
  tx: Tx,
  request: ActionRequest,
  created: readonly ObjectRow[],
  ctx: EffectContext,
) => Promise<void>;

export interface DispatcherOptions {
  /**
   * Explicitly composed action types. Registry presence does not prove process loaded owning
   * action atom. Omission enables registry-wide kernel tooling; explicit empty set denies all.
   */
  readonly allowedActions?: ReadonlySet<string>;
  /**
   * What every act that creates records also writes for them, whatever its type. Absent, nothing:
   * kernel tooling and tests that compose a dispatcher by hand get exactly the atoms they name.
   */
  readonly createdRecords?: CreatedRecordsEffect;
  /**
   * Checks keyed by action type. An owned action needing domain checks must register them;
   * registry transition authority alone does not substitute for a missing check.
   */
  readonly preconditions?: Readonly<Record<string, PreconditionCheck>>;
  /** Actions that create records, keyed by action type. */
  readonly materializers?: Readonly<Record<string, ActionMaterializer>>;
  /** Typed writes performed by action, keyed by action type. */
  readonly effects?: Readonly<Record<string, ActionEffect>>;
  /** Receipt readers by action type; see ActionReceiptReader. */
  readonly receipts?: Readonly<Record<string, ActionReceiptReader>>;
  /**
   * Action type to object types whose creator cannot perform that action. Empty type list
   * restricts every target; named types avoid over-restricting multi-target actions.
   */
  readonly separationOfDuty?: Readonly<Record<string, readonly string[]>>;
  /** Actions that require nonblank reason. */
  readonly reasonRequired?: readonly string[];
}

export const DEFAULT_SEPARATION_OF_DUTY: Readonly<Record<string, readonly string[]>> = {
  issue_acceptance: ['work_execution'],
  accept_work_package: ['work_package'],
  approve_invoice: ['invoice'],
  // Approving a qualification pack judges its draft (ADR 0038 decision 3; 20261224230000). A
  // pack in `draft` has one revision, drafted by the envelope's creator; a later revision is
  // approved by the act that writes it (supersede_qualification_pack), so it is never targeted here.
  approve_qualification_pack: ['qualification_pack'],
  // Whoever admitted a record is the one person whose "I checked it" means least (RQ-230). The
  // database refuses it too (20260923000200); this gives the refusal its proper name first.
  verify_record: [],
};

/** Exported so callers can solicit required reason before dispatch. */
export const DEFAULT_REASON_REQUIRED: readonly string[] = [
  'correct_record',
  'reject_decision',
  'amend_work_order',
  'verify_record',
  'apply_document_proposal',
];

/**
 * The shortest reason that can carry a "why". Eight characters is "dup of 4" or "per CAPA";
 * below it the field held ".", "x" and "ok" in practice, which record that somebody typed
 * something, not why they acted.
 */
export const MINIMUM_REASON_LENGTH = 8;

export interface ResolvedDispatcherOptions {
  readonly allowedActions: ReadonlySet<string> | undefined;
  readonly createdRecords: CreatedRecordsEffect | undefined;
  readonly separationOfDuty: Readonly<Record<string, readonly string[]>>;
  readonly reasonRequired: ReadonlySet<string>;
  readonly preconditions: Readonly<Record<string, PreconditionCheck>>;
  readonly materializers: Readonly<Record<string, ActionMaterializer>>;
  readonly effects: Readonly<Record<string, ActionEffect>>;
  readonly receipts: Readonly<Record<string, ActionReceiptReader>>;
}

export function resolveDispatcherOptions(options: DispatcherOptions): ResolvedDispatcherOptions {
  return {
    allowedActions:
      options.allowedActions === undefined ? undefined : new Set(options.allowedActions),
    createdRecords: options.createdRecords,
    separationOfDuty: options.separationOfDuty ?? DEFAULT_SEPARATION_OF_DUTY,
    reasonRequired: new Set(options.reasonRequired ?? DEFAULT_REASON_REQUIRED),
    preconditions: options.preconditions ?? {},
    materializers: options.materializers ?? {},
    effects: options.effects ?? {},
    receipts: options.receipts ?? {},
  };
}
