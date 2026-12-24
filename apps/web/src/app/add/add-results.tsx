import Link from 'next/link';
import { rowSentence, summary, TEXT_UNREADABLE, type AddRow } from './result';

/** A size a person reads: bytes below a kilobyte, then KB and MB. */
export function readableSize(bytes: number): string {
  if (bytes < 1024) return `${bytes.toLocaleString('en-GB')} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024).toLocaleString('en-GB')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const MARK: Readonly<Record<AddRow['state']['status'], string>> = {
  waiting: '·',
  adding: '…',
  added: '✓',
  existing: '=',
  refused: '✕',
};

/**
 * Every file of the run, one row each, from the moment it is chosen to its answer: waiting,
 * adding, added (with a link to its record), already here (with a link to the record that already
 * holds those bytes), or not added with the reason in plain words. Told apart by a mark, a word and
 * a border, not by colour alone. The API's code sits on the row as `data-refusal`, never in its
 * text; the folder path is shown because two files of one name in two folders are two rows.
 */
export function AddResults({
  rows,
  onRemove,
}: {
  readonly rows: readonly AddRow[];
  /** Offered while nothing has been sent: take a file off the list. */
  readonly onRemove?: (key: string) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="kf-add-results" aria-labelledby="add-results-heading">
      <h2
        id="add-results-heading"
        className="kf-results-heading"
        data-add-summary=""
        aria-live="polite"
      >
        {summary(rows)}
      </h2>
      <ul className="kf-add-list" aria-label="Files">
        {rows.map((row) => {
          const { state } = row;
          const link =
            state.status === 'added' || state.status === 'existing' ? (
              <Link href={`/objects/${encodeURIComponent(state.artifactId)}`}>
                {state.status === 'existing' ? 'Open the record' : 'Open it'}
              </Link>
            ) : null;
          return (
            <li
              key={row.key}
              className={`kf-add-item${state.status === 'refused' ? ' kf-add-refused' : ''}`}
              data-add-status={state.status}
              data-add-path={row.path}
              {...(state.status === 'refused' ? { 'data-refusal': state.code } : {})}
              {...(state.status === 'added' && state.text !== undefined
                ? { 'data-text': state.text }
                : {})}
            >
              <span className="kf-add-mark" aria-hidden="true">
                {MARK[state.status]}
              </span>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <strong>{row.path}</strong>{' '}
                <span className="kf-muted">({readableSize(row.sizeBytes)})</span>{' '}
                {rowSentence(state)} {link}
                {state.status === 'added' && state.text === 'unreadable' ? (
                  <span className="kf-muted"> {TEXT_UNREADABLE}</span>
                ) : null}
                {state.status === 'added' ? (
                  <span className="kf-muted"> · Not yet checked by anyone.</span>
                ) : null}
                {onRemove !== undefined && state.status === 'waiting' ? (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="kf-link-button"
                      onClick={() => onRemove(row.key)}
                    >
                      Remove
                    </button>
                  </>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
