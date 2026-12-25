/** Types for content.mjs: the real content the receipts steps put on a host. */
export const RUNBOOK: {
  readonly path: string;
  readonly subject: string;
  readonly phrase: string;
  readonly word: string;
  readonly paraphrase: string;
  readonly question: string;
};
export const RUNBOOK_FOLDER: { readonly name: string; readonly files: readonly string[] };
export const CHECKLIST: {
  readonly key: string;
  readonly title: string;
  readonly items: readonly string[];
};
export function phoneCapture(release: string): {
  readonly body: string;
  readonly photoName: string;
  readonly speech: string;
};
export function toWinAnsi(text: string): string;
export function markdownLines(markdown: string, width?: number): string[];
export function pdfFromLines(
  lines: readonly string[],
  options?: { readonly title?: string },
): Buffer;
export function runbookPdf(
  repo: string,
  release: string,
): { readonly name: string; readonly title: string; readonly buffer: Buffer };
export function runbookFolderFiles(
  repo: string,
): { readonly name: string; readonly bytes: Buffer }[];
export function diagramSvg(repo: string): string;
export function wavSeconds(buffer: Buffer): number;
export function speak(
  text: string,
  path: string,
): { readonly what: string; readonly seconds: number } | undefined;
export function toneWav(seconds?: number): Buffer;
