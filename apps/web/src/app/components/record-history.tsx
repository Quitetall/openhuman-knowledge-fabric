import type { ObjectView } from '../../lib/api';
import { actSentence } from '../../lib/vocabulary';
import { DateTime } from './date-time';

/** Who acted, when the API could not name them to this reader. Never their id. */
export const UNNAMED_ACTOR = 'Someone';

/**
 * A record's history as sentences — "Farida Benziane verified it · 24 Dec 2026" — the same on
 * every record page. Who acted is named as the reader may read them, and is "Someone" otherwise;
 * act codes and ids are on the page only under its technical details.
 */
export function RecordHistory({ events }: { readonly events: ObjectView['history'] }) {
  if (events.length === 0) return <p className="kf-muted">No recorded actions.</p>;
  return (
    <ol className="kf-statements" data-history="">
      {events.map((event) => (
        <li key={event.seq} className="kf-statement">
          {actSentence(event.action_type, event.actor_name ?? UNNAMED_ACTOR)} ·{' '}
          <DateTime iso={event.recorded_at} />
          {event.reason === null ? null : <span className="kf-muted"> — {event.reason}</span>}
        </li>
      ))}
    </ol>
  );
}
