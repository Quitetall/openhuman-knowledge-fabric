import type { FastifyInstance } from 'fastify';
import { setResolvedAccessContext, withTransaction } from '@kf/database';
import {
  deriveMasterRecordSections,
  enumerateRelevanceGraph,
  latestMasterRecord,
  masterRecordItems,
  masterRecordWithholdings,
  type PermissionMember,
} from '@kf/documents';
import { recordVerification } from '@kf/domain';
import { project } from '@kf/projections';
import { projectionMembersOf } from './master-record-members.js';
import { readCurrentMasterRecord } from './current-master-record.js';
import { refuseUnidentified } from '../actions.js';
import { actionRejectionBody } from '../actions/errors.js';
import type { DocumentRoutesOptions } from './contracts.js';

/**
 * API-only master-record read surface. It exposes an already-compiled claim plus its current
 * digest; it does not render HTML or provide management/browser behavior (OW-WAR-0056 scope).
 */
export function registerMasterRecordRoute(
  app: FastifyInstance,
  options: DocumentRoutesOptions,
): void {
  app.post<{
    Body: { readonly idempotencyKey?: unknown; readonly reason?: unknown };
  }>('/master-record/compile', async (request, reply) => {
    let identity;
    try {
      identity = await options.identify({
        headers: request.headers as Record<string, unknown>,
      });
    } catch (error: unknown) {
      return refuseUnidentified(reply, error);
    }
    const body = request.body ?? {};
    if (typeof body.idempotencyKey !== 'string' || body.idempotencyKey.length < 8) {
      return reply.code(400).send({
        error: 'idempotency_key_required',
        message: 'idempotencyKey must be supplied and be at least 8 characters',
      });
    }
    const idempotencyKey = body.idempotencyKey;
    try {
      const result = await withTransaction(options.pool, async (tx) => {
        const result = await options.executeInTransaction(tx, {
          actionType: 'compile_master_record',
          actorId: identity.actorId,
          actingRoleId: identity.actingRoleId,
          organizationId: identity.organizationId,
          maxClassification: identity.maxClassification,
          attestation: identity.attestation,
          targetIds: [identity.actorId],
          idempotencyKey,
          requestId: String(request.id),
          ...(typeof body.reason === 'string' && body.reason.trim() !== ''
            ? { reason: body.reason }
            : {}),
        });
        const record = await latestMasterRecord(tx, identity.actorId, identity.organizationId);
        // A reuse this act recorded: the claim it reused was not the person's latest, so the
        // corpus returned to an earlier state and the document changed (SAS §58).
        const reuse = await tx.maybeOne<{ id: string }>(
          `select /* master-record.compile-reuse */ id from content.master_record_reuse
            where recorded_by_action = $1`,
          [result.actionId],
        );
        return { result, record, reuseRecorded: reuse !== undefined };
      });
      // 201 only when THIS action produced the claim. An unchanged corpus reuses the existing
      // record (ADR 0013): the action is recorded, the claim is not new, and saying "created"
      // would tell the caller a record exists that it already had.
      const made =
        result.record !== undefined &&
        String(result.record['recorded_by_action']) === String(result.result.actionId);
      const created = !result.result.replayed && made;
      // `unchanged`: the claim reused is the one that was already latest, so nothing the master
      // document holds changed and the time it was last put together stays. A reuse of an
      // earlier claim is not unchanged: it is the person's latest again, put together now.
      return reply.code(created ? 201 : 200).send({
        ...result.result,
        reused: !created,
        unchanged: !made && !result.reuseRecorded,
        record: result.record,
      });
    } catch (error: unknown) {
      const refusal = actionRejectionBody(error);
      if (refusal !== undefined) return reply.code(refusal.status).send(refusal.body);
      request.log.error({ err: error }, 'master record compilation failed');
      return reply.code(500).send({ error: 'internal_error', requestId: request.id });
    }
  });

  app.get('/master-record', async (request, reply) => {
    let identity;
    try {
      identity = await options.identify({
        headers: request.headers as Record<string, unknown>,
      });
    } catch (error: unknown) {
      return refuseUnidentified(reply, error);
    }

    try {
      return await withTransaction(options.pool, async (tx) => {
        await setResolvedAccessContext(tx, {
          subjectId: identity.actorId,
          assignmentId: identity.actingRoleId,
          organizationId: identity.organizationId,
          requestedClassification: identity.maxClassification,
          attestation: identity.attestation,
        });
        const reading = await readCurrentMasterRecord(tx, identity);
        if (reading.status === 'missing')
          return reply.code(404).send({ error: 'master_record_not_found' });
        if (reading.status === 'stale')
          return reply.code(409).send({
            error: 'master_record_stale',
            currentCorpusDigest: reading.currentCorpusDigest,
          });
        const { record, manifest, verifications, lastCompiledAt } = reading;
        const withdrawn = Array.isArray(manifest?.withdrawn) ? manifest.withdrawn : [];
        const included = Array.isArray(manifest?.included) ? manifest.included : [];
        // Staleness is a CORPUS question (ADR 0013): is the stored claim still the exact set the
        // person is authorized to see? A change in sectioning is not staleness — sections are
        // derived below against the graph as it is now, so a new edge is visible immediately.
        const currentCorpusDigest = String(record['corpus_digest']);
        const stale = false;
        // Sections come from ONE engine. The `master_sections` definition is the reading this
        // record has always had, now declared in ontology/projections.yaml and evaluated against
        // the relation graph as it is today. Without compiled definitions (a test harness that
        // registers this route alone) the same closure is used directly — same arithmetic.
        const sectionOf = new Map<string, string>();
        let sectionsSummary: Record<string, unknown>;
        const definition = options.projections?.byId('master_sections');
        if (definition !== undefined) {
          const result = project({
            definition,
            parameters: {},
            corpus: {
              personId: identity.actorId,
              organizationId: identity.organizationId,
              corpusDigest: String(record['corpus_digest']),
              members: projectionMembersOf(
                { included: included as PermissionMember[], withdrawn },
                verifications,
              ),
            },
            graph: await enumerateRelevanceGraph(tx),
          });
          for (const section of result.sections) {
            for (const member of section.members) sectionOf.set(member.objectId, section.id);
          }
          sectionsSummary = {
            projection: result.definition,
            projectionDigest: result.projectionDigest,
            sectionCounts: result.measurements.sectionCounts,
            relevantMemberCount: result.measurements.sectionCounts['your_record'] ?? 0,
            organizationViewMemberCount: result.measurements.sectionCounts['org_view'] ?? 0,
            relevanceFanoutByAnchorType: result.measurements.relevanceFanoutByAnchorType,
            relevanceFanoutByPropagationClass:
              result.measurements.relevanceFanoutByPropagationClass,
          };
        } else {
          const sections = await deriveMasterRecordSections(tx, {
            personId: identity.actorId,
            included: included as PermissionMember[],
          });
          for (const member of sections.relevant) sectionOf.set(member.objectId, 'your_record');
          for (const member of sections.organizationView) {
            sectionOf.set(member.objectId, 'org_view');
          }
          sectionsSummary = {
            relevantMemberCount: sections.relevantMemberCount,
            organizationViewMemberCount: sections.organizationViewMemberCount,
            relevanceFanoutByAnchorType: sections.relevanceFanoutByAnchorType,
            relevanceFanoutByPropagationClass: sections.relevanceFanoutByPropagationClass,
          };
        }
        const items = (await masterRecordItems(tx, String(record['id']))).map((item) => ({
          ...item,
          // Derived, not stored. `your_record` is what the relation graph says today.
          section:
            item['item_state'] === 'withdrawn'
              ? 'withdrawn'
              : (sectionOf.get(String(item['object_id'])) ?? 'org_view'),
          // Read live under the reader's row security (KF-SAS-RQ-229). A withdrawn item is one
          // the reader can no longer see, so its verification is not looked up.
          verification:
            (item['item_state'] === 'withdrawn'
              ? undefined
              : verifications.get(String(item['object_id']))) ??
            recordVerification(undefined, { visible: false }),
        }));
        const withholdings = await masterRecordWithholdings(tx, String(record['id']));
        return reply.send({
          ...record,
          // When the record was last put together: the newest compilation, which inserted this
          // claim or reused it (SAS §58). `compiled_at` above is the claim's own.
          lastCompiledAt,
          stale,
          currentCorpusDigest,
          sections: sectionsSummary,
          items,
          withholdings,
        });
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : '';
      if (code === '42501' || code === 'P0001' || /classification|clearance/i.test(message)) {
        return reply.code(403).send({ error: 'classification_not_granted' });
      }
      throw error;
    }
  });
}
