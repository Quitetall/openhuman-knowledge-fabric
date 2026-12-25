/** Types for steps.mjs: the receipts runner's steps and the owner's page rule. */
export function offenders(text: string): string[];
export interface ReceiptStep {
  readonly id: string;
  readonly feature: string;
  readonly title: string;
  /** What the step puts on the host, and how a rerun avoids adding it again. */
  readonly creates?: string;
  run(context: unknown): Promise<void>;
}
export interface PendingFeature {
  readonly id: string;
  readonly feature: string;
  readonly outcome: 'not-in-release' | 'not-receipted';
  readonly reason: string;
}
export const STEPS: readonly ReceiptStep[];
export const PENDING: readonly PendingFeature[];
/** The page `testPush` drives: a Playwright page, or a stand-in with the calls it makes. */
export function testPush(
  page: unknown,
  options: {
    readonly web: string;
    readonly address: string;
    readonly note: (text: string) => void;
    readonly shot: (page: unknown, name: string) => Promise<unknown>;
  },
): Promise<void>;
/** Revokes every live connection named `name`; a sentence when one is still live, else null. */
export function revokeLive(page: unknown, web: string, name: string): Promise<string | null>;
/** A title's words as a page shows them (extension, hyphens and case set aside). */
export function titleWords(title: string): string;
/** The retries recorded since the last call, in words. */
export function takeRetries(): string[];
