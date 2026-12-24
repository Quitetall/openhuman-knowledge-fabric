/**
 * The host receipts runner (apps/web/e2e/host): its one-time codes are the realm's (RFC 6238,
 * HMAC-SHA1, 6 digits, 30 s), it never repeats a code inside one step (the realm refuses reuse),
 * its page check catches what the owner's rule forbids, and its secrets never reach output.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { offenders } from '../../apps/web/e2e/host/steps.mjs';
import { base32Decode, freshCode, hotp, totp } from '../../apps/web/e2e/host/totp.mjs';

const ROOT = join(__dirname, '..', '..');
// RFC 6238 Appendix B: the SHA-1 seed is the ASCII "12345678901234567890".
const RFC_SEED_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('one-time codes', () => {
  it('decodes base32 as Keycloak shows it, with spaces and lower case', () => {
    expect(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq').toString()).toBe(
      '12345678901234567890',
    );
    expect(() => base32Decode('not base32!')).toThrow();
  });

  it('gives the RFC 4226 HOTP values', () => {
    const key = Buffer.from('12345678901234567890');
    expect([0, 1, 2, 9].map((counter) => hotp(key, counter))).toEqual([
      '755224',
      '287082',
      '359152',
      '520489',
    ]);
  });

  it('gives the RFC 6238 SHA-1 values (last six digits)', () => {
    const at = (seconds: number) => totp(RFC_SEED_BASE32, seconds * 1000);
    expect(at(59)).toBe('287082');
    expect(at(1111111109)).toBe('081804');
    expect(at(1234567890)).toBe('005924');
    expect(at(2000000000)).toBe('279037');
  });

  it('never hands out the same step twice', async () => {
    const now = Math.floor(Date.now() / 1000 / 30);
    const used = { step: now - 1 };
    await freshCode(RFC_SEED_BASE32, used);
    expect(used.step).toBe(Math.floor(Date.now() / 1000 / 30));
  });
});

describe('what no page may show', () => {
  it('flags raw ids, digests, raw errors and data dumps, and passes plain text', () => {
    expect(offenders('Pump drawing, verified 3 May')).toEqual([]);
    expect(offenders('Record 01a268d1-0c8b-7926-80cb-3e07af7c8d8f')).toEqual(['a raw id']);
    expect(offenders(`sha ${'ab'.repeat(32)}`)).toEqual(['a digest']);
    expect(offenders('TypeError: x is undefined')).toEqual(['a raw error']);
    expect(offenders('{\n  "kind": "x"\n}')).toEqual(['a data dump']);
  });
});

describe('the runner', () => {
  const runner = join(ROOT, 'apps/web/e2e/host/receipts.mjs');
  const run = (args: string[], env: Record<string, string>) =>
    spawnSync(process.execPath, [runner, ...args], {
      env: { PATH: process.env.PATH ?? '', ...env },
      encoding: 'utf8',
      timeout: 30_000,
    });

  it('refuses a plain-http or missing host, and names no secret when it refuses', () => {
    const secret = 'correct-horse-battery-staple';
    const result = run(['--web', 'http://kf.example', '--out', '/nonexistent', '--release', 'r'], {
      KF_RECEIPTS_USERNAME: 'kf-receipts',
      KF_RECEIPTS_PASSWORD: secret,
      KF_RECEIPTS_TOTP_SECRET: RFC_SEED_BASE32,
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--web');
    expect(`${result.stdout}${result.stderr}`).not.toContain(secret);
    expect(`${result.stdout}${result.stderr}`).not.toContain(RFC_SEED_BASE32);
  });

  it('refuses to start without the secrets the store supplies', () => {
    const result = run(
      ['--web', 'https://kf.example', '--out', '/nonexistent', '--release', 'r'],
      {},
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('KF_RECEIPTS_USERNAME');
  });

  it('refuses an unknown step', () => {
    const result = run(
      ['--web', 'https://kf.example', '--out', '/nonexistent', '--release', 'r', '--only', 'nope'],
      {
        KF_RECEIPTS_USERNAME: 'kf-receipts',
        KF_RECEIPTS_PASSWORD: 'a-long-test-password',
        KF_RECEIPTS_TOTP_SECRET: RFC_SEED_BASE32,
      },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('unknown step: nope');
  });

  it('never photographs a page outside the application', () => {
    const source = readFileSync(runner, 'utf8');
    expect(source).toMatch(/refused to photograph a page outside the application/);
    expect(source).not.toMatch(/console\.log/);
  });
});
