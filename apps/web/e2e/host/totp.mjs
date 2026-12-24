/**
 * RFC 6238 time-based one-time codes (HMAC-SHA1, as the realm's OTP policy sets them), so the
 * receipts runner can sign in to a deployed host as its own member with a second factor, the way a
 * person does. The secret arrives in the environment from the secrets store and never leaves this
 * process: nothing here logs, returns or throws it.
 */

import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32, as Keycloak shows a secret: spaces and padding ignored, case folded. */
export function base32Decode(text) {
  const clean = text.replace(/[\s=]/g, '').toUpperCase();
  if (clean === '' || /[^A-Z2-7]/.test(clean)) throw new Error('not a base32 secret');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of clean) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 4226 HOTP over a key and an 8-byte big-endian counter. */
export function hotp(key, counter, digits = 6) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', key).update(message).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** The code for a base32 secret at a time (ms since the epoch), 30-second steps. */
export function totp(secret, nowMs = Date.now(), { digits = 6, period = 30 } = {}) {
  return hotp(base32Decode(secret), Math.floor(nowMs / 1000 / period), digits);
}

/**
 * A code that has not been used yet. The realm refuses a reused code (otpPolicyCodeReusable is
 * false), so a second sign-in in the same 30-second step waits for the next one.
 */
export async function freshCode(secret, lastUsed, { period = 30 } = {}) {
  for (;;) {
    const step = Math.floor(Date.now() / 1000 / period);
    if (lastUsed.step !== step) {
      lastUsed.step = step;
      return totp(secret);
    }
    await sleep(1000);
  }
}
