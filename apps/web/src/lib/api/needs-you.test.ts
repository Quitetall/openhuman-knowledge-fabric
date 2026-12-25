import { describe, expect, it } from 'vitest';
import { parseNeedsYou } from './needs-you';
import { parseRecordStanding } from './record-standing';
import { UNVERIFIED_LABEL } from './verification';

const record = (over: Record<string, unknown> = {}) => ({
  id: '01a114e0-339e-7463-afe2-e09d9261e893',
  objectType: 'observation',
  title: 'Bench 4 reading',
  classification: 'internal',
  lifecycleState: 'captured',
  rowVersion: 1,
  agentClientId: 'bench-agent',
  writtenFor: '01a114e0-339e-7463-afe2-e09d9261e894',
  writtenAt: '2026-10-07T06:00:00.000Z',
  verification: { verified: false, label: UNVERIFIED_LABEL },
  ...over,
});

const answer = (items: unknown[]) => ({
  toVerify: { items, total: items.length },
  awaitingOthers: { items: [], total: 0 },
  proposals: { items: [], total: 0 },
});

describe('parseNeedsYou', () => {
  it('reads the three lists', () => {
    const parsed = parseNeedsYou(answer([record()]));
    expect(parsed.toVerify.items[0]).toMatchObject({ id: record().id, rowVersion: 1 });
    expect(parsed.toVerify.items[0]!.verification.verified).toBe(false);
  });

  it('fails closed: an item claiming verified without the facts is shown unverified', () => {
    const parsed = parseNeedsYou(
      answer([record({ verification: { verified: true, label: 'verified by trust me' } })]),
    );
    expect(parsed.toVerify.items[0]!.verification).toEqual({
      verified: false,
      label: UNVERIFIED_LABEL,
    });
  });

  it('keeps a policy verification, which names its policy', () => {
    const label =
      'verified by policy 01a114e0-339e-7463-afe2-e09d9261e895 set by p, at 2026-10-07T06:00:00.000Z';
    const parsed = parseNeedsYou(
      answer([
        record({
          verification: {
            verified: true,
            basis: 'verified_by_policy',
            verifiedAt: '2026-10-07T06:00:00.000Z',
            verifiedBy: 'p',
            label,
          },
        }),
      ]),
    );
    expect(parsed.toVerify.items[0]!.verification).toMatchObject({ verified: true, label });
  });

  it('refuses an answer missing a list or an item’s version', () => {
    expect(() => parseNeedsYou({ toVerify: { items: [], total: 0 } })).toThrow();
    expect(() => parseNeedsYou(answer([record({ rowVersion: '1' })]))).toThrow();
  });
});

describe('parseRecordStanding (the record page’s Verify)', () => {
  const verified = {
    verified: true,
    basis: 'reviewed_individually',
    verifiedAt: '2026-12-24T09:00:00.000Z',
    verifiedBy: '01a114e0-339e-7463-afe2-e09d9261e895',
    label: 'verified reviewed individually by someone at 2026-12-24T09:00:00.000Z',
  };

  it('offers Verify only when the API allows it and nobody has verified it', () => {
    const unverified = { verified: false, label: UNVERIFIED_LABEL };
    expect(
      parseRecordStanding({ verification: unverified, rowVersion: 3, verify: { allowed: true } }),
    ).toEqual({ verification: unverified, rowVersion: 3, verify: { allowed: true } });
    // A verified record is never offered again, whatever `allowed` says.
    expect(
      parseRecordStanding({ verification: verified, rowVersion: 3, verify: { allowed: true } })
        .verify,
    ).toEqual({ allowed: false, why: 'unknown' });
  });

  it('keeps the reason and the verifier’s name, and never an id in its place', () => {
    const standing = parseRecordStanding({
      verification: verified,
      rowVersion: 4,
      verifiedByName: 'Farida Benziane',
      verify: { allowed: false, why: 'verified' },
    });
    expect(standing.verifiedByName).toBe('Farida Benziane');
    expect(standing.verifiedAt).toBe('2026-12-24T09:00:00.000Z');
    expect(standing.verify).toEqual({ allowed: false, why: 'verified' });
    expect(
      parseRecordStanding({ verification: verified, rowVersion: 4, verifiedByName: null })
        .verifiedByName,
    ).toBeUndefined();
  });

  it('fails closed: an answer it cannot read offers no button', () => {
    for (const body of [
      undefined,
      {},
      { verification: { verified: false }, rowVersion: 'x', verify: { allowed: true } },
      { verification: { verified: false }, rowVersion: 1, verify: { allowed: 'yes' } },
      { verification: { verified: false }, rowVersion: 1, verify: { allowed: false, why: 'x' } },
    ]) {
      expect(parseRecordStanding(body).verify).toEqual({ allowed: false, why: 'unknown' });
    }
  });
});
