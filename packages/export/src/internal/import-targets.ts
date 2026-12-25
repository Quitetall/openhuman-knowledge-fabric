/** Section name -> the table it restores into, for import. */
export const PRESERVATION_IMPORT_TARGETS = {
  objects: 'core.object',
  relations: 'core.relation',
  actions: 'core.action',
  'legacy-action-provenance': 'core.action_migration019_legacy',
  approvals: 'core.approval',
  'verification-policies': 'core.verification_policy',
  'object-verifications': 'core.object_verification',
  'act-proposals': 'core.act_proposal',
  'act-proposal-resolutions': 'core.act_proposal_resolution',
  'model-routing-policies': 'core.model_routing_policy',
  'notification-preferences': 'core.notification_preference',
  'access-demand': 'org.access_demand',
  snapshots: 'core.snapshot',
  'audit-events': 'core.audit_event',
  'audit-checkpoints': 'core.audit_checkpoint',
  organizations: 'org.organization',
  people: 'org.person',
  engagements: 'org.engagement',
  'role-assignments': 'org.role_assignment',
  'identifier-sequences': 'registry.identifier_sequence',
  'identifier-allocations': 'registry.identifier_allocation',
  warrants: 'work.warrant',
  'warrant-contract-revisions': 'work.warrant_contract_revision',
  'warrant-preflights': 'work.warrant_preflight',
  'warrant-dispatches': 'work.warrant_dispatch',
  'warrant-runtime-receipts': 'work.warrant_runtime_receipt',
  'warrant-submissions': 'work.warrant_submission',
  'warrant-blockers': 'work.warrant_blocker',
  'warrant-deviations': 'work.warrant_deviation',
  'warrant-discovered-gaps': 'work.warrant_discovered_gap',
  'warrant-artifacts': 'work.warrant_artifact',
  'warrant-evidence': 'work.warrant_evidence',
  'warrant-gate-runs': 'work.warrant_gate_run',
  'warrant-inferences': 'work.warrant_inference',
  'warrant-judgments': 'work.warrant_judgment',
  'warrant-resolution-requests': 'work.warrant_resolution_request',
  'person-clearances': 'org.person_clearance',
  'person-clearance-retirements': 'org.person_clearance_retirement',
  'person-entitlement-exclusions': 'content.person_entitlement_exclusion',
  'access-grants': 'org.access_grant',
  'role-preset-grants': 'org.role_preset_grant',
  'role-inclusions': 'org.role_inclusion',
  'qualification-packs': 'org.qualification_pack',
  'qualification-pack-revisions': 'org.qualification_pack_revision',
  'qualification-requirement-revisions': 'org.qualification_requirement_revision',
  'qualification-pack-requirements': 'org.qualification_pack_requirement',
  'qualification-records': 'org.qualification_record',
  'qualification-evidence-submissions': 'org.qualification_evidence_submission',
  'qualification-credits': 'org.qualification_credit',
  invitations: 'org.invitation',
  artifacts: 'content.artifact',
  'artifact-versions': 'content.artifact_version',
  'artifact-stores': 'content.artifact_store',
  'artifact-locations': 'content.artifact_location',
  'artifact-relationships': 'content.artifact_relationship',
  'orphan-collections': 'content.orphan_collection',
  'external-identifiers': 'content.external_locator',
  'recovery-objectives': 'ops.recovery_objective',
  'backup-runs': 'ops.backup_run',
  'backup-copies': 'ops.backup_copy',
  'restore-drills': 'ops.restore_drill',
  'physical-failure-domain-evidence': 'ops.physical_failure_domain_evidence',
  'encrypted-backup-evidence': 'ops.encrypted_backup_evidence',
  'controlled-documents': 'quality.controlled_document',
  'document-subjects': 'content.document_subject',
  'document-source-holders': 'content.document_source_holder',
  'authored-fragments': 'content.authored_fragment',
  'document-compositions': 'content.document_composition',
  'authored-fragment-revisions': 'content.authored_fragment_revision',
  'composition-revisions': 'content.composition_revision',
  'typed-bindings': 'content.typed_binding',
  'document-compiler-registrations': 'content.document_compiler_registration',
  'document-compiler-revocations': 'content.document_compiler_revocation',
  'composition-inputs': 'content.composition_input',
  'compilation-bases': 'content.compilation_basis',
  'compilation-basis-fragments': 'content.compilation_basis_fragment',
  'compilation-basis-compositions': 'content.compilation_basis_composition',
  'compilation-basis-bindings': 'content.compilation_basis_binding',
  'compilation-runs': 'content.compilation_run',
  'compiled-views': 'content.compiled_view',
  'compilation-run-preimages': 'content.compilation_run_preimage',
  'document-publication-targets': 'content.document_publication_target',
  'document-publication-target-retirements': 'content.document_publication_target_retirement',
  'document-publications': 'content.document_publication',
  'master-records': 'content.master_record',
  'master-record-items': 'content.master_record_item',
  'master-record-withholdings': 'content.master_record_withholding',
  'master-record-reuses': 'content.master_record_reuse',
  'master-record-links': 'content.master_record_link',
  'master-record-link-revocations': 'content.master_record_link_revocation',
  'master-record-delivery-receipts': 'content.master_record_delivery_receipt',
  'master-record-link-access': 'content.master_record_link_access',
  'proposal-overlays': 'content.proposal_overlay',
  'adr-decision-bodies': 'content.adr_decision_body',
  'ml-aggregate-references': 'ml.aggregate_reference',
  'ml-run-lineages': 'ml.run_lineage',
  'ml-run-lineage-inputs': 'ml.run_lineage_input',
  'ml-run-lineage-outputs': 'ml.run_lineage_output',
  'ml-run-lineage-parent-models': 'ml.run_lineage_parent_model',
  'ml-metric-definitions': 'ml.metric_definition',
  'ml-metric-write-authorizations': 'ml.metric_write_authorization',
  'ml-metric-events': 'ml.metric_event',
  'ml-metric-segments': 'ml.metric_segment',
  'ml-registry-registrations': 'ml.registry_registration',
  'ml-run-seal-signing-keys': 'ml.run_seal_signing_key',
  'ml-run-seals': 'ml.run_seal',
  'ml-run-seal-signing-key-revocations': 'ml.run_seal_signing_key_revocation',
  'ml-promotion-authority-decisions': 'ml.promotion_authority_decision',
  'ml-promotion-signing-keys': 'ml.promotion_signing_key',
  'ml-promotion-signing-key-revocations': 'ml.promotion_signing_key_revocation',
  'ml-promotion-receipts': 'ml.promotion_receipt',
  'ml-promotion-receipt-evidence': 'ml.promotion_receipt_evidence',
  'ml-promotion-revocations': 'ml.promotion_revocation',
  'secure-object-authority-signing-keys': 'secure_object.authority_signing_key',
  'secure-object-authority-signing-key-revocations':
    'secure_object.authority_signing_key_revocation',
  'secure-object-capability-requests': 'secure_object.capability_request',
  'secure-object-capability-issues': 'secure_object.capability_issue',
  'secure-object-capability-revocations': 'secure_object.capability_revocation',
  'secure-object-capability-consumptions': 'secure_object.capability_consumption',
  'secure-object-erasure-requests': 'secure_object.erasure_request',
  'secure-object-erasure-tombstones': 'secure_object.erasure_tombstone',
  'outbox-events': 'core.outbox',
  'retention-holds': 'core.retention_hold',
  roles: 'org.role',
  'external-identities': 'org.external_identity',
  'project-memberships': 'org.project_membership',
  'document-parses': 'content.document_parse',
  'document-atoms': 'content.document_atom',
  'initiative-projects': 'work.initiative_project',
  milestones: 'work.milestone',
  'project-events': 'work.project_event',
  'work-packages': 'work.work_package',
  'work-orders': 'work.work_order',
  'work-order-scopes': 'work.work_order_scope',
  'work-order-amendments': 'work.work_order_amendment',
  deliverables: 'work.deliverable',
  'deliverable-retired-attributes': 'work.deliverable_retired_attribute',
  'work-executions': 'work.work_execution',
  'deliverable-submissions': 'work.deliverable_submission',
  'acceptance-records': 'work.acceptance_record',
  'acceptance-items': 'work.acceptance_item',
  'work-lists': 'work.work_list',
  'work-items': 'work.work_item',
  invoices: 'finance.invoice',
  'invoice-lines': 'finance.invoice_line',
  payments: 'finance.payment',
  'payment-allocations': 'finance.payment_allocation',
  'product-systems': 'product.product_system',
  'configuration-items': 'product.configuration_item',
  'interface-contracts': 'product.interface_contract',
  'interface-conformances': 'product.interface_conformance',
  'physical-bindings': 'product.physical_binding',
  baselines: 'product.baseline',
  releases: 'product.release',
  'baseline-items': 'product.baseline_item',
  'release-items': 'product.release_item',
  effectivities: 'product.effectivity',
  'decision-alternatives': 'engineering.decision_alternative',
  'change-items': 'engineering.change_item',
  requirements: 'engineering.requirement',
  risks: 'engineering.risk',
  tests: 'engineering.test',
  'risk-controls': 'engineering.risk_control',
  'test-definitions': 'engineering.test_definition',
  'test-executions': 'engineering.test_execution',
  'test-execution-equipment': 'engineering.test_execution_equipment',
  'verification-links': 'engineering.verification_link',
  observations: 'content.observation',
  'federated-sources': 'quality.federated_source',
  'federated-references': 'quality.federated_reference',
  'federated-links': 'quality.federated_link',
  nonconformities: 'quality.nonconformity',
  capas: 'quality.capa',
  'capa-nonconformities': 'quality.capa_nonconformity',
  suppliers: 'quality.supplier',
  'supplier-qualifications': 'quality.supplier_qualification',
  equipment: 'quality.equipment',
  calibrations: 'quality.calibration',
  complaints: 'quality.complaint',
  'training-requirements': 'quality.training_requirement',
  'training-records': 'quality.training_record',
} as const satisfies Readonly<Record<string, string>>;

export const IMPORT_TARGETS: Readonly<Record<string, string>> = PRESERVATION_IMPORT_TARGETS;

/** Tables intentionally reconstructed or discarded rather than imported as authority. */
export const PRESERVATION_TABLE_EXCLUSIONS = {
  'public.schema_migrations':
    'deployment-local dbmate version ledger: canonical import targets an already migrated ' +
    'database and retains its own software versions; the operational PostgreSQL dump carries ' +
    'the source ledger for same-release recovery',
  'registry.*': 'deterministic ontology seed carried in ontology/registry.json',
  'search.document': 'derived search projection rebuilt from authoritative records',
  'retrieval.band_version':
    'derived cache-invalidation counter (§64A); band membership is re-derived from core.object ' +
    'on every mask build, and a missing row reads as version 0 until the next band-moving write',
  'core.audit_chain_head': 'derived global append cursor rebuilt from verified audit history',
  'core.migration030_rollback_state': 'path-local migration rollback metadata, not authority',
  'content.compiler_runtime_lease': 'ephemeral worker lease, invalid after restore',
  'content.document_basis_classifier_lease': 'ephemeral classifier lease, invalid after restore',
  'core.context_seal_key':
    'transaction-scoped seal key; a restore needs a key, not this one, and makes a fresh one',
  'retrieval.embed_pending':
    'derived embedding queue (§64A); enqueueing every object again rebuilds it, and a lost row ' +
    'delays one embedding without disclosing anything',
  // Transient observations (§64B, ADR 0029, KF-SAS-RQ-220). The export's retention is unbounded,
  // so carrying any of these would keep them forever by the back door. Held to this list by
  // tests/conformance/transient-observations.test.ts.
  'search.recorded_query': 'transient observation (§64B): a query somebody ran; expires in 90 days',
  'search.demand_contribution':
    'transient observation (§64B): which pseudonymous askers were counted; expires in 90 days',
  'search.asker_key': 'transient observation (§64B): the pseudonym key; rotates every 90 days',
  'retrieval.disclosure':
    'transient observation (§64B): digests of served semantic answers; expire in 90 days',
  'search.context_disclosure':
    'transient observation (§64B): what each context-source retrieval and read disclosed to an ' +
    'agent, or refused, as digests; expires in 90 days',
  'search.identification_refusal':
    'transient observation (§64B): a context-source or search request kf-attestor refused before ' +
    'a principal was bound, under the asker pseudonym; expires in 90 days',
  'core.principal_attestation':
    'transient proof a person was present (20260924001000): digests only, expired within 60 s, ' +
    'never evidence of an act — the action and audit rows are',
  'org.declared_agent':
    'deployment trust configuration (ADR 0035, 20260925100000): which OAuth clients of THIS ' +
    "deployment's realm may act for people. A restore target has its own realm and its owner " +
    'declares its own agents; the participation each act recorded travels in actions.json. Kept ' +
    'out also so that a format-2 archive written before it existed still verifies and restores',
  'core.push_destination':
    "a person's urgent-push destination, sealed to THIS deployment's notifier key " +
    '(20261011500000): a restore target holds its own key and cannot open it, and a capability ' +
    'does not belong in an archive of unbounded retention. The act that set it travels sealed in ' +
    'actions.json and the operational backup carries the table; on a new deployment a person ' +
    'sets it again',
  'org.agent_delegation':
    "a person's offline grant for the hosted MCP server, sealed to THIS deployment's kf-mcp key " +
    '(KF-ADR-0047, 20261224230000): a restore target has its own realm and key and can neither ' +
    'open it nor refresh it, and a credential does not belong in an archive of unbounded ' +
    'retention. The operational backup carries the table; on a new deployment a person connects ' +
    'their assistant again',
  'org.agent_connection':
    "a person's assistant connection (KF-ADR-0047, 20261224230000): a name, a context and the " +
    'hash of a token, meaningless without the delegation it follows (above). What an assistant ' +
    'did travels in actions.json, attributed to its person with the agent recorded',
  'core.write_guard_exemption':
    'schema configuration written by migration 20260925011000 and pinned by its test; a restore ' +
    'into a migrated database already holds it',
  'content.master_record_input_exemption':
    'schema configuration written by migration 20260926110100 and pinned by its test; a restore ' +
    'into a migrated database already holds it',
  'content.master_record_currency':
    'transient observation (§64B): a compilation found a claim current as of a snapshot of THIS ' +
    'server; meaningless after a restore, and expires in 7 days',
  'content.master_record_input_write':
    'transient observation (§64B): which transactions of THIS server wrote a master-record input; ' +
    'meaningless after a restore, and expires in 30 days',
} as const;
