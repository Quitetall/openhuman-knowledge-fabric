'use client';

import { useEffect, useRef, useState } from 'react';
import { askReaderModel, ReaderModelUnavailable } from '../../lib/reader-model/client';
import { useSavedReaderModel, type SavedReaderModel } from '../../lib/reader-model/saved';
import {
  answerHereInstead,
  finishReaderAnswer,
  prepareReaderAnswer,
} from '../agent/reader-actions';
import type { AnswerEntry, ReaderFallback } from '../agent/state';
import { UncheckedAnswer, type DevicePhase } from '../agent/unchecked-answer';
import { AnswerCard } from './answer-card';
import { NoModelNotice } from './no-model-notice';

/**
 * Home's answer when this device answers with its own model (`/?q=…&mode=ask&device=1`; ADR 0046).
 *
 * Home renders the search results itself; this is the answer above them. The server prepares the
 * turn, the model on this computer writes it (shown as it comes, marked unchecked), and the server
 * checks and seals it. A device with no saved model — the same address opened on a phone — or a
 * model that cannot answer is answered on the server instead, as Home would have answered it.
 */

type Shown =
  | { readonly kind: 'working'; readonly phase: DevicePhase; readonly text: string }
  | { readonly kind: 'answer'; readonly entry: AnswerEntry; readonly because?: string }
  | { readonly kind: 'no_model'; readonly because?: string }
  | { readonly kind: 'failed'; readonly because?: string };

export function DeviceAnswer({
  question,
  returnTo,
}: {
  readonly question: string;
  readonly returnTo: string;
}) {
  const saved = useSavedReaderModel();
  const [shown, setShown] = useState<Shown>({ kind: 'working', phase: 'preparing', text: '' });
  // One run per question, though development's strict mode mounts effects twice.
  const asked = useRef<string | null>(null);

  useEffect(() => {
    if (saved === null || asked.current === question) return;
    asked.current = question;
    void answer(question, returnTo, saved, setShown);
  }, [saved, question, returnTo]);

  const model = saved?.model ?? '';
  switch (shown.kind) {
    case 'working':
      return <UncheckedAnswer phase={shown.phase} text={shown.text} model={model} />;
    case 'answer':
      return (
        <>
          <Because text={shown.because} />
          <AnswerCard entry={shown.entry} />
        </>
      );
    case 'no_model':
      return (
        <>
          <Because text={shown.because} />
          <NoModelNotice />
        </>
      );
    case 'failed':
      return (
        <>
          <Because text={shown.because} />
          <p role="status" className="kf-status kf-status-warning" data-ask="failed">
            The assistant couldn’t answer just now. Here are the records that match your words.
          </p>
        </>
      );
  }
}

function Because({ text }: { readonly text: string | undefined }) {
  return text === undefined ? null : (
    <p role="status" className="kf-status kf-status-neutral" data-reader-fallback="">
      {text}
    </p>
  );
}

async function answer(
  question: string,
  returnTo: string,
  saved: SavedReaderModel | undefined,
  setShown: (shown: Shown) => void,
): Promise<void> {
  const here = async (reason?: ReaderFallback) => {
    setShown({ kind: 'working', phase: 'elsewhere', text: '' });
    try {
      const asked = await answerHereInstead({
        question,
        returnTo,
        ...(reason === undefined ? {} : { reason }),
      });
      setShown(asked);
    } catch {
      setShown({ kind: 'failed' });
    }
  };
  // The address was opened where no model is saved: answered here, without saying why.
  if (saved === undefined) return here();
  let prepared: Awaited<ReturnType<typeof prepareReaderAnswer>>;
  try {
    prepared = await prepareReaderAnswer({
      question,
      model: { origin: saved.origin, name: saved.model },
      returnTo,
    });
  } catch {
    return here();
  }
  if (prepared.kind === 'draft') return here();
  if (prepared.kind === 'refused') return here('refused_address');
  let completion = '';
  if (prepared.kind === 'prepared') {
    setShown({ kind: 'working', phase: 'writing', text: '' });
    try {
      completion = await askReaderModel({
        origin: prepared.model.origin,
        model: prepared.model.name,
        messages: prepared.messages,
        maxTokens: prepared.maxTokens,
        onText: (text) => setShown({ kind: 'working', phase: 'writing', text }),
      });
    } catch (error: unknown) {
      return here(error instanceof ReaderModelUnavailable ? error.reason : 'failed');
    }
  }
  setShown({ kind: 'working', phase: 'checking', text: completion });
  try {
    const entry = await finishReaderAnswer({ token: prepared.token, text: completion, returnTo });
    setShown({ kind: 'answer', entry });
  } catch {
    setShown({ kind: 'failed' });
  }
}
