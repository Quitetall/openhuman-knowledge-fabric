/**
 * What a person needs to know about the host, in plain words, from the readiness report the API
 * already measures (`GET /readiness`, packages/operations): is it working, when was it last backed
 * up, when was the activity log last signed, and can search find everything.
 *
 * Every sentence is derived from a check's verdict and the numbers it measured; nothing here is a
 * list typed by hand. A check this module does not read still counts toward "is it working", and
 * still appears, by its plain name, under every check on the page. What a check measured is never
 * shown as `key=value` text: a number is turned into a sentence or left out.
 *
 * `redacted` is a signed-out visitor: they see each verdict and none of what was measured (the
 * report names organizations by id and states backup posture; components/readiness-panel.tsx).
 */

import type { OperationalReadinessCheck, OperationalReadinessReport } from '../../lib/api';

export type HostVerdict = 'good' | 'attention' | 'bad' | 'unknown';

export interface HostFact {
  readonly id: 'working' | 'backup' | 'checkpoint' | 'search';
  readonly label: string;
  readonly verdict: HostVerdict;
  readonly sentence: string;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function count(n: number, one: string, many: string = `${one}s`): string {
  return `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
}

/** "just now", "4 minutes ago", "3 hours ago", "2 days ago": rounded down, never in the future. */
export function ago(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < MINUTE) return 'just now';
  if (seconds < HOUR) return `${count(Math.floor(seconds / MINUTE), 'minute')} ago`;
  if (seconds < DAY) return `${count(Math.floor(seconds / HOUR), 'hour')} ago`;
  return `${count(Math.floor(seconds / DAY), 'day')} ago`;
}

function verdictOf(check: OperationalReadinessCheck | undefined): HostVerdict {
  if (check === undefined) return 'unknown';
  return check.status === 'ok'
    ? 'good'
    : check.status === 'degraded'
      ? 'attention'
      : check.status === 'failed'
        ? 'bad'
        : 'unknown';
}

function numberOf(check: OperationalReadinessCheck | undefined, key: string): number | undefined {
  const value = check?.measured?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function textOf(check: OperationalReadinessCheck | undefined, key: string): string | undefined {
  const value = check?.measured?.[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function find(
  report: OperationalReadinessReport,
  id: string,
): OperationalReadinessCheck | undefined {
  return [...report.service.checks, ...report.institutional.checks].find((c) => c.id === id);
}

function working(report: OperationalReadinessReport | undefined): HostFact {
  const label = 'Is it working?';
  if (report === undefined) {
    return {
      id: 'working',
      label,
      verdict: 'unknown',
      sentence: 'We could not check just now. Try reloading in a minute.',
    };
  }
  if (!report.service.ready) {
    const failed = report.service.checks.filter((c) => c.status !== 'ok').length;
    return {
      id: 'working',
      label,
      verdict: 'bad',
      sentence: `No: ${count(failed, 'of its own checks', 'of its own checks')} did not pass. Work you save now may not be kept until this is fixed.`,
    };
  }
  return {
    id: 'working',
    label,
    verdict: 'good',
    sentence: 'Yes. You can sign in, read, search and save work as usual.',
  };
}

function backup(report: OperationalReadinessReport, redacted: boolean): HostFact {
  const label = 'Last backup';
  const check = find(report, 'backup_freshness');
  const verdict = verdictOf(check);
  if (check === undefined) {
    return { id: 'backup', label, verdict, sentence: 'Backups are not checked on this server.' };
  }
  if (redacted) {
    return {
      id: 'backup',
      label,
      verdict,
      sentence:
        verdict === 'good'
          ? 'Up to date. Sign in to see when.'
          : 'Needs attention. Sign in to see.',
    };
  }
  const age = numberOf(check, 'age_seconds');
  if (age === undefined) {
    return {
      id: 'backup',
      label,
      verdict,
      sentence: 'No backup has been recorded yet, so everything exists in one place only.',
    };
  }
  const continuous = textOf(check, 'recovery_point_basis') === 'archive';
  const when = continuous
    ? `Saved off-site as you work; the newest work not yet copied is from ${ago(age)}`
    : `Finished ${ago(age)}`;
  const tail =
    verdict === 'good'
      ? 'It is kept off-site and has been restored in a test.'
      : verdict === 'attention'
        ? 'It needs attention: the operator has been told what is missing.'
        : 'It is overdue or could not be proven: the operator needs to look at it.';
  return { id: 'backup', label, verdict, sentence: `${when}. ${tail}` };
}

function checkpoint(report: OperationalReadinessReport, redacted: boolean): HostFact {
  const label = 'Activity log last signed';
  const check = find(report, 'checkpoint_coverage');
  const verdict = verdictOf(check);
  if (check === undefined) {
    return {
      id: 'checkpoint',
      label,
      verdict,
      sentence: 'Signing the activity log is not checked on this server.',
    };
  }
  if (redacted) {
    return {
      id: 'checkpoint',
      label,
      verdict,
      sentence: verdict === 'good' ? 'Up to date.' : 'Behind. Sign in to see.',
    };
  }
  const signedAt = textOf(check, 'lastSignedAt');
  const uncovered = numberOf(check, 'uncovered') ?? 0;
  if (signedAt === undefined || Number.isNaN(new Date(signedAt).getTime())) {
    return {
      id: 'checkpoint',
      label,
      verdict,
      sentence:
        'Never. Until it is signed, a rewrite of the log could not be told apart from the real one.',
    };
  }
  const age = (Date.now() - new Date(signedAt).getTime()) / 1000;
  return {
    id: 'checkpoint',
    label,
    verdict,
    sentence:
      uncovered === 0
        ? `${ago(age).replace(/^./, (c) => c.toUpperCase())}. Every recorded change is covered.`
        : `${ago(age).replace(/^./, (c) => c.toUpperCase())}. ${count(uncovered, 'change has', 'changes have')} happened since and will be covered by the next one.`,
  };
}

function search(report: OperationalReadinessReport, redacted: boolean): HostFact {
  const label = 'Search';
  const check = find(report, 'search_index');
  const verdict = verdictOf(check);
  if (check === undefined) {
    return { id: 'search', label, verdict, sentence: 'Search is not checked on this server.' };
  }
  if (verdict === 'good') {
    return {
      id: 'search',
      label,
      verdict,
      sentence: 'Up to date: every record can be found.',
    };
  }
  if (verdict === 'unknown') {
    return { id: 'search', label, verdict, sentence: 'Could not be checked just now.' };
  }
  const objects = numberOf(check, 'objects');
  const indexed = numberOf(check, 'indexed');
  const waiting =
    redacted || objects === undefined || indexed === undefined ? undefined : objects - indexed;
  return {
    id: 'search',
    label,
    verdict,
    sentence:
      waiting === undefined || waiting <= 0
        ? 'Catching up: some records cannot be found by search yet.'
        : `Catching up: ${count(waiting, 'record')} cannot be found by search yet.`,
  };
}

/** The four facts, in the order a person asks them. */
export function hostFacts(
  report: OperationalReadinessReport | undefined,
  { redacted }: { readonly redacted: boolean },
): readonly HostFact[] {
  const first = working(report);
  if (report === undefined) return [first];
  return [first, backup(report, redacted), checkpoint(report, redacted), search(report, redacted)];
}
