import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BACKGROUND_COLOR, THEME_COLOR_DARK, THEME_COLOR_LIGHT } from './theme-color';

/**
 * Colour comes from the design tokens of globals.css, so it follows prefers-color-scheme.
 *
 * A colour written anywhere else stays the same in both schemes. That is how dark mode came to
 * show the controlled-documents form as a white panel with near-white labels, white inputs,
 * glaring status banners and #333 text on a dark page (UI review, 2026-12-22).
 *
 * What this checks:
 * - no `.ts` or `.tsx` file under apps/web/src (tests aside) writes a hex colour or a colour
 *   function (`rgb()`, `hsl()` and the like). The one exception is theme-color.ts, which holds
 *   the colours a meta tag and the manifest need as literals; each of those must equal a token;
 * - globals.css writes colours only in its two token blocks, `:root` and the `:root` inside
 *   `@media (prefers-color-scheme: dark)`, and only as the value of a `--kf-*` property;
 * - the dark block gives a value for every colour token the light block declares, and no other;
 * - every `var(--kf-…)` under apps/web/src names a declared token, so a misspelt one fails here
 *   rather than silently rendering in the inherited colour;
 * - each pair in PAIRS meets WCAG 2.2 AA in both schemes: 4.5:1 for text, 3:1 for a control's
 *   edge and the focus ring.
 *
 * What it does not check: named colours (`'white'`, `red`) and `color-mix()`, anywhere; colours
 * in other packages, such as `@kf/ui`; whether a token is used for the role its name gives;
 * the contrast of any pair not in PAIRS. It reads source and renders no page, so text set on a
 * ground that PAIRS does not list is not measured. A URL fragment spelled only in hex digits
 * (`#add`, `#bead`) would be reported as a colour; rename the fragment.
 */

const APP = fileURLToPath(new URL('.', import.meta.url));
const SRC = fileURLToPath(new URL('..', import.meta.url));
const STYLESHEET = join(APP, 'globals.css');
/** The only source file allowed colour literals; each must be the value of a token. */
const LITERAL_COLOURS = join(APP, 'theme-color.ts');

const HEX = /(?<![&\w])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const COLOUR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/g;

interface Found {
  readonly line: number;
  readonly literal: string;
}

function colourLiterals(text: string): Found[] {
  const found: Found[] = [];
  for (const pattern of [HEX, COLOUR_FUNCTION]) {
    for (const match of text.matchAll(pattern)) {
      found.push({ line: text.slice(0, match.index).split('\n').length, literal: match[0] });
    }
  }
  return found.sort((left, right) => left.line - right.line);
}

function filesUnder(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && keep(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

const isSource = (name: string) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name);

interface Block {
  readonly selector: string;
  /** Offsets of the text between the braces. */
  readonly start: number;
  readonly end: number;
}

/** Comments become spaces, so every offset and line number still points at the original. */
function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
}

/** The rules directly inside `css[from, to)`; a nested rule is found by calling this on its body. */
function rules(css: string, from = 0, to = css.length): Block[] {
  const found: Block[] = [];
  let cursor = from;
  for (;;) {
    const open = css.indexOf('{', cursor);
    if (open === -1 || open >= to) return found;
    let depth = 1;
    let close = open + 1;
    for (; depth > 0; close += 1) {
      if (close >= to) throw new Error(`unbalanced brace at offset ${open} of globals.css`);
      if (css[close] === '{') depth += 1;
      if (css[close] === '}') depth -= 1;
    }
    found.push({
      selector: css.slice(cursor, open).trim().replace(/\s+/g, ' '),
      start: open + 1,
      end: close - 1,
    });
    cursor = close;
  }
}

function declarations(body: string): Map<string, string> {
  const declared = new Map<string, string>();
  for (const part of body.split(';')) {
    const text = part.trim();
    if (text === '') continue;
    const colon = text.indexOf(':');
    declared.set(
      text.slice(0, colon).trim(),
      text
        .slice(colon + 1)
        .trim()
        .replace(/\s+/g, ' '),
    );
  }
  return declared;
}

const css = withoutComments(readFileSync(STYLESHEET, 'utf8'));
const topLevel = rules(css);
const lightBlock = topLevel.filter((rule) => rule.selector === ':root');
const darkMedia = topLevel.filter(
  (rule) => rule.selector === '@media (prefers-color-scheme: dark)',
);
const darkBlock = darkMedia.length === 1 ? rules(css, darkMedia[0]!.start, darkMedia[0]!.end) : [];
const tokenBlocks = [...lightBlock, ...darkBlock];
const light = declarations(
  lightBlock.length === 1 ? css.slice(lightBlock[0]!.start, lightBlock[0]!.end) : '',
);
const dark = declarations(
  darkBlock.length === 1 ? css.slice(darkBlock[0]!.start, darkBlock[0]!.end) : '',
);
const isColour = (value: string) => colourLiterals(value).length > 0;

function luminance(hex: string): number {
  const digits = /^#([0-9a-fA-F]{6})$/.exec(hex)?.[1];
  if (digits === undefined) throw new Error(`a contrast pair needs a #rrggbb token, got ${hex}`);
  const [r, g, b] = [0, 2, 4].map((at) => {
    const channel = Number.parseInt(digits.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(foreground: string, background: string): number {
  const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (high! + 0.05) / (low! + 0.05);
}

const TEXT = 4.5;
const NON_TEXT = 3;

/** Foreground token, ground token, the AA minimum, and where the stylesheet puts them together. */
const PAIRS: readonly (readonly [string, string, number, string])[] = [
  ['ink', 'ground', TEXT, 'body text'],
  ['ink', 'surface', TEXT, 'text in a panel'],
  ['ink', 'accent-soft', TEXT, 'a hovered navigation link; the open workbench tab'],
  ['muted', 'ground', TEXT, 'secondary text'],
  ['muted', 'surface', TEXT, 'secondary text in a panel'],
  ['accent', 'ground', TEXT, 'a link'],
  ['accent', 'surface', TEXT, 'a link in a panel'],
  ['accent', 'accent-soft', TEXT, 'a verified chip'],
  ['surface', 'accent', TEXT, 'a primary button'],
  ['surface', 'alert', TEXT, 'the Needs you count'],
  ['control-fg', 'control-bg', TEXT, 'what is typed in a form control'],
  ['control-border', 'control-bg', NON_TEXT, "a control's edge, against its well"],
  ['control-border', 'surface', NON_TEXT, "a control's edge, against a panel"],
  ['control-border', 'ground', NON_TEXT, "a control's edge, against the page"],
  ['focus', 'ground', NON_TEXT, 'the focus ring, on the page'],
  ['focus', 'surface', NON_TEXT, 'the focus ring, on a panel'],
  ['focus', 'control-bg', NON_TEXT, 'the focus ring, beside a control'],
  ...['success', 'warning', 'info', 'alert'].flatMap((tone) => [
    [tone, `${tone}-soft`, TEXT, `a ${tone} banner (.kf-status)`] as const,
    [tone, 'ground', TEXT, `a ${tone} word on the page`] as const,
    [tone, 'surface', TEXT, `a ${tone} word in a panel`] as const,
  ]),
  ['terminal', 'ground', TEXT, 'a final-state badge'],
  ['terminal', 'surface', TEXT, 'a final-state badge in a panel'],
];

describe('colour comes from the design tokens', () => {
  it('finds both token blocks in globals.css', () => {
    expect(lightBlock).toHaveLength(1);
    expect(darkMedia).toHaveLength(1);
    expect(darkBlock.map((rule) => rule.selector)).toEqual([':root']);
    expect(light.size).toBeGreaterThan(0);
    expect(dark.size).toBeGreaterThan(0);
  });

  it('writes no colour in any .ts or .tsx file under apps/web/src', () => {
    const files = filesUnder(SRC, isSource).filter((file) => file !== LITERAL_COLOURS);
    // A walk that found nothing would pass whatever the pages say.
    expect(files.length).toBeGreaterThan(50);
    const found = files.flatMap((file) =>
      colourLiterals(readFileSync(file, 'utf8')).map(
        ({ line, literal }) => `${relative(SRC, file)}:${line} ${literal}`,
      ),
    );
    expect(found, 'use a var(--kf-…) token or a class from globals.css').toEqual([]);
  });

  it('writes colours in globals.css only as token values', () => {
    // Blank the token blocks' bodies, keeping line numbers, then look at everything else.
    let outside = css;
    for (const block of tokenBlocks) {
      outside =
        outside.slice(0, block.start) +
        outside.slice(block.start, block.end).replace(/[^\n]/g, ' ') +
        outside.slice(block.end);
    }
    const strays = colourLiterals(outside).map(
      ({ line, literal }) => `globals.css:${line} ${literal}`,
    );
    expect(strays, 'declare a --kf-* token in both blocks and use it').toEqual([]);

    const misplaced = [...light, ...dark]
      .filter(([name, value]) => isColour(value) && !name.startsWith('--kf-'))
      .map(([name]) => name);
    expect(misplaced, 'a token block declares tokens, not styles').toEqual([]);
  });

  it('gives every colour token a dark value, and declares nothing in dark that light does not', () => {
    const colourTokens = [...light].filter(([, value]) => isColour(value)).map(([name]) => name);
    expect(colourTokens.length).toBeGreaterThan(10);
    expect([...dark.keys()].sort()).toEqual(colourTokens.sort());
  });

  it('uses no var(--kf-…) that globals.css does not declare', () => {
    const declared = new Set<string>();
    for (const rule of topLevel) {
      for (const name of declarations(css.slice(rule.start, rule.end)).keys()) {
        if (name.startsWith('--kf-')) declared.add(name);
      }
    }
    const files = [...filesUnder(SRC, isSource), STYLESHEET];
    const unknown = files.flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/var\(\s*(--kf-[\w-]+)/g)]
        .map((match) => match[1]!)
        .filter((name) => !declared.has(name))
        .map((name) => `${relative(SRC, file)} ${name}`),
    );
    expect(unknown).toEqual([]);
  });

  for (const [scheme, tokens] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    it(`meets WCAG AA contrast in ${scheme} mode`, () => {
      const failures = PAIRS.flatMap(([foreground, background, minimum, where]) => {
        const ratio = contrast(
          tokens.get(`--kf-${foreground}`)!,
          tokens.get(`--kf-${background}`)!,
        );
        return ratio >= minimum
          ? []
          : [`${foreground} on ${background} (${where}): ${ratio.toFixed(2)}:1 < ${minimum}:1`];
      });
      expect(failures).toEqual([]);
    });
  }

  it('repeats the tokens exactly where a literal colour is unavoidable', () => {
    expect(THEME_COLOR_LIGHT).toBe(light.get('--kf-accent'));
    expect(THEME_COLOR_DARK).toBe(dark.get('--kf-ground'));
    expect(BACKGROUND_COLOR).toBe(light.get('--kf-ground'));
    const values = new Set([...light.values(), ...dark.values()]);
    const literals = colourLiterals(readFileSync(LITERAL_COLOURS, 'utf8'));
    expect(literals).toHaveLength(3);
    expect(literals.filter(({ literal }) => !values.has(literal))).toEqual([]);
  });
});
