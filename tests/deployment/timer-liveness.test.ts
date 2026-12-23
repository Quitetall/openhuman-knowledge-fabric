/**
 * A stopped timer is noticed.
 *
 * Until 2026-09-23 nothing checked that the scheduled units were still being scheduled. A timer
 * that is stopped or never enabled fails nothing: its service does not run, `OnFailure=` never
 * fires, and the absence is visible only to someone who runs `systemctl list-timers`.
 * `scripts/timer-liveness.sh` asks systemd when each shipped timer last fired and fails when
 * one is inactive or silent longer than it declares. These run the real script against a fake
 * `systemctl`, and fail against a tree without it.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const LIVENESS = join(ROOT, 'scripts', 'timer-liveness.sh');
const UNITS = join(ROOT, 'deploy', 'systemd');
const NOW = 1_790_000_000;
const directories: string[] = [];
afterEach(() => {
  for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true });
});

const TIMERS = readdirSync(UNITS)
  .filter((name) => name.startsWith('kf-') && name.endsWith('.timer'))
  .sort();

function declared(timer: string): number {
  const match = /^X-KF-MaxSilenceSec=(\d+)$/m.exec(readFileSync(join(UNITS, timer), 'utf8'));
  return match === null ? Number.NaN : Number(match[1]);
}

interface TimerState {
  readonly active?: boolean;
  readonly lastFired?: number | null;
  readonly activeSince?: number | null;
  /** How systemd prints LastTriggerUSec: as systemd 257 does (default), or as `@<epoch>`. */
  readonly form?: 'calendar' | 'unix';
  /** LastTriggerUSec exactly as given, overriding `lastFired`. */
  readonly lastTriggerRaw?: string;
}

/**
 * Run the script with systemd reporting `states` (default: every timer fired a minute ago).
 *
 * The fake prints what systemd 257 prints: ActiveEnterTimestamp as `@<epoch>` under
 * --timestamp=unix, but LastTriggerUSec as a calendar time in the caller's TZ, which that flag
 * does not change. The script runs with a non-UTC TZ, as an operator's shell may have.
 */
function liveness(states: Record<string, TimerState> = {}, args: string[] = [], now = NOW) {
  const bin = mkdtempSync(join(tmpdir(), 'kf-liveness-'));
  directories.push(bin);
  const table = TIMERS.map((timer) => {
    const state = states[timer] ?? {};
    const last = state.lastFired === undefined ? NOW - 60 : state.lastFired;
    const since = state.activeSince === undefined ? NOW - 86_400 * 60 : state.activeSince;
    return [
      timer,
      state.active === false ? 'inactive' : 'active',
      last === null ? '' : String(last),
      since === null ? '' : `@${since}`,
      state.lastTriggerRaw ?? '',
      state.form ?? 'calendar',
    ].join('|');
  }).join('\n');
  writeFileSync(join(bin, 'state'), `${table}\n`);
  writeFileSync(
    join(bin, 'systemctl'),
    `#!/usr/bin/env bash
set -euo pipefail
[ "$1" = show ] || exit 2
line="$(grep "^$2|" "${join(bin, 'state')}")" || { printf 'ActiveState=inactive\\nLastTriggerUSec=\\nActiveEnterTimestamp=\\n'; exit 0; }
IFS='|' read -r _ state last since raw form <<< "$line"
if [ -n "\${raw:-}" ]; then trigger="$raw"
elif [ -z "\${last:-}" ]; then trigger=""
elif [ "$form" = unix ]; then trigger="@$last"
else trigger="$(LC_ALL=C date -d "@$last" '+%a %Y-%m-%d %H:%M:%S %Z')"; fi
printf 'ActiveState=%s\\nActiveEnterTimestamp=%s\\nLastTriggerUSec=%s\\n' "$state" "\${since:-}" "$trigger"
`,
    { mode: 0o755 },
  );
  const r = spawnSync('bash', [LIVENESS, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      KF_NOW_EPOCH: String(now),
      TZ: 'America/New_York',
    },
  });
  return { code: r.status ?? 1, output: `${r.stdout}${r.stderr}` };
}

describe('every shipped timer declares how long it may stay silent', () => {
  it.each(TIMERS)('%s', (timer) => {
    const limit = declared(timer);
    expect(limit, `${timer} declares no X-KF-MaxSilenceSec`).toBeGreaterThan(0);
    // Longer than its own schedule, or it would fail on a healthy host.
    const calendar = /^OnCalendar=(.+)$/m.exec(readFileSync(join(UNITS, timer), 'utf8'))![1]!;
    const period = calendar.includes('01..07')
      ? 35 * 86_400
      : calendar === 'hourly'
        ? 3600
        : calendar.startsWith('*:0/')
          ? Number(calendar.slice(4)) * 60
          : 86_400;
    expect(limit, `${timer} would report a healthy schedule as late`).toBeGreaterThan(period);
  });
});

describe('timer-liveness.sh', () => {
  it('passes when every timer fired within its interval', () => {
    const r = liveness();
    expect(r.code, r.output).toBe(0);
    expect(r.output).toContain(`all ${TIMERS.length} timer(s) fired`);
  });

  it('fails, naming it, when a timer is stopped', () => {
    const r = liveness({ 'kf-backup.timer': { active: false } });
    expect(r.code).toBe(1);
    expect(r.output).toContain('FAIL kf-backup.timer: inactive');
  });

  it('fails when a timer has been silent longer than it declares', () => {
    const r = liveness({
      'kf-checkpoint.timer': { lastFired: NOW - declared('kf-checkpoint.timer') - 1 },
    });
    expect(r.code).toBe(1);
    expect(r.output).toMatch(/FAIL kf-checkpoint\.timer: last fired \d+s ago/);
  });

  it('allows a newly enabled timer that is not yet due, and not one that never will be', () => {
    expect(
      liveness({ 'kf-restore-drill.timer': { lastFired: null, activeSince: NOW - 3600 } }).code,
    ).toBe(0);
    const never = liveness({
      'kf-restore-drill.timer': {
        lastFired: null,
        activeSince: NOW - declared('kf-restore-drill.timer') - 1,
      },
    });
    expect(never.code).toBe(1);
    expect(never.output).toContain('has never fired');
  });

  it('reads a trigger time as systemd 257 prints it, so a timer that fired is not "never fired"', () => {
    const r = liveness({
      'kf-tls-renew.timer': { lastFired: NOW - 3600, activeSince: NOW - 86_400 * 14 },
    });
    expect(r.code, r.output).toBe(0);
    expect(r.output).toContain('ok   kf-tls-renew.timer: last fired 3600s ago');
    expect(r.output).not.toContain('never fired');
  });

  it('reads the value kf-vps-1 reported, to the second', () => {
    // `systemctl show kf-tls-renew.timer --timestamp=unix -p LastTriggerUSec` on systemd 257,
    // 2026-12-23; busctl gave the same trigger as 1797996797983892 µs.
    const captured = { lastTriggerRaw: 'Wed 2026-12-23 03:33:17 UTC' };
    const fired = 1_797_996_797;
    const limit = declared('kf-tls-renew.timer');
    const recent = liveness(
      { 'kf-tls-renew.timer': captured },
      ['kf-tls-renew.timer'],
      fired + 120,
    );
    expect(recent.code, recent.output).toBe(0);
    expect(recent.output).toContain('last fired 120s ago');
    const late = liveness(
      { 'kf-tls-renew.timer': captured },
      ['kf-tls-renew.timer'],
      fired + limit + 1,
    );
    expect(late.code).toBe(1);
    expect(late.output).toContain(`last fired ${limit + 1}s ago`);
  });

  it('still reads `@<epoch>`, should systemd begin to honour --timestamp=unix here', () => {
    const r = liveness({ 'kf-backup.timer': { form: 'unix', lastFired: NOW - 60 } });
    expect(r.code, r.output).toBe(0);
    expect(r.output).toContain('ok   kf-backup.timer: last fired 60s ago');
  });

  it.each(['Wed 2026-12-23 03:33:17 EST', 'n/a', '2026-12-23T03:33:17Z'])(
    'fails loudly on a trigger time it cannot read (%s), rather than calling it never fired',
    (raw) => {
      const r = liveness({ 'kf-backup.timer': { lastTriggerRaw: raw } });
      expect(r.code).toBe(1);
      expect(r.output).toContain('FAIL kf-backup.timer: systemd reported a time in a form');
      expect(r.output).not.toContain('never fired');
    },
  );

  it('checks only the named timer when given one, as the heartbeat does', () => {
    const r = liveness({ 'kf-backup.timer': { active: false } }, ['kf-readiness.timer']);
    expect(r.code, r.output).toBe(0);
    expect(r.output).toContain('kf-readiness.timer');
    expect(r.output).not.toContain('kf-backup.timer');
  });
});

describe('the shipped units run it', () => {
  it('readiness checks every timer; the heartbeat is withheld while readiness is not firing', () => {
    const readiness = readFileSync(join(UNITS, 'kf-readiness.service'), 'utf8');
    const heartbeat = readFileSync(join(UNITS, 'kf-alert-heartbeat.service'), 'utf8');
    expect(readiness).toMatch(/^ExecStart=\/opt\/kf\/scripts\/timer-liveness\.sh$/m);
    expect(readiness).toMatch(/^OnFailure=kf-alert@%n\.service$/m);
    expect(heartbeat).toMatch(
      /^ExecStartPre=\/opt\/kf\/scripts\/timer-liveness\.sh kf-readiness\.timer$/m,
    );
  });
});
