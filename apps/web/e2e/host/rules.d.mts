/** Types for rules.mjs: the receipts runner's host, secrets, naming and outcome rules. */
export interface AccountNames {
  readonly username: string;
  readonly password: string;
  readonly totp: string;
}
export const ACCOUNTS: { readonly author: AccountNames; readonly reviewer: AccountNames };
export const OTHER_SECRETS: readonly string[];
export interface Account {
  readonly username: string;
  readonly password: string;
  readonly totpSecret: string;
}
export function accountFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  which: 'author' | 'reviewer',
): Account;
export function secretsFromEnv(env: Readonly<Record<string, string | undefined>>): string[];
export function makeScrub(secrets: readonly string[]): (text: unknown) => string;
export function webOrigin(raw: string | undefined): { web: string; loopback: boolean };
export function releaseId(raw: string | undefined): string;
export function plainTitle(text: string): string;
export function receiptTitle(release: string, subject: string): string;
export class Skip extends Error {
  constructor(reason: string);
}
export function skip(reason: string): never;
export type Outcome = 'passed' | 'failed' | 'skipped';
export function outcomeOf(error: unknown): Outcome;
export function exitCode(results: readonly { readonly outcome: string }[]): 0 | 1 | 3;
export interface Verdict {
  readonly outcome: Outcome;
  readonly note: string;
}
export function meaningVerdict(seen: {
  readonly unavailable: boolean;
  readonly inMeaningList: boolean;
  readonly inWordList: boolean;
  readonly rank?: number | undefined;
}): Verdict;
export function askVerdict(seen: {
  readonly backend: string;
  readonly citations: number;
  readonly wordsOnly: boolean;
}): Verdict;
