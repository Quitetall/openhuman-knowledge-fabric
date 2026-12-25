/**
 * What counts as the reader's own computer (ADR 0046 decision 4).
 *
 * A model on the reader's own computer is reached by the reader's browser, not by the server, so
 * "the reader's PC" can only mean one thing the browser can check by itself: an address that is
 * this machine. Only a loopback literal (`127.0.0.1`, `[::1]`) or `localhost`, over plain HTTP or
 * HTTPS, with no credentials, no path beyond `/` or `/v1`, no query and no fragment, is one. A
 * LAN address, a host name, a tunnel or a cloud endpoint is refused: the answer would say "written
 * on your computer" while the records went somewhere else.
 *
 * Pure: no Node module, so the browser imports the same rule the server checks
 * (`@kf/agent/loopback`). The server checks it again when a turn is prepared and binds the origin
 * into the turn token, so a page that skipped this check still cannot get a turn prepared for a
 * model that is not on the reader's computer.
 *
 * Not expressible in the page's Content-Security-Policy: CSP3's host grammar has no IPv6 literal,
 * so `[::1]` passes this check and is then blocked by the browser's `connect-src`. The page offers
 * `127.0.0.1` and `localhost`.
 */

/** The hosts that are the reader's own computer, as `URL.hostname` spells them. */
export const READER_MODEL_HOSTS: readonly string[] = ['127.0.0.1', 'localhost', '[::1]'];

/** Ollama's and LM Studio's usual addresses on the reader's computer. */
export const KNOWN_READER_SERVERS = [
  { kind: 'ollama', name: 'Ollama', origin: 'http://127.0.0.1:11434' },
  { kind: 'lm_studio', name: 'LM Studio', origin: 'http://127.0.0.1:1234' },
] as const;

export type ReaderServerKind = (typeof KNOWN_READER_SERVERS)[number]['kind'] | 'other';

/** The refusal of an address that is not the reader's own computer (KF-ROUTE-006). */
export class ReaderModelRefused extends Error {
  readonly rule = 'KF-ROUTE-006';
  constructor(message: string) {
    super(message);
    this.name = 'ReaderModelRefused';
  }
}

/**
 * The origin of a model server on the reader's own computer, or a `ReaderModelRefused`.
 * `http://127.0.0.1:11434`, `http://localhost:1234/v1` and `http://[::1]:8080/` are accepted (as
 * their origins); anything else is refused, with a sentence a person can act on.
 */
export function readerModelOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ReaderModelRefused('That is not a web address, such as http://127.0.0.1:11434.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ReaderModelRefused('A model on your computer is reached over http://.');
  }
  if (!READER_MODEL_HOSTS.includes(url.hostname)) {
    throw new ReaderModelRefused(
      'Only a model on this computer can be used: its address must start with ' +
        'http://127.0.0.1 or http://localhost. Records are never sent to another machine this way.',
    );
  }
  if (url.username !== '' || url.password !== '') {
    throw new ReaderModelRefused('The address must not carry a name or password.');
  }
  const path = url.pathname.replace(/\/+$/u, '');
  if ((path !== '' && path !== '/v1') || url.search !== '' || url.hash !== '') {
    throw new ReaderModelRefused(
      'Give only the start of the address, such as http://127.0.0.1:11434.',
    );
  }
  return url.origin;
}

/** Whether `raw` is the reader's own computer, without saying why not. */
export function isReaderModelOrigin(raw: string): boolean {
  try {
    readerModelOrigin(raw);
    return true;
  } catch {
    return false;
  }
}

/** The longest model name kept; Ollama and LM Studio names are far shorter. */
export const MAX_READER_MODEL_NAME = 160;

/**
 * The largest completion the server accepts back from the reader's model, in characters. Here, in
 * the module the browser loads too, so the browser stops reading a model's stream at the same place.
 */
export const MAX_READER_COMPLETION_CHARACTERS = 32_000;

/**
 * A completion without a reasoning model's thinking, where its server returns it inside the content
 * (`<think>…</think>` first): the thinking is not the answer, is never shown, and is not checked as
 * one. A model stopped mid-thought (`<think>` with no end) wrote no answer, so nothing is left.
 * Here, in the module the browser loads too, so the page shows only what the server will check.
 */
export function withoutThinking(text: string): string {
  return text.replace(/^\s*<think>(?:[\s\S]*?<\/think>\s*|[\s\S]*$)/u, '');
}

/**
 * A model name as the reader's server lists it (`llama3.2:3b`, `qwen2.5-7b-instruct`,
 * `hf.co/org/repo:Q4_K_M`), or undefined when it is not one. Shown to the person and bound into
 * the turn token; never interpreted.
 */
export function readerModelName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const name = raw.trim();
  return name.length > 0 &&
    name.length <= MAX_READER_MODEL_NAME &&
    /^[\p{L}\p{N}][\p{L}\p{N}._:/@+-]*$/u.test(name)
    ? name
    : undefined;
}
