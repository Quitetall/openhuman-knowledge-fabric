/**
 * The only colours written outside globals.css: a `<meta name="theme-color">` (layout.tsx) and
 * the web app manifest (manifest.ts) cannot read a CSS variable, so these repeat three design
 * tokens as literals. design-tokens.test.ts fails if any stops matching its token.
 */

/** The installed app's title bar in light mode: `--kf-accent`, light. */
export const THEME_COLOR_LIGHT = '#1d5c4f';

/** The installed app's title bar in dark mode: `--kf-ground`, dark. */
export const THEME_COLOR_DARK = '#161d22';

/** The installed app's splash ground: `--kf-ground`, light. */
export const BACKGROUND_COLOR = '#f3f5f4';
