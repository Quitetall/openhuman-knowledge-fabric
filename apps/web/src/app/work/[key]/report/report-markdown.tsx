import type { ReactNode } from 'react';

/**
 * The status report (`GET /work-lists/:key/report`) as a page. The API writes a small markdown:
 * `#` and `##` headings, `- ` items whose following lines are indented two spaces, paragraphs, and
 * `**bold**`. This renders that much and nothing more: no HTML, links or images are read from the
 * text, and React escapes everything, so a title containing markup shows as the characters typed.
 * Anything it does not recognise is shown as a plain paragraph, never dropped.
 */

export type ReportBlock =
  | { readonly kind: 'heading'; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly kind: 'paragraph'; readonly lines: readonly string[] }
  | { readonly kind: 'list'; readonly items: readonly (readonly string[])[] };

export function reportBlocks(markdown: string): ReportBlock[] {
  const blocks: ReportBlock[] = [];
  let paragraph: string[] | undefined;
  let list: string[][] | undefined;
  const close = () => {
    if (paragraph !== undefined) blocks.push({ kind: 'paragraph', lines: paragraph });
    if (list !== undefined) blocks.push({ kind: 'list', items: list });
    paragraph = undefined;
    list = undefined;
  };
  for (const raw of markdown.split(/\r\n|\r|\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (line.trim() === '') {
      close();
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading !== null) {
      close();
      blocks.push({
        kind: 'heading',
        level: heading[1]!.length as 1 | 2 | 3,
        text: heading[2]!.trim(),
      });
      continue;
    }
    const item = /^[-*]\s+(.*)$/.exec(line);
    if (item !== null) {
      if (paragraph !== undefined) close();
      list ??= [];
      list.push([item[1]!]);
      continue;
    }
    if (list !== undefined && /^\s{2,}\S/.test(line)) {
      list.at(-1)!.push(line.trim());
      continue;
    }
    if (list !== undefined) close();
    paragraph ??= [];
    paragraph.push(line.trim());
  }
  close();
  return blocks;
}

/** `**bold**` as strong; every other character as written. */
export function inline(text: string): ReactNode[] {
  const parts = text.split(/\*\*(.+?)\*\*/g);
  return parts.map((part, index) => (index % 2 === 1 ? <strong key={index}>{part}</strong> : part));
}

function Lines({ lines }: { readonly lines: readonly string[] }) {
  return (
    <>
      {lines.map((line, index) => (
        <span key={index} className={index === 0 ? undefined : 'kf-report-line'}>
          {inline(line)}
        </span>
      ))}
    </>
  );
}

/** The report's first heading is the page's title; the rest step down one level beneath it. */
export function ReportMarkdown({ markdown }: { readonly markdown: string }) {
  const blocks = reportBlocks(markdown);
  return (
    <div className="kf-report" data-report="">
      {blocks.map((block, index) => {
        if (block.kind === 'heading') {
          const Tag = block.level === 1 ? 'h1' : block.level === 2 ? 'h2' : 'h3';
          return (
            <Tag key={index} className={block.level === 1 ? 'kf-title' : 'kf-doc-heading'}>
              {inline(block.text)}
            </Tag>
          );
        }
        if (block.kind === 'paragraph') {
          const before = blocks[index - 1];
          const lede = before?.kind === 'heading' && before.level === 1;
          return (
            <p key={index} className={lede ? 'kf-lede' : undefined}>
              <Lines lines={block.lines} />
            </p>
          );
        }
        return (
          <ul key={index} className="kf-report-list">
            {block.items.map((lines, item) => (
              <li key={item}>
                <Lines lines={lines} />
              </li>
            ))}
          </ul>
        );
      })}
    </div>
  );
}
