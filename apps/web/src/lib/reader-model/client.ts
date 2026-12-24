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
    /** `unreachable`: nothing answered, or the browser refused; `failed`: it answered badly. */
    readonly reason: 'unreachable' | 'failed',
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

function contentOf(value: unknown, field: 'delta' | 'message'): string {
  const choice = (value as { choices?: unknown[] } | null)?.choices?.[0] as
    Record<string, { content?: unknown } | undefined> | undefined;
  const content = choice?.[field]?.content;
  return typeof content === 'string' ? content : '';
}

/**
 * Ask the model: the server's prepared messages, streamed back. `onText` sees the text so far, so
 * the page can show it as it comes; the result is the whole completion, which the server checks.
 */
export async function askReaderModel(request: {
  readonly origin: string;
  readonly model: string;
  readonly messages: readonly ReaderChatMessage[];
  readonly maxTokens: number;
  readonly signal?: AbortSignal;
  readonly onText?: (soFar: string) => void;
  /** How long to wait for the model to finish; a small model on a laptop CPU is slow. */
  readonly timeoutMs?: number;
}): Promise<string> {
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

async function streamed(
  request: Parameters<typeof askReaderModel>[0],
  signal: AbortSignal,
): Promise<string> {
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
  try {
    if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) {
      // A server that ignored `stream`: one JSON completion.
      text = contentOf(await response.json(), 'message');
      request.onText?.(text);
      return text;
    }
    for await (const data of events(response.body)) {
      if (data === '[DONE]') break;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      text += contentOf(parsed, 'delta');
      // Past what the server accepts: stop the model; the server then says it was too long.
      if (text.length > MAX_READER_COMPLETION_CHARACTERS) break;
      request.onText?.(text);
    }
  } catch {
    throw new ReaderModelUnavailable('Your model stopped before it finished.', 'failed');
  }
  return text;
}

/** A short question a model answers in a moment: proof the address and the model work. */
export async function testReaderModel(origin: string, model: string): Promise<number> {
  const started = performance.now();
  const text = await askReaderModel({
    origin,
    model,
    messages: [{ role: 'user', content: 'Reply with the one word: ready' }],
    maxTokens: 16,
    timeoutMs: 120_000,
  });
  if (text.trim() === '') {
    throw new ReaderModelUnavailable('Your model answered with nothing.', 'failed');
  }
  return Math.round(performance.now() - started);
}
