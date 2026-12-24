'use server';

import {
  asksToRecord,
  prepareReaderTurn,
  ReaderModelRefused,
  type ConversationTurn,
} from '@kf/agent';
import { sealKey } from '../../lib/agent/config';
import { readerBinding, turnKey } from '../../lib/agent/reader-turn';
import { webCaller } from '../../lib/session';
import { agentFabric, askHere, type HomeAsked } from './answer';
import { finishedReaderEntry } from './reader-finish';
import {
  READER_FALLBACKS,
  readerFallback,
  type AnswerEntry,
  type CarriedTurnView,
  type ReaderPrepared,
} from './state';

/**
 * A question answered by a model on the reader's own computer (ADR 0046), from the server's side.
 *
 *   prepare  read for the person, as the person (every read a recorded disclosure, recipient
 *            `reader_device`), and return the prompt and a signed, single-use turn token;
 *   finish   take back the token and the completion the page's model wrote; check its citations
 *            against the token's sources; seal it at the turn's classification (`@kf/agent`).
 *
 * The page calls the model in between, on 127.0.0.1. Nothing here talks to it, and nothing here is
 * stored but the disclosures the reads record and the token's nonce until it expires.
 */

const MAX_QUESTION = 2000;
const MAX_HISTORY = 40;

function questionOf(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_QUESTION) : '';
}

function localPath(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')
    ? value
    : fallback;
}

/** The conversation as the page holds it; anything not shaped as a turn is dropped. */
function historyOf(value: unknown): ConversationTurn[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-MAX_HISTORY).flatMap((turn): ConversationTurn[] => {
    const t = turn as Partial<CarriedTurnView> | null;
    if (typeof t?.text !== 'string' || (t.role !== 'person' && t.role !== 'agent')) return [];
    return [
      {
        role: t.role,
        text: t.text.slice(0, 8000),
        ...(typeof t.classification === 'string' ? { classification: t.classification } : {}),
        ...(typeof t.seal === 'string' ? { seal: t.seal } : {}),
      },
    ];
  });
}

export async function prepareReaderAnswer(input: {
  readonly question: string;
  readonly history?: readonly CarriedTurnView[];
  readonly model: { readonly origin: string; readonly name: string };
  readonly returnTo?: string;
}): Promise<ReaderPrepared> {
  const question = questionOf(input?.question);
  const returnTo = localPath(input?.returnTo, '/agent');
  // Drafting stays on the server's own path (ADR 0046 decision 8): the chat's `ask` handles it.
  if (question === '' || asksToRecord(question)) return { kind: 'draft' };
  const caller = await webCaller(returnTo);
  const agent = await agentFabric(returnTo);
  try {
    const turn = await prepareReaderTurn(
      {
        fabric: agent.fabric,
        sealKey: sealKey(),
        turnKey: turnKey(),
        reader: readerBinding(caller),
      },
      {
        question,
        history: historyOf(input?.history),
        model: {
          origin: typeof input?.model?.origin === 'string' ? input.model.origin : '',
          name: typeof input?.model?.name === 'string' ? input.model.name : '',
        },
      },
    );
    if (turn.status === 'nothing_found') return { kind: 'nothing_found', token: turn.token };
    return {
      kind: 'prepared',
      token: turn.token,
      messages: turn.messages.map(({ role, content }) => ({ role, content })),
      maxTokens: turn.maxTokens,
      model: turn.model,
    };
  } catch (error: unknown) {
    if (error instanceof ReaderModelRefused) {
      return { kind: 'refused', rule: error.rule, message: error.message };
    }
    throw error;
  }
}

/** Home's finish: the answer card, shown above the search results Home already rendered. */
export async function finishReaderAnswer(input: {
  readonly token: string;
  readonly text: string;
  readonly returnTo?: string;
}): Promise<AnswerEntry> {
  const finished = await finishedReaderEntry(
    { token: input?.token, text: input?.text },
    localPath(input?.returnTo, '/'),
  );
  return finished.entry;
}

/**
 * Home's answer here instead, when this device's model could not give one (ADR 0046 decision 6):
 * the organization's model if there is one, as Home would have asked it. The reason is one of a
 * closed set, said in the server's words.
 */
export async function answerHereInstead(input: {
  readonly question: string;
  readonly returnTo?: string;
  readonly reason?: string;
}): Promise<HomeAsked & { readonly because?: string }> {
  const question = questionOf(input?.question);
  const returnTo = localPath(input?.returnTo, '/');
  const reason = readerFallback(input?.reason);
  if (question === '') return { kind: 'failed' };
  const asked = await askHere(question, returnTo);
  return reason === undefined ? asked : { ...asked, because: READER_FALLBACKS[reason] };
}
