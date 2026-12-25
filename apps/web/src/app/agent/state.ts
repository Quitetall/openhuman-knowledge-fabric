/**
 * What the chat holds: the conversation, in the page's memory and nowhere else.
 *
 * Nothing here is stored by the server (`@kf/agent` seal.ts says why). The browser keeps the
 * entries while the page is open and loses them on reload; each answer carries the seal over its
 * text and classification, so when it is sent back as context for the next turn its label cannot
 * be lowered.
 */

import type { SearchResponse } from '../../lib/api';

export interface ChatCitation {
  readonly n: number;
  readonly recordId: string;
  readonly title: string;
  readonly classification: string;
}

export interface QuestionEntry {
  readonly kind: 'question';
  readonly text: string;
}

/**
 * What search found for a question no model answered (`search-fallback.ts`): the words searched,
 * and the Search page's answer for them, cut to what the chat shows. `null` when search failed.
 */
export interface SearchFallback {
  /** The question less the words that only ask it (`searchWords`); the Search link's query. */
  readonly words: string;
  readonly results: SearchResponse | null;
}

/** A question asked where no model is set up to answer: search's records for it instead. */
export interface SearchEntry {
  readonly kind: 'search';
  readonly fallback: SearchFallback;
}

/**
 * Who wrote an answer: the host's model, a provider's, or a model on the reader's own computer,
 * reached by their browser (ADR 0046).
 */
export type AnswerBackend = {
  readonly kind: 'on_host' | 'provider' | 'reader_device';
  readonly name: string;
};

export interface AnswerEntry {
  readonly kind: 'answer';
  readonly status: 'answered' | 'refused' | 'nothing_found';
  readonly text: string | null;
  readonly backend: AnswerBackend | null;
  readonly refusal?: { readonly rule: string; readonly message: string };
  readonly citations: readonly ChatCitation[];
  readonly consulted: readonly ChatCitation[];
  readonly withheldCount: number;
  readonly semanticRanking: boolean;
  readonly notes: readonly string[];
  readonly classification: string;
  /** The Start Here the answer was guided by, while the person's qualification is open. */
  readonly guide: { readonly recordId: string; readonly digest: string } | null;
  readonly seal: string;
  /** Present when the model gave no grounded answer: search's records for the question. */
  readonly search?: SearchFallback;
}

export interface DraftFieldView {
  readonly name: string;
  readonly label: string;
  readonly kind: string;
  readonly required: boolean;
  readonly maxLength?: number;
  /** The value as the form shows it: lists joined with commas. */
  readonly value: string;
  readonly problem?: string;
}

export interface DraftEntry {
  readonly kind: 'draft';
  readonly act: string;
  readonly title: string;
  readonly description: string;
  readonly disposition: 'submit' | 'propose';
  readonly targets: 'none' | 'one';
  readonly targetKind?: string;
  readonly targetId: string;
  readonly reasonRequired: boolean;
  readonly reason: string;
  readonly fields: readonly DraftFieldView[];
  readonly problems: readonly string[];
  readonly filledBy: { readonly kind: 'on_host' | 'provider'; readonly name: string } | null;
  /** The commit gesture's key: a second click replays, never repeats. */
  readonly gestureId: string;
  readonly settled?: 'committed' | 'proposed';
}

export interface OutcomeEntry {
  readonly kind: 'outcome';
  readonly tone: 'success' | 'error' | 'neutral';
  readonly text: string;
  readonly recordIds?: readonly string[];
}

export type ChatEntry = QuestionEntry | AnswerEntry | SearchEntry | DraftEntry | OutcomeEntry;

/**
 * Why a question meant for the reader's own model was answered here instead (ADR 0046 decision 6).
 * A closed set, so the sentence a person reads is the server's, not something a page sent.
 */
export const READER_FALLBACKS = {
  unreachable:
    'Your model on this computer couldn’t be reached, so this was answered here instead.',
  failed:
    'Your model on this computer stopped before it finished, so this was answered here instead.',
  thinking:
    'Your model on this computer used up all its words thinking and never wrote an answer, so ' +
    'this was answered here instead. Choose a model that doesn’t think first, or turn its ' +
    'thinking off in LM Studio.',
  refused_address:
    'The model address saved on this device is not on this computer, so it was not used.',
} as const;

export type ReaderFallback = keyof typeof READER_FALLBACKS;

export function readerFallback(value: unknown): ReaderFallback | undefined {
  return typeof value === 'string' && Object.hasOwn(READER_FALLBACKS, value)
    ? (value as ReaderFallback)
    : undefined;
}

/** A message for the reader's model, as the server prepared it. */
export interface ReaderMessageView {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

/** What preparing a turn for the reader's own model gives the page. */
export type ReaderPrepared =
  | {
      readonly kind: 'prepared';
      readonly token: string;
      readonly messages: readonly ReaderMessageView[];
      readonly maxTokens: number;
      readonly model: { readonly origin: string; readonly name: string };
    }
  | { readonly kind: 'nothing_found'; readonly token: string }
  /** The question asks to record something: the chat's own path drafts it (actions.ts). */
  | { readonly kind: 'draft' }
  /** KF-ROUTE-006: the saved address is not this computer. */
  | { readonly kind: 'refused'; readonly rule: string; readonly message: string };

export interface ChatState {
  readonly entries: readonly ChatEntry[];
}

export const EMPTY_CHAT: ChatState = { entries: [] };

/** An earlier turn as the next question carries it back (@kf/agent `CarriedTurn`). */
export interface CarriedTurnView {
  readonly role: 'person' | 'agent';
  readonly text: string;
  readonly classification?: string;
  readonly seal?: string;
}

/** The earlier turns the next question carries back, as @kf/agent takes them. */
export function carriedHistory(entries: readonly ChatEntry[]): CarriedTurnView[] {
  return entries.flatMap((entry): CarriedTurnView[] => {
    if (entry.kind === 'question') return [{ role: 'person', text: entry.text }];
    if (entry.kind === 'answer' && entry.status === 'answered' && entry.text !== null) {
      return [
        { role: 'agent', text: entry.text, classification: entry.classification, seal: entry.seal },
      ];
    }
    return [];
  });
}
