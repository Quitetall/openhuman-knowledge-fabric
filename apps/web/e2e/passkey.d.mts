/** Types for passkey.mjs: Chromium's virtual authenticator and Keycloak's passkey pages. */
export const PASSKEY_AUTHENTICATOR: Readonly<{
  protocol: 'ctap2';
  transport: 'internal';
  hasResidentKey: true;
  hasUserVerification: true;
  isUserVerified: true;
  automaticPresenceSimulation: true;
}>;
export interface Passkey {
  readonly credentialId: string;
  readonly signCount: number;
}
export interface Authenticator {
  credentials(): Promise<readonly Record<string, unknown>[]>;
  passkeys(rpId: string): Promise<readonly Passkey[]>;
  add(credential: Record<string, unknown>): Promise<void>;
  detach(): Promise<void>;
}
export function attachAuthenticator(page: unknown): Promise<Authenticator>;
export function realmBase(url: string): string;
export function signingInPage(realm: string): string;
type SignInAgain = (page: unknown) => Promise<void>;
export interface ConsoleOptions {
  readonly realm: string;
  readonly label: string;
  readonly signInAgain: SignInAgain;
}
export function openSigningIn(
  page: unknown,
  realm: string,
  signInAgain: SignInAgain,
): Promise<unknown>;
export function addPasskey(page: unknown, options: ConsoleOptions): Promise<void>;
export function listedPasskeys(page: unknown, label: string): Promise<number>;
export function removePasskeys(page: unknown, options: ConsoleOptions): Promise<number>;
export function withoutFieldOffer(page: unknown): Promise<void>;
export function signInWithPasskey(
  page: unknown,
  arrived: (url: URL) => boolean,
  options: { readonly by: 'button' | 'field' },
): Promise<void>;
export function asksFor(page: unknown): Promise<string[]>;
