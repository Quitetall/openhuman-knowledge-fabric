/* global document, NodeFilter, HTMLSelectElement */
/**
 * The owner's done-when rule as a check a browser test runs on a page: "No page in the navigation
 * is a stub, a dead end, a raw error or a data dump" (SAS §24B: a person never sees a terminal, an
 * identifier or a policy paragraph; identifiers are shown only on request).
 *
 * WHAT IS READ. The text a person can see: every rendered text node, the page's title (a browser
 * tab and an installed app's window show it), and each visible form control's value, placeholder
 * and options. Text a person must ask for — under a closed <details>, `hidden`, `display: none` —
 * is not read, because "on request" is allowed. Attributes (`data-*`, `href`) are not read.
 *
 * WHAT IS REFUSED, each by name:
 *   a raw id          a UUID, in any case
 *   a digest          a run of 8 or more lower-case hex characters holding a digit and a letter
 *                     (a sha256, a short digest, the first 8 characters of an id)
 *   a code            a snake_case token (`controlled_document`, `role:technical_authority`),
 *                     except inside a file's name (`uk_01/nadcap_certificate_2024.pdf`): a
 *                     person named that file, and a record's title may carry it
 *   an error          `Error:` or `TypeError:` and the like, or a stack frame (`at f (file:1:2)`)
 *   a data dump       JSON: an object or array whose first member is a quoted key
 * and, separately, sideways scrolling at the viewport's width.
 *
 * What it cannot see: whether a sentence is true, whether a page is a stub that happens to be
 * written in words, or a code written in another shape (CamelCase, kebab-case). A page with no
 * `main` is reported as a stub. Every pattern is tested to fire, and not to fire on text under a
 * closed disclosure, by planting it in a page (house-rule.test.mjs).
 */

export const OFFENCES = [
  {
    name: 'a raw id',
    pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  },
  { name: 'a digest', pattern: /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{8,}\b/ },
  { name: 'a code', pattern: /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/ },
  {
    name: 'an error',
    pattern: /\b(?:[A-Z][A-Za-z]*)?Error:|\bat \S+ \(\S+:\d+:\d+\)/,
  },
  { name: 'a data dump', pattern: /[{[]\s*"[^"\n]{1,80}"\s*:/ },
];

/** The text a person sees on the page, as one string (see the header). */
export async function visibleText(page) {
  return page.evaluate(() => {
    const shown = (element) => {
      if (element.closest('script, style, noscript, template, [hidden]')) return false;
      // A closed disclosure shows only its summary.
      const closed = element.closest('details:not([open])');
      if (closed !== null && element.closest('summary')?.parentElement !== closed) return false;
      return element.checkVisibility({
        checkVisibilityCSS: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
      });
    };
    const parts = [document.title];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent === null || node.textContent.trim() === '') continue;
      if (parent.closest('select')) continue;
      if (shown(parent)) parts.push(node.textContent);
    }
    for (const control of document.querySelectorAll(
      'input:not([type="hidden"]), textarea, select',
    )) {
      if (!shown(control)) continue;
      if (control instanceof HTMLSelectElement) {
        for (const option of control.options) parts.push(option.textContent ?? '');
      } else if (control.type === 'radio' || control.type === 'checkbox') {
        // What a choice sends is never drawn; its label is text, read above.
      } else {
        parts.push(control.value ?? '', control.getAttribute('placeholder') ?? '');
      }
    }
    return parts.join('\n');
  });
}
/** How many distinct offences of one kind are quoted from one page. */
const MAX_EACH = 5;

/** The end of a file's name: what a person saves a document, sheet, picture or mail as. */
const FILE_NAME =
  /\.(?:pdf|docx?|xlsx?|pptx?|odt|ods|rtf|txt|md|csv|json|xml|html?|png|jpe?g|gif|svg|zip|eml|msg)$/i;

/** Whether the match at `index` is part of a file's name: the word around it ends like one. */
function inFileName(text, index, length) {
  let start = index;
  while (start > 0 && !/\s/u.test(text[start - 1])) start -= 1;
  let end = index + length;
  while (end < text.length && !/\s/u.test(text[end])) end += 1;
  return FILE_NAME.test(text.slice(start, end).replace(/[,.;:!?)\]]+$/u, ''));
}

/** Each distinct offence in `text`, up to MAX_EACH of a kind, with a short excerpt around it. */
export function offencesIn(text) {
  const found = [];
  for (const { name, pattern } of OFFENCES) {
    // Every distinct offence of each kind, up to a few, so one walk lists what is left to fix.
    const seen = new Set();
    const every = new RegExp(
      pattern.source,
      pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
    );
    for (const match of text.matchAll(every)) {
      if (seen.has(match[0])) continue;
      if (name === 'a code' && inFileName(text, match.index, match[0].length)) continue;
      seen.add(match[0]);
      const start = Math.max(0, match.index - 30);
      const excerpt = text
        .slice(start, match.index + match[0].length + 30)
        .replace(/\s+/g, ' ')
        .trim();
      found.push({ name, excerpt });
      if (seen.size === MAX_EACH) break;
    }
  }
  return found;
}

/** Whether the page scrolls sideways at its current width. */
export async function sideways(page) {
  return page.evaluate(() => {
    const root = document.scrollingElement;
    return { scroll: root.scrollWidth, client: root.clientWidth };
  });
}

/**
 * Every way `page` (already loaded) breaks the rule, as plain lines: a missing `main`, sideways
 * scrolling, and each offence in what it shows. Empty when it keeps it.
 */
export async function houseRuleProblems(page, { ownText = [] } = {}) {
  const problems = [];
  if ((await page.locator('main').count()) === 0) problems.push('no main content (a stub)');
  const width = await sideways(page);
  if (width.scroll > width.client) {
    problems.push(`scrolls sideways: ${String(width.scroll)} > ${String(width.client)}`);
  }
  // `ownText`: words (strings or patterns) the caller itself put on the host as content (the receipts runner names its
  // records after the release, whose id may be a build id such as knowledge-fabric-ba7ce745c8f3).
  // A person's title is theirs to word; what the rule is for is what the application prints.
  let text = await visibleText(page);
  for (const own of ownText) {
    if (own instanceof RegExp) {
      const flags = own.flags.includes('g') ? own.flags : `${own.flags}g`;
      text = text.replace(new RegExp(own.source, flags), ' ');
    } else if (own !== '') text = text.split(own).join(' ');
  }
  for (const { name, excerpt } of offencesIn(text)) {
    problems.push(`shows ${name}: “${excerpt}”`);
  }
  return problems;
}

/** Every link the primary navigation offers, the "More" menu included, in order, once each. */
export async function navigationPaths(page) {
  const hrefs = await page
    .locator('nav[aria-label="Primary"] a[href]')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  return [...new Set(hrefs.filter((href) => href !== null && href.startsWith('/')))];
}
