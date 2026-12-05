#!/usr/bin/env node
/**
 * Resolve `KF-SAS-RQ-nnn` citations against this repository's specification.
 *
 * KF-SAS-RQ-184: a requirement cited from another repository SHOULD be resolvable against the
 * specification by a tool, and until it is, the citation is an unverified claim (SAS §100.12).
 * This is that tool. Point it at a file or a directory — another repository's Warrants, an ADR
 * tree, a README — and it reports every citation that names no requirement.
 *
 *   node scripts/resolve-sas-citations.mjs [options] <path>...
 *
 *     --spec <dir>          a repository root holding an OpenWarrant Format 1.0 specification,
 *                           `SPEC.md` and its parts `spec/*.md` (default: this repository)
 *     --projection <file>   resolve against a legacy SAS projection (NORMATIVE.json) instead
 *     --revisions <dir>     revision records, for recognising retired identifiers
 *                           (default: docs/sas/retired-revisions beside this script)
 *     --json                one JSON report on stdout instead of lines
 *     --allow-none          exit 0 when the paths contain no citation at all
 *
 * The specification is the Format 1.0 one (ADR 0041, FORMAT-1.0 §4.5 and §14): each SAS
 * requirement is a `REQ-nnn` record that carries its old id as `legacy.id`, and FORMAT-1.0 §14
 * says a reader resolves an old id through that field, so `KF-SAS-RQ-017` keeps resolving and the
 * report names the record it resolved to (`REQ-017`). The legacy SAS projection is still compiled
 * (`docs/sas/generated/NORMATIVE.json`) and can be named with --projection.
 *
 * A citation is `KF-SAS-RQ-<digits>`, bare or as `sas://KF-SAS-RQ-<digits>`. It is:
 *
 *   resolved    the specification has a record whose `legacy.id` is that id (or, with
 *               --projection, the projection states that requirement);
 *   retired     a revision record once listed it and the specification no longer does. §97.2 says
 *               this never happens — identifiers are append-only — so a retired citation is
 *               reported loudly, but it did once mean something and is not an invention;
 *   unresolved  no revision and no specification has ever held it: the citation names nothing.
 *
 * Exit status: 0 every citation resolved (retired ones are reported, not fatal); 1 at least one
 * unresolved; 2 a usage error, an unreadable specification or projection, or one that states no
 * requirement or states one id twice; 3 no citation found at all, unless --allow-none. The last
 * is deliberate: a gate that compared nothing does not report success (KF-SAS-RQ-013), and a typo
 * in the path argument must not read as "all citations resolve".
 *
 * What this cannot tell you: whether the cited requirement SAYS what the citing text claims. It
 * resolves the reference; reading the sentence is review. It also resolves against whatever
 * version the specification is at — the report names that version and a digest of its files, so
 * a citation resolved against an unaccepted specification is visibly not resolved against an
 * accepted one (`war plan spec status` says which records are accepted).
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CITATION = /(?:sas:\/\/)?\b(KF-SAS-RQ-(\d+))\b/g;
const SKIP_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', 'target', '.next', 'coverage']);
const MAX_FILE_BYTES = 8 * 1024 * 1024;

class UsageError extends Error {}

function parseArguments(argv) {
  const options = {
    spec: undefined,
    projection: undefined,
    revisions: join(ROOT, 'docs', 'sas', 'retired-revisions'),
    json: false,
    allowNone: false,
    paths: [],
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--spec' || argument === '--projection' || argument === '--revisions') {
      const value = argv[++index];
      if (value === undefined) throw new UsageError(`${argument} needs a value`);
      options[argument.slice(2)] = resolve(value);
    } else if (argument === '--json') {
      options.json = true;
    } else if (argument === '--allow-none') {
      options.allowNone = true;
    } else if (argument === '--help' || argument === '-h') {
      throw new UsageError('usage');
    } else if (argument.startsWith('--')) {
      throw new UsageError(`unknown option ${argument}`);
    } else {
      options.paths.push(resolve(argument));
    }
  }
  if (options.paths.length === 0) throw new UsageError('name at least one file or directory');
  if (options.spec !== undefined && options.projection !== undefined) {
    throw new UsageError('name --spec or --projection, not both');
  }
  if (options.projection === undefined) options.spec ??= ROOT;
  return options;
}

/** Every requirement id the projection states, with its revision and digest. */
function readProjection(path) {
  let projection;
  try {
    projection = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new UsageError(`cannot read the projection ${path}: ${error.message}`);
  }
  if (projection?.schema !== 'oh.war/sas-normative/v1' || !Array.isArray(projection.sentences)) {
    throw new UsageError(`${path} is not an oh.war/sas-normative/v1 projection`);
  }
  const stated = new Set();
  for (const entry of projection.sentences) {
    const match = /^(KF-SAS-RQ-\d+)\b/.exec(String(entry?.sentence ?? ''));
    if (match) stated.add(match[1]);
  }
  // A projection that states nothing would make every citation "unresolved" for the wrong reason.
  if (stated.size === 0) throw new UsageError(`${path} states no KF-SAS-RQ requirement`);
  return {
    kind: 'projection',
    stated: new Map([...stated].map((id) => [id, id])),
    revision: projection.revision,
    sha256: projection.sha256,
  };
}

const RECORD_HEADING = /^## (REQ-[A-Za-z0-9-]+) (?:·|\|) requirement (?:—|--) /;

/**
 * Every `legacy.id` a Format 1.0 specification carries, mapped to the record that carries it.
 * `SPEC.md` must say it is the specification (profile `spec`, a `version`); parts are the
 * `spec/*.md` files that say they are part of it. An id carried twice is refused: a citation
 * that resolves to two records resolves to neither.
 */
function readSpecification(root) {
  const rootFile = join(root, 'SPEC.md');
  if (!existsSync(rootFile)) throw new UsageError(`no Format 1.0 specification: ${rootFile}`);
  const frontmatter = (text) => /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
  const field = (block, key) =>
    new RegExp(`^${key.replace('.', '\\.')}: (.+)$`, 'm').exec(block)?.[1]?.trim();
  const rootText = readFileSync(rootFile, 'utf8');
  const rootMatter = frontmatter(rootText);
  const version = field(rootMatter, 'version');
  if (field(rootMatter, 'profile') !== 'spec' || version === undefined) {
    throw new UsageError(`${rootFile} is not a specification (profile spec with a version)`);
  }
  const partsDirectory = join(root, 'spec');
  const parts = existsSync(partsDirectory)
    ? readdirSync(partsDirectory)
        .filter((name) => name.endsWith('.md'))
        .sort()
        .map((name) => join(partsDirectory, name))
        .filter(
          (path) => field(frontmatter(readFileSync(path, 'utf8')), 'part_of') === 'doc:SPEC.md',
        )
    : [];
  const files = [rootFile, ...parts];
  const digest = createHash('sha256');
  const stated = new Map();
  for (const file of files) {
    const bytes = readFileSync(file);
    digest.update(bytes);
    let record;
    for (const line of bytes.toString('utf8').split('\n')) {
      if (line.startsWith('## ')) record = RECORD_HEADING.exec(line)?.[1];
      const legacy = record === undefined ? undefined : /^legacy\.id: (\S+)$/.exec(line)?.[1];
      if (legacy === undefined) continue;
      if (stated.has(legacy)) {
        throw new UsageError(`${legacy} is the legacy.id of ${stated.get(legacy)} and ${record}`);
      }
      stated.set(legacy, record);
    }
  }
  if (stated.size === 0) throw new UsageError(`${rootFile} and its parts carry no legacy.id`);
  return { kind: 'spec', stated, revision: version, sha256: digest.digest('hex') };
}

/** Every id any revision record has listed. Absent directory: nothing is known to be retired. */
function readHistoricalIdentifiers(directory) {
  const known = new Set();
  let names;
  try {
    names = readdirSync(directory).filter((name) => name.endsWith('.toml'));
  } catch {
    return known;
  }
  for (const name of names) {
    for (const match of readFileSync(join(directory, name), 'utf8').matchAll(
      /^(KF-SAS-RQ-\d+)\s*=/gm,
    )) {
      known.add(match[1]);
    }
  }
  return known;
}

function* walk(path) {
  let stats;
  try {
    stats = statSync(path);
  } catch {
    throw new UsageError(`no such file or directory: ${path}`);
  }
  if (stats.isFile()) {
    yield path;
    return;
  }
  if (!stats.isDirectory()) return;
  for (const name of readdirSync(path).sort()) {
    if (SKIP_DIRECTORIES.has(name)) continue;
    const child = join(path, name);
    const childStats = statSync(child, { throwIfNoEntry: false });
    if (childStats?.isDirectory()) yield* walk(child);
    else if (childStats?.isFile()) yield child;
  }
}

function citationsIn(file) {
  if (statSync(file).size > MAX_FILE_BYTES) return [];
  const bytes = readFileSync(file);
  if (bytes.includes(0)) return [];
  const found = [];
  bytes
    .toString('utf8')
    .split('\n')
    .forEach((line, index) => {
      for (const match of line.matchAll(CITATION)) {
        found.push({ id: match[1], line: index + 1 });
      }
    });
  return found;
}

function main(argv) {
  const options = parseArguments(argv);
  const projection =
    options.projection === undefined
      ? readSpecification(options.spec)
      : readProjection(options.projection);
  const historical = readHistoricalIdentifiers(options.revisions);

  const citations = [];
  for (const root of options.paths) {
    for (const file of walk(root)) {
      for (const citation of citationsIn(file)) {
        const status = projection.stated.has(citation.id)
          ? 'resolved'
          : historical.has(citation.id)
            ? 'retired'
            : 'unresolved';
        const record = projection.stated.get(citation.id);
        citations.push({
          file: relative(process.cwd(), file) || file,
          ...citation,
          status,
          ...(record !== undefined && record !== citation.id ? { record } : {}),
        });
      }
    }
  }

  const count = (status) => citations.filter((citation) => citation.status === status).length;
  const summary = {
    schema: 'kf/sas-citation-report/v2',
    against: { kind: projection.kind, revision: projection.revision, sha256: projection.sha256 },
    citations: citations.length,
    resolved: count('resolved'),
    retired: count('retired'),
    unresolved: count('unresolved'),
  };
  const exitCode =
    summary.unresolved > 0 ? 1 : summary.citations === 0 && !options.allowNone ? 3 : 0;

  if (options.json) {
    const problems = citations.filter((citation) => citation.status !== 'resolved');
    process.stdout.write(`${JSON.stringify({ ...summary, problems, exit_code: exitCode })}\n`);
  } else {
    for (const citation of citations) {
      if (citation.status === 'resolved') continue;
      process.stdout.write(
        `${citation.file}:${citation.line}: ${citation.id} ${citation.status}\n`,
      );
    }
    process.stdout.write(
      `${summary.citations} citation(s) against ${projection.kind === 'spec' ? 'specification' : 'revision'} ${projection.revision} ` +
        `(sha256:${String(projection.sha256).slice(0, 12)}): ${summary.resolved} resolved, ` +
        `${summary.retired} retired, ${summary.unresolved} unresolved\n`,
    );
    if (exitCode === 3) {
      process.stderr.write(
        'resolve-sas-citations: no citation found; a check that compared nothing is not a pass ' +
          '(pass --allow-none if that is expected)\n',
      );
    }
  }
  return exitCode;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  process.stderr.write(
    error.message === 'usage'
      ? 'usage: resolve-sas-citations.mjs [--spec dir | --projection f] [--revisions d] [--json] [--allow-none] <path>...\n'
      : `resolve-sas-citations: ${error.message}\n`,
  );
  process.exitCode = 2;
}
