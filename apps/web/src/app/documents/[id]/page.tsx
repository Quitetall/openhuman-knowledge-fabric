import type { Metadata } from 'next';
import { cache } from 'react';
import { formatState } from '@kf/ui';
import {
  ApiError,
  get,
  parseDocumentDetail,
  parseDocumentWorkspace,
  type DocumentWorkspace,
} from '../../../lib/api';
import { readRecord, recordMetadata } from '../../../lib/record-read';
import { webCaller } from '../../../lib/session';
import { ActionPanel } from '../../components/action-panel';
import { Badge } from '../../components/badge';
import { DocumentWorkbench } from './document-workbench';

/**
 * The document, read once per request for the tab title and the page alike. A malformed, unknown
 * or withheld id is a 404; any other failure is thrown to error.tsx (lib/record-read.ts).
 */
const readDocument = cache(async (id: string) =>
  readRecord(id, async () => {
    const caller = await webCaller(`/documents/${id}`);
    const document = await get(`/documents/${encodeURIComponent(id)}`, caller, parseDocumentDetail);
    return { caller, document };
  }),
);

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return recordMetadata('Document', async () => (await readDocument(id)).document.title);
}

export default async function DocumentPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ id: string }>;
  readonly searchParams: Promise<{ refused?: string }>;
}) {
  const { id } = await params;
  const { refused } = await searchParams;
  const { caller, document } = await readDocument(id);
  let workspace: DocumentWorkspace = { status: 'unavailable' };
  let workspaceError: string | undefined;
  try {
    workspace = await get(
      `/documents/${encodeURIComponent(id)}/workbench`,
      caller,
      parseDocumentWorkspace,
    );
  } catch (error: unknown) {
    workspaceError =
      error instanceof ApiError
        ? `Workbench projection unavailable (${error.code}).`
        : 'Workbench projection unavailable.';
  }
  // No typed document-to-training-run binding exists yet. Inventing one in UI would create a
  // second provenance model. Run metrics remain visible only from their authoritative run view.
  const metrics = { status: 'unbound' as const, metrics: [] as const };

  return (
    <main style={{ maxWidth: '76rem', margin: '0 auto', padding: '2.5rem 1.5rem 5rem' }}>
      <p className="kf-muted" style={{ margin: 0 }}>
        {document.documentNumber} · {document.revision}
      </p>
      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <h1 style={{ margin: '0.2rem 0', fontSize: '2rem' }}>{document.title}</h1>
        <Badge state={document.lifecycleState} />
      </div>
      <p className="kf-muted" style={{ marginTop: 'calc(var(--kf-space) * 0.25)' }}>
        {formatState(document.documentClass)} · owned by {formatState(document.owningRole)}
      </p>
      <section style={{ maxWidth: '52rem', marginTop: '1.5rem' }}>
        <h2 style={{ fontSize: '1.1rem' }}>Source provenance</h2>
        <p
          style={{
            margin: 0,
            fontFamily: 'var(--font-mono, monospace)',
            overflowWrap: 'anywhere',
          }}
        >
          {document.sha256 ?? 'unavailable'}
        </p>
      </section>

      <DocumentWorkbench
        document={document}
        workspace={workspace}
        workspaceError={workspaceError}
        metrics={metrics}
      />

      <section style={{ maxWidth: '52rem', marginTop: '3rem' }}>
        <h2 style={{ fontSize: '1.1rem' }}>Lifecycle</h2>
        {refused === undefined ? null : (
          <p role="alert" aria-live="assertive" className="kf-status kf-status-error">
            <strong>Refused.</strong> {refused}
          </p>
        )}
        <ActionPanel
          objectId={document.id}
          path={`/documents/${document.id}`}
          state={document.lifecycleState}
          rowVersion={document.rowVersion}
          blockedActionTypes={[
            'approve_controlled_document',
            'make_document_effective',
            'accept_document_compilation',
            'publish_document_view',
          ]}
        />
      </section>
    </main>
  );
}
