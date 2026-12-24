/**
 * The Object View — one page for every object type.
 *
 * It renders a projection Result: the record itself, then everything that touches it in
 * either direction, from the same engine that sections the master record. Nothing here is
 * type-specific; a new object type appears on this page the moment it is in the ontology.
 * History is a facet read from the audit chain; whether the reader may verify it is read live
 * (`GET /objects/:id/verification`) and offered as one click, or explained in words.
 *
 * No editable field: every change is a named action elsewhere.
 */

import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import {
  get,
  ApiError,
  ARTIFACT_TEXT_LIMIT_BYTES,
  artifactDerivation,
  artifactFile,
  fileKind,
  getArtifactText,
  getParsedText,
  isPlainText,
  parseObjectView,
  refreshObjectView,
  type Caller,
  type ObjectView,
} from '../../../lib/api';
import { readRecord, recordMetadata } from '../../../lib/record-read';
import { webCaller } from '../../../lib/session';
import { loadObjectView } from './object-view-load';
import { ObjectViewContent } from './object-view-content';
import type { ArtifactPanelData, ArtifactTextOutcome } from './artifact-panel';
import { getRecordStanding } from '../../../lib/api/record-standing';
import { verifyFromRecord } from '../../components/record-verify-action';
import { verifyOutcome } from '../../components/record-verify-outcome';

/**
 * The file panel for an artifact: its own retained version, the extraction pair around it, and
 * the text to show inline — the extracted text of an original, or a text artifact's own bytes.
 * The text is read through the API's source route as this viewer; a refusal there is shown as
 * a refusal, never papered over with the projection's metadata.
 */
async function artifactPanelData(view: ObjectView, caller: Caller): Promise<ArtifactPanelData> {
  const file = artifactFile(view.subject);
  const derivation = artifactDerivation(view);
  const textId =
    derivation.extractedTextId ??
    (file !== undefined && isPlainText(file.mediaType) ? view.subject.objectId : undefined);
  if (textId === undefined) {
    // No extracted-text record and not text itself: the text the parser read when the file was
    // added, if any. Only for a file whose kind the parser reads; a photo has no text to ask for.
    // A failed read shows nothing rather than a claim either way.
    const kind = file === undefined ? undefined : fileKind(file.mediaType);
    const parsed =
      kind === 'pdf' || kind === 'document'
        ? await getParsedText(view.subject.objectId, caller).catch(() => undefined)
        : undefined;
    return {
      derivation,
      ...(file === undefined ? {} : { file }),
      ...(parsed === undefined ? {} : { parsed }),
    };
  }
  let text: ArtifactTextOutcome;
  try {
    const read = await getArtifactText(textId, caller);
    text = { kind: 'shown', artifactId: textId, limitBytes: ARTIFACT_TEXT_LIMIT_BYTES, ...read };
  } catch (error: unknown) {
    text = {
      kind: 'unavailable',
      artifactId: textId,
      // Plain words, never the API's own message (SAS §24B).
      reason:
        error instanceof ApiError && error.isRefusal
          ? 'you can’t see it.'
          : 'it couldn’t be loaded just now.',
    };
  }
  return { derivation, text, ...(file === undefined ? {} : { file }) };
}

/**
 * The view, read once per request for the tab title and the page alike. A malformed, unknown or
 * withheld id is a 404; any other failure is thrown to error.tsx (lib/record-read.ts).
 */
const readObjectView = cache(async (id: string) =>
  readRecord(id, async () => {
    const caller = await webCaller(`/objects/${id}`);
    // A stale master record is refreshed without a click only when this request is the person's
    // own navigation (object-view-load.ts); a cross-site link still gets the button.
    const outcome = await loadObjectView(
      await headers(),
      () => get(`/objects/${encodeURIComponent(id)}`, caller, parseObjectView),
      () => refreshObjectView(id, caller),
    );
    if (outcome.kind === 'failed') throw outcome.error;
    return { caller, outcome };
  }),
);

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return recordMetadata('Record', async () => {
    const { outcome } = await readObjectView(id);
    return outcome.kind === 'view' ? outcome.view.subject.title : undefined;
  });
}

export default async function ObjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ verify?: string | string[] }>;
}) {
  const { id } = await params;
  const { caller, outcome } = await readObjectView(id);
  if (outcome.kind === 'stale') {
    // Compiling the record is an act recorded as this person, so it happens only when they
    // ask: this request did not come from them, and a GET is what any site can send them to.
    async function refresh(): Promise<void> {
      'use server';
      await refreshObjectView(id, await webCaller(`/objects/${id}`));
      redirect(`/objects/${encodeURIComponent(id)}`);
    }
    return (
      <main style={{ maxWidth: '52rem', margin: '0 auto', padding: '3rem 1.5rem' }}>
        <h1 style={{ fontSize: '1.25rem' }}>Your master record is out of date</h1>
        <p role="status" className="kf-status kf-status-neutral">
          Records you can see have changed since your master record was last compiled. Refreshing it
          is recorded as an action taken by you.
        </p>
        <form action={refresh}>
          <button type="submit">Refresh my master record and view this object</button>
        </form>
      </main>
    );
  }
  const view: ObjectView = outcome.view;
  const artifact =
    view.subject.objectType === 'artifact' ? await artifactPanelData(view, caller) : undefined;

  // Read live, not from the projection, so the button names the version the act will check; a
  // failed read offers no button and says so.
  const standing = await getRecordStanding(id, caller).catch(() => undefined);
  const verified = verifyOutcome((await searchParams).verify);
  return (
    <ObjectViewContent
      view={view}
      {...(artifact === undefined ? {} : { artifact })}
      verify={{
        standing,
        action: verifyFromRecord,
        ...(verified === undefined ? {} : { outcome: verified }),
      }}
    />
  );
}
