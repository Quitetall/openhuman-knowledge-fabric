import type { FastifyInstance } from 'fastify';
import { DEFAULT_REASON_REQUIRED, OBJECT_HISTORY_SQL } from '@kf/actions';
import { readGranted, readGrantedSubset } from '@kf/authorization';
import { bindPrincipal, PrincipalRefused, withTransaction, type Pool, type Tx } from '@kf/database';
import { projectProgress } from '@kf/work-control';
import { refuseUnidentified } from './auth.js';
import type { Caller, IdentifyCaller } from './contracts.js';

interface ReadRouteOptions {
  readonly pool: Pool;
  readonly identify: IdentifyCaller;
}

export function registerReadRoutes(app: FastifyInstance, options: ReadRouteOptions): void {
  registerProjectReadRoute(app, options);
  registerAvailableActionsRoute(app, options);
  registerHistoryRoute(app, options);
}

async function identifyCaller(
  identify: IdentifyCaller,
  headers: Record<string, unknown>,
): Promise<Caller> {
  return identify({ headers });
}

/** Bind the caller; false when the database refuses them this scope, which reads as 404. */
async function setAccessContext(tx: Tx, caller: Caller): Promise<boolean> {
  try {
    await bindPrincipal(tx, caller);
    return true;
  } catch (error: unknown) {
    if (error instanceof PrincipalRefused) return false;
    throw error;
  }
}

/**
 * Bind the caller and ask the read gate (ADR 0027, KF-SAS-RQ-039): true only when row-level
 * security shows the object AND a live grant reaches it. Row security alone answers "cleared
 * for", not "granted": a person with clearance and no grant would otherwise learn a project's
 * title, an object's history, or merely that it exists. Every "no" reads as 404, whichever it was.
 */
async function bindAndGranted(tx: Tx, caller: Caller, objectId: string): Promise<boolean> {
  return (await setAccessContext(tx, caller)) && readGranted(tx, caller, objectId);
}

function registerProjectReadRoute(app: FastifyInstance, options: ReadRouteOptions): void {
  app.get<{ Params: { id: string } }>('/projects/:id', async (request, reply) => {
    let caller: Caller;
    try {
      caller = await identifyCaller(options.identify, request.headers as Record<string, unknown>);
    } catch (err: unknown) {
      return refuseUnidentified(reply, err);
    }

    return withTransaction(options.pool, async (tx) => {
      if (!(await bindAndGranted(tx, caller, request.params.id))) {
        return reply.code(404).send({ error: 'not_found' });
      }
      const project = await tx.maybeOne<Record<string, unknown>>(
        `select o.id, o.enterprise_id, o.title, o.lifecycle_state, o.row_version,
                p.project_code, p.objective, p.sponsor_id, p.started_on, p.target_completion
           from core.object o
           join work.initiative_project p on p.id = o.id
          where o.id = $1`,
        [request.params.id],
      );
      if (project === undefined) return reply.code(404).send({ error: 'not_found' });

      const packages = await tx.query<{ id: string } & Record<string, unknown>>(
        `select o.id, o.title, o.lifecycle_state, wp.sequence_no, wp.acceptance_criterion
           from work.work_package wp
           join core.object o on o.id = wp.id
          where wp.project_id = $1 order by wp.sequence_no`,
        [request.params.id],
      );

      return reply.send({
        ...project,
        // A grant on the project reaches the project; each package is its own object and is
        // listed only where a grant reaches it too.
        packages: await readGrantedSubset(tx, caller, packages),
        progress: await projectProgress(tx, request.params.id),
      });
    });
  });
}

function registerAvailableActionsRoute(app: FastifyInstance, options: ReadRouteOptions): void {
  app.get<{ Params: { id: string } }>('/objects/:id/available-actions', async (request, reply) => {
    let caller: Caller;
    try {
      caller = await identifyCaller(options.identify, request.headers as Record<string, unknown>);
    } catch (err: unknown) {
      return refuseUnidentified(reply, err);
    }

    return withTransaction(options.pool, async (tx) => {
      if (!(await bindAndGranted(tx, caller, request.params.id))) {
        return reply.code(404).send({ error: 'not_found' });
      }
      const object = await tx.maybeOne<{ object_type: string; lifecycle_state: string }>(
        'select object_type, lifecycle_state from core.object where id = $1',
        [request.params.id],
      );
      if (object === undefined) return reply.code(404).send({ error: 'not_found' });

      const transitions = await tx.query<{ action_id: string; to_state: string }>(
        `select t.action_id, t.to_state
           from registry.state_transition t
          where t.object_type = $1 and t.from_state = $2
          order by t.action_id, t.to_state`,
        [object.object_type, object.lifecycle_state],
      );

      const byAction = new Map<string, string[]>();
      for (const transition of transitions) {
        byAction.set(transition.action_id, [
          ...(byAction.get(transition.action_id) ?? []),
          transition.to_state,
        ]);
      }

      return reply.send({
        objectId: request.params.id,
        objectType: object.object_type,
        state: object.lifecycle_state,
        actions: [...byAction.entries()].map(([actionType, toStates]) => ({
          actionType,
          toStates,
          requiresChoice: toStates.length > 1,
          reasonRequired: DEFAULT_REASON_REQUIRED.includes(actionType),
        })),
      });
    });
  });
}

function registerHistoryRoute(app: FastifyInstance, options: ReadRouteOptions): void {
  app.get<{ Params: { id: string } }>('/objects/:id/history', async (request, reply) => {
    let caller: Caller;
    try {
      caller = await identifyCaller(options.identify, request.headers as Record<string, unknown>);
    } catch (err: unknown) {
      return refuseUnidentified(reply, err);
    }

    return withTransaction(options.pool, async (tx) => {
      // The gate answers false for an object the session cannot see, so it is the visibility
      // check as well as the grant check.
      if (!(await bindAndGranted(tx, caller, request.params.id))) {
        return reply.code(404).send({ error: 'not_found' });
      }

      const events = await tx.query<Record<string, unknown>>(OBJECT_HISTORY_SQL, [
        request.params.id,
      ]);
      // Who acted, by name, as far as the reader's row security lets them read the person: a
      // page shows "Audrey Lescure", never an id. An actor the reader cannot read stays null.
      const names = new Map(
        (
          await tx.query<{ id: string; display_name: string }>(
            `select /* history.actor-names */ id::text, display_name
               from org.person where id = any($1::uuid[])`,
            [[...new Set(events.map((e) => String(e['actor_id'])))]],
          )
        ).map((row) => [row.id, row.display_name]),
      );
      return reply.send({
        objectId: request.params.id,
        events: events.map((e) => ({ ...e, actor_name: names.get(String(e['actor_id'])) ?? null })),
      });
    });
  });
}
