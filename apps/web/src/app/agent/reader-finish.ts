import { finishReaderTurn } from '@kf/agent';
import { sealKey } from '../../lib/agent/config';
import { readerBinding, readerReplayGuard, turnKey } from '../../lib/agent/reader-turn';
import { webCaller } from '../../lib/session';
import { entryOf } from './answer';
import type { AnswerEntry } from './state';

/**
 * Finish a turn: the answer and the question it answers, both as the token carried them. The
 * question shown is the token's, so a page cannot set an answer under a question it was not for.
 */
export async function finishedReaderEntry(
  input: { readonly token: unknown; readonly text: unknown },
  returnTo: string,
): Promise<{ readonly question: string | null; readonly entry: AnswerEntry }> {
  const caller = await webCaller(returnTo);
  const answer = finishReaderTurn(
    {
      turnKey: turnKey(),
      sealKey: sealKey(),
      reader: readerBinding(caller),
      replay: readerReplayGuard(),
    },
    { token: input.token, text: input.text },
  );
  return { question: answer.question, entry: entryOf(answer) };
}
