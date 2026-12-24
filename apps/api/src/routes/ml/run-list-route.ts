import type { FastifyInstance } from 'fastify';
import { AttestorUnavailable, IdentityRejected } from '@kf/authorization';
import { bindPrincipal, withTransaction } from '@kf/database';
import { CallerRejected, refuseUnidentified } from '../actions.js';
import type { MlRoutesOptions } from '../ml.js';
import { MlSchemaUnavailable, requireMlSchema } from '../../schema-contract.js';

/** How many runs one answer lists, newest first; the page says when there are more. */
export const ML_RUN_LIST_LIMIT = 50;

export interface MlRunListItem {
  readonly authorityId: string;
  readonly revisionId: string;
  readonly recordedAt: string;
}

/**
 * `GET /ml/runs` — the training runs whose lineage the caller may read, newest first, as the
 * external references the run's own page is addressed by (`/ml/runs/:authorityId/revisions/
 * :revisionId`). Before it, the web page asked a person to type both references from memory, and
 * a page that can only be used by someone who already knows the answer is a dead end.
 *
 * Privacy-minimal, as the run projection is: the external references and when the lineage was
 * recorded, nothing else, and never the registry's internal ids. Row security decides which runs
 * are listed; a run the caller cannot read is not counted either.
 */
export function registerRunListRoute(app: FastifyInstance, options: MlRoutesOptions): void {
  app.get('/ml/runs', async (request, reply) => {
    let caller;
    try {
      caller = await options.identify({ headers: request.headers as Record<string, unknown> });
    } catch (error: unknown) {
      if (
        error instanceof CallerRejected ||
        error instanceof IdentityRejected ||
        error instanceof AttestorUnavailable
      ) {
        return refuseUnidentified(reply, error);
      }
      request.log.error({ err: error }, 'ML run list caller identification failed');
      return reply.code(500).send({ error: 'internal_error', requestId: request.id });
    }
    try {
      const rows = await withTransaction(options.pool, async (tx) => {
        await tx.query('set transaction isolation level repeatable read, read only');
        await bindPrincipal(tx, caller);
        await requireMlSchema(tx);
        return tx.query<{ authority_id: string; revision_id: string; recorded_at: Date }>(
          `/* ml.run-list */
           select run_ref.authority_id, run_ref.revision_id, lineage.recorded_at
             from ml.run_lineage lineage
             join ml.aggregate_reference run_ref on run_ref.id = lineage.run_ref_id
            where run_ref.aggregate_kind = 'run'
            order by lineage.recorded_at desc, run_ref.authority_id, run_ref.revision_id
            limit $1`,
          [ML_RUN_LIST_LIMIT + 1],
        );
      });
      const runs: MlRunListItem[] = rows.slice(0, ML_RUN_LIST_LIMIT).map((row) => ({
        authorityId: row.authority_id,
        revisionId: row.revision_id,
        recordedAt: new Date(row.recorded_at).toISOString(),
      }));
      return reply
        .header('cache-control', 'private, no-store')
        .send({ format: 'kf-ml-run-list-v1', runs, more: rows.length > ML_RUN_LIST_LIMIT });
    } catch (error: unknown) {
      if (error instanceof MlSchemaUnavailable) {
        return reply.code(503).send({ error: 'ml_schema_unavailable' });
      }
      request.log.error({ err: error }, 'ML run list failed');
      return reply.code(500).send({ error: 'internal_error', requestId: request.id });
    }
  });
}
