'use client';

import { useActionState } from 'react';
import { createList } from './actions';
import type { NewListState } from './state';

/**
 * New list: a key, a title, and whether only the people it is shared with can see it. Created, it
 * opens on its board; refused (a key already used, say), the form keeps what was typed and says
 * why. A list is readable by the whole organization unless kept to the people it is shared with,
 * like a private channel, shared afterwards, once. That choice sends `internal`, the lowest
 * classification that does it, and is offered to any session that can create an internal record.
 */
export function NewListForm({
  gestureId,
  canRestrict,
}: {
  readonly gestureId: string;
  readonly canRestrict: boolean;
}) {
  const [state, action, pending] = useActionState<NewListState, FormData>(createList, {
    seq: 0,
    refused: null,
    values: {},
    gestureId,
  });
  return (
    <form action={action} key={state.seq} className="kf-new-list" data-new-list="">
      <div className="kf-new-list-fields">
        <label className="kf-work-field kf-new-list-key">
          <span>Key</span>
          <input
            name="key"
            className="kf-control"
            required
            maxLength={10}
            pattern="[A-Za-z][A-Za-z0-9]{1,9}"
            title="2 to 10 letters or digits, starting with a letter"
            placeholder="SOMA"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            defaultValue={state.values['key'] ?? ''}
          />
        </label>
        <label className="kf-work-field kf-new-list-title">
          <span>Title</span>
          <input
            name="title"
            className="kf-control"
            required
            maxLength={240}
            placeholder="Soma Rev B punch list"
            defaultValue={state.values['title'] ?? ''}
          />
        </label>
      </div>
      {canRestrict ? (
        <label className="kf-check">
          <input
            type="checkbox"
            name="restricted"
            defaultChecked={state.values['restricted'] === 'on'}
          />{' '}
          Only people I share it with (not the whole organization)
        </label>
      ) : null}
      {state.refused === null ? null : (
        <p role="alert" className="kf-status kf-status-error">
          {state.refused}
        </p>
      )}
      <button
        type="submit"
        className="kf-button kf-button-small"
        disabled={pending}
        aria-busy={pending || undefined}
      >
        {pending ? 'Creating…' : 'Create list'}
      </button>
    </form>
  );
}
