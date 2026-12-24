/** Types for totp.mjs: RFC 6238 one-time codes for the receipts runner. */
export function base32Decode(text: string): Buffer;
export function hotp(key: Buffer, counter: number, digits?: number): string;
export function totp(
  secret: string,
  nowMs?: number,
  options?: { readonly digits?: number; readonly period?: number },
): string;
export function freshCode(
  secret: string,
  lastUsed: { step: number },
  options?: { readonly period?: number },
): Promise<string>;
