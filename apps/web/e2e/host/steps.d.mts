/** Types for steps.mjs: the receipts runner's steps and the owner's page rule. */
export function offenders(text: string): string[];
export interface ReceiptStep {
  readonly id: string;
  readonly feature: string;
  readonly title: string;
  run(context: unknown): Promise<void>;
}
export const STEPS: readonly ReceiptStep[];
