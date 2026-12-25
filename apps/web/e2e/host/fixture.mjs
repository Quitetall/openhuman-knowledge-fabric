#!/usr/bin/env node
/**
 * The receipts runner against a fixture stack on this computer, as two Véracier personas: the
 * author (a group director, who reads what it adds) and the reviewer (who acts with technical
 * authority). Their passwords are read from the personas file and handed to the runner in its
 * environment, as the secrets store hands the real members' on a deployed host; they are never
 * printed. Every argument is the runner's own (receipts.mjs), and `--web` must be on localhost:
 * this never signs a persona in anywhere else.
 *
 *   node apps/web/e2e/host/fixture.mjs --web http://localhost:3650 --out /tmp/kf-receipts-dev/r1 \
 *     --release 2026-12-25
 *
 *   KF_VERACIER_PERSONAS         the personas file (default ~/.config/kf/veracier-personas.txt)
 *   KF_RECEIPTS_FIXTURE_AUTHOR   default antoine.morel
 *   KF_RECEIPTS_FIXTURE_REVIEWER default farida.benziane
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webOrigin } from './rules.mjs';

const args = process.argv.slice(2);
/** Whether `--web` names a stack on this computer; anything else, or nothing, is refused. */
function onThisComputer() {
  if (!args.includes('--web')) return false;
  try {
    return webOrigin(args[args.indexOf('--web') + 1]).loopback;
  } catch {
    return false;
  }
}
if (!onThisComputer() && !args.includes('--list')) {
  process.stderr.write('fixture: --web must be a fixture stack on localhost\n');
  process.exit(2);
}

const personas =
  process.env.KF_VERACIER_PERSONAS ?? join(homedir(), '.config/kf/veracier-personas.txt');
const passwords = new Map(
  readFileSync(personas, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => line.split('\t'))
    .filter((fields) => fields.length >= 2 && fields[0] !== '' && fields[1] !== '')
    .map((fields) => [fields[0], fields[1]]),
);
const author = process.env.KF_RECEIPTS_FIXTURE_AUTHOR ?? 'antoine.morel';
const reviewer = process.env.KF_RECEIPTS_FIXTURE_REVIEWER ?? 'farida.benziane';
for (const name of [author, reviewer]) {
  if (!passwords.has(name)) {
    process.stderr.write(`fixture: ${name} is not in the personas file\n`);
    process.exit(2);
  }
}

const env = { ...process.env };
for (const name of Object.keys(env)) if (name.startsWith('KF_RECEIPTS_')) delete env[name];
for (const name of ['KF_RECEIPTS_READER_MODEL_PORT', 'KF_RECEIPTS_READER_MODEL'])
  if (process.env[name] !== undefined) env[name] = process.env[name];
Object.assign(env, {
  KF_RECEIPTS_USERNAME: author,
  KF_RECEIPTS_PASSWORD: passwords.get(author),
  KF_RECEIPTS_REVIEWER_USERNAME: reviewer,
  KF_RECEIPTS_REVIEWER_PASSWORD: passwords.get(reviewer),
});
const runner = join(dirname(fileURLToPath(import.meta.url)), 'receipts.mjs');
const run = spawnSync(process.execPath, [runner, ...args], { env, stdio: 'inherit' });
process.exit(run.status ?? 2);
