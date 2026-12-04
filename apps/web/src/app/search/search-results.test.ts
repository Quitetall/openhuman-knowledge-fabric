import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SearchResponse } from '../../lib/api';
import { UNVERIFIED_LABEL } from '../../lib/api/verification.js';
import { SearchPreview, SearchResults, withheldCountSentence } from './search-results.js';

const unverified = { verified: false, label: UNVERIFIED_LABEL } as const;
const LEXICAL = 'kf.lexical.idf_coverage(floor=0.5)+phrase+partial_identifier.v2';
const FUSED = `kf.fused.rrf.v1(k=60; ${LEXICAL}; lamu.embed.bge-m3.v1)`;
const SEMANTIC = 'lamu.embed.bge-m3.v1';

const exact = {
  objectId: 'exact-1',
  objectType: 'decision_record',
  title: 'Exact match record',
  lifecycleState: 'accepted',
  classification: 'internal',
  rank: 0.9,
  matchedBy: 'full_text' as const,
  verification: unverified,
};
const related = {
  objectId: 'related-1',
  objectType: 'decision_record',
  title: 'Related by meaning record',
  lifecycleState: 'accepted',
  classification: 'internal',
  rank: 1,
  score: 0.8,
  verification: unverified,
};
const adjacent = { ...related, objectId: 'near-1', title: 'Near miss record', rank: 51 };

const fusedExact = {
  ...exact,
  rank: 1,
  score: 1 / 61 + 1 / 62,
  lexical: { rank: 1, matchedBy: 'full_text' as const },
  semantic: { rank: 2 },
};
const fusedRelated = { ...related, rank: 2, score: 1 / 61, semantic: { rank: 1 } };

function response(extra: Partial<SearchResponse> = {}): SearchResponse {
  return {
    ranked: { ranking: FUSED, hits: [fusedExact, fusedRelated] },
    lexical: { ranking: LEXICAL, total: 1, complete: true, hits: [exact] },
    withheld: [],
    withheldCount: 0,
    hits: [exact],
    ...extra,
  };
}

function render(value: SearchResponse, nearMissesRequested = false, meaning = true): string {
  return renderToStaticMarkup(
    createElement(SearchResults, { response: value, nearMissesRequested, limit: 50, meaning }),
  );
}

/** The markup of one list, by its data-list attribute. */
function list(html: string, name: string): string {
  const start = html.indexOf(`data-list="${name}"`);
  if (start < 0) return '';
  const end = html.indexOf('</section>', start);
  return html.slice(start, end);
}

describe('the search page renders the composed answer, not just the hits', () => {
  it('links every hit, including types without a dossier page, to where it can be read', () => {
    const html = render(response());
    expect(html).toContain('href="/objects/exact-1"');
  });

  it('leads with the one fused list, naming the fusion and where each ranking placed a result', () => {
    const html = render(response({ semantic: { ranking: SEMANTIC, hits: [related] } }));
    const ranked = list(html, 'ranked');
    expect(ranked).toContain(FUSED);
    expect(ranked).toContain('Exact match record');
    expect(ranked).toContain('Word match #1 · Related by meaning #2');
    expect(ranked).toContain('Related by meaning record');
    expect(ranked).toContain('Related by meaning #1');
    expect(ranked).not.toContain('Word match #1 · Related by meaning #1');
    // The fused list comes before either source list.
    expect(html.indexOf('data-list="ranked"')).toBeLessThan(html.indexOf('data-list="lexical"'));
    expect(html.indexOf('data-list="ranked"')).toBeLessThan(html.indexOf('data-list="semantic"'));
  });

  it('shows the lexical and semantic lists apart, each with its ranking name', () => {
    const html = render(response({ semantic: { ranking: SEMANTIC, hits: [related] } }));
    const lexical = list(html, 'lexical');
    const semantic = list(html, 'semantic');
    expect(lexical).toContain(LEXICAL);
    expect(lexical).toContain('Exact match record');
    expect(lexical).not.toContain('Related by meaning record');
    expect(semantic).toContain(SEMANTIC);
    expect(semantic).toContain('Related by meaning record');
    expect(semantic).not.toContain('Exact match record');
  });

  it('shows near misses only when requested, labelled with their scoring function', () => {
    const nearMisses = {
      label: 'near_miss',
      scoringFunction: `kf.near-miss.rank-window.v1(${SEMANTIC}; ranks 51-100)`,
      hits: [adjacent],
    };
    const withThem = response({ semantic: { ranking: SEMANTIC, hits: [related] }, nearMisses });
    expect(list(render(withThem), 'near-misses')).toBe('');
    const shown = list(render(withThem, true), 'near-misses');
    expect(shown).toContain('Near misses');
    expect(shown).toContain('near_miss');
    expect(shown).toContain('kf.near-miss.rank-window.v1');
    expect(shown).toContain('Near miss record');
    expect(list(render(withThem, true), 'semantic')).not.toContain('Near miss record');
  });

  it('states the withheld count in ADR 0037 terms, in plain words, and nothing when there is none', () => {
    const html = render(response({ withheldCount: 2 }));
    expect(html).toContain('data-withheld-count="2"');
    expect(html).toContain('2 more matching records exist that you don’t have access to');
    expect(html).toContain('Records marked above what you can see are never counted.');
    expect(render(response())).not.toContain('data-withheld-count');
    expect(withheldCountSentence(1)).toMatch(/^1 more matching record exists that you don’t/);
    // A rule, not decoration: never inside a fold.
    const at = html.indexOf('data-withheld-count');
    expect(html.lastIndexOf('<details', at)).toBe(-1);
  });

  it('shows each result as a card: title, kind, state, verification, date and a passage', () => {
    const dated = {
      ...fusedExact,
      updatedAt: '2026-10-03T09:15:00.000Z',
      excerpt: 'The torque on bench 2 drifted by four percent.',
    };
    const html = render(response({ ranked: { ranking: FUSED, hits: [dated] } }));
    const card = list(html, 'ranked');
    expect(card).toContain('Exact match record');
    expect(card).toContain('Decision record');
    expect(card).toContain('accepted');
    expect(card).toContain('data-state="unverified"');
    expect(card).toContain('Updated 3 Oct 2026');
    expect(card).toContain('The torque on bench 2 drifted by four percent.');
    expect(card).toContain('Everyone in the company');
  });

  it('keeps the ranking formula inside the folded "How this was ranked", never above the results', () => {
    const html = render(response({ semantic: { ranking: SEMANTIC, hits: [related] } }));
    const formula = html.indexOf(FUSED);
    const fold = html.lastIndexOf('<details', formula);
    expect(fold).toBeGreaterThan(-1);
    expect(html.slice(fold, formula)).toContain('How this was ranked');
    expect(html.indexOf('Exact match record')).toBeLessThan(fold);
  });

  it('says the semantic ranking is unavailable, with the reason, when the engine could not rank', () => {
    const html = render(
      response({
        withheld: [
          {
            reasonClass: 'semantic_ranking_unavailable',
            reason: 'no retrieval engine is configured',
          },
        ],
      }),
    );
    const semantic = list(html, 'semantic');
    expect(semantic).toContain('Semantic ranking unavailable: no retrieval engine is configured');
    expect(semantic).toContain('data-withholding="semantic_ranking_unavailable"');
    expect(list(html, 'lexical')).toContain('Exact match record');
    // And at the top, over the one list, so nobody reads word matches as the whole answer.
    expect(list(html, 'ranked')).toContain(
      'Semantic ranking unavailable: no retrieval engine is configured. These results are word matches only.',
    );
  });
});

const UNAVAILABLE_NOTICE =
  'Search by meaning isn’t available right now — showing exact-word matches.';
const engineDown = {
  withheld: [
    { reasonClass: 'semantic_ranking_unavailable', reason: 'no retrieval engine is configured' },
  ],
};

describe('the "Search by meaning" switch', () => {
  it('off: leads with the word matches alone, and shows nothing found by meaning', () => {
    const html = render(
      response({ semantic: { ranking: SEMANTIC, hits: [related] } }),
      false,
      false,
    );
    expect(html).toContain('data-meaning="off"');
    expect(list(html, 'ranked')).toBe('');
    expect(list(html, 'semantic')).toBe('');
    const lexical = list(html, 'lexical');
    expect(lexical).toContain('1 result with your exact words');
    expect(lexical).toContain('Exact match record');
    expect(html).not.toContain('Related by meaning record');
    expect(html).not.toContain(SEMANTIC);
  });

  it('on, with the engine down: says so in plain words above the results', () => {
    const html = render(response(engineDown));
    const notice = html.indexOf(UNAVAILABLE_NOTICE);
    expect(notice).toBeGreaterThan(-1);
    expect(notice).toBeLessThan(html.indexOf('data-list="ranked"'));
    // A rule, not decoration: never inside a fold.
    expect(html.lastIndexOf('<details', notice)).toBe(-1);
  });

  it('off, with the engine down: nothing to apologise for, the person asked for exact words', () => {
    expect(render(response(engineDown), false, false)).not.toContain(UNAVAILABLE_NOTICE);
  });

  it('keeps the same withheld count beside either list, and never inside a fold', () => {
    for (const meaning of [true, false]) {
      const html = render(response({ withheldCount: 4 }), false, meaning);
      expect(html).toContain('data-withheld-count="4"');
      expect(html).toContain('4 more matching records exist that you don’t have access to');
      expect(html.lastIndexOf('<details', html.indexOf('data-withheld-count'))).toBe(-1);
    }
    expect(render(response(), false, false)).not.toContain('data-withheld-count');
  });

  it('on Home: the preview follows the switch and its link keeps it', () => {
    const value = response({ semantic: { ranking: SEMANTIC, hits: [related] } });
    const on = renderToStaticMarkup(createElement(SearchPreview, { response: value, query: 'q' }));
    expect(on).toContain('Related by meaning record');
    expect(on).toContain('href="/search?q=q"');
    const off = renderToStaticMarkup(
      createElement(SearchPreview, { response: value, query: 'q', meaning: false }),
    );
    expect(off).toContain('Exact match record');
    expect(off).not.toContain('Related by meaning record');
    expect(off).toContain('href="/search?q=q&amp;meaning=off"');
    const down = renderToStaticMarkup(
      createElement(SearchPreview, { response: response(engineDown), query: 'q' }),
    );
    expect(down).toContain(UNAVAILABLE_NOTICE);
  });
});

describe('plain counts', () => {
  it('off: the heading gives the total once, with no "All N word matches." line under it', () => {
    const html = render(response(), false, false);
    expect(html).toContain('1 result with your exact words');
    expect(html).not.toContain('All 1 word match');
  });

  it('off and incomplete: still says how many of the total are shown', () => {
    const html = render(
      response({ lexical: { ranking: LEXICAL, total: 80, complete: false, hits: [exact] } }),
      false,
      false,
    );
    expect(html).toContain('Showing 1 of 80 word matches (limit 50).');
  });

  it('on, no word match but results by meaning: says they are related by meaning, not word matches', () => {
    const value = response({
      ranked: { ranking: FUSED, hits: [fusedRelated] },
      lexical: { ranking: LEXICAL, total: 0, complete: true, hits: [] },
      hits: [],
      withheldCount: 2,
    });
    const html = render(value);
    expect(html).toContain('1 result related by meaning');
    const note = html.indexOf('data-only-by-meaning');
    expect(note).toBeGreaterThan(-1);
    expect(note).toBeLessThan(html.indexOf('data-list="ranked"'));
    expect(html).toContain('None of the records you can see contain your exact words.');
    const preview = renderToStaticMarkup(
      createElement(SearchPreview, { response: value, query: 'q' }),
    );
    expect(preview).toContain('Records related by meaning');
    expect(preview).toContain('data-only-by-meaning');
    // With word matches, neither the note nor the qualifier appears.
    expect(render(response())).not.toContain('data-only-by-meaning');
    expect(render(response())).not.toContain('related by meaning</h2>');
  });
});
