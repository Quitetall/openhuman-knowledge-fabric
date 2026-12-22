'use client';

import { useActionState, type KeyboardEvent } from 'react';
import { postToList } from '../actions';
import { PostResults } from '../post-results';
import { useScripted } from '../scripted';
import { QUICK_ADD_START, type QuickAddState } from '../state';

/**
 * The board's quick-add box: one text box that takes the post grammar, a line per item.
 *
 * Enter posts and Shift+Enter starts a new line, on a keyboard. On a touch screen the return key
 * starts a new line, because a phone has no Shift+Enter, and the Post button posts. Without script
 * it is an ordinary form: Enter starts a line, Post posts, and the page that comes back shows the
 * results and keeps the lines not applied, as it does with script. The keyboard hint is shown only
 * where it is true.
 */
export function QuickAdd({
  listKey,
  helpText,
  maxChars,
  note,
}: {
  readonly listKey: string;
  /** The grammar's own summary (`@kf/work-post` HELP_TEXT), passed in by the page. */
  readonly helpText: string;
  readonly maxChars: number;
  readonly note: string | null;
}) {
  const [state, action, pending] = useActionState<QuickAddState, FormData>(
    postToList,
    QUICK_ADD_START,
  );
  const scripted = useScripted();
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    if (window.matchMedia('(pointer: coarse)').matches) return;
    event.preventDefault();
    if (!pending) event.currentTarget.form?.requestSubmit();
  };
  return (
    <section className="kf-quick-add" aria-label="Quick add" data-quick-add={listKey}>
      <form action={action} key={state.seq} className="kf-quick-add-form">
        <input type="hidden" name="key" value={listKey} />
        <label htmlFor="quick-add-text" className="kf-quick-add-label">
          File or update items, one per line
        </label>
        <textarea
          id="quick-add-text"
          name="text"
          className="kf-control kf-quick-add-text"
          rows={2}
          maxLength={maxChars}
          defaultValue={state.remaining}
          onKeyDown={onKeyDown}
          // After a post the box keeps the person's place; on first arrival nothing steals focus.
          autoFocus={state.seq > 0}
          placeholder="A Loose connector on board 2 @me at: bench 4"
          aria-describedby={scripted ? 'quick-add-keys' : undefined}
          enterKeyHint="enter"
          spellCheck
        />
        <div className="kf-quick-add-bar">
          <button
            type="submit"
            className="kf-button kf-button-primary kf-button-small"
            disabled={pending}
            aria-busy={pending || undefined}
          >
            {pending ? 'Posting…' : 'Post'}
          </button>
          {scripted ? (
            <span id="quick-add-keys" className="kf-footnote kf-keyboard-only">
              Enter posts · Shift+Enter starts a new line
            </span>
          ) : null}
        </div>
        <details className="kf-explainer kf-quick-add-help">
          <summary>How to write a line</summary>
          <pre className="kf-grammar">{helpText}</pre>
        </details>
        {note === null ? null : <p className="kf-footnote kf-quick-add-note">{note}</p>}
      </form>
      <PostResults state={state} />
    </section>
  );
}
