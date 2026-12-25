/**
 * The host receipts runner (apps/web/e2e/host): its one-time codes are the realm's (RFC 6238,
 * HMAC-SHA1, 6 digits, 30 s), it never repeats a code inside one step (the realm refuses reuse),
 * its page check catches what the owner's rule forbids, and its secrets never reach output — the
 * reviewer member's no more than the author's. What it puts on a host is named plainly, from KF's
 * own documents, and the same each run; a step that could not show its feature is `skipped`, never
 * `passed`.
 *
 * What this does not cover: the steps against a host. Those run against a fixture stack by hand
 * and against the deployed host once per release; their receipts are the evidence, not this file.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePost } from '@kf/work-post';
import { describe, expect, it } from 'vitest';
import {
  CHECKLIST,
  markdownLines,
  phoneCapture,
  RUNBOOK,
  RUNBOOK_FOLDER,
  runbookFolderFiles,
  runbookPdf,
  toneWav,
  wavSeconds,
} from '../../apps/web/e2e/host/content.mjs';
import {
  askVerdict,
  exitCode,
  makeScrub,
  meaningVerdict,
  MASKED_FIELDS,
  outcomeOf,
  parseRunnerArgs,
  photoRefusal,
  plainTitle,
  receiptDocuments,
  receiptTitle,
  releaseId,
  runnerArgs,
  screenshotOptions,
  secretsFromEnv,
  Skip,
  webOrigin,
} from '../../apps/web/e2e/host/rules.mjs';
import { offenders, PENDING, STEPS } from '../../apps/web/e2e/host/steps.mjs';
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
    // Every screenshot asks photoRefusal first (its cases are tested below), then masks fields.
    expect(source).toMatch(/const refusal = photoRefusal\(\{[\s\S]*?if \(refusal !== null\) throw/);
    expect(source).not.toMatch(/console\.log/);
  });
});

describe('the second member and every other secret', () => {
  const env = {
    KF_RECEIPTS_USERNAME: 'kf-receipts',
    KF_RECEIPTS_PASSWORD: 'author-password-long',
    KF_RECEIPTS_TOTP_SECRET: RFC_SEED_BASE32,
    KF_RECEIPTS_REVIEWER_USERNAME: 'kf-receipts-reviewer',
    KF_RECEIPTS_REVIEWER_PASSWORD: 'reviewer-password-long',
    KF_RECEIPTS_REVIEWER_TOTP_SECRET: 'JBSW Y3DP EHPK 3PXP',
    KF_RECEIPTS_NTFY_URL: 'https://ntfy.sh/a-long-topic-nobody-could-guess-2026',
  };

  it('scrubs the reviewer’s password and code key as it does the author’s, and the ntfy topic', () => {
    const scrub = makeScrub(secretsFromEnv(env));
    const line = scrub(
      'reviewer-password-long JBSWY3DPEHPK3PXP JBSW Y3DP EHPK 3PXP author-password-long ' +
        `${RFC_SEED_BASE32} https://ntfy.sh/a-long-topic-nobody-could-guess-2026 kf-receipts-reviewer`,
    );
    for (const secret of Object.entries(env)
      .filter(([name]) => !name.endsWith('USERNAME'))
      .map(([, value]) => value)) {
      expect(line).not.toContain(secret);
      expect(line).not.toContain(secret.replace(/\s/g, ''));
    }
    // A username is on every page the member signs; it is not a secret.
    expect(line).toContain('kf-receipts-reviewer');
    expect(scrub('first line\nsecond line')).toBe('first line');
  });

  it('never prints the reviewer’s password, even when it is echoed back', () => {
    const runner = join(ROOT, 'apps/web/e2e/host/receipts.mjs');
    const result = spawnSync(
      process.execPath,
      [
        runner,
        ...['--web', 'https://kf.example', '--out', '/nonexistent', '--release', 'r'],
        ...['--only', env.KF_RECEIPTS_REVIEWER_PASSWORD],
      ],
      { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8', timeout: 30_000 },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('unknown step: [secret]');
    expect(`${result.stdout}${result.stderr}`).not.toContain(env.KF_RECEIPTS_REVIEWER_PASSWORD);
  });

  it('refuses a reviewer who is the author, or a reviewer without a password', () => {
    const runner = join(ROOT, 'apps/web/e2e/host/receipts.mjs');
    const go = (extra: Record<string, string>) =>
      spawnSync(
        process.execPath,
        [runner, '--web', 'https://kf.example', '--out', '/nonexistent', '--release', 'r'],
        { env: { PATH: process.env.PATH ?? '', ...env, ...extra }, encoding: 'utf8' },
      );
    const same = go({ KF_RECEIPTS_REVIEWER_USERNAME: 'kf-receipts' });
    expect(same.status).toBe(2);
    expect(same.stderr).toContain('separation of duty');
    const half = go({ KF_RECEIPTS_REVIEWER_PASSWORD: '' });
    expect(half.status).toBe(2);
    expect(half.stderr).toContain('come together');
  });

  it('accepts plain http only on this computer, and only there runs without a code key', () => {
    expect(webOrigin('https://kf-vps-1.taildf1017.ts.net/')).toEqual({
      web: 'https://kf-vps-1.taildf1017.ts.net',
      loopback: false,
    });
    expect(webOrigin('http://localhost:3650').loopback).toBe(true);
    expect(webOrigin('http://127.0.0.1:3650').loopback).toBe(true);
    for (const bad of ['http://kf.example', 'http://localhost.example:80', 'ftp://localhost', ''])
      expect(() => webOrigin(bad)).toThrow(/--web/);
    const runner = join(ROOT, 'apps/web/e2e/host/receipts.mjs');
    const go = (web: string) =>
      spawnSync(
        process.execPath,
        [runner, '--web', web, '--out', '/nonexistent', '--release', 'r', '--only', 'nope'],
        {
          env: { PATH: '', KF_RECEIPTS_USERNAME: 'a', KF_RECEIPTS_PASSWORD: 'long-password' },
          encoding: 'utf8',
        },
      );
    expect(go('http://localhost:3650').stderr).toContain('unknown step: nope');
    expect(go('https://kf.example').stderr).toContain('KF_RECEIPTS_TOTP_SECRET is missing');
  });
});

describe('what the runner puts on a host', () => {
  it('names it by release, plainly, and refuses anything that reads as test data', () => {
    expect(receiptTitle('2026-12-25', 'private-host runbook')).toBe(
      'Receipt 2026-12-25: private-host runbook',
    );
    for (const bad of ['test', 'lorem', 'foo-1', 'v1 test', '../x', 'a b', ''])
      expect(() => releaseId(bad)).toThrow(/--release/);
    expect(releaseId('v1.0.0-rc.1')).toBe('v1.0.0-rc.1');
    for (const bad of ['Test upload', 'lorem ipsum', 'foo', 'Sample PDF', ' '])
      expect(() => plainTitle(bad)).toThrow();
  });

  it('gives every title a step creates as plain words', () => {
    const titles = [
      runbookPdf(ROOT, '2026-12-25').title,
      RUNBOOK_FOLDER.name,
      CHECKLIST.title,
      ...CHECKLIST.items,
      phoneCapture('2026-12-25').body,
      phoneCapture('2026-12-25').photoName,
      ...RUNBOOK_FOLDER.files.map((path) => path.split('/').at(-1) ?? path),
    ];
    for (const title of titles) expect(plainTitle(title)).toBe(title);
    expect(runbookPdf(ROOT, '2026-12-25').title).toBe(
      'Receipt 2026-12-25: private-host runbook.pdf',
    );
  });

  it('files the v1.0 checklist as one new item per feature, assigned to the member', () => {
    expect(CHECKLIST.items).toHaveLength(11);
    expect(CHECKLIST.key).toMatch(/^[A-Z][A-Z0-9]{1,9}$/);
    const parsed = parsePost(CHECKLIST.items.map((item) => `${item} @me`).join('\n'), {
      defaultListKey: CHECKLIST.key,
    });
    expect(parsed.map((entry) => entry.kind)).toEqual(CHECKLIST.items.map(() => 'open'));
    expect(parsed.map((entry) => (entry.kind === 'open' ? entry.title : ''))).toEqual([
      ...CHECKLIST.items,
    ]);
  });

  it('makes the same PDF bytes for a release, another for another release, from the runbook', () => {
    const once = runbookPdf(ROOT, '2026-12-25').buffer;
    expect(runbookPdf(ROOT, '2026-12-25').buffer.equals(once)).toBe(true);
    expect(runbookPdf(ROOT, '2026-12-26').buffer.equals(once)).toBe(false);
    const text = once.toString('latin1');
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    // Every cross-reference entry points at its object.
    const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)?.[1]);
    const entries = text.slice(xref).split('\n').slice(3);
    let n = 1;
    for (const entry of entries) {
      const match = /^(\d{10}) 00000 n $/.exec(entry);
      if (match === null) break;
      expect(text.slice(Number(match[1])).startsWith(`${n} 0 obj\n`)).toBe(true);
      n += 1;
    }
    expect(n).toBeGreaterThan(10);
    // The text layer holds the runbook's own sentence and its rare word.
    expect(text).toContain(`(${RUNBOOK.phrase}`);
    expect(text).toContain(RUNBOOK.word);
  });

  it.skipIf(spawnSync('pdftotext', ['-v']).error !== undefined)(
    'is read by pdftotext as the runbook’s text (as the API reads it)',
    () => {
      const read = spawnSync('pdftotext', ['-', '-'], {
        input: runbookPdf(ROOT, '2026-12-25').buffer,
        encoding: 'latin1',
      });
      expect(read.status).toBe(0);
      expect(read.stdout.replace(/\s+/g, ' ')).toContain(RUNBOOK.phrase);
      expect(read.stdout).toContain('release 2026-12-25');
    },
  );

  it('searches by a word only the runbook uses, and asks in words the runbook does not use', () => {
    const runbook = readFileSync(join(ROOT, RUNBOOK.path), 'utf8');
    expect(runbook.replace(/\s+/g, ' ')).toContain(RUNBOOK.phrase);
    expect(runbook).toContain(RUNBOOK.word);
    for (const file of runbookFolderFiles(ROOT))
      expect(file.bytes.toString('utf8').toLowerCase()).not.toContain(RUNBOOK.word);
    expect(RUNBOOK_FOLDER.files).not.toContain(RUNBOOK.path);
    expect(RUNBOOK.paraphrase.toLowerCase()).not.toContain(RUNBOOK.word);
  });

  it('wraps Markdown into lines a 10 pt Courier page holds, keeping every word', () => {
    const lines = markdownLines(`# Title\n\n${'word '.repeat(60)}\n\n\`\`\`text\na -> b\n\`\`\``);
    expect(lines[0]).toBe('Title');
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(84);
    expect(
      lines
        .join(' ')
        .split(/\s+/)
        .filter((w) => w === 'word'),
    ).toHaveLength(60);
    expect(lines).toContain('a -> b');
  });

  it('says how long a voice note is from its WAV header', () => {
    expect(wavSeconds(toneWav(4))).toBe(4);
    expect(() => wavSeconds(Buffer.from('not a wav file at all, really'))).toThrow();
  });

  it('documents for every step that creates content how a rerun avoids adding it again', () => {
    for (const id of ['capture-upload', 'capture-folder', 'capture-phone', 'work-items'])
      expect(STEPS.find((step) => step.id === id)?.creates).toMatch(/rerun|later run/);
    expect(existsSync(join(ROOT, 'docs/assets/layers.svg'))).toBe(true);
  });
});

describe('skipped is never passed', () => {
  it('ends a step that skips as skipped, one that throws as failed, one that returns as passed', () => {
    expect(outcomeOf(undefined)).toBe('passed');
    expect(outcomeOf(new Skip('no reader model'))).toBe('skipped');
    expect(outcomeOf(new Error('Skip'))).toBe('failed');
    expect(outcomeOf('a string')).toBe('failed');
  });

  it('exits 0 only when every step passed, 1 on any failure, 3 when one was skipped', () => {
    const r = (outcome: string) => ({ outcome });
    expect(exitCode([r('passed'), r('passed')])).toBe(0);
    expect(exitCode([r('passed'), r('skipped')])).toBe(3);
    expect(exitCode([r('skipped'), r('failed')])).toBe(1);
  });

  it('does not pass search by meaning on a words-only host, nor on a words-only match', () => {
    const wordsOnlyHost = meaningVerdict({
      unavailable: true,
      inMeaningList: false,
      inWordList: true,
    });
    expect(wordsOnlyHost.outcome).toBe('skipped');
    expect(wordsOnlyHost.note).toMatch(/words only/);
    expect(
      meaningVerdict({ unavailable: false, inMeaningList: false, inWordList: true }).outcome,
    ).toBe('failed');
    expect(
      meaningVerdict({ unavailable: false, inMeaningList: false, inWordList: false }).outcome,
    ).toBe('failed');
    // Even a meaning-list hit is not a pass when the page also said meaning was unavailable.
    expect(
      meaningVerdict({ unavailable: true, inMeaningList: true, inWordList: true }).outcome,
    ).toBe('skipped');
    expect(
      meaningVerdict({ unavailable: false, inMeaningList: true, inWordList: false, rank: 2 }),
    ).toEqual({
      outcome: 'passed',
      note: 'answered by meaning: the record is related by meaning (rank 2)',
    });
  });

  it('passes Ask only for the reader’s own model with a citation', () => {
    expect(askVerdict({ backend: 'reader_device', citations: 2, wordsOnly: false }).outcome).toBe(
      'passed',
    );
    expect(askVerdict({ backend: 'reader_device', citations: 0, wordsOnly: false }).outcome).toBe(
      'failed',
    );
    expect(askVerdict({ backend: 'none', citations: 0, wordsOnly: true }).outcome).toBe('skipped');
    expect(askVerdict({ backend: 'organization', citations: 3, wordsOnly: false }).outcome).toBe(
      'failed',
    );
  });

  it('lists what is not in this release, and refuses to run a step for it', () => {
    const ids = new Set(STEPS.map((step) => step.id));
    for (const gap of PENDING) {
      expect(ids.has(gap.id)).toBe(false);
      expect(gap.reason).not.toBe('');
    }
    expect(PENDING.map((gap) => gap.id)).toEqual(
      expect.arrayContaining(['master-document', 'hosted-mcp', 'people']),
    );
    const runner = join(ROOT, 'apps/web/e2e/host/receipts.mjs');
    const listed = spawnSync(process.execPath, [runner, '--list'], { encoding: 'utf8' });
    expect(listed.stdout).toContain('(master-document)\tMaster document\tnot in this release');
    const refused = spawnSync(
      process.execPath,
      [
        runner,
        '--web',
        'https://kf.example',
        '--out',
        '/x',
        '--release',
        'r',
        '--only',
        'hosted-mcp',
      ],
      {
        env: {
          PATH: '',
          KF_RECEIPTS_USERNAME: 'a',
          KF_RECEIPTS_PASSWORD: 'long-password',
          KF_RECEIPTS_TOTP_SECRET: RFC_SEED_BASE32,
        },
        encoding: 'utf8',
      },
    );
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('no step for hosted-mcp: not in this release');
  });
});

describe('the fixture wrapper signs personas in on localhost only', () => {
  const fixture = join(ROOT, 'apps/web/e2e/host/fixture.mjs');
  const runner = join(ROOT, 'apps/web/e2e/host/receipts.mjs');
  const personaPassword = 'persona-password-on-this-computer';
  const go = (args: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'kf-receipts-fixture-'));
    try {
      const personas = join(dir, 'personas.txt');
      writeFileSync(
        personas,
        `antoine.morel\t${personaPassword}\nfarida.benziane\t${personaPassword}-2\n`,
      );
      return spawnSync(process.execPath, [fixture, ...args], {
        env: { PATH: process.env.PATH ?? '', KF_VERACIER_PERSONAS: personas },
        encoding: 'utf8',
        timeout: 30_000,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const rest = ['--out', '/nonexistent', '--release', 'r', '--only', 'nope'];

  it('hands a single localhost --web to the runner (which then refuses the unknown step)', () => {
    const result = go(['--web', 'http://localhost:3650', ...rest]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('receipts: unknown step: nope');
  });

  it('refuses a repeated or mismatched --web before it starts the runner', () => {
    for (const args of [
      ['--web', 'http://localhost:3650', '--web', 'https://kf-vps-1.example', ...rest],
      ['--web=http://localhost:3650', '--web', 'https://kf-vps-1.example', ...rest],
      ['--web', 'https://kf-vps-1.example', '--web', 'http://localhost:3650', ...rest],
      ['--web', 'https://kf-vps-1.example', ...rest],
      ['--list', '--web', 'https://kf-vps-1.example'],
      [...rest],
    ]) {
      const result = go(args);
      expect(result.status, args.join(' ')).toBe(2);
      // "fixture:" is the wrapper's own refusal; the runner's would say "receipts:".
      expect(result.stderr, args.join(' ')).toMatch(/^fixture: /);
      expect(result.stderr).not.toContain('receipts:');
      expect(`${result.stdout}${result.stderr}`).not.toContain(personaPassword);
    }
  });

  it('runner: refuses a repeated option, and any origin but localhost when told it holds fixture accounts', () => {
    const env = {
      PATH: '',
      KF_RECEIPTS_USERNAME: 'a',
      KF_RECEIPTS_PASSWORD: 'long-password',
      KF_RECEIPTS_TOTP_SECRET: RFC_SEED_BASE32,
    };
    const twice = spawnSync(
      process.execPath,
      [runner, '--web', 'https://a.example', '--web', 'https://b.example', ...rest],
      { env, encoding: 'utf8' },
    );
    expect(twice.status).toBe(2);
    expect(twice.stderr).toContain('--web is given more than once');
    const fixtureOnly = spawnSync(
      process.execPath,
      [runner, '--web', 'https://kf.example', ...rest],
      {
        env: { ...env, KF_RECEIPTS_LOOPBACK_ONLY: '1' },
        encoding: 'utf8',
      },
    );
    expect(fixtureOnly.status).toBe(2);
    expect(fixtureOnly.stderr).toContain('--web must be on localhost');
  });

  it('reads arguments once each, and rebuilds them as read', () => {
    expect(() => parseRunnerArgs(['--web', 'a', '--web', 'b'])).toThrow('--web');
    expect(() => parseRunnerArgs(['--only', 'a', '--only=b'])).toThrow('--only');
    expect(() => parseRunnerArgs(['--wbe', 'a'])).toThrow();
    expect(() => parseRunnerArgs(['stray'])).toThrow();
    const values = parseRunnerArgs(['--release=r', '--web', 'http://localhost:1', '--enrol']);
    expect(runnerArgs(values)).toEqual([
      '--web',
      'http://localhost:1',
      '--release',
      'r',
      '--enrol',
    ]);
  });
});

describe('a ntfy topic is a secret', () => {
  const address = 'https://ntfy.sh/kf-receipts-topic-7c1d2e9a4b';
  const secrets = secretsFromEnv({ KF_RECEIPTS_NTFY_URL: address });

  it('is scrubbed whole and by its topic alone', () => {
    expect(secrets).toContain(address);
    expect(secrets).toContain('kf-receipts-topic-7c1d2e9a4b');
  });

  it('never reaches receipt.json or the README, wherever a step put it', () => {
    const { json, readme } = receiptDocuments(
      {
        web: 'https://kf.example',
        release: 'r1',
        started: '2026-12-25T00:00:00.000Z',
        finished: '2026-12-25T00:10:00.000Z',
        browser: 'chromium 1',
        results: [
          {
            step: 'notifications',
            feature: 'Notifications',
            title: 'Notification settings',
            outcome: 'failed',
            problem: `the test push to ${address} was refused`,
            notes: [`typed ${address}`, 'topic kf-receipts-topic-7c1d2e9a4b'],
            screenshots: ['notifications.png'],
            visited: [
              `/settings/notifications?to=${encodeURIComponent(address)}`,
              `/x?t=${address}`,
            ],
            durationMs: 1,
          },
        ],
        pending: [],
      },
      secrets,
    );
    for (const text of [json, readme]) {
      expect(text).not.toContain(address);
      expect(text).not.toContain('kf-receipts-topic-7c1d2e9a4b');
      expect(text).toContain('[secret]');
    }
    expect(JSON.parse(json).failed).toBe(1);
    expect(readme).toContain('| Notifications | Notification settings | failed |');
  });

  it('is never photographed: fields are masked, and a page that shows it is refused', () => {
    const asked: string[] = [];
    const page = {
      locator: (selector: string) => {
        asked.push(selector);
        return { selector };
      },
    };
    const options = screenshotOptions(page, '/out/notifications.png');
    expect(options.mask).toEqual([{ selector: MASKED_FIELDS }]);
    expect(options.fullPage).toBe(true);
    expect(asked).toEqual([MASKED_FIELDS]);
    // Text fields are masked; choices (which hold no text) are kept.
    expect(MASKED_FIELDS).toMatch(
      /^input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\), textarea$/,
    );
    const web = 'https://kf.example';
    expect(
      photoRefusal({ url: `${web}/settings/notifications`, web, text: 'Connected.', secrets }),
    ).toBeNull();
    expect(
      photoRefusal({
        url: `${web}/settings/notifications`,
        web,
        text: `Sent to ${address}`,
        secrets,
      }),
    ).toBe('refused to photograph a page that shows a secret');
    expect(photoRefusal({ url: `${web}/auth/login`, web, text: '', secrets })).toMatch(/outside/);
    expect(photoRefusal({ url: 'https://kf.example.evil/x', web, text: '', secrets })).toMatch(
      /outside/,
    );
  });

  it('is cleared from its field before the step can be photographed or fail', () => {
    const source = readFileSync(join(ROOT, 'apps/web/e2e/host/steps.mjs'), 'utf8');
    const step = source.slice(source.indexOf("id: 'notifications'"));
    const typed = step.indexOf('address.fill(env.ntfyUrl)');
    const cleared = step.indexOf("await address.fill('')");
    const finallyAt = step.indexOf('} finally {');
    expect(typed).toBeGreaterThan(0);
    expect(step.lastIndexOf('try {', typed)).toBeGreaterThan(0);
    expect(finallyAt).toBeGreaterThan(typed);
    expect(cleared).toBeGreaterThan(finallyAt);
    // No screenshot between typing the address and clearing it.
    expect(step.slice(typed, cleared)).not.toContain('shot(');
    const runnerSource = readFileSync(join(ROOT, 'apps/web/e2e/host/receipts.mjs'), 'utf8');
    expect(runnerSource).toContain('page.screenshot(screenshotOptions(');
    expect(runnerSource.match(/page\.screenshot\(/g)).toHaveLength(1);
  });
});
