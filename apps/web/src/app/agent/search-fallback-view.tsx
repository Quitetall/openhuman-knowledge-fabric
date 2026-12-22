import { SearchPreview } from '../search/search-results';
import type { SearchFallback } from './state';

/**
 * Ask's reply when there is no written answer (`search-fallback.ts`): one plain sentence, then the
 * records search finds for the question in the Search page's short form — the results the person
 * may read, each a link, the count of matching records they may not see, and the way to the rest.
 * No code, requirement or deployment term is said here; a refusal's code stays with the answer.
 */

export type FallbackReason = 'no_model' | 'no_answer';

/** The sentence before the records, true to why there is no answer and to what search found. */
export function fallbackSentence(
  reason: FallbackReason,
  found: 'records' | 'nothing' | 'failed',
): string {
  const opening =
    reason === 'no_model'
      ? 'Written answers aren’t set up here yet'
      : 'There’s no written answer this time';
  if (found === 'records') return `${opening} — here are the records that match your question.`;
  if (found === 'failed') {
    return `${opening}, and search isn’t working right now. Try again in a minute.`;
  }
  return `${opening}.`;
}

export function SearchFallbackView({
  fallback,
  reason,
  headingId,
}: {
  readonly fallback: SearchFallback;
  readonly reason: FallbackReason;
  /** Unique on the page: a conversation can hold several of these. */
  readonly headingId: string;
}) {
  const { results, words } = fallback;
  const found =
    results === null ? 'failed' : results.ranked.hits.length > 0 ? 'records' : 'nothing';
  return (
    <section className="kf-agent-search" data-ask="search-fallback" data-fallback-reason={reason}>
      <p role="status" className="kf-status kf-status-neutral">
        {fallbackSentence(reason, found)}
      </p>
      {results === null ? null : (
        <>
          <p className="kf-muted" data-search-words={words}>
            Searched for: {words}
          </p>
          <SearchPreview response={results} query={words} headingId={headingId} />
        </>
      )}
    </section>
  );
}
