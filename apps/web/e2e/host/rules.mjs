/**
 * The receipts runner's rules, kept apart from the browser so each can be checked on its own
 * (tests/deployment/host-receipts.test.ts): which host it may drive, whose secrets it holds and how
 * they are kept out of every line it writes, how what it creates on the host is named, and when a
 * step is `skipped` rather than `passed`.
 *
 * What this does not cover: whether a page told the truth, or whether a host that answered was the
 * host the caller meant. A receipt says what one browser saw on one origin at one time.
 */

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
