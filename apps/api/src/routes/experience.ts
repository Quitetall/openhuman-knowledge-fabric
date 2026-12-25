/**
 * The experience's reads (ADR 0040; SAS §24B): the dashboard, the living organization overview,
 * the master-document page, and the organization's role presets.
 *
 *   GET /dashboard         one layout for everyone, every panel under the reader's grants (RQ-262)
 *   GET /overview          the living organization overview as this reader may read it (RQ-268);
 *                          404 when no grant reaches the overview record, which says nothing
 *                          about whether one exists
 *   GET /master-document   the reader's scope compiled as one document, overview first when in
 *                          scope (RQ-267; KF-ADR-0045): the outline by subject and part;
 *                          `?subject=<key>&part=<id>&after=<object id>&limit=<n>` pages one part;
 *                          `?type=<object type>&from=<n>` pages the catalogue an over-budget claim
 *                          reads as; `&since=<instant>` marks what changed since the reader's cursor
 *   GET /master-document/export?format=markdown|pdf&base=<origin>[&since=<instant>]
 *                          the whole document as one file; 413 when it is over the outline's
 *                          budget, refused rather than cut short
 *   GET /roles             every role in the vocabulary with the organization's preset of it and
 *                          the roles it includes, as far as the reader can see their scopes
 *                          (RQ-269), each scope with its title where the reader may read it
 *   GET /roles/changes     which of the four acts that change a preset (`grant_role_scope`,
 *                          `revoke_role_scope`, `include_role`, `exclude_role`) this reader may
 *                          perform now (`kf-role-preset-changes-v1`): the dispatcher's own
 *                          preflight of each, as this caller, on the organization
 *
 * Every one binds the caller as a principal and reads under that binding. None writes: compiling
 * the master record is `POST /master-record/compile`, an act, which the master-document page asks
 * for with a click, and a preset changes only by one of its four acts through
 * `POST /actions/:actionType`. A passing preflight confers nothing (KF-SAS-RQ-061): the act is
 * decided again when it is dispatched. An agent acting for the person is offered none of them.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ActionRejected, type TransactionalActionPreflight } from '@kf/actions';
import { listRolePresets, reaches, readCoverage } from '@kf/authorization';
import {
  PrincipalRefused,
  setResolvedAccessContext,
  withTransaction,
  type Pool,
  type Tx,
} from '@kf/database';
import {
  isExportLinkBase,
  MASTER_DOCUMENT_EXPORT_FORMATS,
  MasterDocumentPdfRefused,
  PdfRenderSlots,
  readOrganizationOverview,
  renderMasterDocumentMarkdown,
  renderMasterDocumentPdf,
  type MasterDocumentExportFormat,
  type MasterDocumentReading,
} from '@kf/documents';
import { createFabricTransactionalPreflight } from '@kf/orchestrator';
import type { ProjectionDefinitionSet } from '@kf/projections';
import { refuseUnidentified, type Caller, type IdentifyCaller } from './actions.js';
import { readDashboard } from './experience/dashboard.js';
import { MASTER_DOCUMENT_PAGE_LIMIT, readMasterDocument } from './experience/master-document.js';
import { readableExtractionSources, titleList } from './record-titles.js';

export interface ExperienceRoutesOptions {
  readonly pool: Pool;
  readonly identify: IdentifyCaller;
  /** The compiled projection definitions; without them the overview is never in scope. */
  readonly projections?: ProjectionDefinitionSet;
  /** The dispatcher's read-only rehearsal, for `GET /roles/changes`; the fabric's own when absent. */
  readonly preflight?: TransactionalActionPreflight;
}

export const ROLE_PRESET_CHANGES_FORMAT = 'kf-role-preset-changes-v1' as const;

/** Each gesture on the Roles page, and the act that performs it. */
const ROLE_PRESET_GESTURES = {
  grant: 'grant_role_scope',
  revoke: 'revoke_role_scope',
  include: 'include_role',
  exclude: 'exclude_role',
} as const;

/**
 * A reason for a rehearsal only. Preflight checks that a reason is present; nothing rehearsed is
 * recorded, so this text is never stored as anybody's reason.
 */
const REHEARSAL_REASON = 'rehearsal: may this reader change a role preset';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OBJECT_TYPE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * A reader's cursor: an instant, as the web keeps it (KF-ADR-0045 decision 6). Not before 2000,
 * and not more than five minutes ahead of this clock; answered in its canonical form.
 */
function parseSince(value: string): string | undefined {
  if (value.length > 40 || !/^\d{4}-\d{2}-\d{2}T[0-9:.]+(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return undefined;
  }
  const at = Date.parse(value);
  if (!Number.isFinite(at) || at < Date.UTC(2000, 0, 1) || at > Date.now() + 5 * 60_000) {
    return undefined;
  }
  return new Date(at).toISOString();
}

function refusalOf(error: unknown): { status: number; body: Record<string, unknown> } | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  if (code === '42501' || /classification|clearance/i.test(message)) {
    return { status: 403, body: { error: 'classification_not_granted' } };
  }
  return undefined;
}

/**
 * PDFs made at once by this process: one per person, two in all. Each is a pandoc and a pdflatex
 * under a 1 GiB address-space cap, in a unit capped at 3 GiB (deploy/systemd/kf-api.service).
 */
const PDF_SLOTS = new PdfRenderSlots(2);

function isReading(value: unknown): value is MasterDocumentReading {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { format?: unknown }).format === 'kf-master-document-v2'
  );
}

async function asReader<T>(
  options: ExperienceRoutesOptions,
  request: FastifyRequest,
  reply: FastifyReply,
  read: (tx: Tx, caller: Caller) => Promise<T>,
): Promise<FastifyReply | T> {
  let caller: Caller;
  try {
    caller = await options.identify({ headers: request.headers as Record<string, unknown> });
  } catch (error: unknown) {
    return refuseUnidentified(reply, error);
  }
  try {
    return await withTransaction(options.pool, async (tx) => {
      await setResolvedAccessContext(tx, {
        subjectId: caller.actorId,
        assignmentId: caller.actingRoleId,
        organizationId: caller.organizationId,
        requestedClassification: caller.maxClassification,
        attestation: caller.attestation,
      });
      return read(tx, caller);
    });
  } catch (error: unknown) {
    const refusal = refusalOf(error);
    if (refusal !== undefined) return reply.code(refusal.status).send(refusal.body);
    throw error;
  }
}

export function registerExperienceRoutes(
  app: FastifyInstance,
  options: ExperienceRoutesOptions,
): void {
  app.get('/dashboard', async (request, reply) =>
    asReader(options, request, reply, async (tx, caller) =>
      reply
        .header('cache-control', 'private, no-store')
        .send(await readDashboard(tx, caller, options.projections)),
    ),
  );

  app.get('/overview', async (request, reply) =>
    asReader(options, request, reply, async (tx, caller) => {
      const definition = options.projections?.byId('organization_overview');
      const answer =
        definition === undefined
          ? ({ status: 'not_in_scope' } as const)
          : await readOrganizationOverview(
              tx,
              { personId: caller.actorId, organizationId: caller.organizationId },
              definition,
            );
      if (answer.status !== 'ready') return reply.code(404).send({ error: 'not_found' });
      return reply.header('cache-control', 'private, no-store').send(answer);
    }),
  );

  app.get<{
    Querystring: {
      type?: string;
      subject?: string;
      part?: string;
      after?: string;
      from?: string;
      limit?: string;
      since?: string;
    };
  }>('/master-document', async (request, reply) => {
    const { type, subject, part, after, from, limit, since } = request.query;
    const invalid = (message: string) =>
      reply.code(400).send({ error: 'invalid_parameter', message });
    if (type !== undefined && !OBJECT_TYPE.test(type)) {
      return invalid('type is an object type');
    }
    if (subject !== undefined && subject !== 'organization' && !UUID.test(subject)) {
      return invalid('subject is organization or an object id');
    }
    if (part !== undefined && !OBJECT_TYPE.test(part)) {
      return invalid('part is a part of the master document');
    }
    if ((subject === undefined) !== (part === undefined)) {
      return invalid('subject and part page one part of one subject: name both');
    }
    if (type !== undefined && subject !== undefined) {
      return invalid('type pages the catalogue, subject and part the outline: name one');
    }
    if (after !== undefined && (!UUID.test(after) || part === undefined)) {
      return invalid('after is an object id, and pages one part: name it with subject and part');
    }
    if (from !== undefined && (!/^\d{1,9}$/.test(from) || type === undefined)) {
      return invalid('from is a position, and pages one kind of the catalogue: name it with type');
    }
    const cursor = since === undefined ? undefined : parseSince(since);
    if (since !== undefined && cursor === undefined) {
      return invalid('since is an instant, ISO 8601, not in the future');
    }
    const size = limit === undefined ? undefined : Number(limit);
    if (
      size !== undefined &&
      (!Number.isInteger(size) || size < 1 || size > MASTER_DOCUMENT_PAGE_LIMIT)
    ) {
      return invalid(`limit is 1 to ${String(MASTER_DOCUMENT_PAGE_LIMIT)}`);
    }
    return asReader(options, request, reply, async (tx, caller) =>
      reply.header('cache-control', 'private, no-store').send(
        await readMasterDocument(tx, caller, options.projections, {
          ...(type === undefined ? {} : { objectType: type }),
          ...(subject === undefined ? {} : { subject }),
          ...(part === undefined ? {} : { part }),
          ...(after === undefined ? {} : { after }),
          ...(from === undefined ? {} : { from: Number(from) }),
          ...(size === undefined ? {} : { limit: size }),
          ...(cursor === undefined ? {} : { since: cursor }),
        }),
      ),
    );
  });

  // The whole document as one file (KF-ADR-0045 decision 7). Read in one transaction, rendered
  // after it: a PDF takes seconds, and no transaction is held open for pandoc.
  app.get<{ Querystring: { format?: string; base?: string; since?: string } }>(
    '/master-document/export',
    async (request, reply) => {
      const { format, base, since } = request.query;
      if (!(MASTER_DOCUMENT_EXPORT_FORMATS as readonly unknown[]).includes(format)) {
        return reply
          .code(400)
          .send({ error: 'invalid_parameter', message: 'format is markdown or pdf' });
      }
      if (base === undefined || !isExportLinkBase(base)) {
        return reply.code(400).send({
          error: 'invalid_parameter',
          message: 'base is the origin the links point below: scheme, host and port',
        });
      }
      const cursor = since === undefined ? undefined : parseSince(since);
      if (since !== undefined && cursor === undefined) {
        return reply.code(400).send({
          error: 'invalid_parameter',
          message: 'since is an instant, ISO 8601, not in the future',
        });
      }
      let release: (() => void) | undefined;
      try {
        const read = await asReader(options, request, reply, async (tx, caller) => {
          if (format === 'pdf') {
            release = PDF_SLOTS.take(`${caller.organizationId}:${caller.actorId}`);
            if (release === undefined) throw new MasterDocumentPdfRefused('busy');
          }
          return readMasterDocument(tx, caller, options.projections, {
            whole: true,
            ...(cursor === undefined ? {} : { since: cursor }),
          });
        });
        return await exportReading(reply, read, format as MasterDocumentExportFormat, base);
      } catch (error: unknown) {
        if (!(error instanceof MasterDocumentPdfRefused)) throw error;
        // The reason and pandoc's exit code only: what LaTeX printed is never read or logged.
        request.log.warn({ reason: error.reason, exit: error.exit }, 'master document PDF refused');
        if (error.reason === 'busy') {
          return reply.code(503).header('retry-after', '15').send({
            error: 'busy',
            message: 'A PDF of your master document is already being made. Try again shortly.',
          });
        }
        return reply.code(500).send({
          error: 'pdf_failed',
          message: 'The PDF could not be made. The Markdown download holds the same document.',
        });
      } finally {
        release?.();
      }
    },
  );

  const preflight = options.preflight ?? createFabricTransactionalPreflight();

  /**
   * Whether the dispatcher's own preflight passes `actionType` on the organization for this caller
   * (role held, attestation, act-grant coverage of the organization, the act's qualification gate).
   * Every preset act must target the organization itself (role-presets.ts), so that is the target
   * rehearsed; the payload is the act's own business, decided when it is dispatched. A refusal is
   * `false`, whichever check refused; anything else is a fault and stays one. Each rehearsal has
   * its own transaction, because a refusal the database raises ends the one it was raised in.
   */
  const rehearse = async (
    caller: Caller,
    requestId: string,
    actionType: string,
  ): Promise<boolean> => {
    if (caller.agent !== undefined) return false;
    try {
      await withTransaction(options.pool, (tx) =>
        preflight(tx, {
          actionType,
          actorId: caller.actorId,
          actingRoleId: caller.actingRoleId,
          organizationId: caller.organizationId,
          maxClassification: caller.maxClassification,
          attestation: caller.attestation,
          targetIds: [caller.organizationId],
          payload: {},
          reason: REHEARSAL_REASON,
          idempotencyKey: `kf-role-preset-rehearsal-${randomUUID()}`,
          requestId,
        }),
      );
      return true;
    } catch (error: unknown) {
      if (error instanceof ActionRejected || error instanceof PrincipalRefused) return false;
      throw error;
    }
  };

  app.get('/roles/changes', async (request, reply) => {
    let caller: Caller;
    try {
      caller = await options.identify({ headers: request.headers as Record<string, unknown> });
    } catch (error: unknown) {
      return refuseUnidentified(reply, error);
    }
    const requestId = String(request.id);
    const answer: Record<string, { available: boolean }> = {};
    // One after another: four short transactions, not four connections at once.
    for (const [gesture, actionType] of Object.entries(ROLE_PRESET_GESTURES)) {
      answer[gesture] = { available: await rehearse(caller, requestId, actionType) };
    }
    return reply
      .header('cache-control', 'private, no-store')
      .send({ format: ROLE_PRESET_CHANGES_FORMAT, ...answer });
  });

  app.get('/roles', async (request, reply) =>
    asReader(options, request, reply, async (tx, caller) => {
      const roles = await listRolePresets(tx, caller.organizationId);
      // Each scope by its title, as far as the reader may read the record: a page names what a
      // role reaches in words, and a scope the reader cannot read stays unnamed (null), never
      // guessed and never its id. Row security on core.object admits the whole organization up to
      // the reader's clearance, so a title is given only where one of their grants reaches it.
      // The title is the one search shows (record-titles.ts), so a record picked by its title on
      // the Roles page is listed under that title once given: an extracted text as "Text of" its
      // file where the reader may read the file, a stored file path in words.
      const scopeIds = [
        ...new Set(
          roles.flatMap((role) =>
            role.templates.filter((t) => !t.organizationWide).map((t) => t.scopeObjectId),
          ),
        ),
      ];
      const titles = new Map<string, string>();
      if (scopeIds.length > 0) {
        const coverage = await readCoverage(tx, caller);
        const rows = await tx.query<{ id: string; title: string; classification: string }>(
          `select /* roles.scope-titles */ id::text, title, classification
             from core.object where id = any($1::uuid[])`,
          [scopeIds],
        );
        const reached = rows.filter((row) =>
          reaches(coverage, { id: row.id, classification: row.classification }),
        );
        const sources = await readableExtractionSources(
          tx,
          reached.map((row) => row.id),
          (id, classification) => reaches(coverage, { id, classification }),
        );
        // One scope at a time: each is named on its own, never folded into another scope.
        for (const row of reached) {
          titles.set(row.id, titleList([row], (r) => r.id, sources)[0]!.displayTitle);
        }
      }
      return reply.header('cache-control', 'private, no-store').send({
        format: 'kf-role-presets-v1',
        organizationId: caller.organizationId,
        roles: roles.map((role) => ({
          ...role,
          templates: role.templates.map((template) => ({
            ...template,
            scopeTitle: template.organizationWide
              ? null
              : (titles.get(template.scopeObjectId) ?? null),
          })),
        })),
      });
    }),
  );
}

/** A whole reading as one file, or why not. */
async function exportReading(
  reply: FastifyReply,
  read: FastifyReply | MasterDocumentReading,
  kind: MasterDocumentExportFormat,
  base: string,
): Promise<FastifyReply> {
  if (!isReading(read)) return read;
  if (read.claim.status !== 'compiled') {
    return reply.code(409).send({
      error: 'not_compiled',
      message: 'the master document has not been put together yet',
    });
  }
  if (read.outline?.status !== 'ready') {
    return reply.code(413).send({
      error: 'too_large',
      message:
        'the master document is larger than it can be exported whole; it is refused, not cut short',
    });
  }
  const markdown = renderMasterDocumentMarkdown(read, { linkBase: base });
  const stamp = read.asOf.slice(0, 10);
  const bytes =
    kind === 'markdown'
      ? Buffer.from(markdown, 'utf8')
      : (await renderMasterDocumentPdf(markdown)).bytes;
  return reply
    .header('cache-control', 'private, no-store')
    .header('x-content-type-options', 'nosniff')
    .header(
      'content-type',
      kind === 'markdown' ? 'text/markdown; charset=utf-8' : 'application/pdf',
    )
    .header(
      'content-disposition',
      `attachment; filename="master-document-${stamp}.${kind === 'markdown' ? 'md' : 'pdf'}"`,
    )
    .send(bytes);
}
