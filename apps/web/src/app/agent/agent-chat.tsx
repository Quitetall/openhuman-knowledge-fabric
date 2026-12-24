'use client';

import Link from 'next/link';
import { answeredBy } from '../../lib/agent/answers-setting';
import { askReaderModel, ReaderModelUnavailable } from '../../lib/reader-model/client';
import { useSavedReaderModel, type SavedReaderModel } from '../../lib/reader-model/saved';
import { startTransition, useActionState, useState, type FormEvent } from 'react';
import { chat } from './actions';
import { prepareReaderAnswer } from './reader-actions';
import { SearchFallbackView } from './search-fallback-view';
import { UncheckedAnswer } from './unchecked-answer';
import {
  carriedHistory,
  EMPTY_CHAT,
  type AnswerEntry,
  type ChatCitation,
  type ChatState,
  type DraftEntry,
  type ReaderFallback,
} from './state';
import type { DevicePhase } from './unchecked-answer';

/**
 * The in-app agent's chat (ADR 0040 decision 7, KF-SAS-RQ-266, RQ-272, RQ-273).
 *
 * One column that reads at phone width: the conversation, then the question box. Every answer
 * shows the backend that produced it, the records it cites (each a link to the record) and how
 * many matching records the reader's grants do not reach. A request to record something shows the
 * act's real form — its own fields, labels and limits — and one button commits it.
 *
 * With no written answer to give — no model set up here, or none grounded in the record — the
 * reply is one plain sentence and the records search finds for the question, as the Search page
 * shows them (`search-fallback.ts`). Codes and notes are folded under "More about this answer".
 *
 * With a model saved on this device (`/your-model`, ADR 0046), a question is answered by it: the
 * server prepares the turn (reads, as the person, and signs a single-use token), the page sends
 * the prompt to the model on 127.0.0.1 and shows its words as they come, marked unchecked, and the
 * server then checks the citations and seals the answer — or refuses it. When the model cannot be
 * reached or stops, the question is asked here instead, and the reply says so. A request to
 * record something always takes the server's own path.
 *
 * The conversation lives in this component's state only. Nothing of it is written to the browser's
 * storage and nothing is kept by the server; a reload starts a new conversation. (The browser
 * keeps one thing: which model this device answers with.)
 */

export function AgentChat({
  returnTo = '/agent',
  compact = false,
}: {
  readonly returnTo?: string;
  readonly compact?: boolean;
}) {
  const [shown, action, pending] = useActionState<ChatState, FormData>(chat, EMPTY_CHAT);
  const saved = useSavedReaderModel();
  // A question being answered on this device: shown until the server's reply replaces `shown`.
  const [device, setDevice] = useState<DeviceTurn | null>(null);
  const writing = device !== null && device.during === shown ? device : null;
  const busy = pending || writing !== null;

  const dispatch = (fields: Readonly<Record<string, string>>) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    startTransition(() => action(form));
  };

  async function askOnDevice(question: string, model: SavedReaderModel) {
    const during = shown;
    const show = (phase: DevicePhase, text = '') =>
      setDevice({ during, question, text, model: model.model, phase });
    const here = (readerFallback?: ReaderFallback) => {
      show('elsewhere');
      dispatch({
        intent: 'ask',
        returnTo,
        question,
        ...(readerFallback === undefined ? {} : { readerFallback }),
      });
    };
    show('preparing');
    let prepared: Awaited<ReturnType<typeof prepareReaderAnswer>>;
    try {
      prepared = await prepareReaderAnswer({
        question,
        history: carriedHistory(during.entries),
        model: { origin: model.origin, name: model.model },
        returnTo,
      });
    } catch {
      return here();
    }
    if (prepared.kind === 'draft') return here();
    if (prepared.kind === 'refused') return here('refused_address');
    if (prepared.kind === 'nothing_found') {
      show('checking');
      return dispatch({ intent: 'reader_finish', returnTo, token: prepared.token, text: '' });
    }
    show('writing');
    let completion: string;
    try {
      completion = await askReaderModel({
        origin: prepared.model.origin,
        model: prepared.model.name,
        messages: prepared.messages,
        maxTokens: prepared.maxTokens,
        onText: (text) => show('writing', text),
      });
    } catch (error: unknown) {
      return here(error instanceof ReaderModelUnavailable ? error.reason : 'failed');
    }
    show('checking', completion);
    dispatch({ intent: 'reader_finish', returnTo, token: prepared.token, text: completion });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    if (saved === null || saved === undefined) return; // the form's own action: the server's path
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const question = String(new FormData(form).get('question') ?? '').trim();
    if (question === '') return;
    form.reset();
    void askOnDevice(question, saved);
  }

  return (
    <section
      aria-label="Agent chat"
      className="kf-agent-chat"
      style={{ display: 'grid', gap: '0.9rem', minWidth: 0 }}
    >
      <ol
        aria-label="Conversation"
        aria-live="polite"
        style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.75rem' }}
      >
        {/* The empty-conversation hint is for the dock, which has no introduction of its own.
            On /agent the page's lede says the same thing, and said twice it read as a glitch. */}
        {shown.entries.length === 0 && compact ? (
          <li className="kf-muted">
            Ask about anything you can read, or say “record that …” to draft a record for one click.
          </li>
        ) : null}
        {shown.entries.map((entry, index) => {
          switch (entry.kind) {
            case 'question':
              return (
                <li key={index} className="kf-agent-question">
                  <strong>You:</strong> {entry.text}
                </li>
              );
            case 'answer':
              return (
                <li key={index}>
                  <Answer entry={entry} headingId={`ask-results-${String(index)}`} />
                </li>
              );
            case 'search':
              return (
                <li key={index}>
                  <SearchFallbackView
                    fallback={entry.fallback}
                    reason="no_model"
                    headingId={`ask-results-${String(index)}`}
                  />
                </li>
              );
            case 'draft':
              return (
                <li key={index}>
                  <DraftForm entry={entry} returnTo={returnTo} action={action} pending={pending} />
                </li>
              );
            case 'outcome':
              return (
                <li
                  key={index}
                  role={entry.tone === 'error' ? 'alert' : 'status'}
                  className={`kf-status kf-status-${entry.tone}`}
                >
                  {entry.text}
                  {entry.recordIds === undefined || entry.recordIds.length === 0 ? null : (
                    <>
                      {' '}
                      {entry.recordIds.map((id) => (
                        <Link key={id} href={`/objects/${encodeURIComponent(id)}`}>
                          Open the record
                        </Link>
                      ))}
                    </>
                  )}
                </li>
              );
          }
        })}
        {writing === null ? null : (
          <>
            <li className="kf-agent-question">
              <strong>You:</strong> {writing.question}
            </li>
            <li>
              <UncheckedAnswer phase={writing.phase} text={writing.text} model={writing.model} />
            </li>
          </>
        )}
      </ol>
      <form
        action={action}
        onSubmit={onSubmit}
        style={{ display: 'grid', gap: '0.5rem' }}
        data-reader-model={saved === null ? undefined : saved === undefined ? 'none' : 'saved'}
      >
        <input type="hidden" name="intent" value="ask" />
        <input type="hidden" name="returnTo" value={returnTo} />
        <label>
          <span>{compact ? 'Ask the agent' : 'Ask, or say “record that …”'}</span>
          <textarea
            name="question"
            required
            rows={compact ? 2 : 3}
            maxLength={2000}
            className="kf-control"
            placeholder="What did the bench measure on the rail last week?"
          />
        </label>
        <button
          type="submit"
          className="kf-button kf-button-primary"
          disabled={busy}
          aria-busy={busy}
        >
          {busy ? 'Working…' : 'Ask'}
        </button>
        {saved === null || saved === undefined ? null : (
          <p className="kf-footnote" style={{ margin: 0 }} data-testid="reader-model-in-use">
            Answers are written by {saved.model} on this computer.{' '}
            <Link href="/your-model">Change</Link>
          </p>
        )}
      </form>
    </section>
  );
}

function CitationLink({
  citation,
  guideRecordId,
}: {
  readonly citation: ChatCitation;
  /** The guide's record: its source is the person's Start Here, so it links there. */
  readonly guideRecordId?: string | undefined;
}) {
  const href =
    citation.recordId === guideRecordId
      ? `/qualification/${encodeURIComponent(citation.recordId)}`
      : `/objects/${encodeURIComponent(citation.recordId)}`;
  return (
    <>
      <Link href={href}>
        [{citation.n}] {citation.title}
      </Link>{' '}
      <span data-classification={citation.classification} className="kf-footnote">
        ({citation.classification})
      </span>
    </>
  );
}

export function Answer({
  entry,
  headingId,
}: {
  readonly entry: AnswerEntry;
  /** For the search results shown when there is no grounded answer. */
  readonly headingId: string;
}) {
  // The answer states its withheld count once (KF-SAS-RQ-272). When search's results follow and
  // say it — the API's count for the same words, said as the Search page says it — they state it.
  const searchSaysWithheld = (entry.search?.results?.withheldCount ?? 0) > 0;
  return (
    <article
      className="kf-agent-answer"
      style={{
        borderLeft: '3px solid var(--kf-rule-strong)',
        paddingLeft: '0.75rem',
        display: 'grid',
        gap: 'calc(var(--kf-space) * 0.4)',
      }}
    >
      {entry.text !== null ? (
        <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{entry.text}</p>
      ) : entry.status === 'nothing_found' && entry.search === undefined ? (
        <p style={{ margin: 0 }}>Nothing you can read answers this.</p>
      ) : null}
      {entry.refusal === undefined ? null : (
        <p
          role="alert"
          className="kf-status kf-status-warning"
          style={{ margin: 0 }}
          data-refusal={entry.refusal.rule}
        >
          {entry.refusal.message}
        </p>
      )}
      <p
        style={{ margin: 0, fontSize: 'var(--kf-size-small)', color: 'var(--kf-info)' }}
        data-backend={entry.backend?.kind ?? 'none'}
      >
        {answeredBy(entry.backend)}
      </p>
      {entry.guide === null ? null : (
        <p
          style={{ margin: 0, fontSize: 'var(--kf-size-small)', color: 'var(--kf-info)' }}
          data-testid="guided"
        >
          <strong>Guided by:</strong> <Link href="/start-here">your Start Here</Link> (digest{' '}
          {entry.guide.digest.slice(0, 12)}). The guide explains and helps you submit evidence; it
          never credits or accepts anything.
        </p>
      )}
      {entry.citations.length === 0 ? null : (
        <div>
          <strong style={{ fontSize: '0.9rem' }}>Sources</strong>
          <ul aria-label="Sources" style={{ margin: '0.2rem 0 0', paddingLeft: '1.2rem' }}>
            {entry.citations.map((citation) => (
              <li key={citation.n}>
                <CitationLink citation={citation} guideRecordId={entry.guide?.recordId} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {entry.consulted.length > entry.citations.length ? (
        <details>
          <summary style={{ fontSize: '0.9rem' }}>
            Records read for this answer ({entry.consulted.length})
          </summary>
          <ul style={{ margin: '0.2rem 0 0', paddingLeft: '1.2rem' }}>
            {entry.consulted.map((citation) => (
              <li key={citation.n}>
                <CitationLink citation={citation} guideRecordId={entry.guide?.recordId} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {searchSaysWithheld ? null : (
        <p
          style={{ margin: 0, fontSize: 'var(--kf-size-small)', color: 'var(--kf-info)' }}
          data-testid="withheld"
        >
          <strong>Withheld:</strong> {entry.withheldCount}{' '}
          {entry.withheldCount === 1 ? 'matching record' : 'matching records'} your grants do not
          reach.
        </p>
      )}
      {entry.search === undefined ? null : (
        <SearchFallbackView fallback={entry.search} reason="no_answer" headingId={headingId} />
      )}
      {entry.notes.length === 0 && entry.refusal === undefined ? null : (
        <details className="kf-explainer">
          <summary>More about this answer</summary>
          <ul>
            {entry.notes.map((note, index) => (
              <li key={index}>{note}</li>
            ))}
            {entry.refusal === undefined ? null : <li>Code: {entry.refusal.rule}</li>}
          </ul>
        </details>
      )}
    </article>
  );
}

function DraftForm({
  entry,
  returnTo,
  action,
  pending,
}: {
  readonly entry: DraftEntry;
  readonly returnTo: string;
  readonly action: (form: FormData) => void;
  readonly pending: boolean;
}) {
  const settled = entry.settled !== undefined;
  return (
    <form
      action={action}
      aria-label={`Draft: ${entry.title}`}
      className="kf-agent-draft"
      style={{
        border: '1px solid var(--kf-rule)',
        borderRadius: '0.5rem',
        padding: 'calc(var(--kf-space) * 0.75)',
        display: 'grid',
        gap: 'calc(var(--kf-space) * 0.6)',
        minWidth: 0,
      }}
    >
      <p style={{ margin: 0 }}>
        <strong>Draft — {entry.title}</strong>
        <br />
        <span className="kf-note">
          {entry.description}{' '}
          {entry.filledBy === null
            ? 'Filled from your words as typed.'
            : `Filled by ${entry.filledBy.name}.`}{' '}
          Nothing is written until you {entry.disposition === 'propose' ? 'propose' : 'commit'} it.
        </span>
      </p>
      <input type="hidden" name="intent" value="commit" />
      <input type="hidden" name="act" value={entry.act} />
      <input type="hidden" name="gestureId" value={entry.gestureId} />
      <input type="hidden" name="returnTo" value={returnTo} />
      {entry.targets === 'one' ? (
        <label>
          <span>The {entry.targetKind ?? 'record'} it acts on (its id)</span>
          <input name="targetId" defaultValue={entry.targetId} className="kf-control" required />
        </label>
      ) : null}
      {entry.fields.map((field) => (
        <label key={field.name}>
          <span>
            {field.label}
            {field.required ? ' (required)' : ''}
          </span>
          {field.kind === 'text' && (field.maxLength ?? 0) > 240 ? (
            <textarea
              name={`field:${field.name}`}
              defaultValue={field.value}
              rows={3}
              maxLength={field.maxLength}
              required={field.required}
              className="kf-control"
            />
          ) : field.kind === 'classification' ? (
            <select name={`field:${field.name}`} defaultValue={field.value} className="kf-control">
              <option value="">The record kind’s default</option>
              <option value="public">public</option>
              <option value="internal">internal</option>
              <option value="confidential">confidential</option>
              <option value="restricted">restricted</option>
            </select>
          ) : (
            <input
              name={`field:${field.name}`}
              defaultValue={field.value}
              maxLength={field.maxLength}
              required={field.required}
              className="kf-control"
            />
          )}
          {field.problem === undefined ? null : (
            <span style={{ color: 'var(--kf-warning)', fontSize: 'var(--kf-size-small)' }}>
              {field.problem}
            </span>
          )}
        </label>
      ))}
      {entry.reasonRequired ? (
        <label>
          <span>Why (required)</span>
          <textarea
            name="reason"
            defaultValue={entry.reason}
            rows={2}
            minLength={8}
            required
            className="kf-control"
          />
        </label>
      ) : null}
      <button
        type="submit"
        className="kf-button kf-button-primary"
        disabled={pending || settled}
        aria-busy={pending}
      >
        {settled
          ? entry.settled === 'proposed'
            ? 'Proposed'
            : 'Committed'
          : entry.disposition === 'propose'
            ? 'Propose — it waits in Needs you'
            : 'Commit this record'}
      </button>
    </form>
  );
}

/** A question this device's model is answering, and what it has written so far. */
interface DeviceTurn {
  /** The conversation it was asked in; a newer one means the server has replied. */
  readonly during: ChatState;
  readonly question: string;
  readonly phase: DevicePhase;
  readonly text: string;
  readonly model: string;
}
