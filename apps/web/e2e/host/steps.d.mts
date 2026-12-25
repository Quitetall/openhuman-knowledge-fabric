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
