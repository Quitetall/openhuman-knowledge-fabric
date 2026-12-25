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
  guardedFill,
  issuerOrigin,
  makeScrub,
  meaningVerdict,
  MASKED_FIELDS,
  outcomeOf,
  parseRunnerArgs,
  pdfPages,
  photoRefusal,
  plainTitle,
  receiptDocuments,
  RECEIPT_TITLE_RELEASE,
  receiptTitle,
  releaseId,
  runnerArgs,
  screenshotOptions,
  secretsFromEnv,
  signInRefusal,
  Skip,
  tokenDestinationRefusal,
  onWeb,
  webOrigin,
} from '../../apps/web/e2e/host/rules.mjs';
import {
  offenders,
  PENDING,
  revokeLive,
  STEPS,
  takeRetries,
  testPush,
  titleWords,
} from '../../apps/web/e2e/host/steps.mjs';
import { base32Decode, freshCode, hotp, totp } from '../../apps/web/e2e/host/totp.mjs';
import {
  PASSKEY_AUTHENTICATOR,
  realmBase,
  signInWithPasskey,
  signingInPage,
} from '../../apps/web/e2e/passkey.mjs';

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

  it('takes a page for the host’s own only on the host’s exact origin', () => {
    const web = 'https://kf-vps-1.taildf1017.ts.net';
    expect(onWeb(`${web}/search`, web)).toBe(true);
    expect(onWeb(new URL(`${web}/session/select`), web)).toBe(true);
    // kf-vps-1, 2026-12-25: its sign-in is on a port of the same name, and the address starts
    // with the web origin's text. Taken for the host's page, the sign-in form was never filled.
    expect(onWeb(`${web}:8444/realms/knowledge-fabric/protocol/openid-connect/auth`, web)).toBe(
      false,
    );
    expect(onWeb(`${web}.attacker.example/`, web)).toBe(false);
    expect(onWeb('http://kf-vps-1.taildf1017.ts.net/', web)).toBe(false);
    expect(onWeb('http://localhost:3650/', 'http://localhost:3650')).toBe(true);
    expect(onWeb('http://localhost:8180/realms/x', 'http://localhost:3650')).toBe(false);
    expect(onWeb('not a url', web)).toBe(false);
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

  it('knows the release part of every title it wrote, as written and as a page shows it', () => {
    const release = 'knowledge-fabric-a172b8c35ccf';
    const written = receiptTitle(release, 'private-host runbook');
    const found = (text: string) => text.match(RECEIPT_TITLE_RELEASE) ?? [];
    expect(found(written)).toEqual([`Receipt ${release}:`]);
    expect(found('Photo: Receipt knowledge fabric a172b8c35ccf: layers diagram')).toEqual([
      'Receipt knowledge fabric a172b8c35ccf:',
    ]);
    expect(found(receiptTitle('2026-12-25', 'a phone capture'))).toEqual(['Receipt 2026-12-25:']);
    // Only the runner's prefix: a digest anywhere else is the application's and stays flagged.
    expect(found('Content digest a172b8c35ccf9e01: verified')).toEqual([]);
    expect(found('Receipt of the payment, see a172b8c35ccf')).toEqual([]);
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
    for (const id of [
      'capture-upload',
      'capture-folder',
      'capture-phone',
      'work-items',
      'mcp',
      'sign-in-passkey',
    ])
      expect(STEPS.find((step) => step.id === id)?.creates).toMatch(/rerun|later run/);
    expect(existsSync(join(ROOT, 'docs/assets/layers.svg'))).toBe(true);
  });
});

describe('the passkey step', () => {
  const step = STEPS.find((candidate) => candidate.id === 'sign-in-passkey');

  it('uses a platform passkey that verifies its person, which is what the realm requires', () => {
    expect(PASSKEY_AUTHENTICATOR).toEqual({
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    });
    const realm = JSON.parse(
      readFileSync(join(ROOT, 'deploy/keycloak/knowledge-fabric-realm.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(realm.webAuthnPolicyPasswordlessPasskeysEnabled).toBe(true);
    expect(realm.webAuthnPolicyPasswordlessRequireResidentKey).toBe('Yes');
    expect(realm.webAuthnPolicyPasswordlessUserVerificationRequirement).toBe('required');
  });

  it('finds the realm from the sign-in page the host sends a browser to', () => {
    const realm = realmBase(
      'https://kf.example:8444/realms/knowledge-fabric/protocol/openid-connect/auth?state=x',
    );
    expect(realm).toBe('https://kf.example:8444/realms/knowledge-fabric');
    expect(signingInPage(realm)).toBe(
      'https://kf.example:8444/realms/knowledge-fabric/account/account-security/signing-in',
    );
    expect(() => realmBase('https://kf.example/search')).toThrow(/not a Keycloak realm/);
  });

  it('is a Sign-in step that types nothing itself, and removes the passkey in a finally', () => {
    expect(step?.feature).toBe('Sign-in');
    const source = step?.run.toString() ?? '';
    // The only password it can type is Keycloak asking the member's own tab to sign in again,
    // through signInAgain, which checks the page's origin before each keystroke.
    for (const typed of [source, signInWithPasskey.toString()]) {
      expect(typed).not.toMatch(/\.fill\(|guardedFill|\.type\(|keyboard/);
    }
    expect(source).toMatch(/signInRefusal\(fresh\.url\(\)\)[\s\S]*?if \(refusal !== null\) throw/);
    // (The test's transform may call an import as `(0, module.removePasskeys)(tab`.)
    expect(source).toMatch(/\} finally \{[\s\S]*?removePasskeys\)?\(tab/);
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

  it('lists what it does not show and why, and refuses to run a step for it', () => {
    const ids = new Set(STEPS.map((step) => step.id));
    for (const gap of PENDING) {
      expect(ids.has(gap.id)).toBe(false);
      expect(gap.reason).not.toBe('');
    }
    expect(PENDING.map((gap) => gap.id)).toEqual(
      expect.arrayContaining(['qualification', 'sign-in-google']),
    );
    // Passkeys have their step; only Google, which needs the owner's own OAuth client, is a gap.
    expect(ids.has('sign-in-passkey')).toBe(true);
    expect(PENDING.some((gap) => gap.id.includes('passkey'))).toBe(false);
    expect(PENDING.find((gap) => gap.id === 'sign-in-google')?.reason).toMatch(/OAuth client/);
    const runner = join(ROOT, 'apps/web/e2e/host/receipts.mjs');
    const listed = spawnSync(process.execPath, [runner, '--list'], { encoding: 'utf8' });
    expect(listed.stdout).toContain(
      '(qualification)\tPeople (invite, Start Here, qualification, role presets)\ta pack says',
    );
    // A feature in this release has its step, not a gap.
    for (const id of ['master-document', 'mcp', 'people', 'notifications', 'install-iphone'])
      expect(ids.has(id), id).toBe(true);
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
        'qualification',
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
    expect(refused.stderr).toContain('no step for qualification: --list says why');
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
    expect(MASKED_FIELDS.split(', ')).toEqual([
      'input:not([type="checkbox"]):not([type="radio"])',
      'textarea',
      '[data-new-connection]',
    ]);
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
    // The step types the address only through testPush, whose order is tested with a stand-in
    // page below (typed, sent, cleared, then photographed; disconnected whatever happened).
    const source = readFileSync(join(ROOT, 'apps/web/e2e/host/steps.mjs'), 'utf8');
    const step = source.slice(source.indexOf("id: 'notifications'"));
    expect(step.slice(0, step.indexOf('\n  },'))).toContain('await testPush(page, {');
    expect(source.match(/ntfyUrl|address\.fill|field\.fill\(address\)/g)?.sort()).toEqual([
      'field.fill(address)',
      'ntfyUrl',
      'ntfyUrl',
    ]);
    const runnerSource = readFileSync(join(ROOT, 'apps/web/e2e/host/receipts.mjs'), 'utf8');
    expect(runnerSource).toContain('page.screenshot(screenshotOptions(');
    expect(runnerSource.match(/page\.screenshot\(/g)).toHaveLength(1);
  });
});

describe('a page not known to be clean is not photographed', () => {
  it('refuses a page whose text could not be read', () => {
    const web = 'https://kf.example';
    expect(photoRefusal({ url: `${web}/`, web, text: null, secrets: ['a-secret'] })).toBe(
      'refused to photograph a page whose text could not be read',
    );
    expect(photoRefusal({ url: `${web}/`, web, text: '', secrets: ['a-secret'] })).toBeNull();
    const runner = readFileSync(join(ROOT, 'apps/web/e2e/host/receipts.mjs'), 'utf8');
    expect(runner).toMatch(/\.innerText\(\{ timeout: 10_000 \}\)\s*\.catch\(\(\) => null\)/);
  });
});

describe('a password or code is typed only where the run may sign in', () => {
  const deployed = {
    web: 'https://kf-vps-1.example.ts.net',
    loopback: false,
    loopbackOnly: false,
    issuer: 'https://kf-vps-1.example.ts.net:8444',
  };
  const fixture = {
    web: 'http://localhost:3650',
    loopback: true,
    loopbackOnly: true,
    issuer: undefined,
  };

  it('reads --issuer as an https origin or a port on the host’s name', () => {
    expect(issuerOrigin(undefined, deployed.web)).toBeUndefined();
    expect(issuerOrigin('8444', deployed.web)).toBe('https://kf-vps-1.example.ts.net:8444');
    expect(issuerOrigin('https://id.example/', deployed.web)).toBe('https://id.example');
    for (const bad of ['http://id.example', 'id.example', 'https://id.example/realms/x'])
      expect(() => issuerOrigin(bad, deployed.web)).toThrow(/--issuer/);
  });

  it('accepts the host and its declared sign-in, and refuses every other origin', () => {
    expect(signInRefusal(`${deployed.web}/auth/login`, deployed)).toBeNull();
    expect(
      signInRefusal('https://kf-vps-1.example.ts.net:8444/realms/kf/login', deployed),
    ).toBeNull();
    for (const elsewhere of [
      'https://kf-vps-1.example.ts.net:8445/realms/kf/login',
      'https://evil.example/realms/kf/login',
      'http://kf-vps-1.example.ts.net/auth/login',
      'http://localhost:18650/realms/kf/login',
      'not a url',
    ])
      expect(signInRefusal(elsewhere, deployed), elsewhere).toMatch(/^refused to sign in/);
    expect(
      signInRefusal('https://kf-vps-1.example.ts.net:8444/x', { ...deployed, issuer: undefined }),
    ).toMatch(/^refused/);
  });

  it('on a fixture stack, accepts localhost only, whatever the issuer says', () => {
    expect(signInRefusal('http://localhost:18650/realms/kf/login', fixture)).toBeNull();
    expect(signInRefusal('http://127.0.0.1:18650/realms/kf/login', fixture)).toBeNull();
    expect(
      signInRefusal('https://kf-vps-1.example.ts.net:8444/realms/kf/login', {
        ...fixture,
        issuer: 'https://kf-vps-1.example.ts.net:8444',
      }),
    ).toMatch(/only localhost/);
    // The flag alone holds, even if --web were not on localhost.
    expect(
      signInRefusal(`${deployed.web}/auth/login`, { ...deployed, loopbackOnly: true }),
    ).toMatch(/only localhost/);
  });

  it('checks the page’s own address before it types, and types nothing when refused', async () => {
    const typed: string[] = [];
    const page = (url: string) => ({
      url: () => url,
      locator: (selector: string) => ({
        fill: async (value: string) => {
          typed.push(`${selector}=${value}`);
        },
      }),
    });
    await expect(
      guardedFill(page('https://evil.example/login'), '#password', 'pw-secret', deployed),
    ).rejects.toThrow('refused to sign in on https://evil.example');
    expect(typed).toEqual([]);
    await guardedFill(page(`${deployed.web}/auth/login`), '#password', 'pw-secret', deployed);
    expect(typed).toEqual(['#password=pw-secret']);
    // The runner types nothing any other way.
    const runner = readFileSync(join(ROOT, 'apps/web/e2e/host/receipts.mjs'), 'utf8');
    expect(runner).not.toMatch(/\.fill\(/);
    for (const selector of ['#username', '#password', '#otp', '#totp'])
      expect(runner).toContain(`guardedFill(page, '${selector}'`);
  });

  it('runner: refuses an --issuer that is not an https origin or a port', () => {
    const result = spawnSync(
      process.execPath,
      [
        join(ROOT, 'apps/web/e2e/host/receipts.mjs'),
        ...['--web', 'https://kf.example', '--issuer', 'http://id.example'],
        ...['--out', '/nonexistent', '--release', 'r', '--only', 'nope'],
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
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--issuer must be');
  });
});

describe('the test push never leaves a phone connected', () => {
  const web = 'https://kf.example';
  const address = 'https://ntfy.example/kf-receipts-topic-0b5e';
  /** A stand-in for the notifications page: what the server would do with each click. */
  const settings = (scenario: {
    connect: 'connected' | 'hangs' | 'shows-address';
    disconnects: boolean;
  }) => {
    const log: string[] = [];
    const notes: string[] = [];
    let url = `${web}/settings/notifications`;
    let phone = 'none';
    let field = '';
    const page = {
      url: () => url,
      goto: async (to: string) => {
        log.push(`load ${new URL(to).pathname}`);
        url = to;
      },
      locator: (selector: string) => ({
        getAttribute: async () => (selector === '[data-phone]' ? phone : null),
        locator: () => ({ click: async () => log.push('open the steps') }),
        innerText: async () =>
          scenario.connect === 'shows-address' ? `Sent to ${address}` : 'Your phone is connected.',
      }),
      getByLabel: () => ({
        fill: async (value: string) => {
          field = value;
          log.push(value === '' ? 'clear the address' : 'type the address');
        },
        count: async () => 1,
        inputValue: async () => field,
      }),
      getByRole: (_role: string, { name }: { name: string }) => ({
        click: async () => {
          log.push(name);
          if (name === 'Send a test and connect') {
            // The server connects the phone, whatever the page does next.
            phone = 'connected';
            if (scenario.connect !== 'hangs')
              url = `${web}/settings/notifications?done=Your+phone+is+connected`;
          }
          if (name === 'Disconnect my phone' && scenario.disconnects) {
            phone = 'none';
            url = `${web}/settings/notifications?disconnected=1`;
          }
        },
      }),
      waitForURL: async () => {
        if (scenario.connect === 'hangs' && !log.includes('Disconnect my phone'))
          throw new Error('page.waitForURL: Timeout 45000ms exceeded.');
      },
    };
    const shot = async () => {
      log.push(`photograph (field holds ${field === '' ? 'nothing' : 'the address'})`);
    };
    return { page, log, notes, shot, phone: () => phone };
  };

  it('sends, photographs with the field empty, and disconnects', async () => {
    const run = settings({ connect: 'connected', disconnects: true });
    await testPush(run.page, { web, address, note: (n) => run.notes.push(n), shot: run.shot });
    expect(run.log).toEqual([
      'open the steps',
      'type the address',
      'Send a test and connect',
      'clear the address',
      'photograph (field holds nothing)',
      'load /settings/notifications',
      'Disconnect my phone',
    ]);
    expect(run.phone()).toBe('none');
    expect(run.notes.at(-1)).toMatch(/disconnected again/);
  });

  it('disconnects after a submission that never came back, then fails with what happened', async () => {
    const run = settings({ connect: 'hangs', disconnects: true });
    await expect(
      testPush(run.page, { web, address, note: (n) => run.notes.push(n), shot: run.shot }),
    ).rejects.toThrow('Timeout 45000ms');
    expect(run.log).toContain('clear the address');
    expect(run.log.slice(-2)).toEqual(['load /settings/notifications', 'Disconnect my phone']);
    expect(run.log.some((line) => line.startsWith('photograph'))).toBe(false);
    expect(run.phone()).toBe('none');
  });

  it('fails loudly when the phone cannot be disconnected, saying what failed first', async () => {
    const run = settings({ connect: 'shows-address', disconnects: false });
    const failed = testPush(run.page, {
      web,
      address,
      note: (n) => run.notes.push(n),
      shot: run.shot,
    });
    await expect(failed).rejects.toThrow(/^THE PHONE IS STILL CONNECTED \(connected\)/);
    await expect(failed).rejects.toThrow('the page shows the ntfy address back');
    expect(run.log.some((line) => line.startsWith('photograph'))).toBe(false);
  });
});

describe('an assistant connection token', () => {
  const deployed = { web: 'https://kf-vps-1.example.ts.net', loopback: false, loopbackOnly: false };

  it('is sent only to the host’s own origin, or to localhost for a fixture stack', () => {
    expect(tokenDestinationRefusal(`${deployed.web}/mcp`, deployed)).toBeNull();
    for (const elsewhere of [
      'https://mcp.example/mcp',
      'http://kf-vps-1.example.ts.net/mcp',
      'https://kf-vps-1.example.ts.net:8444/mcp',
      'http://localhost:4660/mcp',
      'nothing',
    ])
      expect(tokenDestinationRefusal(elsewhere, deployed), elsewhere).toMatch(/^refused/);
    const fixture = { web: 'http://localhost:3650', loopback: true, loopbackOnly: true };
    expect(tokenDestinationRefusal('http://localhost:4660/mcp', fixture)).toBeNull();
    expect(tokenDestinationRefusal(`${deployed.web}/mcp`, fixture)).toMatch(/not on this computer/);
  });

  it('is masked in every screenshot, and kept out of every kept file', () => {
    expect(MASKED_FIELDS).toContain('[data-new-connection]');
    const runner = readFileSync(join(ROOT, 'apps/web/e2e/host/receipts.mjs'), 'utf8');
    expect(runner).toMatch(/secret: \(value\) => \{[\s\S]*?SECRETS\.unshift\(value\)/);
    expect(runner).toContain("throw new Error('refused to keep a file that holds a secret')");
  });

  /** A stand-in /assistants page: each revoke takes one live row away, unless it fails. */
  const assistants = (rows: number, revokes: boolean) => {
    let live = rows;
    const clicks: string[] = [];
    const page = {
      goto: async (to: string) => {
        clicks.push(`load ${new URL(to).pathname}`);
      },
      waitForTimeout: async () => {
        clicks.push('wait');
      },
      // The connection rows; any other element asked for (an error heading) is not on the page.
      locator: (selector: string) => ({
        count: async () => (selector.startsWith('tr[') ? live : 0),
        waitFor: async () => undefined,
        first: () => ({
          waitFor: async () => undefined,
          locator: () => ({
            click: async () => {
              clicks.push('revoke');
              if (revokes) live -= 1;
            },
          }),
        }),
      }),
    };
    return { page, clicks };
  };

  it('is revoked, with any live one of its name an earlier run left', async () => {
    const run = assistants(2, true);
    expect(await revokeLive(run.page, 'https://kf.example', 'Receipt r1: receipts run')).toBeNull();
    expect(run.clicks).toEqual(['load /assistants', 'revoke', 'revoke']);
    // A revoke that has not taken yet is waited for, not clicked again at once.
    const slow = assistants(1, false);
    await revokeLive(slow.page, 'https://kf.example', 'Receipt r1: receipts run');
    expect(slow.clicks.filter((c) => c === 'revoke')).toHaveLength(5);
    expect(slow.clicks.filter((c) => c === 'wait')).toHaveLength(5 * 60);
  });

  it('fails loudly when it cannot be revoked', async () => {
    const run = assistants(1, false);
    expect(await revokeLive(run.page, 'https://kf.example', 'Receipt r1: receipts run')).toBe(
      'THE CONNECTION IS STILL LIVE (1): revoke “Receipt r1: receipts run” by hand on /assistants',
    );
  });

  it('is revoked after whatever the step did, then refused 401 as revoked', () => {
    const source = readFileSync(join(ROOT, 'apps/web/e2e/host/steps.mjs'), 'utf8');
    const step = source.slice(source.indexOf("id: 'mcp'"), source.indexOf("id: 'nav-walk'"));
    const caught = step.indexOf('failure = error;');
    const revoked = step.indexOf('await revokeLive(page, web, name)');
    const rethrown = step.indexOf('if (failure !== undefined) throw failure;');
    const refused = step.indexOf(
      "assert.equal(after.status, 401, 'a call with the revoked token is refused')",
    );
    expect(caught).toBeGreaterThan(0);
    expect(revoked).toBeGreaterThan(caught);
    expect(rethrown).toBeGreaterThan(revoked);
    expect(refused).toBeGreaterThan(rethrown);
    expect(step).toContain('ctx.secret(token)');
    // Skipped, never passed, where the host does not serve /mcp.
    expect(step).toMatch(/probe\.status === 404\) \{\s*ctx\.skip\(/);
  });
});

describe('the master document’s exports', () => {
  it('counts a PDF’s pages with pdfinfo, and says when it cannot', () => {
    const answer =
      (stdout: string, status = 0) =>
      () => ({ status, stdout });
    expect(pdfPages('/x.pdf', answer('Title: x\nPages:          3\n'))).toBe(3);
    expect(() => pdfPages('/x.pdf', answer('Syntax Error', 1))).toThrow('pdfinfo');
    expect(
      pdfPages('/x.pdf', () => ({ error: new Error('ENOENT'), status: null, stdout: null })),
    ).toBeUndefined();
  });

  it.skipIf(spawnSync('pdfinfo', ['-v']).error !== undefined)(
    'reads a real PDF’s pages (the runbook PDF this runner makes)',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'kf-receipts-pdf-'));
      try {
        const path = join(dir, 'runbook.pdf');
        writeFileSync(path, runbookPdf(ROOT, '2026-12-25').buffer);
        expect(pdfPages(path, spawnSync)).toBeGreaterThan(1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('a rerun finds what an earlier run added', () => {
  it('matches a title as the page shows a file’s name: words, not the name', () => {
    const pdf = runbookPdf(ROOT, '2026-12-25').title;
    expect(titleWords('Receipt 2026-12-25: private host runbook')).toBe(titleWords(pdf));
    const photo = `Photo: ${phoneCapture('2026-12-25').photoName}`;
    expect(titleWords('Photo: Receipt 2026-12-25: Knowledge Fabric layers diagram')).toBe(
      titleWords(photo),
    );
    // Another release's record is another record.
    expect(titleWords('Receipt 2026-12-26: private host runbook')).not.toBe(titleWords(pdf));
    expect(takeRetries()).toEqual([]);
  });
});
