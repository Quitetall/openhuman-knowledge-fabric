/**
 * A turn answered on the reader's own computer (ADR 0046), without a network.
 *
 * Each guard is exercised from the outside, the way the web application drives it: prepare a turn
 * through a Fabric double, then hand `finishReaderTurn` what a browser could send back — the honest
 * completion, one that cites what it was not given, a token altered or forged or replayed or
 * prepared for someone else, a model address that is not the reader's computer.
 */

import { describe, expect, it } from 'vitest';
import { ProviderBackend, type ModelRequest, type ProviderTransport } from './backends.js';
import type { ApiAnswer, FabricClient } from './fabric.js';
import { isReaderModelOrigin, readerModelOrigin, ReaderModelRefused } from './loopback.js';
import {
  finishReaderTurn,
  MAX_READER_COMPLETION_CHARACTERS,
  prepareReaderTurn,
  READER_MAX_TOKENS,
  READER_TURN_TTL_MS,
  TurnReplayGuard,
  verifyTurnToken,
  readerKey,
  type ReaderBinding,
} from './reader-turn.js';
import { verifiedClassification } from './seal.js';
import { answerTurn } from './turn.js';

const SEAL_KEY = new Uint8Array(32).fill(7);
const TURN_KEY = new Uint8Array(32).fill(9);
const READER: ReaderBinding = {
  actorId: 'reader-subject',
  organizationId: '01900000-0000-7000-8000-000000000002',
  actingRoleId: '01900000-0000-7000-8000-000000000001',
  maxClassification: 'restricted',
};
const OLLAMA = { origin: 'http://127.0.0.1:11434', name: 'llama3.2:3b' };
const RESTRICTED_TEXT = 'The acquisition target is Halberd Aero; price ceiling 41 M.';

interface Corpus {
  readonly id: string;
  readonly title: string;
  readonly classification: string;
  readonly text: string;
}

const record = (n: number, classification: string, text = `Record ${String(n)} text`): Corpus => ({
  id: `0190000${String(n)}-0000-7000-8000-00000000000${String(n)}`,
  title: `Record ${String(n)} (${classification})`,
  classification,
  text,
});

/**
 * A Fabric API double that keeps every call it is made, bodies included. The organization lets
 * public and internal records leave (ADR 0040's default), so what holds a provider back below is
 * a label, not the ceiling.
 */
function fabricOver(corpus: readonly Corpus[], calls: { path: string; body: unknown }[] = []) {
  const fabric: FabricClient = {
    organizationId: READER.organizationId,
    async call(method, path, options): Promise<ApiAnswer> {
      calls.push({ path, body: options?.body });
      if (path === '/model-routing') return { status: 200, body: { providerCeiling: 'internal' } };
      if (path === '/search') {
        return {
          status: 200,
          body: {
            ranked: {
              hits: corpus.map((c) => ({
                objectId: c.id,
                title: c.title,
                classification: c.classification,
              })),
            },
            semantic: { hits: [] },
            withheldCount: 2,
          },
        };
      }
      if (path === '/context-source/retrieve') {
        return {
          status: 200,
          body: {
            references: corpus.map((c) => ({
              adapter: 'knowledge-fabric',
              record: c.id,
              revision: 'a'.repeat(64),
              digest: 'b'.repeat(64),
            })),
          },
        };
      }
      if (path === '/context-source/read') {
        const id = (options?.body as { record: string }).record;
        const c = corpus.find((entry) => entry.id === id)!;
        return { status: 200, body: { text: c.text, classification: c.classification } };
      }
      if (path === '/start-here/guide') return { status: 404, body: { error: 'not_found' } };
      throw new Error(`unexpected ${method} ${path}`);
    },
  };
  return { fabric, calls };
}

async function prepared(corpus: readonly Corpus[], now = 1_000_000) {
  const { fabric, calls } = fabricOver(corpus);
  const turn = await prepareReaderTurn(
    { fabric, sealKey: SEAL_KEY, turnKey: TURN_KEY, reader: READER, now: () => now },
    { question: 'what is the target?', model: OLLAMA },
  );
  return { turn, calls };
}

const finishWith = (
  token: unknown,
  text: unknown,
  options: { replay?: TurnReplayGuard; reader?: ReaderBinding; now?: number } = {},
) =>
  finishReaderTurn(
    {
      turnKey: TURN_KEY,
      sealKey: SEAL_KEY,
      reader: options.reader ?? READER,
      replay: options.replay ?? new TurnReplayGuard(),
      now: () => options.now ?? 1_000_500,
    },
    { token, text },
  );

describe('the reader’s own model reads what the reader may read (ADR 0046 decision 2)', () => {
  it('a restricted record is in the prompt, whatever the provider ceiling, and the answer is cited', async () => {
    const corpus = [record(1, 'public'), record(2, 'restricted', RESTRICTED_TEXT)];
    const { turn } = await prepared(corpus);
    expect(turn.status).toBe('prepared');
    expect(turn.classification).toBe('restricted');
    // The model the browser will call is sent the record's text: the reader may read it.
    expect(JSON.stringify(turn.messages)).toContain('Halberd Aero');
    expect(turn.messages[0]?.role).toBe('system');

    const answer = finishWith(turn.token, 'The target is Halberd Aero [2].');
    expect(answer.status).toBe('answered');
    // The question shown above the answer is the one the turn was prepared for.
    expect(answer.question).toBe('what is the target?');
    expect(answer.backend).toEqual({
      kind: 'reader_device',
      name: 'your computer (llama3.2:3b)',
    });
    expect(answer.citations.map((c) => c.recordId)).toEqual([corpus[1]!.id]);
    expect(answer.consulted).toHaveLength(2);
    expect(answer.withheldCount).toBe(2);
    // Sealed at the turn's label, so the browser cannot carry it back any lower.
    expect(answer.classification).toBe('restricted');
    expect(
      verifiedClassification(SEAL_KEY, {
        role: 'agent',
        text: answer.text!,
        classification: 'restricted',
        seal: answer.seal,
      }),
    ).toBe('restricted');
  });

  it('every context-source call says the reader’s computer is who the text is for', async () => {
    const { calls } = await prepared([record(1, 'internal'), record(2, 'confidential')]);
    const context = calls.filter((c) => c.path.startsWith('/context-source/'));
    expect(context.map((c) => c.path)).toEqual([
      '/context-source/retrieve',
      '/context-source/read',
      '/context-source/read',
    ]);
    for (const call of context) {
      expect(call.body).toMatchObject({ modelRecipient: 'reader_device' });
    }
  });

  it('the server path does not claim a recipient it has not chosen yet', async () => {
    const { fabric, calls } = fabricOver([record(1, 'internal')]);
    await answerTurn({ fabric, backends: {}, sealKey: SEAL_KEY }, { question: 'what?' });
    for (const call of calls.filter((c) => c.path.startsWith('/context-source/'))) {
      expect(call.body).not.toHaveProperty('modelRecipient');
    }
  });

  it('a follow-up that falls back to a provider is held by the sealed label', async () => {
    const { turn } = await prepared([record(1, 'restricted', RESTRICTED_TEXT)]);
    const answer = finishWith(turn.token, 'Halberd Aero [1].');
    const sent: ModelRequest[] = [];
    const recorder: ProviderTransport = {
      name: 'recording provider',
      send: async (request) => {
        sent.push(request);
        return { text: 'From the record [1].' };
      },
    };
    const followUp = await answerTurn(
      {
        fabric: fabricOver([record(3, 'public')]).fabric,
        backends: { provider: new ProviderBackend(recorder, { ceiling: () => 'internal' }) },
        sealKey: SEAL_KEY,
      },
      {
        question: 'and the price?',
        history: [
          { role: 'person', text: 'what is the target?' },
          {
            role: 'agent',
            text: answer.text!,
            classification: answer.classification,
            seal: answer.seal,
          },
        ],
      },
    );
    expect(followUp.refusal?.rule).toBe('KF-ROUTE-004');
    expect(sent).toHaveLength(0);
  });

  it('text the browser returns is sealed at the reader’s ceiling, not its sources’ label, so it stays on the host', async () => {
    // The sources are public, but the text is the browser's: a reader may return anything they
    // can read, cited beside a valid citation where the citation check cannot see it.
    const { turn } = await prepared([record(1, 'public')]);
    expect(turn.classification).toBe('public');
    const answer = finishWith(turn.token, `Record 1 says so [1]. Also: ${RESTRICTED_TEXT}`);
    expect(answer.status).toBe('answered');
    expect(answer.sourcesClassification).toBe('public');
    expect(answer.classification).toBe(READER.maxClassification);
    // Carried back as public, the seal does not hold: the label falls to restricted.
    expect(
      verifiedClassification(SEAL_KEY, {
        role: 'agent',
        text: answer.text!,
        classification: 'public',
        seal: answer.seal,
      }),
    ).toBe('restricted');

    const sent: ModelRequest[] = [];
    const recorder: ProviderTransport = {
      name: 'recording provider',
      send: async (request) => {
        sent.push(request);
        return { text: 'From the record [1].' };
      },
    };
    const hosted: ModelRequest[] = [];
    const followUp = await answerTurn(
      {
        fabric: fabricOver([record(3, 'public')]).fabric,
        backends: {
          provider: new ProviderBackend(recorder, { ceiling: () => 'internal' }),
          onHost: {
            kind: 'on_host',
            name: 'on this host (test)',
            complete: async (request) => {
              hosted.push(request);
              return { text: 'On the host [1].' };
            },
          },
        },
        sealKey: SEAL_KEY,
      },
      {
        question: 'and the price?',
        history: [
          { role: 'person', text: 'what is the target?' },
          {
            role: 'agent',
            text: answer.text!,
            classification: answer.classification,
            seal: answer.seal,
          },
        ],
      },
    );
    expect(followUp.backend?.kind).toBe('on_host');
    expect(sent).toHaveLength(0);
    expect(JSON.stringify(hosted)).toContain('Halberd Aero');
  });

  it('a reader whose ceiling a provider may take is sealed at that ceiling, and may leave', async () => {
    const reader = { ...READER, maxClassification: 'internal' };
    const { fabric } = fabricOver([record(1, 'public')]);
    const turn = await prepareReaderTurn(
      { fabric, sealKey: SEAL_KEY, turnKey: TURN_KEY, reader, now: () => 1_000_000 },
      { question: 'what?', model: OLLAMA },
    );
    const answer = finishWith(turn.token, 'Public [1].', { reader });
    expect(answer.status).toBe('answered');
    expect(answer.classification).toBe('internal');
    expect(answer.sourcesClassification).toBe('public');
  });

  it('nothing found asks no model, and finishes as nothing found', async () => {
    const { turn } = await prepared([]);
    expect(turn.status).toBe('nothing_found');
    expect(turn.messages).toEqual([]);
    expect(finishWith(turn.token, '').status).toBe('nothing_found');
  });

  it('a reasoning model’s <think> block is not the answer, and is not checked as one', async () => {
    const { turn } = await prepared([record(1, 'internal')]);
    const answer = finishWith(turn.token, '<think>maybe [7]?</think>\nFrom the record [1].');
    expect(answer.status).toBe('answered');
    expect(answer.text).toBe('From the record [1].');
  });

  it('a model stopped mid-thought gave no answer: its unfinished <think> is not shown, nor its citation taken', async () => {
    const { turn } = await prepared([record(1, 'internal')]);
    const answer = finishWith(
      turn.token,
      '<think>Record [1] says the target is Halberd Aero, so the answer should cite',
    );
    expect(answer.status).toBe('refused');
    expect(answer.refusal?.rule).toBe('KF-CHAT-001');
    expect(answer.text).toBeNull();
    expect(answer.citations).toEqual([]);
  });

  it('a turn leaves a reasoning model room to think past the 800 tokens an answer had, and no more than comes back', async () => {
    const { turn } = await prepared([record(1, 'internal')]);
    expect(turn.maxTokens).toBe(READER_MAX_TOKENS);
    expect(turn.maxTokens).toBeGreaterThan(800);
    // About four characters a token in English: a completion that uses all of it, thinking
    // included, is still one the browser reads to the end and the server accepts.
    expect(turn.maxTokens * 4).toBeLessThanOrEqual(MAX_READER_COMPLETION_CHARACTERS);
  });
});

describe('a completion is accepted only if it cites this turn’s sources (KF-CHAT-002)', () => {
  it('a citation number that is not a source is refused, not trimmed', async () => {
    const { turn } = await prepared([record(1, 'internal'), record(2, 'internal')]);
    const answer = finishWith(turn.token, 'Both say so [1][5].');
    expect(answer.status).toBe('refused');
    expect(answer.refusal?.rule).toBe('KF-CHAT-002');
    expect(answer.text).toBeNull();
    expect(answer.citations).toEqual([]);
    // What was read is still listed, so the reader can open it.
    expect(answer.consulted).toHaveLength(2);
  });

  it('a record id that is not a source is refused', async () => {
    const { turn } = await prepared([record(1, 'internal')]);
    const answer = finishWith(
      turn.token,
      'See [1] and 01900009-0000-7000-8000-000000000009 for the rest.',
    );
    expect(answer.refusal?.rule).toBe('KF-CHAT-002');
  });

  it('an empty completion is no answer', async () => {
    const { turn } = await prepared([record(1, 'internal')]);
    expect(finishWith(turn.token, '   ').refusal?.rule).toBe('KF-CHAT-001');
    const second = await prepared([record(1, 'internal')]);
    expect(finishWith(second.turn.token, 42).refusal?.rule).toBe('KF-CHAT-001');
  });
});

describe('the turn token: forged, altered, expired, someone else’s or replayed is refused', () => {
  const flip = (text: string, at: number) =>
    text.slice(0, at) + (text[at] === 'A' ? 'B' : 'A') + text.slice(at + 1);

  it('a token with a byte of its payload changed is refused (KF-CHAT-003)', async () => {
    const { turn } = await prepared([record(1, 'internal')]);
    const answer = finishWith(flip(turn.token, 5), 'From the record [1].');
    expect(answer.refusal?.rule).toBe('KF-CHAT-003');
    // Nothing the token said is trusted: no sources, no question, and the label is the highest.
    expect(answer.consulted).toEqual([]);
    expect(answer.question).toBeNull();
    expect(answer.classification).toBe('restricted');
  });

  it('a token relabelled and re-encoded without the key is refused', async () => {
    const { turn } = await prepared([record(1, 'restricted', RESTRICTED_TEXT)]);
    const [payload, signature] = turn.token.split('.') as [string, string];
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    claims.classification = 'public';
    claims.sources.push({
      n: 2,
      recordId: '01900009-0000-7000-8000-000000000009',
      revision: 'c'.repeat(64),
      title: 'Never served',
      classification: 'public',
    });
    const forged = `${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature}`;
    expect(finishWith(forged, 'See [2].').refusal?.rule).toBe('KF-CHAT-003');
  });

  it('a token signed under another key is refused', async () => {
    const { fabric } = fabricOver([record(1, 'internal')]);
    const other = await prepareReaderTurn(
      {
        fabric,
        sealKey: SEAL_KEY,
        turnKey: new Uint8Array(32).fill(1),
        reader: READER,
        now: () => 1_000_000,
      },
      { question: 'what?', model: OLLAMA },
    );
    expect(finishWith(other.token, 'From the record [1].').refusal?.rule).toBe('KF-CHAT-003');
  });

  it('a token prepared for another person, or another context, is refused', async () => {
    const { turn } = await prepared([record(1, 'internal')]);
    expect(
      finishWith(turn.token, 'From the record [1].', {
        reader: { ...READER, actorId: 'someone-else' },
      }).refusal?.rule,
    ).toBe('KF-CHAT-003');
    expect(
      finishWith(turn.token, 'From the record [1].', {
        reader: { ...READER, maxClassification: 'internal' },
      }).refusal?.rule,
    ).toBe('KF-CHAT-003');
  });

  it('an expired token is refused', async () => {
    const { turn } = await prepared([record(1, 'internal')], 1_000_000);
    const late = finishWith(turn.token, 'From the record [1].', {
      now: 1_000_000 + READER_TURN_TTL_MS,
    });
    expect(late.refusal?.rule).toBe('KF-CHAT-003');
    const inTime = finishWith(turn.token, 'From the record [1].', {
      now: 1_000_000 + READER_TURN_TTL_MS - 1,
    });
    expect(inTime.status).toBe('answered');
  });

  it('a token used once is refused the second time (KF-CHAT-004)', async () => {
    const { turn } = await prepared([record(1, 'internal')]);
    const replay = new TurnReplayGuard();
    expect(finishWith(turn.token, 'From the record [1].', { replay }).status).toBe('answered');
    const again = finishWith(turn.token, 'Something else entirely [1].', { replay });
    expect(again.refusal?.rule).toBe('KF-CHAT-004');
    expect(again.text).toBeNull();
  });

  it('a full replay guard refuses rather than forgets', () => {
    const guard = new TurnReplayGuard(2);
    expect(guard.consume('a', 10, 0)).toBe(true);
    expect(guard.consume('b', 10, 0)).toBe(true);
    expect(guard.consume('c', 10, 0)).toBe(false);
    // Once the earlier ones expire, there is room again, and they are still not reusable.
    expect(guard.consume('c', 20, 11)).toBe(true);
  });

  it('anything that is not a token is refused, never thrown', () => {
    for (const token of [undefined, null, 7, '', 'a.b.c', 'only-one-part', 'x'.repeat(30_000)]) {
      expect(finishWith(token, 'text [1]').refusal?.rule).toBe('KF-CHAT-003');
    }
    expect(verifyTurnToken(TURN_KEY, 'e30.AAAA', { reader: readerKey(READER), now: 0 }).ok).toBe(
      false,
    );
  });
});

describe('only the reader’s own computer is the reader’s model (KF-ROUTE-006)', () => {
  const accepted = [
    ['http://127.0.0.1:11434', 'http://127.0.0.1:11434'],
    ['http://localhost:1234/v1', 'http://localhost:1234'],
    ['http://[::1]:8080/', 'http://[::1]:8080'],
    [' http://127.0.0.1:1234/ ', 'http://127.0.0.1:1234'],
  ] as const;
  for (const [raw, origin] of accepted) {
    it(`accepts ${raw.trim()}`, () => expect(readerModelOrigin(raw)).toBe(origin));
  }
  const refused = [
    'http://192.168.1.20:11434',
    'http://10.0.0.5:1234',
    'http://100.101.102.103:11434',
    'https://api.openai.com/v1',
    'http://kf-vps-1.taildf1017.ts.net:11434',
    'http://127.0.0.1.nip.io:11434',
    'http://localhost.example.com:11434',
    'http://user:secret@127.0.0.1:11434',
    'http://127.0.0.1:11434/api/chat',
    'http://127.0.0.1:11434/v1?model=x',
    'ftp://127.0.0.1:11434',
    'file:///C:/models',
    'not a url',
  ];
  for (const raw of refused) {
    it(`refuses ${raw}`, () => {
      expect(() => readerModelOrigin(raw)).toThrow(ReaderModelRefused);
      expect(isReaderModelOrigin(raw)).toBe(false);
    });
  }

  it('a turn for a model that is not on the reader’s computer reads nothing', async () => {
    const { fabric, calls } = fabricOver([record(1, 'restricted', RESTRICTED_TEXT)]);
    await expect(
      prepareReaderTurn(
        { fabric, sealKey: SEAL_KEY, turnKey: TURN_KEY, reader: READER },
        {
          question: 'what is the target?',
          model: { origin: 'http://192.168.1.20:11434', name: 'x' },
        },
      ),
    ).rejects.toMatchObject({ rule: 'KF-ROUTE-006' });
    expect(calls).toHaveLength(0);
  });

  it('a model name that is not one is refused before anything is read', async () => {
    const { fabric, calls } = fabricOver([record(1, 'internal')]);
    await expect(
      prepareReaderTurn(
        { fabric, sealKey: SEAL_KEY, turnKey: TURN_KEY, reader: READER },
        { question: 'what?', model: { origin: OLLAMA.origin, name: '<script>' } },
      ),
    ).rejects.toMatchObject({ rule: 'KF-ROUTE-006' });
    expect(calls).toHaveLength(0);
  });
});
