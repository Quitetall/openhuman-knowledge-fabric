#!/usr/bin/env node
/**
 * The receipts runner against a fixture stack on this computer, as two Véracier personas: the
 * author (a group director, who reads what it adds) and the reviewer (who acts with technical
 * authority). Their passwords are read from the personas file and handed to the runner in its
 * environment, as the secrets store hands the real members' on a deployed host; they are never
 * printed. Every argument is the runner's own (receipts.mjs), each given once, and `--web` must be
 * on localhost: this never signs a persona in anywhere else, and the runner, told so by
 * KF_RECEIPTS_LOOPBACK_ONLY, refuses any other origin itself.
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
import { parseRunnerArgs, runnerArgs, webOrigin } from './rules.mjs';

function refuse(message) {
  process.stderr.write(`fixture: ${message}\n`);
  process.exit(2);
}

// The arguments are read as the runner reads them, each option once, and handed on rebuilt from
// what was read: the `--web` checked here is the only `--web` the runner sees.
let values;
try {
  values = parseRunnerArgs(process.argv.slice(2));
} catch (error) {
  refuse(error.message);
}
let loopback = false;
try {
  loopback = values.web !== undefined && webOrigin(values.web).loopback;
} catch {
  // not an origin at all: refused below
}
if (!loopback && (values.web !== undefined || !values.list))
  refuse('--web must be a fixture stack on localhost');
const args = runnerArgs(values);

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
  KF_RECEIPTS_LOOPBACK_ONLY: '1',
  KF_RECEIPTS_USERNAME: author,
  KF_RECEIPTS_PASSWORD: passwords.get(author),
  KF_RECEIPTS_REVIEWER_USERNAME: reviewer,
  KF_RECEIPTS_REVIEWER_PASSWORD: passwords.get(reviewer),
});
const runner = join(dirname(fileURLToPath(import.meta.url)), 'receipts.mjs');
const run = spawnSync(process.execPath, [runner, ...args], { env, stdio: 'inherit' });
process.exit(run.status ?? 2);
