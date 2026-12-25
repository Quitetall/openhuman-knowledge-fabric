'use client';

import { useId, useState } from 'react';
import { plainLabel } from '../../../lib/vocabulary';

/** A record a picker offers: what the person sees, and what a gesture names. */
export interface FoundRecord {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly state: string;
  /** The revision a pack would reference it at; empty where it does not matter. */
  readonly revision: string;
}

export type FindOutcome =
  | { readonly status: 'found'; readonly records: readonly FoundRecord[] }
  | { readonly status: 'failed' };

/**
 * Search what the person may read and pick one (ADR 0038; SAS §24B: an identifier is never typed
 * or shown). The search is the person's own, run by `find` — a server action — under their own
 * grants; the page names the pick by its title, and the identifier travels only in what the
 * gesture sends.
 */
export function RecordPicker({
  label,
  action,
  exclude,
  find,
  onPick,
}: {
  readonly label: string;
  readonly action: string;
  readonly exclude: readonly string[];
  readonly find: (text: string) => Promise<FindOutcome>;
  readonly onPick: (found: FoundRecord) => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [found, setFound] = useState<readonly FoundRecord[] | 'failed' | undefined>(undefined);
  const [searching, setSearching] = useState(false);
  const search = async () => {
    setSearching(true);
    try {
      const outcome = await find(text);
      setFound(outcome.status === 'found' ? outcome.records : 'failed');
    } catch {
      setFound('failed');
    } finally {
      setSearching(false);
    }
  };
  const shown = found === undefined || found === 'failed' ? [] : found;
  return (
    <div className="kf-pack-picker" data-picker>
      <label htmlFor={id}>{label}</label>
      <div className="kf-action-controls">
        <input
          id={id}
          className="kf-control"
          type="search"
          value={text}
          placeholder="Words from its name"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void search();
            }
          }}
        />
        <button
          type="button"
          className="kf-button"
          disabled={searching}
          onClick={() => void search()}
        >
          {searching ? 'Searching…' : 'Search'}
        </button>
      </div>
      {found === 'failed' ? (
        <p role="alert" className="kf-footnote">
          The search did not answer. Try again in a moment.
        </p>
      ) : found !== undefined && shown.length === 0 ? (
        <p role="status" className="kf-footnote">
          Nothing you can read matches that.
        </p>
      ) : null}
      {shown.length > 0 ? (
        <ul className="kf-pack-found">
          {shown.map((record) => (
            <li key={record.id} data-found>
              <span>
                {record.title}{' '}
                <span className="kf-footnote">
                  {plainLabel('kind', record.kind)}, {plainLabel('state', record.state)}
                  {record.revision === '' ? '' : `, revision ${record.revision}`}
                </span>
              </span>
              <button
                type="button"
                className="kf-button"
                aria-label={`${exclude.includes(record.id) ? 'Added' : action}: ${record.title}`}
                disabled={exclude.includes(record.id)}
                onClick={() => {
                  onPick(record);
                  setFound(undefined);
                  setText('');
                }}
              >
                {exclude.includes(record.id) ? 'Added' : action}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
