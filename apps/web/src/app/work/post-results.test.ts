import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WorkItemRow } from '../../lib/api/work';
import { PostResults } from './post-results';
import { QUICK_ADD_START, type QuickAddState } from './state';
import { WorkRow } from './work-rows';

/**
 * What a person sees after posting, and a board row: the done and the not-applied are told apart
 * by glyph and word, not colour alone; a done line links the item it touched; a refused line
 * quotes what was written and the API's reason; a closed row says how it was closed, in a word.
 */

const posted: QuickAddState = {
  seq: 1,
  remaining: 'SOMA-4 close',
  summary: 'Opened 1 · 1 line not applied',
  refused: null,
  lines: [
    {
      line: 1,
      ok: true,
      input: 'A U55 OPA376 supply reversed',
      text: 'Opened SOMA-13 · A · U55 OPA376 supply reversed',
      ref: 'SOMA-13',
    },
    {
      line: 2,
      ok: false,
      input: 'SOMA-4 close',
      text: 'Closing SOMA-4 as fixed needs evidence someone else can re-check.',
      ref: null,
    },
  ],
};

const render = (state: QuickAddState) =>
  renderToStaticMarkup(createElement(PostResults, { state }));

describe('result lines', () => {
  it('renders one line per line written, in order, done and not applied apart', () => {
    const html = render(posted);
    const items = [...html.matchAll(/<li class="kf-post-line ([^"]+)" data-ok="(true|false)"/g)];
    expect(items.map((m) => [m[1], m[2]])).toEqual([
      ['kf-post-done', 'true'],
      ['kf-post-failed', 'false'],
    ]);
    expect(html).toContain('<span class="kf-sr-only">Done: </span>');
    expect(html).toContain('<span class="kf-sr-only">Not applied: </span>');
    expect(html).toContain('✓');
    expect(html).toContain('✗');
  });

  it('links the item a done line opened, inside the API’s own words', () => {
    expect(render(posted)).toContain(
      'Opened <a href="/work/SOMA/13">SOMA-13</a> · A · U55 OPA376 supply reversed',
    );
  });

  it('quotes a refused line and gives the API’s reason', () => {
    expect(render(posted)).toContain(
      '<q class="kf-post-input">SOMA-4 close</q> Closing SOMA-4 as fixed needs evidence someone else can re-check.',
    );
  });

  it('says what was not applied is back in the box, and says nothing more when all was done', () => {
    expect(render(posted)).toContain(
      'Opened 1 · 1 line not applied. What was not applied is back in the box to fix and post again.',
    );
    const allDone = render({ ...posted, lines: [posted.lines[0]!], summary: 'Opened 1' });
    expect(allDone).toContain('Opened 1.</p>');
    expect(allDone).not.toContain('back in the box');
  });

  it('says a post refused as a whole, and shows nothing before the first post', () => {
    expect(render({ ...QUICK_ADD_START, seq: 1, refused: 'No work list SOMB.' })).toBe(
      '<p role="alert" class="kf-status kf-status-error" data-post-refused="">Nothing was posted: No work list SOMB.</p>',
    );
    expect(render(QUICK_ADD_START)).toBe('');
  });
});

const row: WorkItemRow = {
  ref: 'SOMA-3',
  number: 3,
  title: 'U55 OPA376 supply reversed',
  category: 'A',
  state: 'open',
  resolution: null,
  location: 'U55.2',
  assignee: { id: '01900000-0000-7000-8000-000000000001', name: 'Pauline Besson' },
  filedBy: null,
  changedAt: '2026-12-22T13:58:00.000Z',
  lastChange: 'Sophie Pélissier noted: Rev B unchanged',
};

describe('a board row', () => {
  it('reads `SOMA-3 · A · title · assignee · last change · time`, with no id in it', () => {
    const html = renderToStaticMarkup(createElement(WorkRow, { row }));
    const text = html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
    expect(text).toBe(
      '|SOMA-3|Category |A|U55 OPA376 supply reversed|Pauline Besson|Sophie Pélissier noted: Rev B unchanged|22 Dec 2026, 13:58 UTC|',
    );
    expect(html).toContain('class="kf-cat kf-cat-a"');
    expect(html).toContain('href="/work/SOMA/3"');
    expect(html).not.toContain(row.assignee!.id);
  });

  it('sets a closed row quieter and gives its resolution as a word', () => {
    const html = renderToStaticMarkup(
      createElement(WorkRow, { row: { ...row, state: 'closed', resolution: 'wont_fix' } }),
    );
    expect(html).toContain('class="kf-work-row kf-work-row-closed"');
    expect(html).toContain('data-resolution="wont_fix">Won’t fix</span>');
  });
});
