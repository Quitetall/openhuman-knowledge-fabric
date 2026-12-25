/**
 * A turn answered by a model on the reader's own computer (ADR 0046).
 *
 * The reader's browser asks their model; the server never reaches it. So a turn is cut in two, and
 * nothing is kept between the halves except what the browser carries back, sealed:
 *
 *   1. `prepareReaderTurn` (server): the same search and context-source reads as any turn
 *      (`gatherTurn`), each read recorded as a disclosure for `reader_device`; the prompt the
 *      browser will send; and a TURN TOKEN, an HMAC over who asked, which model, which sources
 *      (number, record, revision, title, label) and what the turn showed (withheld count, notes).
 *   2. The browser sends the prompt to the reader's model at a loopback address
 *      (`@kf/agent/loopback`) and collects the completion.
 *   3. `finishReaderTurn` (server): the token is verified — its MAC, its age, the reader it was
 *      prepared for, and that it has not been used before — and the completion is checked as any
 *      answer is (`checkCitations`): every citation a source of THIS turn, every record id one of
 *      them. Otherwise it is refused, never trimmed. An accepted answer is sealed (seal.ts) with the
 *      turn's highest label, so a follow-up that falls back to a provider is held by the egress
 *      guard exactly as an on-host answer's would be.
 *
 * WHY THE READER'S MODEL MAY READ ANY LABEL. It receives only records the context source served to
 * this reader under their grants and clearance, re-checked on every read — text the same person can
 * open in the same browser. Nothing reaches anyone who could not already read it, so neither the
 * organization's provider ceiling nor ADR 0040's absolute limit (both about a THIRD PARTY's model)
 * applies. What does apply: the address must be the reader's own computer (loopback only), and the
 * answer must cite only what it was given.
 *
 * WHAT THE TOKEN DOES NOT PROVE: that the completion came from a model at all. The reader controls
 * their own computer; they could type an answer. The check is the same as for any backend — the
 * citations — and what a forged completion could do is show the reader words of their own beside
 * links to records they may read. The token proves that the citations are bound to the sources the
 * server served this reader for this turn, and the label is the one the server computed.
 *
 * REPLAY. A token is single-use, held by `TurnReplayGuard` in the web application's memory for its
 * lifetime (15 minutes). KF runs one web process (`deploy/systemd/kf-web.service`); a deployment
 * that ran several would need a shared guard, and until then a token could be finished once per
 * process. That is recorded as a limit (SPEC §100), not hidden.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ContextItem } from './backends.js';
import { highestOf } from './classification.js';
import {
  MAX_READER_COMPLETION_CHARACTERS,
  readerModelName,
  readerModelOrigin,
  ReaderModelRefused,
  withoutThinking,
} from './loopback.js';
import { checkCitations, renderMessages } from './prompt.js';
import { sealTurn } from './seal.js';
import {
  gatherTurn,
  type AgentDependencies,
  type ChatAnswer,
  type Citation,
  type TurnInput,
} from './turn.js';

export const READER_TURN_FORMAT = 'kf-agent-reader-turn-v1';
/** How long a prepared turn may wait for its completion: a slow CPU-only model, with room. */
export const READER_TURN_TTL_MS = 15 * 60_000;
/**
 * The reader's model is small and its context is short: Ollama's default context is 4 096 tokens
 * (docs.ollama.com/faq, 2026-12), and a longer prompt is cut silently, system prompt first. Four
 * records of 2 400 characters, with the history below, stay near 3 000 tokens.
 */
export const READER_CONTEXT_LIMIT = 4;
export const READER_ITEM_CHARACTERS = 2_400;
/** Earlier turns sent to the reader's model, newest kept, each shortened to this many characters. */
export const READER_HISTORY_TURNS = 6;
export const READER_HISTORY_CHARACTERS = 1_200;
/**
 * The most the reader's model may write for one turn, its thinking included. This was 800, sized
 * for the answer alone. A reasoning model (qwen3, deepseek-r1) thinks first, and its server counts
 * the thinking against the same allowance, so it could spend all 800 thinking and write no answer
 * (qwen3-4b in LM Studio, 2026-12-25, thought for about 123 tokens before a one-word reply). 2 048
 * keeps the answer's 800 and gives about 1 250 to thinking. It is a ceiling, not a reservation: a
 * model that answers directly still stops when its answer is done. Bounded both ways: about 8 000
 * characters, a quarter of what the browser reads back (MAX_READER_COMPLETION_CHARACTERS), and
 * within the page's three-minute deadline at eleven tokens a second or faster. In a 4 096-token
 * context the prompt above leaves room for about 1 100, so a model that thinks longer needs a longer
 * context, or its thinking turned off. A model that ran out while still thinking is reported as
 * that, and Ask answers on the server path instead (apps/web/src/lib/reader-model/client.ts).
 */
export const READER_MAX_TOKENS = 2_048;
/** The largest completion accepted back, in characters (loopback.ts, so the browser stops there). */
export { MAX_READER_COMPLETION_CHARACTERS };
/** Thinking is removed by the rule the browser applies too (loopback.ts). */
export { withoutThinking };
/** The largest token accepted, in characters: sources and notes, never record text. */
export const MAX_TURN_TOKEN_CHARACTERS = 24_000;

/** Who a turn was prepared for: the signed-in person, in one context. */
export interface ReaderBinding {
  readonly actorId: string;
  readonly organizationId: string;
  readonly actingRoleId: string;
  readonly maxClassification: string;
}

/** The binding as the token carries it: a digest, so the token names nobody. */
export function readerKey(binding: ReaderBinding): string {
  return createHash('sha256')
    .update(
      [
        READER_TURN_FORMAT,
        binding.actorId,
        binding.organizationId,
        binding.actingRoleId,
        binding.maxClassification,
      ].join('\n'),
      'utf8',
    )
    .digest('hex');
}

/** The model the reader chose, as their browser names it. */
export interface ReaderModel {
  /** Its server's origin on the reader's computer: `http://127.0.0.1:11434`. */
  readonly origin: string;
  /** The model's own name on that server: `llama3.2:3b`. */
  readonly name: string;
}

/** A message as an OpenAI-compatible Chat Completions endpoint takes it. */
export interface ReaderMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

interface TurnClaims {
  readonly v: 1;
  readonly kind: 'prepared' | 'nothing_found';
  readonly reader: string;
  readonly nonce: string;
  readonly iat: number;
  readonly exp: number;
  readonly model: ReaderModel;
  /** The question as the person asked it: the page shows the answer under this, not its own. */
  readonly question: string;
  readonly sources: readonly Citation[];
  readonly classification: string;
  readonly withheldCount: number;
  readonly semanticRanking: boolean;
  readonly notes: readonly string[];
  readonly guide: { readonly recordId: string; readonly digest: string } | null;
}

/** What the browser is given: the prompt for its model, and the token to bring back. */
export interface PreparedReaderTurn {
  /** `nothing_found`: no record answered and there is no conversation; no model is asked. */
  readonly status: 'prepared' | 'nothing_found';
  readonly token: string;
  /** The messages for the reader's model; empty when nothing was found. */
  readonly messages: readonly ReaderMessage[];
  readonly maxTokens: number;
  readonly model: ReaderModel;
  readonly consulted: readonly Citation[];
  readonly withheldCount: number;
  readonly classification: string;
}

function mac(key: Uint8Array, payload: string): Buffer {
  return createHmac('sha256', key).update(`${READER_TURN_FORMAT}\n${payload}`, 'utf8').digest();
}

export function signTurnToken(key: Uint8Array, claims: TurnClaims): string {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  return `${payload}.${mac(key, payload).toString('base64url')}`;
}

export type TokenCheck =
  | { readonly ok: true; readonly claims: TurnClaims }
  | { readonly ok: false; readonly rule: 'KF-CHAT-003' | 'KF-CHAT-004'; readonly why: string };

/**
 * Single-use tokens, remembered until they expire. Bounded: when it is full of live tokens it
 * refuses (fails closed) rather than forgetting one that could then be replayed.
 */
export class TurnReplayGuard {
  private readonly used = new Map<string, number>();
  constructor(private readonly capacity = 50_000) {}

  /** True the first time `nonce` is presented before `expiresAt`; false ever after. */
  consume(nonce: string, expiresAt: number, now: number): boolean {
    for (const [seen, until] of this.used) {
      if (until <= now) this.used.delete(seen);
    }
    if (this.used.has(nonce) || this.used.size >= this.capacity) return false;
    this.used.set(nonce, expiresAt);
    return true;
  }
}

const HEX64 = /^[0-9a-f]{64}$/u;

function isCitation(value: unknown): value is Citation {
  const c = value as Partial<Citation> | null;
  return (
    typeof c === 'object' &&
    c !== null &&
    Number.isInteger(c.n) &&
    typeof c.recordId === 'string' &&
    typeof c.revision === 'string' &&
    typeof c.title === 'string' &&
    typeof c.classification === 'string'
  );
}

function parseClaims(json: string): TurnClaims | undefined {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  const c = value as Partial<TurnClaims> | null;
  if (
    typeof c !== 'object' ||
    c === null ||
    c.v !== 1 ||
    (c.kind !== 'prepared' && c.kind !== 'nothing_found') ||
    typeof c.reader !== 'string' ||
    !HEX64.test(c.reader) ||
    typeof c.nonce !== 'string' ||
    typeof c.iat !== 'number' ||
    typeof c.exp !== 'number' ||
    typeof c.model?.origin !== 'string' ||
    typeof c.model.name !== 'string' ||
    typeof c.question !== 'string' ||
    !Array.isArray(c.sources) ||
    !c.sources.every(isCitation) ||
    typeof c.classification !== 'string' ||
    typeof c.withheldCount !== 'number' ||
    typeof c.semanticRanking !== 'boolean' ||
    !Array.isArray(c.notes) ||
    !c.notes.every((note) => typeof note === 'string')
  ) {
    return undefined;
  }
  return c as TurnClaims;
}

/**
 * Verify a token: its MAC under `key`, its shape, its age, and the reader it was prepared for.
 * It does not consume it; `finishReaderTurn` does, after this passes.
 */
export function verifyTurnToken(
  key: Uint8Array,
  token: unknown,
  expected: { readonly reader: string; readonly now: number },
): TokenCheck {
  const refused = (why: string): TokenCheck => ({ ok: false, rule: 'KF-CHAT-003', why });
  if (typeof token !== 'string' || token.length > MAX_TURN_TOKEN_CHARACTERS) {
    return refused('no token, or one too long to be one');
  }
  const [payload, signature, extra] = token.split('.');
  if (payload === undefined || signature === undefined || extra !== undefined) {
    return refused('not a turn token');
  }
  let presented: Buffer;
  try {
    presented = Buffer.from(signature, 'base64url');
  } catch {
    return refused('not a turn token');
  }
  const expectedMac = mac(key, payload);
  if (presented.length !== expectedMac.length || !timingSafeEqual(presented, expectedMac)) {
    return refused('the token does not verify: altered, forged, or sealed under another key');
  }
  const claims = parseClaims(Buffer.from(payload, 'base64url').toString('utf8'));
  if (claims === undefined) return refused('the token does not say what a turn token says');
  if (claims.exp <= expected.now) return refused('the token has expired');
  if (claims.iat > expected.now + 60_000) return refused('the token was issued in the future');
  if (claims.reader !== expected.reader) {
    return refused('the token was prepared for another person or another context');
  }
  return { ok: true, claims };
}

export interface ReaderTurnDependencies extends Pick<
  AgentDependencies,
  'fabric' | 'sealKey' | 'newKey'
> {
  /** The key turn tokens are signed with; never the browser's. */
  readonly turnKey: Uint8Array;
  readonly reader: ReaderBinding;
  readonly now?: () => number;
}

function shortened(turn: { readonly text: string }): string {
  return turn.text.length > READER_HISTORY_CHARACTERS
    ? `${turn.text.slice(0, READER_HISTORY_CHARACTERS)} …`
    : turn.text;
}

/**
 * Step 1: read for the reader and prepare the prompt their model will be sent. Throws
 * `ReaderModelRefused` (KF-ROUTE-006) before anything is read when the model is not on the reader's
 * own computer, so no disclosure is recorded for a turn that could not be answered there.
 */
export async function prepareReaderTurn(
  deps: ReaderTurnDependencies,
  input: TurnInput & { readonly model: { readonly origin: string; readonly name: string } },
): Promise<PreparedReaderTurn> {
  const origin = readerModelOrigin(input.model.origin);
  const name = readerModelName(input.model.name);
  if (name === undefined) {
    throw new ReaderModelRefused('The model’s name is not one a model server lists.');
  }
  const model: ReaderModel = { origin, name };
  const now = (deps.now ?? Date.now)();
  const gathered = await gatherTurn(deps, input, {
    limit: READER_CONTEXT_LIMIT,
    itemCharacters: READER_ITEM_CHARACTERS,
    recipient: 'reader_device',
  });
  const kind =
    gathered.context.length === 0 && gathered.history.length === 0 ? 'nothing_found' : 'prepared';
  const claims: TurnClaims = {
    v: 1,
    kind,
    reader: readerKey(deps.reader),
    nonce: randomBytes(16).toString('base64url'),
    iat: now,
    exp: now + READER_TURN_TTL_MS,
    model,
    question: gathered.question,
    sources: gathered.consulted,
    classification: gathered.classification,
    withheldCount: gathered.withheldCount,
    semanticRanking: gathered.semanticRanking,
    notes: gathered.notes,
    guide:
      gathered.guide === undefined
        ? null
        : { recordId: gathered.guide.recordId, digest: gathered.guide.digest },
  };
  const messages: ReaderMessage[] =
    kind === 'nothing_found'
      ? []
      : [
          { role: 'system', content: gathered.system },
          ...renderMessages({
            system: gathered.system,
            history: gathered.history
              .slice(-READER_HISTORY_TURNS)
              .map((turn) => ({ ...turn, text: shortened(turn) })),
            context: gathered.context,
            question: gathered.question,
            maxTokens: READER_MAX_TOKENS,
          }),
        ];
  return {
    status: kind,
    token: signTurnToken(deps.turnKey, claims),
    messages,
    maxTokens: READER_MAX_TOKENS,
    model,
    consulted: gathered.consulted,
    withheldCount: gathered.withheldCount,
    classification: gathered.classification,
  };
}

/** What a person reads as the backend: their computer, and the model they chose. */
export function readerBackendName(model: ReaderModel): string {
  return `your computer (${model.name})`;
}

/**
 * A finished turn: the answer, and the question it answers, as the token carried it.
 *
 * `classification`, the label the answer is sealed with for the next turn, is NOT the sources'
 * label here. The text came from the browser, so KF did not write it and cannot say it holds only
 * what the sources held: uncited text can sit beside valid citations, and the citation check
 * cannot see it. The one bound KF can stand behind is what this session could read. So the seal
 * says the reader's ceiling (or the sources' label, if that is somehow higher), and a later turn
 * routes the text as that (ADR 0046 decision 6). `sourcesClassification` is the highest label of
 * what the model was given, for display.
 */
export interface ReaderAnswer extends ChatAnswer {
  /** Null when the token was not trusted: then nothing it said is shown, the question included. */
  readonly question: string | null;
  /** The highest label of the sources the reader's model was given; never what is sealed. */
  readonly sourcesClassification: string;
}

export interface FinishDependencies {
  readonly turnKey: Uint8Array;
  readonly sealKey: Uint8Array;
  readonly reader: ReaderBinding;
  readonly replay: TurnReplayGuard;
  readonly now?: () => number;
}

/**
 * Step 3: accept the reader's model's completion for a prepared turn, or refuse it. Never throws
 * for anything the browser sent: every outcome is an answer the chat can show.
 */
export function finishReaderTurn(
  deps: FinishDependencies,
  input: { readonly token: unknown; readonly text: unknown },
): ReaderAnswer {
  const now = (deps.now ?? Date.now)();
  const check = verifyTurnToken(deps.turnKey, input.token, {
    reader: readerKey(deps.reader),
    now,
  });
  if (!check.ok) return untrusted(deps.sealKey, check.rule);
  const claims = check.claims;
  if (!deps.replay.consume(claims.nonce, claims.exp, now)) {
    return untrusted(deps.sealKey, 'KF-CHAT-004');
  }
  const backend = { kind: 'reader_device' as const, name: readerBackendName(claims.model) };
  // What the text is sealed as: the most this session could have read, never the sources' label
  // alone (see ReaderAnswer). The token is bound to this ceiling, so it is the prepared one.
  const sealed = highestOf([claims.classification, deps.reader.maxClassification]) ?? 'restricted';
  const finish = (
    answer: Pick<ChatAnswer, 'status' | 'text' | 'backend' | 'citations' | 'refusal'>,
  ): ReaderAnswer => ({
    ...answer,
    question: claims.question,
    consulted: claims.sources,
    withheldCount: claims.withheldCount,
    semanticRanking: claims.semanticRanking,
    notes: [...claims.notes],
    classification: sealed,
    sourcesClassification: claims.classification,
    guide: claims.guide,
    seal: sealTurn(deps.sealKey, answer.text ?? '', sealed),
  });
  if (claims.kind === 'nothing_found') {
    return finish({ status: 'nothing_found', text: null, backend: null, citations: [] });
  }
  const raw = typeof input.text === 'string' ? withoutThinking(input.text).trim() : '';
  if (raw === '' || raw.length > MAX_READER_COMPLETION_CHARACTERS) {
    return finish({
      status: 'refused',
      text: null,
      backend,
      refusal: {
        rule: 'KF-CHAT-001',
        message:
          raw === ''
            ? 'Your model gave no answer. Nothing was sent anywhere else.'
            : 'Your model’s answer was longer than an answer may be, so it isn’t shown.',
      },
      citations: [],
    });
  }
  // The sources as the citation check reads them: their numbers and records. No text is needed.
  const sources: ContextItem[] = claims.sources.map((source) => ({ ...source, text: '' }));
  const cited = checkCitations(raw, sources);
  if (cited.unknownNumbers.length > 0 || cited.unknownIds.length > 0) {
    return finish({
      status: 'refused',
      text: null,
      backend,
      refusal: {
        rule: 'KF-CHAT-002',
        message:
          'The written answer pointed to a record it wasn’t given, so it isn’t shown. The ' +
          'records actually read are listed below.',
      },
      citations: [],
    });
  }
  return finish({
    status: 'answered',
    text: raw,
    backend,
    citations: cited.cited.map((n) => claims.sources.find((source) => source.n === n)!),
  });
}

const UNTRUSTED_MESSAGES: Readonly<Record<'KF-CHAT-003' | 'KF-CHAT-004', string>> = {
  'KF-CHAT-003':
    'This answer could not be matched to a question you asked here (it was changed, it ' +
    'waited too long, or it was prepared for someone else), so it isn’t shown. Ask again.',
  'KF-CHAT-004': 'This answer was already received once, so a second copy isn’t shown.',
};

/** A refusal that trusts nothing the token said: no sources, no label below `restricted`. */
function untrusted(sealKey: Uint8Array, rule: 'KF-CHAT-003' | 'KF-CHAT-004'): ReaderAnswer {
  return {
    question: null,
    status: 'refused',
    text: null,
    backend: null,
    refusal: { rule, message: UNTRUSTED_MESSAGES[rule] },
    citations: [],
    consulted: [],
    withheldCount: 0,
    semanticRanking: true,
    notes: [],
    classification: 'restricted',
    sourcesClassification: 'restricted',
    guide: null,
    seal: sealTurn(sealKey, '', 'restricted'),
  };
}
