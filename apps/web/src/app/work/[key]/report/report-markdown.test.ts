import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReportMarkdown, reportBlocks } from './report-markdown';

/**
 * The status report is the API's markdown, rendered as a page. The renderer reads the shape the
 * contract gives (headings, items with indented continuation lines, bold), escapes everything, and
 * shows anything else as a paragraph rather than dropping it.
 */

const REPORT = [
  '# SOMA — Soma Rev B punch list',
  'Status at 22 Dec 2026, 14:05 UTC · 12 open (A 4 · B 6 · C 2) · 9 closed (fixed 7 · duplicate 1 · withdrawn 1)',
  '',
  '## Open',
  '- **SOMA-3** · A · U55 OPA376 supply reversed — at U55.2, U55.5 · @Pauline Besson',
  '  Evidence: DATASHEET: OPA376 p3 pin 5 = V+',
  '  Latest: Sophie Pélissier, 22 Dec 13:58 — Rev B unchanged; changelog item 5 is false',
  '## Closed',
  '- **SOMA-1** · A · DRDY outputs tied together — fixed by Sébastien Bonnefoy: Rev B U35/U36/U45 pad 47 open',
  '## Duplicates and withdrawn',
  '- SOMA-5 → duplicate of SOMA-2 · SOMA-9 withdrawn: <reason>',
].join('\n');

describe('the report as a page', () => {
  it('reads the contract’s shape into headings, a status line and items', () => {
    const blocks = reportBlocks(REPORT);
    expect(blocks.map((b) => b.kind)).toEqual([
      'heading',
      'paragraph',
      'heading',
      'list',
      'heading',
      'list',
      'heading',
      'list',
    ]);
    expect(blocks[3]).toEqual({
      kind: 'list',
      items: [
        [
          '**SOMA-3** · A · U55 OPA376 supply reversed — at U55.2, U55.5 · @Pauline Besson',
          'Evidence: DATASHEET: OPA376 p3 pin 5 = V+',
          'Latest: Sophie Pélissier, 22 Dec 13:58 — Rev B unchanged; changelog item 5 is false',
        ],
      ],
    });
  });

  it('renders the title as the page’s heading, the status as its lede, bold as strong', () => {
    const html = renderToStaticMarkup(createElement(ReportMarkdown, { markdown: REPORT }));
    expect(html).toContain('<h1 class="kf-title">SOMA — Soma Rev B punch list</h1>');
    expect(html).toContain('<p class="kf-lede"><span>Status at 22 Dec 2026, 14:05 UTC');
    expect(html).toContain('<h2 class="kf-doc-heading">Open</h2>');
    expect(html).toContain('<li><span><strong>SOMA-3</strong> · A · U55');
    expect(html).toContain(
      '<span class="kf-report-line">Evidence: DATASHEET: OPA376 p3 pin 5 = V+</span>',
    );
  });

  it('shows markup in a title as the characters typed', () => {
    const html = renderToStaticMarkup(
      createElement(ReportMarkdown, {
        markdown: '- **SOMA-7** · B · <img src=x onerror=alert(1)> [link](javascript:x)',
      }),
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; [link](javascript:x)');
  });

  it('keeps a line it does not recognise as a paragraph', () => {
    expect(reportBlocks('Some text\n  indented without a list')).toEqual([
      { kind: 'paragraph', lines: ['Some text', 'indented without a list'] },
    ]);
  });
});
