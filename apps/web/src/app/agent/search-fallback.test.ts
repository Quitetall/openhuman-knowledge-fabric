/**
 * Ask with no written answer shows what search finds (search-fallback.ts).
 *
 * The search is a fake that records what it was asked and answers as `GET /search` does: the
 * records the person may read and how many matching records they may not. What these tests hold is
 * this side of that seam — which words are searched, that the API's results and withheld count
 * reach the page unchanged, and that no model is asked when none is set up. What the engine finds
 * for the words is SQL, measured against the Véracier fixture in `@kf/agent` search-words.ts.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RankedSearchHit, SearchRequest, SearchResponse } from '../../lib/api';
import { UNVERIFIED_LABEL } from '../../lib/api/verification.js';
import { answerOrSearch, FALLBACK_SHOWN, previewOf } from './search-fallback';
import { SearchFallbackView } from './search-fallback-view';
import type { AnswerEntry } from './state';

// A static render never calls the server action; the stub keeps its server-only imports out.
vi.mock('./actions', () => ({ chat: vi.fn() }));
const { Answer } = await import('./agent-chat');

const QUESTION = 'What is the status of the AV-3000 programme?';
const LEXICAL = 'kf.lexical.idf_coverage(floor=0.5)+phrase+partial_identifier.v2';

function hit(n: number): RankedSearchHit {
  return {
    objectId: `0190000${String(n)}-0000-7000-8000-000000000001`,
    objectType: 'document',
    title: `AV-3000 programme record ${String(n)}`,
    lifecycleState: 'active',
    classification: 'internal',
    rank: n,
    score: 1 / (60 + n),
    lexical: { rank: n, matchedBy: 'full_text' },
    verification: { verified: false, label: UNVERIFIED_LABEL },
  };
}

/** `GET /search` as the API answers it here: lexical only, 24 readable, 4 withheld. */
function searchResponse(): SearchResponse {
  const hits = Array.from({ length: 24 }, (_, i) => hit(i + 1));
  return {
    ranked: { ranking: LEXICAL, hits },
    lexical: { ranking: LEXICAL, total: 24, complete: true, hits: [] },
    withheld: [{ reasonClass: 'semantic_ranking_unavailable', reason: 'engine unavailable' }],
    withheldCount: 4,
    hits: [],
  };
}

/** The Search page's search, faked: every request it was given, and the answer above. */
function fakeSearch() {
  const requests: SearchRequest[] = [];
  return {
    requests,
    search: async (request: SearchRequest): Promise<SearchResponse> => {
      requests.push(request);
      return searchResponse();
    },
  };
}

function refusedAnswer(): AnswerEntry {
  return {
    kind: 'answer',
    status: 'refused',
    text: null,
    backend: null,
    refusal: {
      rule: 'KF-ROUTE-004',
      message:
        'This question touches confidential records, which only a model on this computer may ' +
        'read, and none is running here.',
    },
    citations: [],
    consulted: [],
    withheldCount: 4,
    semanticRanking: false,
    notes: ['Read as you: no in-app agent client is configured on this deployment'],
    classification: 'confidential',
    guide: null,
    seal: 'sealed',
  };
}

/** What a person reads: the markup's text, without its tags and attributes. */
const textOf = (html: string): string => html.replace(/<[^>]*>/g, ' ');

const neverAsked = () => Promise.reject(new Error('a model was asked where none is set up'));

describe('Ask with no model set up', () => {
  it('asks no model, and searches the question’s words as the Search page does', async () => {
    const { requests, search } = fakeSearch();
    const answer = vi.fn(neverAsked);
    const entry = await answerOrSearch(QUESTION, { modelConfigured: false, answer, search });
    expect(answer).not.toHaveBeenCalled();
    // The words, not the sentence: "status" alone matched no record on the fixture.
    expect(requests).toEqual([{ text: 'AV-3000 programme', limit: 50 }]);
    expect(entry.kind).toBe('search');
  });

  it('shows the records search found, linked, and passes the withheld count through', async () => {
    const { search } = fakeSearch();
    const entry = await answerOrSearch(QUESTION, {
      modelConfigured: false,
      answer: neverAsked,
      search,
    });
    if (entry.kind !== 'search') throw new Error('expected search results');
    expect(entry.fallback.results?.withheldCount).toBe(4);
    const html = renderToStaticMarkup(
      createElement(SearchFallbackView, {
        fallback: entry.fallback,
        reason: 'no_model',
        headingId: 'ask-results-1',
      }),
    );
    expect(html).toContain(
      'Written answers aren’t set up here yet — here are the records that match your question.',
    );
    for (let n = 1; n <= FALLBACK_SHOWN; n += 1) {
      expect(html).toContain(`AV-3000 programme record ${String(n)}<`);
      expect(html).toContain(`href="/objects/${hit(n).objectId}"`);
    }
    expect(html).not.toContain(`AV-3000 programme record ${String(FALLBACK_SHOWN + 1)}<`);
    // ADR 0037's count, as the API gave it, said the way the Search page says it.
    expect(html).toContain('data-withheld-count="4"');
    expect(html).toContain('4 more matching records exist that you don’t have access to');
    // The way to the rest is the Search page, for the same words.
    expect(html).toContain('href="/search?q=AV-3000+programme"');
    // No code, requirement or deployment term in what a person reads.
    expect(textOf(html)).not.toMatch(/KF-|SAS|deployment|agent client/);
  });

  it('says so when search fails, rather than showing nothing', async () => {
    const entry = await answerOrSearch(QUESTION, {
      modelConfigured: false,
      answer: neverAsked,
      search: () => Promise.reject(new Error('api_unreachable')),
    });
    if (entry.kind !== 'search') throw new Error('expected search results');
    expect(entry.fallback).toEqual({ words: 'AV-3000 programme', results: null });
    const html = renderToStaticMarkup(
      createElement(SearchFallbackView, {
        fallback: entry.fallback,
        reason: 'no_model',
        headingId: 'h',
      }),
    );
    expect(html).toContain('search isn’t working right now');
  });
});

describe('Ask with a model that gives no grounded answer', () => {
  it('keeps the answer, adds search’s records, and keeps codes and notes folded', async () => {
    const { requests, search } = fakeSearch();
    const entry = await answerOrSearch(QUESTION, {
      modelConfigured: true,
      answer: async () => refusedAnswer(),
      search,
    });
    if (entry.kind !== 'answer') throw new Error('expected an answer');
    expect(requests).toHaveLength(1);
    const html = renderToStaticMarkup(createElement(Answer, { entry, headingId: 'ask-results-1' }));
    expect(html).toContain('There’s no written answer this time — here are the records');
    expect(html).toContain('AV-3000 programme record 1<');
    // The withheld count is stated once: by search's notice, for the same words.
    expect(html).toContain('data-withheld-count="4"');
    expect(html).not.toContain('data-testid="withheld"');
    // The refusal is said in words; its code and the notes are behind "More about this answer".
    const at = html.indexOf('<summary>More about this answer</summary>');
    expect(at).toBeGreaterThan(0);
    const [shown, folded] = [html.slice(0, at), html.slice(at)];
    expect(shown).toContain('only a model on this computer may read');
    expect(textOf(shown)).not.toMatch(/KF-|deployment/);
    expect(folded).toContain('Code: KF-ROUTE-004');
    expect(folded).toContain('no in-app agent client is configured');
  });

  it('still states a withheld count of 0, which search’s notices leave unsaid', async () => {
    const entry = await answerOrSearch(QUESTION, {
      modelConfigured: true,
      answer: async () => ({ ...refusedAnswer(), withheldCount: 0 }),
      search: async () => ({ ...searchResponse(), withheldCount: 0 }),
    });
    if (entry.kind !== 'answer') throw new Error('expected an answer');
    const html = renderToStaticMarkup(createElement(Answer, { entry, headingId: 'h' }));
    expect(html).not.toContain('data-withheld-count');
    expect(textOf(html)).toMatch(/Withheld:\s+0\s+matching records/);
  });

  it('a grounded answer is shown as it is, and nothing is searched for it', async () => {
    const { requests, search } = fakeSearch();
    const { citations, consulted, withheldCount, classification, guide, seal } = refusedAnswer();
    const answered: AnswerEntry = {
      kind: 'answer',
      status: 'answered',
      text: 'On track [1].',
      backend: { kind: 'on_host', name: 'LAMU on this host (test)' },
      citations,
      consulted,
      withheldCount,
      semanticRanking: true,
      notes: [],
      classification,
      guide,
      seal,
    };
    const entry = await answerOrSearch(QUESTION, {
      modelConfigured: true,
      answer: async () => answered,
      search,
    });
    expect(requests).toHaveLength(0);
    expect(entry).toBe(answered);
  });
});

describe('previewOf keeps what the chat shows and nothing heavier', () => {
  it('cuts the fused list, keeps the totals and notices, and drops the other lists', () => {
    const preview = previewOf(searchResponse(), 3);
    expect(preview.ranked.hits.map((h) => h.rank)).toEqual([1, 2, 3]);
    expect(preview.lexical).toMatchObject({ total: 24, hits: [] });
    expect(preview.withheldCount).toBe(4);
    expect(preview.withheld).toHaveLength(1);
    expect(preview.nearMisses).toBeUndefined();
  });
});
