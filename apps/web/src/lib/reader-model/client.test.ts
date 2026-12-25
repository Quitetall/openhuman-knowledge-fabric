/**
 * The browser's side of the reader's own model (ADR 0046), against a stand-in for the model server.
 *
 * A reasoning model (qwen3, deepseek-r1) thinks before it answers, and an OpenAI-compatible server
 * returns that thinking beside the answer (`reasoning_content`, as LM Studio does, or `reasoning`),
 * or inside it as a leading `<think>` block. On 2026-12-25, qwen3-4b in LM Studio thought for about
 * 123 tokens before it said "ready", so the 16-token connection test saw no answer and reported a
 * working model as one that had not answered. These pin what the page does with such a model: the
 * test passes, Ask never shows the thinking, and a model that thought until it ran out of room says
 * so instead of answering with nothing. A plain model behaves as it always did.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { askReaderModel, ReaderModelUnavailable, testReaderModel } from './client';

const ORIGIN = 'http://127.0.0.1:1234';
const MODEL = 'qwen3-4b';
const THINKING = 'Okay, the user wants the single word ready. Record [1] is not needed here.';

type Part = Record<string, unknown>;

/** One streamed piece, as an OpenAI-compatible server sends it. */
const piece = (delta: Part, finish: string | null = null) => ({
  choices: [{ index: 0, delta, finish_reason: finish }],
});

/** A streamed completion: each piece a server-sent event, then `[DONE]`. */
function streamed(pieces: readonly unknown[]): Response {
  const body = pieces.map((p) => `data: ${JSON.stringify(p)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

/** A server that ignored `stream`: one JSON completion. */
function whole(message: Part, finish: string): Response {
  return Response.json({
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }],
  });
}

/** Thinking streamed in `field`, a word at a time, beside empty content. */
const thoughts = (field: 'reasoning_content' | 'reasoning') =>
  THINKING.split(' ').map((word) => piece({ content: '', [field]: `${word} ` }));

const sent: { url: string; body: Record<string, unknown> }[] = [];

/** The model server on this computer answers every request with `reply()`. */
function serve(reply: () => Response) {
  sent.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return reply();
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function ask(onText?: (soFar: string) => void) {
  return askReaderModel({
    origin: ORIGIN,
    model: MODEL,
    messages: [{ role: 'user', content: 'What is the target?' }],
    maxTokens: 2_048,
    ...(onText === undefined ? {} : { onText }),
  });
}

async function refusal(promise: Promise<unknown>): Promise<ReaderModelUnavailable> {
  const error: unknown = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ReaderModelUnavailable);
  return error as ReaderModelUnavailable;
}

describe('the connection test: is the model there, and does it reply', () => {
  it('gives a reasoning model room to think about a one-word reply, twice what qwen3-4b used', async () => {
    serve(() => streamed([piece({ content: 'ready' }, 'stop')]));
    await testReaderModel(ORIGIN, MODEL);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`${ORIGIN}/v1/chat/completions`);
    expect(sent[0]!.body.max_tokens).toBeGreaterThanOrEqual(2 * 123);
  });

  it('passes for a reasoning model that thought, then answered (streamed, LM Studio)', async () => {
    serve(() =>
      streamed([
        piece({ role: 'assistant', content: '' }),
        ...thoughts('reasoning_content'),
        piece({ content: 'ready' }),
        piece({}, 'stop'),
      ]),
    );
    const tested = await testReaderModel(ORIGIN, MODEL);
    expect(tested.thinks).toBe(true);
    expect(tested.ms).toBeGreaterThanOrEqual(0);
  });

  it('passes for a reasoning model whose allowance ran out while it was still thinking', async () => {
    serve(() =>
      streamed([
        piece({ role: 'assistant', content: '' }),
        ...thoughts('reasoning_content'),
        piece({}, 'length'),
      ]),
    );
    const tested = await testReaderModel(ORIGIN, MODEL);
    expect(tested.thinks).toBe(true);
  });

  it('passes for thinking in `reasoning`, the field other servers use', async () => {
    serve(() => streamed([...thoughts('reasoning'), piece({}, 'length')]));
    expect((await testReaderModel(ORIGIN, MODEL)).thinks).toBe(true);
  });

  it('passes for a reasoning model that ignored `stream` and ran out while thinking', async () => {
    serve(() => whole({ content: '', reasoning_content: THINKING }, 'length'));
    expect((await testReaderModel(ORIGIN, MODEL)).thinks).toBe(true);
  });

  it('passes for a model that thinks inside its content and ran out mid-thought', async () => {
    serve(() => streamed([piece({ content: `<think>${THINKING}` }), piece({}, 'length')]));
    expect((await testReaderModel(ORIGIN, MODEL)).thinks).toBe(true);
  });

  it('passes for a plain model that says ready, and says it does not think first', async () => {
    serve(() => streamed([piece({ content: 'Ready' }), piece({ content: '.' }, 'stop')]));
    expect((await testReaderModel(ORIGIN, MODEL)).thinks).toBe(false);
  });

  it('still fails a model that replied with nothing at all', async () => {
    serve(() => streamed([piece({ role: 'assistant', content: '' }), piece({}, 'stop')]));
    const error = await refusal(testReaderModel(ORIGIN, MODEL));
    expect(error.reason).toBe('failed');
    expect(error.message).toBe('Your model answered with nothing.');
  });
});

describe('Ask never shows a reasoning model’s thinking as its answer', () => {
  it('returns the answer a model wrote after thinking beside it, and shows none of the thinking', async () => {
    serve(() =>
      streamed([
        ...thoughts('reasoning_content'),
        piece({ content: 'From the record ' }),
        piece({ content: '[1].' }, 'stop'),
      ]),
    );
    const shown: string[] = [];
    expect(await ask((text) => shown.push(text))).toBe('From the record [1].');
    expect(shown.join('\n')).not.toContain('Okay');
    expect(shown.at(-1)).toBe('From the record [1].');
  });

  it('returns the answer after a <think> block in the content, and shows none of the thinking', async () => {
    serve(() =>
      streamed([
        piece({ content: '<think>' }),
        piece({ content: THINKING }),
        piece({ content: '</think>\n\nFrom the record [1].' }, 'stop'),
      ]),
    );
    const shown: string[] = [];
    expect(await ask((text) => shown.push(text))).toBe('From the record [1].');
    expect(shown.join('\n')).not.toContain('Okay');
    expect(shown.join('\n')).not.toContain('<think>');
  });

  it('says the model thought until it ran out of room, when its thinking came beside the answer', async () => {
    serve(() =>
      streamed([
        piece({ role: 'assistant', content: '' }),
        ...thoughts('reasoning_content'),
        piece({}, 'length'),
      ]),
    );
    const shown: string[] = [];
    const error = await refusal(ask((text) => shown.push(text)));
    expect(error.reason).toBe('thinking');
    expect(error.message).toMatch(/thinking/u);
    expect(shown.every((text) => text === '')).toBe(true);
  });

  it('says so when the thinking was inside the content and never finished', async () => {
    serve(() => streamed([piece({ content: `<think>${THINKING}` }), piece({}, 'length')]));
    const shown: string[] = [];
    const error = await refusal(ask((text) => shown.push(text)));
    expect(error.reason).toBe('thinking');
    expect(shown.join('\n')).not.toContain('Okay');
  });

  it('says so when a server that ignored `stream` ran out while thinking', async () => {
    serve(() => whole({ content: '', reasoning_content: THINKING }, 'length'));
    expect((await refusal(ask())).reason).toBe('thinking');
  });
});

describe('a model that does not think first is read as before', () => {
  it('streams its words as they come and returns them', async () => {
    serve(() =>
      streamed([
        piece({ role: 'assistant', content: '' }),
        piece({ content: 'From the ' }),
        piece({ content: 'record [1].' }),
        piece({}, 'stop'),
      ]),
    );
    const shown: string[] = [];
    expect(await ask((text) => shown.push(text))).toBe('From the record [1].');
    expect(shown).toContain('From the ');
    expect(sent[0]!.body).toMatchObject({ model: MODEL, stream: true, max_tokens: 2_048 });
  });

  it('returns an answer cut short by its allowance as it is, for the server to check', async () => {
    serve(() => streamed([piece({ content: 'From the record [1], the' }), piece({}, 'length')]));
    expect(await ask()).toBe('From the record [1], the');
  });

  it('returns a server’s single JSON completion when it ignored `stream`', async () => {
    serve(() => whole({ content: 'From the record [1].' }, 'stop'));
    expect(await ask()).toBe('From the record [1].');
  });
});
