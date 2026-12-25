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
export function onWeb(url: string | URL, web: string): boolean;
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
export interface RunnerValues {
  web?: string | undefined;
  out?: string | undefined;
  release?: string | undefined;
  only?: string | undefined;
  issuer?: string | undefined;
  list?: boolean | undefined;
  enrol?: boolean | undefined;
}
export const RUNNER_OPTIONS: Readonly<
  Record<keyof RunnerValues, { readonly type: 'string' | 'boolean'; readonly default?: boolean }>
>;
export function parseRunnerArgs(argv: readonly string[]): RunnerValues;
export function runnerArgs(values: RunnerValues): string[];
export function scrubAll(secrets: readonly string[], text: unknown): string;
export function photoRefusal(seen: {
  readonly url: string;
  readonly web: string;
  readonly text: string | null;
  readonly secrets: readonly string[];
}): string | null;
export const MASKED_FIELDS: string;
export function screenshotOptions<L>(
  page: { locator(selector: string): L },
  path: string,
): { path: string; fullPage: true; mask: L[]; maskColor: string };
export interface StepResult {
  readonly step: string;
  readonly feature: string;
  readonly title: string;
  readonly outcome: Outcome;
  readonly problem?: string;
  readonly reason?: string;
  readonly creates?: string;
  readonly notes: readonly string[];
  readonly screenshots: readonly string[];
  readonly files?: readonly string[];
  readonly visited: readonly string[];
  readonly durationMs: number;
}
export function receiptDocuments(
  run: {
    readonly web: string;
    readonly release: string;
    readonly started: string;
    readonly finished: string;
    readonly browser: string;
    readonly results: readonly StepResult[];
    readonly pending: readonly {
      readonly id: string;
      readonly feature: string;
      readonly outcome: string;
      readonly reason: string;
    }[];
  },
  secrets: readonly string[],
): { json: string; readme: string };
export function issuerOrigin(raw: string | undefined, web: string): string | undefined;
export interface SignInPlace {
  readonly web: string;
  readonly loopback: boolean;
  readonly loopbackOnly: boolean;
  readonly issuer: string | undefined;
}
export function signInRefusal(url: string, where: SignInPlace): string | null;
export function guardedFill(
  page: { url(): string; locator(selector: string): { fill(value: string): Promise<unknown> } },
  selector: string,
  value: string,
  where: SignInPlace,
): Promise<void>;
export function tokenDestinationRefusal(
  url: string,
  where: { readonly web: string; readonly loopback: boolean; readonly loopbackOnly: boolean },
): string | null;
export function pdfPages(
  path: string,
  run: (
    command: string,
    args: readonly string[],
    options: { encoding: 'utf8'; timeout: number },
  ) => { error?: Error | undefined; status: number | null; stdout?: string | null },
): number | undefined;
export const RECEIPT_TITLE_RELEASE: RegExp;
