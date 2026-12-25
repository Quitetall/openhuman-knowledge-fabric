/**
 * The browser's side of the reader's own model (ADR 0046): find a model server on this computer,
 * list its models, and ask one. Ollama and LM Studio both speak the OpenAI-compatible API
 * (`/v1/models`, `/v1/chat/completions`), so that is all this speaks; Ollama's own `/api/tags`
 * is read only to list models on a version without `/v1/models`.
 *
 * Every request goes to an address `readerModelOrigin` accepts (the loopback names) and declares
 * itself a loopback request (`targetAddressSpace`), as Chrome's and Edge's Local Network Access
 * asks. A browser that blocks it — permission declined, the model app not allowing this site
 * (CORS), or nothing listening — reports the same opaque failure; the page says which to check.
 */

import {
  KNOWN_READER_SERVERS,
  MAX_READER_COMPLETION_CHARACTERS,
  readerModelOrigin,
  withoutThinking,
  type ReaderServerKind,
} from '@kf/agent/loopback';

export interface FoundServer {
  readonly kind: ReaderServerKind;
  readonly name: string;
  readonly origin: string;
  readonly models: readonly string[];
}

export interface ReaderChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

/** Thrown when the model could not be reached or did not answer as a model server does. */
export class ReaderModelUnavailable extends Error {
  constructor(
    message: string,
    /**
     * `unreachable`: nothing answered, or the browser refused; `failed`: it answered badly;
     * `thinking`: it thought until it ran out of room and wrote no answer.
     */
    readonly reason: 'unreachable' | 'failed' | 'thinking',
  ) {
    super(message);
    this.name = 'ReaderModelUnavailable';
  }
}

type LoopbackInit = RequestInit & { targetAddressSpace?: 'loopback' };

/** `fetch`, to this computer only, declared as such. */
async function loopbackFetch(
  origin: string,
  path: string,
  init: RequestInit = {},
  timeoutMs = 4_000,
): Promise<Response> {
  const base = readerModelOrigin(origin);
  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  const outer = init.signal;
  const onAbort = () => controller.abort();
  outer?.addEventListener('abort', onAbort);
  try {
    const request: LoopbackInit = {
      ...init,
      signal: controller.signal,
      // Chrome/Edge Local Network Access: a public or local page reaching this computer says so.
      targetAddressSpace: 'loopback',
      // No cookie, no credential, no referrer leaves for the model server.
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      mode: 'cors',
      cache: 'no-store',
    };
    return await fetch(`${base}${path}`, request);
  } catch (error: unknown) {
    throw new ReaderModelUnavailable(
      error instanceof DOMException && error.name === 'AbortError' && outer?.aborted !== true
        ? 'Your model did not answer in time.'
        : 'Your model could not be reached.',
      'unreachable',
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    outer?.removeEventListener('abort', onAbort);
  }
}

function modelIds(body: unknown): string[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (Array.isArray(data)) {
    return data
      .map((entry) => (entry as { id?: unknown } | null)?.id)
      .filter((id): id is string => typeof id === 'string');
  }
  // Ollama's own list: {models: [{name}]}.
  const models = (body as { models?: unknown } | null)?.models;
  if (Array.isArray(models)) {
    return models
      .map((entry) => (entry as { name?: unknown } | null)?.name)
      .filter((name): name is string => typeof name === 'string');
  }
  return [];
}

/** The models a server at `origin` lists, or `ReaderModelUnavailable`. */
export async function listModels(origin: string): Promise<string[]> {
  const response = await loopbackFetch(origin, '/v1/models');
  if (response.ok) return modelIds(await response.json().catch(() => null));
  if (response.status === 404) {
    const tags = await loopbackFetch(origin, '/api/tags');
    if (tags.ok) return modelIds(await tags.json().catch(() => null));
  }
  throw new ReaderModelUnavailable(
    `The model server answered ${String(response.status)}.`,
    'failed',
  );
}

/** Look for Ollama and LM Studio at their usual addresses on this computer. */
export async function findServers(): Promise<{
  readonly found: readonly FoundServer[];
  readonly missing: readonly (typeof KNOWN_READER_SERVERS)[number][];
}> {
  const results = await Promise.all(
    KNOWN_READER_SERVERS.map(async (server) => {
      try {
        return { server, models: await listModels(server.origin) };
      } catch {
        return { server, models: undefined };
      }
    }),
  );
  return {
    found: results
      .filter((result) => result.models !== undefined)
      .map(({ server, models }) => ({ ...server, models: models! })),
    missing: results.filter((result) => result.models === undefined).map(({ server }) => server),
  };
}

/** One server-sent event stream's `data:` payloads, as they arrive. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const { done, value } = await reader.read();
    buffered += decoder.decode(value, { stream: !done });
    let newline = buffered.indexOf('\n');
    while (newline >= 0) {
      const line = buffered.slice(0, newline).replace(/\r$/u, '');
      buffered = buffered.slice(newline + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
      newline = buffered.indexOf('\n');
    }
    if (done) {
      if (buffered.startsWith('data:')) yield buffered.slice(5).trim();
      return;
    }
  }
}

const stringOr = (value: unknown): string => (typeof value === 'string' ? value : '');

/** What one completion, or one streamed piece of it, says. */
interface Piece {
  readonly content: string;
  /** A reasoning model's thinking, returned beside the content: never the answer. */
  readonly reasoning: string;
  /** Why the model stopped, when this piece says: `length` when it ran out of room. */
  readonly finish: string | undefined;
}

function pieceOf(value: unknown, field: 'delta' | 'message'): Piece {
  const choice = (value as { choices?: unknown[] } | null)?.choices?.[0] as
    (Record<string, Record<string, unknown> | undefined> & { finish_reason?: unknown }) | undefined;
  const part = choice?.[field];
  return {
    content: stringOr(part?.content),
    // LM Studio names it `reasoning_content` (seen 2026-12-25); other servers, `reasoning`.
    reasoning: stringOr(part?.reasoning_content) || stringOr(part?.reasoning),
    finish: typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined,
  };
}

/** A model's reply: its answer, whether it thought first, and why it stopped. */
interface Reply {
  /** The content without any thinking in it (`withoutThinking`), as the server will read it. */
  readonly answer: string;
  /** Whether it thought: beside the content, or in a `<think>` block at its start. */
  readonly thought: boolean;
  readonly finish: string | undefined;
}

interface Asking {
  readonly origin: string;
  readonly model: string;
  readonly messages: readonly ReaderChatMessage[];
  readonly maxTokens: number;
  readonly signal?: AbortSignal;
  readonly onText?: (soFar: string) => void;
  /** How long to wait for the model to finish; a small model on a laptop CPU is slow. */
  readonly timeoutMs?: number;
}

/**
 * Ask the model: the server's prepared messages, streamed back. `onText` sees the answer so far,
 * so the page can show it as it comes; the result is the whole answer, which the server checks.
 * Neither ever holds a reasoning model's thinking. A model that thought until it ran out of room,
 * and so wrote no answer, is `ReaderModelUnavailable` with the reason `thinking`.
 */
export async function askReaderModel(request: Asking): Promise<string> {
  const reply = await replyTo(request);
  if (reply.answer.trim() === '' && reply.thought && reply.finish === 'length') {
    throw new ReaderModelUnavailable(
      'Your model used up all its words thinking and never wrote an answer.',
      'thinking',
    );
  }
  return reply.answer;
}

async function replyTo(request: Asking): Promise<Reply> {
  // One deadline for the whole answer, its streaming included, not only for the first byte.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 180_000);
  const onAbort = () => controller.abort();
  request.signal?.addEventListener('abort', onAbort);
  try {
    return await streamed(request, controller.signal);
  } catch (error: unknown) {
    if (controller.signal.aborted && request.signal?.aborted !== true) {
      throw new ReaderModelUnavailable('Your model did not finish in time.', 'failed');
    }
    throw error;
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener('abort', onAbort);
  }
}

async function streamed(request: Asking, signal: AbortSignal): Promise<Reply> {
  const response = await loopbackFetch(
    request.origin,
    '/v1/chat/completions',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages,
        stream: true,
        max_tokens: request.maxTokens,
        temperature: 0.2,
      }),
      signal,
    },
    0,
  );
  if (!response.ok || response.body === null) {
    throw new ReaderModelUnavailable(
      response.status === 404
        ? 'Your model server does not have that model loaded.'
        : `Your model server answered ${String(response.status)}.`,
      'failed',
    );
  }
  let text = '';
  let reasoned = false;
  let finish: string | undefined;
  const reply = (): Reply => ({
    answer: withoutThinking(text),
    thought: reasoned || /^\s*<think>/u.test(text),
    finish,
  });
  try {
    if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) {
      // A server that ignored `stream`: one JSON completion.
      const whole = pieceOf(await response.json(), 'message');
      text = whole.content;
      reasoned = whole.reasoning !== '';
      finish = whole.finish;
      request.onText?.(reply().answer);
      return reply();
    }
    for await (const data of events(response.body)) {
      if (data === '[DONE]') break;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      const piece = pieceOf(parsed, 'delta');
      text += piece.content;
      reasoned ||= piece.reasoning !== '';
      finish = piece.finish ?? finish;
      // Past what the server accepts: stop the model; the server then says it was too long.
      if (text.length > MAX_READER_COMPLETION_CHARACTERS) break;
      request.onText?.(reply().answer);
    }
  } catch {
    throw new ReaderModelUnavailable('Your model stopped before it finished.', 'failed');
  }
  return reply();
}

/**
 * The connection test's room to reply. A model that answers directly needs a few tokens for
 * "ready". A reasoning model thinks first, and its thinking counts: qwen3-4b in LM Studio thought
 * for about 123 tokens before it said it (2026-12-25), so the 16 this used to allow ended mid-thought
 * and a working model was reported as one that had not answered. 256 is twice that think and still
 * short: at three tokens a second it ends inside the test's two minutes.
 */
export const READER_TEST_MAX_TOKENS = 256;

/** What the connection test found. */
export interface ReaderModelTest {
  /** How long the model took to reply, in milliseconds. */
  readonly ms: number;
  /** Whether it thinks before it answers, which makes its answers slower. */
  readonly thinks: boolean;
}

/**
 * A short question a model answers in a moment: proof the address and the model work. It asks
 * whether the model is there and replies, not how well, so a reasoning model that was still
 * thinking when the test's room ran out has replied.
 */
export async function testReaderModel(origin: string, model: string): Promise<ReaderModelTest> {
  const started = performance.now();
  const reply = await replyTo({
    origin,
    model,
    messages: [{ role: 'user', content: 'Reply with the one word: ready' }],
    maxTokens: READER_TEST_MAX_TOKENS,
    timeoutMs: 120_000,
  });
  if (reply.answer.trim() === '' && !reply.thought) {
    throw new ReaderModelUnavailable('Your model answered with nothing.', 'failed');
  }
  return { ms: Math.round(performance.now() - started), thinks: reply.thought };
}
