#!/usr/bin/env node
/* global fetch */
// The Véracier sample corpus on a machine that has none: the 80 PDFs `load --sample` ingests and
// the text extracted from them, fetched from the EDiTh dataset and checked against the overlay.
//
//   node fixtures/veracier/fetch-sample.mjs --corpus <dir> [--jobs 4]
//
// CI runs it before the live browser suites (.github/workflows/ci.yml, "browser · live stack");
// a workstation with the full corpus never needs it. The dataset is LightOn's EDiTh, published as
// `lightonai/veracier-industries` on the Hugging Face Hub (Apache-2.0; NOTICE carries the
// attribution), read at the revision named below, so a later upload cannot change what arrives.
//
//   1. MASTER_INDEX.csv, checked against its sha256 (extract-text.mjs reads it);
//   2. by_entity.tar.gz (1.5 GB), streamed: only the sample's PDFs are written, and the stream's
//      sha256 must equal the Hub's own LFS digest, or every file written is deleted;
//   3. each PDF's sha256 against overlay/documents.json, the digest the fixture was built from;
//   4. extract-text.mjs --only <the sample>, the text the loader ingests beside each PDF (its
//      TESSDATA_PREFIX names the tesseract data; CI uses the distribution's);
//   5. text/manifest.json for the sample, which fixtures/multi/organizations.mjs reads as "this
//      machine has the Véracier corpus".
//
// Idempotent: a PDF already present with its digest is kept, and the download is skipped when
// every one is; extract-text.mjs skips a document it already extracted. Nothing is printed but
// counts and paths.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATASET = 'lightonai/veracier-industries';
const REVISION = '844264a930674feacf6dee1844da77b0c4d66b2a';
const FILES = {
  index: {
    name: 'MASTER_INDEX.csv',
    sha256: '0b5498d97f6fedfdd5a93fd03dfa53a17d9210b6c96de5ea2fa43775e674029c',
  },
  archive: {
    name: 'by_entity.tar.gz',
    sha256: '7517e471475bf919ce41f166df74e4e48834b3e8fd84aea0dca6fbee78a7eb75',
  },
};

const url = (name) => `https://huggingface.co/datasets/${DATASET}/resolve/${REVISION}/${name}`;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const log = (line) => process.stderr.write(`${line}\n`);

function parseArgs(argv) {
  const out = { corpus: '', jobs: 4 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--corpus') out.corpus = argv[++i] ?? '';
    else if (a === '--jobs') out.jobs = Number(argv[++i]);
    else throw new Error(`unknown argument ${a}`);
  }
  if (out.corpus === '') throw new Error('--corpus <dir> is required');
  if (!Number.isInteger(out.jobs) || out.jobs < 1 || out.jobs > 8) throw new Error('--jobs 1..8');
  out.corpus = path.resolve(out.corpus);
  return out;
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], ...options });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`)),
    );
  });
}

async function fetchChecked(file) {
  const response = await fetch(url(file.name));
  if (!response.ok) throw new Error(`${file.name}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== file.sha256) throw new Error(`${file.name}: sha256 differs from the pin`);
  return bytes;
}

/** True when the file exists and its bytes have this digest. */
async function present(file, digest) {
  return existsSync(file) && sha256(await readFile(file)) === digest;
}

/**
 * Stream the archive through tar, writing only `members`, and hash the same bytes. A digest that
 * differs from the pin deletes what tar wrote: nothing from an unexpected archive is left behind.
 */
async function extractMembers(corpus, members) {
  const list = path.join(corpus, '.sample-members');
  await writeFile(list, `${members.join('\n')}\n`);
  const response = await fetch(url(FILES.archive.name));
  if (!response.ok || response.body === null) {
    throw new Error(`${FILES.archive.name}: HTTP ${response.status}`);
  }
  const tar = spawn('tar', ['-xzf', '-', '-C', corpus, '--no-same-owner', '-T', list], {
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  const exited = new Promise((resolve, reject) => {
    tar.on('error', reject);
    tar.on('close', resolve);
  });
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of Readable.fromWeb(response.body)) {
    hash.update(chunk);
    bytes += chunk.length;
    if (!tar.stdin.write(chunk)) await new Promise((resolve) => tar.stdin.once('drain', resolve));
  }
  tar.stdin.end();
  const code = await exited;
  await rm(list, { force: true });
  if (hash.digest('hex') !== FILES.archive.sha256) {
    for (const member of members) await rm(path.join(corpus, member), { force: true });
    throw new Error(`${FILES.archive.name}: sha256 differs from the pin; its files were deleted`);
  }
  if (code !== 0) throw new Error(`tar exited ${code}`);
  log(`  ${FILES.archive.name}: ${bytes} bytes, sha256 matches the pin`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const overlay = path.join(HERE, 'overlay');
  const sample = new Set(
    JSON.parse(await readFile(path.join(overlay, 'sample.json'), 'utf8')).doc_ids,
  );
  const documents = JSON.parse(await readFile(path.join(overlay, 'documents.json'), 'utf8')).filter(
    (d) => sample.has(d.doc_id),
  );
  if (documents.length !== sample.size) {
    throw new Error(
      `overlay/documents.json names ${documents.length} of ${sample.size} sample ids`,
    );
  }
  await mkdir(opts.corpus, { recursive: true });
  log(`Véracier sample (${documents.length} documents) → ${opts.corpus}`);

  const index = path.join(opts.corpus, FILES.index.name);
  if (!(await present(index, FILES.index.sha256))) {
    await writeFile(`${index}.tmp`, await fetchChecked(FILES.index));
    await rename(`${index}.tmp`, index);
  }
  log(`  ${FILES.index.name}: sha256 matches the pin`);

  const member = (d) => path.join('by_entity', d.entity, d.path);
  const missing = [];
  for (const d of documents) {
    if (!(await present(path.join(opts.corpus, member(d)), d.pdf_sha256))) missing.push(d);
  }
  if (missing.length > 0) {
    log(`  ${missing.length} PDFs to fetch from ${DATASET}@${REVISION.slice(0, 12)}`);
    await extractMembers(opts.corpus, missing.map(member));
  }
  for (const d of documents) {
    if (!(await present(path.join(opts.corpus, member(d)), d.pdf_sha256))) {
      throw new Error(`${member(d)}: absent, or its sha256 differs from overlay/documents.json`);
    }
  }
  log(`  ${documents.length} PDFs: each sha256 matches overlay/documents.json`);

  await run(
    process.execPath,
    [
      path.join(HERE, 'extract-text.mjs'),
      '--corpus',
      opts.corpus,
      '--jobs',
      String(opts.jobs),
      '--only',
      documents.map((d) => d.doc_id).join(','),
    ],
    { env: process.env },
  );

  // The sample's manifest, from extract-text.mjs's own sidecars, in its order and shape.
  const text = path.join(opts.corpus, 'text');
  const entries = [];
  for (const d of [...documents].sort((a, b) => member(a).localeCompare(member(b)))) {
    entries.push(JSON.parse(await readFile(path.join(text, d.entity, `${d.path}.json`), 'utf8')));
  }
  const counts = {};
  for (const e of entries)
    counts[e.error ? 'error' : e.method] = (counts[e.error ? 'error' : e.method] ?? 0) + 1;
  await writeFile(
    path.join(text, 'manifest.json'),
    `${JSON.stringify({ extractor: entries[0]?.extractor, sample: true, documents: entries.length, counts, entries }, null, 2)}\n`,
  );
  log(`  text: ${JSON.stringify(counts)}`);
  if (counts.error !== undefined) throw new Error(`${counts.error} document(s) failed extraction`);
}

main().catch((error) => {
  log(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
