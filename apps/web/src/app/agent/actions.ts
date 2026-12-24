'use server';

import { randomUUID } from 'node:crypto';
import { asksToRecord, draftFromRequest, providerCeiling, readGuide, submitDraft } from '@kf/agent';
import { AGENT_ACTS, agentAct } from '@kf/domain';
import { getSearchResults } from '../../lib/api';
import { backendsFor, loadAgentConfig } from '../../lib/agent/config';
import { webCaller } from '../../lib/session';
import { agentFabric, answerQuestion, answeringModelConfigured } from './answer';
import { finishedReaderEntry } from './reader-finish';
import { answerOrSearch, searchFallback } from './search-fallback';
import {
  carriedHistory,
  READER_FALLBACKS,
  readerFallback,
  type AnswerEntry,
  type ChatEntry,
  type SearchEntry,
  type ChatState,
  type DraftEntry,
  type DraftFieldView,
  type OutcomeEntry,
} from './state';

/**
 * The chat's two gestures (ADR 0040 decision 7). Each runs on the server, as the signed-in person,
 * through the in-app agent's exchanged token; the API decides everything; nothing is kept.
 *
 *   ask     a question → an answer that names its backend, cites and counts what was withheld,
 *           or, with no model here or no grounded answer, the records search finds for it, as
 *           the Search page finds them for the person (search-fallback.ts);
 *           a request to record something → the real form of one act, filled, not yet written.
 *   commit  the form as the person left it → ONE act: submitted unverified, or, for an
 *           institutional act, proposed into their Needs you and not performed.
 *   reader_finish  the completion a model on the person's own computer wrote for a turn prepared
 *           by `prepareReaderAnswer` (reader-actions.ts), with that turn's token → the answer,
 *           checked and sealed here, or refused; search's records beside any refusal (ADR 0046).
 *
 * An `ask` the page sends after its own model could not answer says why (`readerFallback`, one of
 * a closed set), and the reply says so in this server's words before answering here instead.
 */

const MAX_ENTRIES = 40;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function appended(previous: ChatState, ...entries: ChatEntry[]): ChatState {
  return { entries: [...previous.entries, ...entries].slice(-MAX_ENTRIES) };
}

function fieldValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(String).join(', ');
  return String(value);
}

async function ask(previous: ChatState, form: FormData): Promise<ChatState> {
  const question = text(form, 'question').slice(0, 2000);
  const returnTo = text(form, 'returnTo') || '/agent';
  if (question === '') return previous;
  const fallback = readerFallback(text(form, 'readerFallback'));
  const because: OutcomeEntry[] =
    fallback === undefined
      ? []
      : [{ kind: 'outcome', tone: 'neutral', text: READER_FALLBACKS[fallback] }];

  if (asksToRecord(question)) {
    const { fabric, delegated, why } = await agentFabric(returnTo);
    const ceiling = () => providerCeiling(fabric);
    const backends = backendsFor(loadAgentConfig(), ceiling);
    // While the person's own qualification is open, the drafter is given their guide (guide.ts).
    const guide = await readGuide(fabric);
    const outcome = await draftFromRequest(
      backends,
      await ceiling(),
      question,
      guide.kind === 'guide' ? guide.guide : undefined,
    );
    const draft: DraftEntry = {
      kind: 'draft',
      act: outcome.act.act,
      title: outcome.act.title,
      description: outcome.act.description,
      disposition: outcome.act.disposition,
      targets: outcome.act.targets,
      ...(outcome.act.targetKind === undefined ? {} : { targetKind: outcome.act.targetKind }),
      targetId: outcome.draft.targetIds[0] ?? '',
      reasonRequired: outcome.act.reasonRequired,
      reason: outcome.draft.reason ?? '',
      fields: outcome.draft.fields.map((field): DraftFieldView => {
        const declared = outcome.act.fields.find((f) => f.name === field.name)!;
        return {
          name: field.name,
          label: field.label,
          kind: declared.kind,
          required: field.required,
          ...(declared.maxLength === undefined ? {} : { maxLength: declared.maxLength }),
          value: fieldValue(field.value),
          ...(field.problem === undefined ? {} : { problem: field.problem }),
        };
      }),
      problems: outcome.draft.problems,
      filledBy: outcome.filledBy,
      gestureId: randomUUID(),
    };
    const notice: OutcomeEntry[] = delegated
      ? []
      : [
          {
            kind: 'outcome',
            tone: 'neutral',
            text: `This draft cannot be committed from chat here: ${why ?? 'no agent identity'}. Use the capture form instead.`,
          },
        ];
    return appended(previous, { kind: 'question', text: question }, draft, ...notice);
  }

  const caller = await webCaller(returnTo);
  const entry = await answerOrSearch(question, {
    // With no model none is asked, and no record is read for one.
    modelConfigured: answeringModelConfigured(),
    answer: async () => {
      const agent = await agentFabric(returnTo);
      const backends = backendsFor(loadAgentConfig(), () => providerCeiling(agent.fabric));
      return answerQuestion({ ...agent, backends }, question, carriedHistory(previous.entries));
    },
    // The Search page's search, as the person: their grants, their withheld count.
    search: (request) => getSearchResults(caller, request),
  });
  return appended(previous, { kind: 'question', text: question }, ...because, entry);
}

/** The reader's own model's completion for a prepared turn (ADR 0046; reader-finish.ts). */
async function readerFinish(previous: ChatState, form: FormData): Promise<ChatState> {
  const returnTo = text(form, 'returnTo') || '/agent';
  const caller = await webCaller(returnTo);
  const { question, entry } = await finishedReaderEntry(
    { token: form.get('token'), text: form.get('text') },
    returnTo,
  );
  const shown: AnswerEntry | SearchEntry =
    entry.status === 'answered' || question === null
      ? entry
      : {
          ...entry,
          search: await searchFallback((request) => getSearchResults(caller, request), question),
        };
  // The question is the token's: an untrusted token shows its refusal under no question at all.
  return question === null
    ? appended(previous, shown)
    : appended(previous, { kind: 'question', text: question }, shown);
}

/** The form's fields as the act takes them: lists split on commas, empty left out. */
function fieldsFromForm(act: string, form: FormData): Record<string, unknown> {
  const entry = agentAct(act);
  const fields: Record<string, unknown> = {};
  for (const field of entry?.fields ?? []) {
    const raw = text(form, `field:${field.name}`);
    if (raw === '') continue;
    fields[field.name] =
      field.kind === 'uuid_list' || field.kind === 'text_list'
        ? raw
            .split(',')
            .map((value) => value.trim())
            .filter((value) => value !== '')
        : raw;
  }
  return fields;
}

async function commit(previous: ChatState, form: FormData): Promise<ChatState> {
  const act = text(form, 'act');
  const gestureId = text(form, 'gestureId');
  const returnTo = text(form, 'returnTo') || '/agent';
  if (!AGENT_ACTS.some((entry) => entry.act === act) || gestureId.length < 8) return previous;
  const { fabric, delegated, why } = await agentFabric(returnTo);
  if (!delegated) {
    return appended(previous, {
      kind: 'outcome',
      tone: 'error',
      text: `Not committed: ${why ?? 'the in-app agent has no identity here'}. Nothing was written.`,
    });
  }
  const targetId = text(form, 'targetId');
  const reason = text(form, 'reason');
  const outcome = await submitDraft(fabric, {
    act,
    ...(targetId === '' ? {} : { targetIds: [targetId] }),
    fields: fieldsFromForm(act, form),
    ...(reason === '' ? {} : { reason }),
    idempotencyKey: `chat-${gestureId}`,
  });
  const settle = (settled: 'committed' | 'proposed'): ChatEntry[] =>
    previous.entries.map((entry) =>
      entry.kind === 'draft' && entry.gestureId === gestureId ? { ...entry, settled } : entry,
    );
  if (outcome.disposition === 'submitted') {
    return {
      entries: [
        ...settle('committed'),
        {
          kind: 'outcome' as const,
          tone: 'success' as const,
          text:
            'Recorded as your act, with the in-app agent’s participation. It is unverified until ' +
            'someone with authority verifies it.',
          recordIds: outcome.recordIds,
        },
      ].slice(-MAX_ENTRIES),
    };
  }
  if (outcome.disposition === 'proposed') {
    return {
      entries: [
        ...settle('proposed'),
        {
          kind: 'outcome' as const,
          tone: 'neutral' as const,
          text: `${act} is an institutional act, so it was proposed, not performed. It waits in your Needs you; only you can perform it there.`,
        },
      ].slice(-MAX_ENTRIES),
    };
  }
  return appended(previous, {
    kind: 'outcome',
    tone: 'error',
    text: `Not committed: ${outcome.message}${
      outcome.problems === undefined ? '' : ` (${outcome.problems.join('; ')})`
    }. Nothing was written.`,
  });
}

/** The chat's one server action: both gestures share the conversation as its state. */
export async function chat(previous: ChatState, form: FormData): Promise<ChatState> {
  const intent = text(form, 'intent');
  if (intent === 'commit') return commit(previous, form);
  if (intent === 'reader_finish') return readerFinish(previous, form);
  return ask(previous, form);
}
