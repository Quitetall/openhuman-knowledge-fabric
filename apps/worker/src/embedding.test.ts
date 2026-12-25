/**
 * The embedding pump's own schedule (SAS §100.44): a pass that empties the queue is followed by
 * the idle wait; a pass the engine failed by a doubling backoff, capped, and reset by the next
 * healthy pass. No database and no engine: the pass and the clock are injected.
 */

import { describe, expect, it } from 'vitest';
import type { Pool } from '@kf/database';
import type { RetrievalClient } from '@kf/retrieval';
import {
  checkEngineAtStartup,
  drainEmbeddings,
  EMBEDDED_TEXT_LIMIT,
  failureOf,
  startEmbeddingPump,
  textToEmbed,
  type EmbeddingDrainResult,
} from './embedding.js';
import { embeddingConcurrency } from './config.js';

const result = (stoppedBy: EmbeddingDrainResult['stoppedBy']): EmbeddingDrainResult => ({
  claimed: 0,
  embedded: 0,
  stoppedBy,
  failed: [],
});

async function waitsFor(
  passes: readonly (EmbeddingDrainResult['stoppedBy'] | 'throws')[],
): Promise<number[]> {
  const waits: number[] = [];
  let pass = 0;
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const pump = startEmbeddingPump({} as Pool, {} as RetrievalClient, {
    idleMs: 2_000,
    backoffMs: 2_000,
    maxBackoffMs: 30_000,
    drain: () => {
      const next = passes[pass++];
      if (next === undefined) {
        finish();
        return new Promise(() => undefined);
      }
      if (next === 'throws') return Promise.reject(new Error('database unreachable'));
      return Promise.resolve(result(next));
    },
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  });
  await done;
  void pump.stop();
  return waits;
}

describe('the embedding pump schedule', () => {
  it('backs off, doubling to its cap, while the engine fails, and resets on a healthy pass', async () => {
    expect(
      await waitsFor([
        'empty',
        'engine_unavailable',
        'failing',
        'failing',
        'throws',
        'engine_unavailable',
        'failing',
        'empty',
        'failing',
      ]),
    ).toEqual([2_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 2_000, 2_000]);
  });

  it('classifies an engine refusal apart from an engine it could not use', () => {
    expect(failureOf('engine refused: embedder_unavailable — no')).toBe('engine_refused');
    expect(failureOf('engine did not answer within 60000ms')).toBe('engine_unavailable');
    expect(failureOf('socket failed: ECONNREFUSED')).toBe('engine_unavailable');
  });

  it('takes KF_EMBEDDING_CONCURRENCY from 1 to 16, and refuses anything else', () => {
    expect(embeddingConcurrency({})).toBe(1);
    expect(embeddingConcurrency({ KF_EMBEDDING_CONCURRENCY: '8' })).toBe(8);
    for (const value of ['0', '17', '2.5', 'eight', '-1']) {
      expect(() => embeddingConcurrency({ KF_EMBEDDING_CONCURRENCY: value })).toThrow(
        /KF_EMBEDDING_CONCURRENCY/,
      );
    }
  });
});

describe('the worker’s startup check of the retrieval engine', () => {
  const probing = (answer: unknown): RetrievalClient =>
    ({ probe: () => Promise.resolve(answer) }) as unknown as RetrievalClient;

  it('starts on an engine that answers with the vectors-only path', async () => {
    expect(await checkEngineAtStartup(probing({ ok: true, hello: {} }))).toBe('ready');
  });

  it('starts, and waits, when the engine is not reachable yet (kf-vps-1 boot, 2026-12-25)', async () => {
    const absent = {
      status: 'unavailable',
      reason: 'socket failed: connect ENOENT /run/lamu-retrieval/retrieval.sock',
      rebuildBands: false,
      reached: false,
    };
    expect(await checkEngineAtStartup(probing(absent))).toBe('not_reached');
  });

  it('refuses to start on an engine that answered and was refused', async () => {
    const refused = {
      status: 'unavailable',
      reason: 'engine does not declare vectors_only_write',
      rebuildBands: false,
    };
    await expect(checkEngineAtStartup(probing(refused))).rejects.toThrow(/vectors_only_write/);
  });
});

describe('the text a record is embedded from', () => {
  it('is the whole text up to the limit, and the start of a longer one', () => {
    const short = 'Private host runbook\n\nThis is the deployment contract.';
    expect(textToEmbed(short)).toBe(short);
    const exact = 'a'.repeat(EMBEDDED_TEXT_LIMIT);
    expect(textToEmbed(exact)).toBe(exact);
    const long = 'Title\n\n' + 'word '.repeat(20_000);
    expect(textToEmbed(long)).toBe(long.slice(0, EMBEDDED_TEXT_LIMIT));
  });

  it('never ends on half of a character outside the basic plane', () => {
    const text = 'a'.repeat(EMBEDDED_TEXT_LIMIT - 1) + '📄' + 'b'.repeat(10);
    const cut = textToEmbed(text);
    expect(cut).toBe('a'.repeat(EMBEDDED_TEXT_LIMIT - 1));
    // Well formed: no lone surrogate at the end.
    expect(encodeURIComponent(cut)).toBe('a'.repeat(EMBEDDED_TEXT_LIMIT - 1));
  });

  it('is what the pump hands the engine (kf-vps-1, 2026-12-25: a 92,758-character runbook)', async () => {
    const runbook = 'Private host runbook\n\n' + 'This is the deployment contract. '.repeat(2_811);
    const claimed = [
      { object_id: OBJECT, organization_id: ORGANIZATION, text: runbook, claim: CLAIM },
    ];
    const sql: string[] = [];
    const pool = {
      connect: () =>
        Promise.resolve({
          query: (text: string) => {
            sql.push(text);
            const rows = text.includes('claim_embeddings') ? claimed.splice(0, 1) : [];
            return Promise.resolve({ rows });
          },
          release: () => undefined,
        }),
    } as unknown as Pool;
    const sent: string[] = [];
    const client = {
      probe: () => Promise.resolve({ ok: true, hello: {} }),
      writeVector: (request: { readonly text: string }) => {
        sent.push(request.text);
        return Promise.resolve({ objectId: OBJECT, generation: 'g1' });
      },
    } as unknown as RetrievalClient;
    const drained = await drainEmbeddings(pool, client);
    expect(drained.embedded).toBe(1);
    expect(sent).toEqual([runbook.slice(0, EMBEDDED_TEXT_LIMIT)]);
    expect(sql.some((text) => text.includes('complete_embedding'))).toBe(true);
  });
});

const OBJECT = '01a2ac22-e5a2-7fa5-bebe-00d82d0582af';
const ORGANIZATION = '01a268d1-0c8b-7926-80cb-3e07af7c8d8f';
const CLAIM = '01a2ac22-0000-7000-8000-000000000001';
