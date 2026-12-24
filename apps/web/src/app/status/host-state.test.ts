import { describe, expect, it } from 'vitest';
import type { OperationalReadinessCheck, OperationalReadinessReport } from '../../lib/api';
import { ago, hostFacts } from './host-state';

const ORG = '01930000-0000-7000-8000-00000000abcd';

function report(
  service: readonly OperationalReadinessCheck[],
  institutional: readonly OperationalReadinessCheck[],
): OperationalReadinessReport {
  const serviceReady = service.every((c) => c.status === 'ok');
  return {
    ready: serviceReady,
    checks: service,
    service: { ready: serviceReady, checks: service },
    institutional: { ready: institutional.every((c) => c.status === 'ok'), checks: institutional },
  };
}

const search = (status: 'ok' | 'degraded', objects: number, indexed: number) =>
  ({
    id: 'search_index',
    scope: 'service',
    status,
    detail: `x in ${ORG}`,
    measured: { organizations: 1, objects, indexed, behind: objects === indexed ? 0 : 1 },
  }) as const;

const backup = (status: 'ok' | 'degraded' | 'failed', measured?: Record<string, number | string>) =>
  ({
    id: 'backup_freshness',
    scope: 'institutional',
    status,
    detail: 'x',
    ...(measured === undefined ? {} : { measured }),
  }) as const;

const checkpoint = (lastSignedAt: string | null, uncovered: number) =>
  ({
    id: 'checkpoint_coverage',
    scope: 'institutional',
    status: uncovered === 0 && lastSignedAt !== null ? 'ok' : 'degraded',
    detail: 'x',
    measured: { uncovered, checkpoints: lastSignedAt === null ? 0 : 3, lastSignedAt },
  }) as const;

/** Every sentence the page shows, for the house rule: no ids, digests, codes or key=value. */
function visible(facts: ReturnType<typeof hostFacts>): string {
  return facts.map((f) => `${f.label} ${f.sentence}`).join('\n');
}

describe('ago', () => {
  it('writes an age in the largest whole unit, rounded down', () => {
    expect(ago(5)).toBe('just now');
    expect(ago(60)).toBe('1 minute ago');
    expect(ago(37 * 60 + 59)).toBe('37 minutes ago');
    expect(ago(2 * 3600 + 10)).toBe('2 hours ago');
    expect(ago(3 * 86400)).toBe('3 days ago');
    expect(ago(Number.NaN)).toBe('just now');
  });
});

describe('hostFacts', () => {
  it('answers the four questions in plain words from what the checks measured', () => {
    const signed = new Date(Date.now() - 2 * 3600 * 1000 - 5000).toISOString();
    const facts = hostFacts(
      report(
        [search('ok', 120, 120)],
        [
          backup('ok', { age_seconds: 37 * 60, recovery_point_basis: 'backup' }),
          checkpoint(signed, 0),
        ],
      ),
      { redacted: false },
    );
    expect(facts.map((f) => [f.id, f.verdict])).toEqual([
      ['working', 'good'],
      ['backup', 'good'],
      ['checkpoint', 'good'],
      ['search', 'good'],
    ]);
    expect(facts[1]!.sentence).toBe(
      'Finished 37 minutes ago. It is kept off-site and has been restored in a test.',
    );
    expect(facts[2]!.sentence).toBe('2 hours ago. Every recorded change is covered.');
    expect(facts[3]!.sentence).toBe('Up to date: every record can be found.');
  });

  it('says what is behind, with a count only for someone signed in', () => {
    const behind = report(
      [search('degraded', 120, 117)],
      [backup('degraded', { age_seconds: 4000 }), checkpoint(null, 9)],
    );
    const signedIn = hostFacts(behind, { redacted: false });
    expect(signedIn[3]!.sentence).toBe('Catching up: 3 records cannot be found by search yet.');
    expect(signedIn[2]!.sentence).toMatch(/^Never\./);
    expect(signedIn[1]!.verdict).toBe('attention');

    const signedOut = hostFacts(behind, { redacted: true });
    expect(signedOut[3]!.sentence).toBe('Catching up: some records cannot be found by search yet.');
    expect(signedOut[1]!.sentence).toBe('Needs attention. Sign in to see.');
    expect(visible(signedOut)).not.toMatch(/\d+ (minutes|hours|records)/);
  });

  it('says no backup exists when none was recorded', () => {
    const facts = hostFacts(
      report([search('ok', 0, 0)], [backup('failed', { rpo_seconds: 900 })]),
      {
        redacted: false,
      },
    );
    expect(facts[1]!.verdict).toBe('bad');
    expect(facts[1]!.sentence).toMatch(/No backup has been recorded yet/);
  });

  it('says the service is not working when a service check fails, and could not check without a report', () => {
    const down = hostFacts(report([{ ...search('ok', 1, 1), status: 'failed' }], []), {
      redacted: false,
    });
    expect(down[0]!.verdict).toBe('bad');
    expect(down[0]!.sentence).toMatch(/^No: 1 of its own checks did not pass/);
    expect(hostFacts(undefined, { redacted: false })).toEqual([
      expect.objectContaining({ id: 'working', verdict: 'unknown' }),
    ]);
  });

  it('never writes an id, a code or a key=value pair, whatever the report holds', () => {
    const text = visible(
      hostFacts(
        report(
          [search('degraded', 5, 2)],
          [
            backup('ok', { age_seconds: 120, recovery_point_basis: 'archive', last_backup: ORG }),
            checkpoint(new Date().toISOString(), 4),
          ],
        ),
        { redacted: false },
      ),
    );
    expect(text).not.toContain(ORG);
    expect(text).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
    expect(text).not.toMatch(/=/);
    expect(text).toMatch(/Saved off-site as you work/);
  });
});
