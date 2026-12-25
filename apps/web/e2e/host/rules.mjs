/**
 * The receipts runner's rules, kept apart from the browser so each can be checked on its own
 * (tests/deployment/host-receipts.test.ts): which host it may drive, whose secrets it holds and how
 * they are kept out of every line it writes, how what it creates on the host is named, and when a
 * step is `skipped` rather than `passed`.
 *
 * What this does not cover: whether a page told the truth, or whether a host that answered was the
 * host the caller meant. A receipt says what one browser saw on one origin at one time.
 */

import { parseArgs } from 'node:util';

/** The runner's arguments, as receipts.mjs and fixture.mjs both read them. */
export const RUNNER_OPTIONS = {
  web: { type: 'string' },
  out: { type: 'string' },
  release: { type: 'string' },
  only: { type: 'string' },
  issuer: { type: 'string' },
  list: { type: 'boolean', default: false },
  enrol: { type: 'boolean', default: false },
};

/**
 * The runner's arguments. Each option is given at most once: `parseArgs` keeps the last of a
 * repeated option, so a wrapper that checked the first `--web` would sign in somewhere else.
 * Throws, naming the option, on a repeat, an unknown option or a stray argument.
 */
export function parseRunnerArgs(argv) {
  const { values, tokens } = parseArgs({
    args: [...argv],
    options: RUNNER_OPTIONS,
    strict: true,
    allowPositionals: false,
    tokens: true,
  });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (seen.has(token.name)) throw new Error(`--${token.name} is given more than once`);
    seen.add(token.name);
  }
  return values;
}

/** The arguments `values` came from, each option once, in RUNNER_OPTIONS order. */
export function runnerArgs(values) {
  const args = [];
  for (const [name, option] of Object.entries(RUNNER_OPTIONS)) {
    const value = values[name];
    if (option.type === 'boolean') {
      if (value === true) args.push(`--${name}`);
    } else if (value !== undefined) {
      args.push(`--${name}`, String(value));
    }
  }
  return args;
}

/** The two members the runner signs in as, and where the secrets store puts their secrets. */
export const ACCOUNTS = {
  /** "KF receipts": adds, captures, files, asks; the author of what it adds. */
  author: {
    username: 'KF_RECEIPTS_USERNAME',
    password: 'KF_RECEIPTS_PASSWORD',
    totp: 'KF_RECEIPTS_TOTP_SECRET',
  },
  /** "KF receipts reviewer": acts with technical authority, so it can verify what the author added. */
  reviewer: {
    username: 'KF_RECEIPTS_REVIEWER_USERNAME',
    password: 'KF_RECEIPTS_REVIEWER_PASSWORD',
    totp: 'KF_RECEIPTS_REVIEWER_TOTP_SECRET',
  },
};

/**
 * Other values that are secret: a ntfy topic address is read by anyone who knows it, so the
 * address is scrubbed like a password.
 */
export const OTHER_SECRETS = ['KF_RECEIPTS_NTFY_URL'];

/** An account's credentials from the environment; absent values are empty strings. */
export function accountFromEnv(env, which) {
  const names = ACCOUNTS[which];
  if (names === undefined) throw new Error(`no account named ${which}`);
  return {
    username: env[names.username] ?? '',
    password: env[names.password] ?? '',
    totpSecret: env[names.totp] ?? '',
  };
}

/** The topic of a ntfy address (its path, without the leading slash), or '' if it has none. */
function topicOf(address) {
  try {
    return new URL(address).pathname.replace(/^\/+/, '');
  } catch {
    return '';
  }
}

/**
 * Every secret value the environment holds for this run: both accounts' passwords and one-time
 * code keys, and the other secrets. Usernames are not secret (they are on every page the member
 * signs), so they are not scrubbed. A value shorter than four characters is not scrubbed either:
 * replacing every "a" in a log would hide nothing and garble everything.
 */
export function secretsFromEnv(env) {
  const names = [
    ...Object.values(ACCOUNTS).flatMap((account) => [account.password, account.totp]),
    ...OTHER_SECRETS,
  ];
  const values = new Set();
  for (const name of names) {
    const value = env[name];
    if (typeof value !== 'string' || value.length < 4) continue;
    values.add(value);
    // A one-time code key is shown by Keycloak in groups of four; a message could quote it so.
    const bare = value.replace(/\s/g, '');
    if (bare !== value && bare.length >= 4) values.add(bare);
    // A ntfy address's topic reads the pushes on its own, wherever it is quoted.
    const topic = name === 'KF_RECEIPTS_NTFY_URL' ? topicOf(value) : '';
    if (topic.length >= 4) values.add(topic);
  }
  // Longest first, so a secret that contains another is replaced whole.
  return [...values].sort((a, b) => b.length - a.length);
}

/**
 * A function every message the runner writes passes through: only its first line (a stack trace
 * or a page dump never follows), with each secret replaced by `[secret]`.
 */
export function makeScrub(secrets) {
  return (text) => {
    let out = String(text).split('\n')[0];
    for (const secret of secrets) out = out.split(secret).join('[secret]');
    return out;
  };
}

/** `text` with every secret replaced, every line kept: for a whole receipt before it is written. */
export function scrubAll(secrets, text) {
  let out = String(text);
  for (const secret of secrets) out = out.split(secret).join('[secret]');
  return out;
}

/**
 * Why a page may not be photographed, or null when it may: a page outside the application (a
 * sign-in page is the one place a password is typed), one whose visible text holds a secret, or
 * one whose text could not be read (`text` null).
 */
export function photoRefusal({ url, web, text, secrets }) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'refused to photograph a page outside the application';
  }
  if (parsed.origin !== web || parsed.pathname.startsWith('/auth/')) {
    return 'refused to photograph a page outside the application';
  }
  // A page whose text could not be read is not known to be clean: it is not photographed.
  if (text === null || text === undefined) {
    return 'refused to photograph a page whose text could not be read';
  }
  if (secrets.some((secret) => String(text).includes(secret))) {
    return 'refused to photograph a page that shows a secret';
  }
  return null;
}

/**
 * What a text field holds is never photographed: a ntfy address typed into a form is a secret,
 * and a field's value is the one text a page check does not read. Its label and the page around
 * it are kept; check boxes and radio buttons, which hold no text, are kept too. The panel that
 * shows a new assistant connection's token once is masked whole.
 */
export const MASKED_FIELDS =
  'input:not([type="checkbox"]):not([type="radio"]), textarea, [data-new-connection]';

/** The options every screenshot is taken with. */
export function screenshotOptions(page, path) {
  return { path, fullPage: true, mask: [page.locator(MASKED_FIELDS)], maskColor: '#5f6368' };
}

/**
 * The receipt as written to disk: receipt.json and README.md, each scrubbed whole as a last pass
 * (every message was scrubbed as it was made; this catches one that was not).
 */
export function receiptDocuments(run, secrets) {
  const { results, pending } = run;
  const count = (outcome) => results.filter((r) => r.outcome === outcome).length;
  const receipt = {
    kind: 'kf-host-receipts-v1',
    host: run.web,
    release: run.release,
    started: run.started,
    finished: run.finished,
    browser: run.browser,
    passed: count('passed'),
    failed: count('failed'),
    skipped: count('skipped'),
    steps: results,
    notShown: pending.map(({ id, feature, outcome, reason }) => ({ id, feature, outcome, reason })),
  };
  const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const rows = results.map(
    (r) =>
      `| ${cell(r.feature)} | ${cell(r.title)} | ${r.outcome} | ${cell(
        [...r.notes, r.problem ?? '', r.reason ?? ''].filter(Boolean).join('; '),
      )} | ${[...r.screenshots, ...(r.files ?? [])].map((s) => `[${s}](${s})`).join(' ')} |`,
  );
  const readme = [
    `# Receipts: ${run.web}, release ${run.release}`,
    '',
    `Run ${run.started} → ${run.finished}, ${run.browser}: ${receipt.passed} passed, ` +
      `${receipt.failed} failed, ${receipt.skipped} skipped. A skipped step was not shown; ` +
      'its reason is beside it.',
    '',
    '| Feature | Step | Outcome | Notes | Screenshots and files |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    'Not shown by these receipts:',
    '',
    ...pending.map((gap) => `- ${gap.feature}: ${gap.reason}.`),
    '',
  ].join('\n');
  return {
    json: scrubAll(secrets, `${JSON.stringify(receipt, null, 2)}\n`),
    readme: scrubAll(secrets, readme),
  };
}

/**
 * The origin of the host's sign-in (Keycloak), from `--issuer`: an https origin, or a port on the
 * host's own name (`--issuer 8444` with `--web https://kf.example` is https://kf.example:8444).
 * Undefined when none is given: then only the host's own origin, or localhost for a fixture
 * stack, may ask for a password.
 */
export function issuerOrigin(raw, web) {
  if (raw === undefined || raw === '') return undefined;
  if (/^\d{1,5}$/.test(raw)) {
    const host = new URL(web);
    return `${host.protocol}//${host.hostname}:${raw}`;
  }
  const origin = String(raw).replace(/\/$/, '');
  if (/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(origin)) return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  throw new Error('--issuer must be an https origin, or a port on the host’s own name');
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * Why a password or one-time code may not be typed on `url`, or null when it may. On this
 * computer (a loopback `--web`, or KF_RECEIPTS_LOOPBACK_ONLY) only localhost may ask; for a
 * deployed host, only the host's own origin or its declared `--issuer`. Whatever the redirect
 * says, nothing secret is typed anywhere else.
 */
export function signInRefusal(url, { web, loopback, loopbackOnly, issuer }) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'refused to sign in on a page with no address';
  }
  if (loopback || loopbackOnly) {
    if (LOCAL_HOSTS.has(parsed.hostname) && /^https?:$/.test(parsed.protocol)) return null;
    return `refused to sign in on ${parsed.origin}: only localhost may ask for a fixture account`;
  }
  if (parsed.protocol === 'https:' && (parsed.origin === web || parsed.origin === issuer)) {
    return null;
  }
  return (
    `refused to sign in on ${parsed.origin}: it is neither the host nor its declared sign-in ` +
    '(--issuer)'
  );
}

/**
 * Why an assistant connection token may not be sent to `url`, or null when it may: for a deployed
 * host only the host's own origin (its `/mcp`), on this computer only localhost. The address is
 * the one the app names; it is checked before the token leaves the runner.
 */
export function tokenDestinationRefusal(url, { web, loopback, loopbackOnly }) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'refused to send the connection token to a page with no address';
  }
  if (loopback || loopbackOnly) {
    if (LOCAL_HOSTS.has(parsed.hostname) && /^https?:$/.test(parsed.protocol)) return null;
    return `refused to send the connection token to ${parsed.origin}: not on this computer`;
  }
  if (parsed.protocol === 'https:' && parsed.origin === web) return null;
  return `refused to send the connection token to ${parsed.origin}: it is not the host`;
}

/** The number of pages `pdfinfo` reports for the PDF at `path`, or undefined without pdfinfo. */
export function pdfPages(path, run) {
  const info = run('pdfinfo', [path], { encoding: 'utf8', timeout: 30_000 });
  if (info.error !== undefined) return undefined;
  const pages = /^Pages:\s+(\d+)$/m.exec(info.stdout ?? '');
  if (info.status !== 0 || pages === null) throw new Error('pdfinfo cannot read the PDF');
  return Number(pages[1]);
}

/** Types `value` into `selector` only when the page is a sign-in the run may use (signInRefusal). */
export async function guardedFill(page, selector, value, where) {
  const refusal = signInRefusal(page.url(), where);
  if (refusal !== null) throw new Error(refusal);
  await page.locator(selector).fill(value);
}

/**
 * The host's web origin. HTTPS, or plain HTTP on this computer only (a fixture stack on
 * localhost or 127.0.0.1), where no secret crosses a network. Anything else is refused.
 */
export function webOrigin(raw) {
  const web = String(raw ?? '').replace(/\/$/, '');
  if (/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(web)) return { web, loopback: false };
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(web)) return { web, loopback: true };
  throw new Error('--web must be the host https origin (or http on localhost for a fixture stack)');
}

/**
 * Whether a page's address is on the host's web origin: the same scheme, name and port, compared as
 * origins. Never a string prefix: a sign-in served from a port on the host's own name
 * (`https://host:8444/realms/...`) starts with `https://host`, and a runner that took it for the
 * host's own page skipped the sign-in form and stopped, not signed in (kf-vps-1, 2026-12-25).
 */
export function onWeb(url, web) {
  try {
    return new URL(String(url)).origin === new URL(web).origin;
  } catch {
    return false;
  }
}

/** Words that would make what the runner creates read as test data on a real host. */
const NOT_REAL = /\b(test|tests|testing|lorem|ipsum|foo|bar|dummy|fake|sample|example)\b/i;

/** The release id, as it appears in what the runner creates: a plain token, never test data. */
export function releaseId(raw) {
  const release = String(raw ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(release)) {
    throw new Error(
      '--release must be a plain id such as 2026-12-25 or v1.0.0 (letters, digits, . _ + -)',
    );
  }
  if (NOT_REAL.test(release.replace(/[._+-]/g, ' '))) {
    throw new Error('--release must name a real release, not test data');
  }
  return release;
}

/**
 * A title for content the runner creates: what it is, plainly. Refused when it reads as test data
 * or is empty, so a careless edit to a step cannot put "test" on a real host.
 */
export function plainTitle(text) {
  const title = String(text).replace(/\s+/g, ' ').trim();
  if (title === '') throw new Error('a title must say what the content is');
  if (NOT_REAL.test(title)) throw new Error(`"${title}" reads as test data`);
  if (title.length > 200) throw new Error(`"${title.slice(0, 40)}…" is longer than a title`);
  return title;
}

/**
 * The title of content made for one release's receipts: "Receipt <release>: <what it is>". The
 * release in the title is what lets a rerun of the same release find and reuse it, and what tells a
 * person reading the host where it came from.
 */
/**
 * The part of a title receiptTitle wrote that names its release, from any run: as written
 * (`Receipt knowledge-fabric-ba7ce745c8f3:`) and as a page shows a file's title, its hyphens as
 * spaces (`Receipt knowledge fabric a172b8c35ccf:`). A release built from a commit is named by it,
 * and the house rule reads those hex digits as a digest; they are the runner's words, not the
 * application's (kf-vps-1, 2026-12-25), so the walk sets them aside.
 */
export const RECEIPT_TITLE_RELEASE = /\bReceipt [A-Za-z0-9][A-Za-z0-9._+ -]{0,63}?:/g;

export function receiptTitle(release, subject) {
  return plainTitle(`Receipt ${releaseId(release)}: ${plainTitle(subject)}`);
}

/** Thrown by a step that cannot run on this host: the receipt says `skipped` and why. */
export class Skip extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Skip';
  }
}

/** End the step as `skipped`, with the reason a person reads in the receipt. */
export function skip(reason) {
  throw new Skip(reason);
}

/**
 * A step's outcome from how it ended. Only a step that returned is `passed`; a Skip is `skipped`;
 * anything else thrown is `failed`. There is no way for a skip to be counted as a pass.
 */
export function outcomeOf(error) {
  if (error === undefined) return 'passed';
  if (
    error instanceof Skip ||
    (error !== null && typeof error === 'object' && error.name === 'Skip')
  )
    return 'skipped';
  return 'failed';
}

/**
 * The run's exit status: 0 when every step that ran passed, 1 when any failed, 3 when none failed
 * but some were skipped (the receipt has gaps a person must read). 2 is reserved for a run that
 * could not start.
 */
export function exitCode(results) {
  if (results.some((r) => r.outcome === 'failed')) return 1;
  if (results.some((r) => r.outcome !== 'passed')) return 3;
  return 0;
}

/**
 * Whether search answered by meaning, from what the search page showed for a paraphrase. Passed
 * only when the host said nothing about meaning being unavailable AND the record was among the
 * records related by meaning. A host that answered by words only is `skipped` (it cannot show
 * meaning), and a record found only by its words never passes.
 */
export function meaningVerdict({ unavailable, inMeaningList, inWordList, rank }) {
  if (unavailable) {
    return {
      outcome: 'skipped',
      note: 'this host answered by words only: search by meaning is not available here',
    };
  }
  if (inMeaningList) {
    return {
      outcome: 'passed',
      note: `answered by meaning: the record is related by meaning${rank === undefined ? '' : ` (rank ${rank})`}`,
    };
  }
  return {
    outcome: 'failed',
    note: inWordList
      ? 'found by its words only, not by meaning'
      : 'search by meaning was on and did not find the record',
  };
}

/**
 * Whether Ask was answered by the reader's own model with a citation. Passed only for an answer
 * the reader's model wrote that cites at least one record. An answer the host could ground by
 * words only (no meaning search to retrieve with) is `skipped`; any other uncited answer fails.
 */
export function askVerdict({ backend, citations, wordsOnly }) {
  if (backend === 'reader_device' && citations > 0) {
    return {
      outcome: 'passed',
      note: `answered by the reader's own model, citing ${citations} record(s)`,
    };
  }
  if (wordsOnly) {
    return {
      outcome: 'skipped',
      note: 'this host has no search by meaning, so Ask had nothing to give the model to cite',
    };
  }
  if (backend !== 'reader_device') {
    return { outcome: 'failed', note: `answered by ${backend}, not by the reader's own model` };
  }
  return { outcome: 'failed', note: "the reader's model answered without citing a record" };
}
