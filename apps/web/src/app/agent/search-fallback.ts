import { searchWords } from '@kf/agent';
import type { SearchRequest, SearchResponse } from '../../lib/api';
import type { AnswerEntry, SearchEntry, SearchFallback } from './state';

/**
 * When Ask has no written answer to give, the records search finds for the question.
 *
 * Two cases: no model is set up here, so none is asked; or a model was asked and gave no grounded
 * answer (it found nothing, was refused, or cited what it was not given). Either way the person
 * gets what the Search page gives for the question's words — `GET /search` as the person, through
 * the same client and contract (`getSearchResults`), so it shows only what they may read, links
 * each record, and carries the API's withheld count unchanged (ADR 0037). Nothing is searched,
 * filtered or counted here.
 *
 * The words searched are `searchWords(question)`: the question less the words that only ask it,
 * because a question typed as a sentence can match nothing (`@kf/agent` search-words.ts measures
 * why). The in-app agent searches the same words, so an answer's withheld count and this one agree.
 *
 * What the chat keeps is short: the conversation is sent back with every question, so it holds
 * the first `FALLBACK_SHOWN` results of the list the Search page reads first, the totals and the
 * notices, and links to the Search page for the rest.
 */

/** The Search page's default page size, so the order is the one the Search link shows. */
export const FALLBACK_SEARCH_LIMIT = 50;
/** How many results the chat shows before its link to the Search page; as many as Home shows. */
export const FALLBACK_SHOWN = 6;

/**
 * The response the chat keeps: the fused list cut to `shown`; the lists the preview does not read
 * (word matches, related by meaning, near misses) emptied, with the totals and notices kept. It is
 * for `SearchPreview` with the "Search by meaning" switch on, which is the only way Ask shows it.
 */
export function previewOf(response: SearchResponse, shown = FALLBACK_SHOWN): SearchResponse {
  return {
    ranked: { ranking: response.ranked.ranking, hits: response.ranked.hits.slice(0, shown) },
    lexical: {
      ranking: response.lexical.ranking,
      total: response.lexical.total,
      complete: response.lexical.total === 0,
      hits: [],
    },
    ...(response.semantic === undefined
      ? {}
      : { semantic: { ranking: response.semantic.ranking, hits: [] } }),
    withheld: response.withheld,
    withheldCount: response.withheldCount,
    hits: [],
  };
}

/** Search's records for `question`, as `search` (the Search page's) finds them for the person. */
export async function searchFallback(
  search: (request: SearchRequest) => Promise<SearchResponse>,
  question: string,
): Promise<SearchFallback> {
  const words = searchWords(question);
  try {
    const response = await search({ text: words, limit: FALLBACK_SEARCH_LIMIT });
    return { words, results: previewOf(response) };
  } catch {
    // Said in the chat as "search isn't working right now", as Home says it.
    return { words, results: null };
  }
}

/**
 * One question's reply: with no model, search's records alone; with one, its answer, and search's
 * records beside it whenever that answer is not a grounded one.
 */
export async function answerOrSearch(
  question: string,
  deps: {
    readonly modelConfigured: boolean;
    readonly answer: () => Promise<AnswerEntry>;
    readonly search: (request: SearchRequest) => Promise<SearchResponse>;
  },
): Promise<AnswerEntry | SearchEntry> {
  if (!deps.modelConfigured) {
    return { kind: 'search', fallback: await searchFallback(deps.search, question) };
  }
  const entry = await deps.answer();
  if (entry.status === 'answered') return entry;
  return { ...entry, search: await searchFallback(deps.search, question) };
}
