/**
 * The file behind an artifact, on its Object View: what it is, the photo or voice note itself
 * when it is one, how to open it, and the text read from it — extracted into its own record, or
 * read by the parser when the file was added — or a plain statement that its text was not read.
 *
 * Every byte shown here came through the API's source route under the viewer's own context, the
 * same read a download is; the panel adds no access of its own. Extracted text is labelled as
 * machine output every time it appears, because a reader quoting it as the record would be
 * quoting pdftotext or OCR, not the document that was signed. The media type, digest and revision
 * label are shown only on request, under "File details" (SAS §24B: identifiers on request).
 */

import {
  fileKind,
  fileKindLabel,
  type ArtifactDerivation,
  type ArtifactFile,
  type ObjectView,
  type ParsedText,
} from '../../../lib/api';
import { MediaPreview } from './media-preview';

export type ArtifactTextOutcome =
  | {
      readonly kind: 'shown';
      readonly artifactId: string;
      readonly text: string;
      readonly truncated: boolean;
      readonly limitBytes: number;
    }
  | { readonly kind: 'unavailable'; readonly artifactId: string; readonly reason: string };

export interface ArtifactPanelData {
  readonly file?: ArtifactFile;
  readonly derivation: ArtifactDerivation;
  readonly text?: ArtifactTextOutcome;
  /**
   * What the parser read out of the file when it was added (`GET /objects/:id/text`), asked only
   * when there is no extracted-text record and the file is not plain text itself. Undefined when
   * not asked, or when the answer could not be had.
   */
  readonly parsed?: ParsedText;
}

/** The kinds a browser shows in place: in its own viewer, or in the page itself. */
const OPENABLE_KINDS = new Set(['pdf', 'text', 'photo']);

/** How this version of the file came to be, in words: never the label's raw code. */
export function revisionWords(file: ArtifactFile): string {
  const label = file.revisionLabel;
  const how =
    label === null
      ? 'as received'
      : label.startsWith('extracted:')
        ? 'text extracted by machine'
        : `revision ${label}`;
  return file.versionNo > 1 ? `${how}, version ${String(file.versionNo)}` : how;
}

/** Bytes as the exact count plus a readable size; the exact count is what a checksum covers. */
export function formatSize(bytes: number): string {
  const exact = `${bytes.toLocaleString('en-GB')} bytes`;
  if (bytes < 1024) return exact;
  const units = ['KiB', 'MiB', 'GiB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${exact} (${value.toFixed(1)} ${units[unit]})`;
}

/** Where read or extracted text is shown: wrapped, scrolled within itself, never sideways. */
const TEXT_BOX = {
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  maxHeight: '40rem',
  overflowY: 'auto',
  padding: 'calc(var(--kf-space) * 0.75)',
  border: '1px solid var(--kf-rule)',
  borderRadius: '0.5rem',
  background: 'var(--kf-surface)',
  fontSize: 'var(--kf-size-small)',
} as const;

function titleOf(view: ObjectView, id: string): string {
  const member = view.relationships.find((candidate) => candidate.objectId === id);
  // Never the id: a record the reader cannot name is still a record, not a string of hex.
  return member?.title ?? 'another record';
}

export function ArtifactPanel({
  view,
  data,
}: {
  readonly view: ObjectView;
  readonly data: ArtifactPanelData;
}) {
  const id = view.subject.objectId;
  const encoded = encodeURIComponent(id);
  const { file, derivation, text, parsed } = data;
  const kind = file === undefined ? undefined : fileKind(file.mediaType);
  const kindLabel = file === undefined ? undefined : fileKindLabel(file.mediaType);
  const source = `/documents/${encoded}/source?disposition=inline`;
  const extracted =
    derivation.extractedTextId !== undefined || derivation.extractedFromId !== undefined;
  const originalId =
    derivation.extractedFromId ?? (derivation.extractedTextId === undefined ? undefined : id);
  // A kind whose text the Fabric reads when the file is added, asked and found to have none.
  const unread =
    text === undefined &&
    parsed !== undefined &&
    parsed.text === null &&
    (kind === 'pdf' || kind === 'document');

  return (
    <section aria-labelledby="artifact-file-heading" data-artifact-panel={id}>
      <h2 id="artifact-file-heading" style={{ fontSize: '1rem', marginTop: '2rem' }}>
        File
      </h2>
      {file === undefined || kindLabel === undefined ? (
        <p className="kf-muted">No retained file version is visible for this artifact.</p>
      ) : (
        <>
          {kind === 'photo' || kind === 'voice' ? (
            <MediaPreview kind={kind} src={source} alt={view.subject.title ?? kindLabel} />
          ) : null}
          <p style={{ margin: '0.75rem 0 0' }} data-artifact-file={kind}>
            {kindLabel} · {formatSize(file.sizeBytes)} · {revisionWords(file)}
          </p>
        </>
      )}
      <p style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', margin: '0.75rem 0 0' }}>
        {kind !== undefined && OPENABLE_KINDS.has(kind) ? (
          <a
            href={`/documents/${encoded}/source?disposition=inline`}
            target="_blank"
            rel="noopener noreferrer"
            data-artifact-link="open"
          >
            Open
          </a>
        ) : null}
        <a href={`/documents/${encoded}/source`} data-artifact-link="download">
          Download
        </a>
      </p>

      {derivation.extractedTextId === undefined ? null : (
        <p style={{ margin: '0.75rem 0 0' }} data-artifact-derivation="extracted-text">
          Extracted text:{' '}
          <a href={`/objects/${encodeURIComponent(derivation.extractedTextId)}`}>
            {titleOf(view, derivation.extractedTextId)}
          </a>
        </p>
      )}
      {derivation.extractedFromId === undefined ? null : (
        <p style={{ margin: '0.75rem 0 0' }} data-artifact-derivation="extracted-from">
          Extracted from:{' '}
          <a href={`/objects/${encodeURIComponent(derivation.extractedFromId)}`}>
            {titleOf(view, derivation.extractedFromId)}
          </a>
        </p>
      )}

      {text === undefined ? null : (
        <section aria-labelledby="artifact-text-heading" data-artifact-text={text.kind}>
          <h2 id="artifact-text-heading" style={{ fontSize: '1rem', marginTop: '2rem' }}>
            {extracted ? 'Extracted text' : 'Text'}
          </h2>
          {extracted && originalId !== undefined ? (
            <p role="note" className="kf-status kf-status-warning">
              This text was extracted by machine and may contain errors. The record is the original
              file,{' '}
              <a href={`/objects/${encodeURIComponent(originalId)}`}>
                {originalId === id ? 'this artifact' : titleOf(view, originalId)}
              </a>
              .
            </p>
          ) : null}
          {text.kind === 'unavailable' ? (
            <p role="status" className="kf-status kf-status-neutral">
              The text could not be shown: {text.reason}
            </p>
          ) : (
            <>
              {text.truncated ? (
                <p role="status" className="kf-status kf-status-neutral">
                  Showing the first {Math.round(text.limitBytes / 1024)} KiB. Open or download the
                  text for the rest.
                </p>
              ) : null}
              {text.text === '' ? (
                <p role="status" className="kf-status kf-status-neutral">
                  The text is empty.
                </p>
              ) : null}
              <pre hidden={text.text === ''} style={TEXT_BOX}>
                {text.text}
              </pre>
            </>
          )}
        </section>
      )}

      {text !== undefined || parsed?.text === undefined || parsed.text === null ? null : (
        <section aria-labelledby="artifact-read-heading" data-artifact-text="parsed">
          <h2 id="artifact-read-heading" style={{ fontSize: '1rem', marginTop: '2rem' }}>
            Text read from this file
          </h2>
          <p role="note" className="kf-status kf-status-warning">
            This is the text read out of the file by machine when it was added, and what search
            finds it by. It may contain errors; the record is the file itself.
          </p>
          {parsed.truncated ? (
            <p role="status" className="kf-status kf-status-neutral">
              Showing the beginning only. Open or download the file for the rest.
            </p>
          ) : null}
          <pre style={TEXT_BOX}>{parsed.text}</pre>
        </section>
      )}
      {unread ? (
        <p role="status" className="kf-status kf-status-neutral" data-artifact-text="unread">
          The text in this file couldn’t be read, so search finds it by its name only. Open or
          download it to read it.
        </p>
      ) : null}

      {file === undefined ? null : (
        <details className="kf-explainer" style={{ marginTop: '1rem' }} data-artifact-details="">
          <summary>File details</summary>
          <dl className="kf-fields">
            <dt>Media type</dt>
            <dd>
              <code>{file.mediaType}</code>
            </dd>
            <dt>SHA-256</dt>
            <dd>
              <code style={{ overflowWrap: 'anywhere' }}>{file.sha256}</code>
            </dd>
            <dt>Revision label</dt>
            <dd>{file.revisionLabel === null ? 'none' : <code>{file.revisionLabel}</code>}</dd>
            <dt>Version</dt>
            <dd>{file.versionNo}</dd>
          </dl>
        </details>
      )}
    </section>
  );
}
