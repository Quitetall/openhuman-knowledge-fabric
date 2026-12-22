'use client';

import { useActionState, useState, type ReactNode } from 'react';
import { plainLabel } from '../../../../lib/vocabulary';
import { itemGesture } from '../../actions';
import {
  CLOSE_FIELD,
  CLOSE_RESOLUTIONS,
  isCloseResolution,
  type CloseResolution,
} from '../../post-lines';
import { useScripted } from '../../scripted';
import { ITEM_GESTURE_START, type ItemGestureState } from '../../state';

/**
 * An item page's gestures, each a small form that posts one line of the grammar (post-lines.ts)
 * through `itemGesture`. Done, the page comes back with the item's new state; refused, the form
 * stays as typed with the API's sentence under it. Every form works without script.
 */

interface Target {
  readonly listKey: string;
  readonly number: number;
}

function useGesture() {
  return useActionState<ItemGestureState, FormData>(itemGesture, ITEM_GESTURE_START);
}

function GestureForm({
  target,
  kind,
  state,
  action,
  pending,
  label,
  pendingLabel,
  className,
  children,
}: {
  readonly target: Target;
  readonly kind: 'close' | 'reopen' | 'note' | 'assign';
  readonly state: ItemGestureState;
  readonly action: (form: FormData) => void;
  readonly pending: boolean;
  readonly label: string;
  readonly pendingLabel: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <form
      action={action}
      key={state.seq}
      className={['kf-work-form', className].filter(Boolean).join(' ')}
      data-work-form={kind}
    >
      <input type="hidden" name="key" value={target.listKey} />
      <input type="hidden" name="number" value={String(target.number)} />
      <input type="hidden" name="kind" value={kind} />
      {children}
      {state.refused === null ? null : (
        <p role="alert" className="kf-status kf-status-error kf-work-refused">
          {state.refused}
        </p>
      )}
      <button
        type="submit"
        className="kf-button kf-button-small"
        disabled={pending}
        aria-busy={pending || undefined}
      >
        {pending ? pendingLabel : label}
      </button>
    </form>
  );
}

const RESOLUTION_CHOICE: Readonly<Record<CloseResolution, string>> = {
  fixed: plainLabel('resolution', 'fixed'),
  wont_fix: plainLabel('resolution', 'wont_fix'),
  duplicate: 'Duplicate of another item',
  withdrawn: plainLabel('resolution', 'withdrawn'),
};

/**
 * Close. The resolution decides which field is needed: evidence for fixed and won't fix, the
 * other item for a duplicate, a reason for a withdrawal. The stylesheet shows only that field (by
 * `:has()` on the chosen option), with or without script; script also marks it required, so the
 * browser asks before posting. Without script nothing is marked required — a field the stylesheet
 * hid must not block the form — and an empty one is refused with a sentence instead.
 *
 * `fixedBlocked` is the API's sentence when this reader may not close the item as fixed — the
 * independent close: the person who filed a Category A item may not close it as fixed
 * (`canClose: false`, which the contract defines as being about a fixed close). The sentence takes
 * the place of that choice, and the other three stay theirs to record.
 */
export function CloseForm({
  target,
  fixedBlocked = null,
}: {
  readonly target: Target;
  readonly fixedBlocked?: string | null;
}) {
  const [state, action, pending] = useGesture();
  const scripted = useScripted();
  const choices =
    fixedBlocked === null ? CLOSE_RESOLUTIONS : CLOSE_RESOLUTIONS.filter((r) => r !== 'fixed');
  const chosen = state.values['resolution'];
  const [resolution, setResolution] = useState<CloseResolution>(
    isCloseResolution(chosen) && choices.includes(chosen) ? chosen : choices[0]!,
  );
  const needs = CLOSE_FIELD[resolution];
  const required = (field: 'evidence' | 'duplicateOf' | 'reason') => scripted && needs === field;
  return (
    <GestureForm
      target={target}
      kind="close"
      state={state}
      action={action}
      pending={pending}
      label="Close"
      pendingLabel="Closing…"
      className="kf-close-form"
    >
      <h3 className="kf-work-form-title">Close</h3>
      {fixedBlocked === null ? null : (
        <p className="kf-notice" data-close-blocked="">
          {fixedBlocked}
        </p>
      )}
      <label className="kf-work-field">
        <span>Closed as</span>
        <select
          name="resolution"
          className="kf-control"
          defaultValue={resolution}
          onChange={(event) => {
            if (isCloseResolution(event.target.value)) setResolution(event.target.value);
          }}
        >
          {choices.map((code) => (
            <option key={code} value={code}>
              {RESOLUTION_CHOICE[code]}
            </option>
          ))}
        </select>
      </label>
      <label className="kf-work-field" data-for="fixed wont_fix">
        <span>Evidence someone else can check</span>
        <input
          name="evidence"
          className="kf-control"
          defaultValue={state.values['evidence'] ?? ''}
          required={required('evidence')}
          placeholder="Measured 5.0 V at U55.5 on Rev B"
          autoComplete="off"
        />
      </label>
      <label className="kf-work-field" data-for="duplicate">
        <span>The item it duplicates</span>
        <input
          name="duplicateOf"
          className="kf-control"
          defaultValue={state.values['duplicateOf'] ?? ''}
          required={required('duplicateOf')}
          placeholder={`${target.listKey}-2`}
          autoComplete="off"
        />
      </label>
      <label className="kf-work-field" data-for="withdrawn">
        <span>Why it is withdrawn</span>
        <input
          name="reason"
          className="kf-control"
          defaultValue={state.values['reason'] ?? ''}
          required={required('reason')}
          autoComplete="off"
        />
      </label>
    </GestureForm>
  );
}

export function ReopenForm({ target }: { readonly target: Target }) {
  const [state, action, pending] = useGesture();
  return (
    <GestureForm
      target={target}
      kind="reopen"
      state={state}
      action={action}
      pending={pending}
      label="Reopen"
      pendingLabel="Reopening…"
    >
      <h3 className="kf-work-form-title">Reopen</h3>
      <label className="kf-work-field">
        <span>Why it needs reopening</span>
        <input
          name="reason"
          className="kf-control"
          required
          defaultValue={state.values['reason'] ?? ''}
          autoComplete="off"
        />
      </label>
    </GestureForm>
  );
}

export function NoteForm({ target }: { readonly target: Target }) {
  const [state, action, pending] = useGesture();
  return (
    <GestureForm
      target={target}
      kind="note"
      state={state}
      action={action}
      pending={pending}
      label="Add note"
      pendingLabel="Adding…"
    >
      <h3 className="kf-work-form-title">Note</h3>
      <label className="kf-work-field">
        <span className="kf-sr-only">Note</span>
        <textarea
          name="note"
          className="kf-control"
          rows={2}
          required
          defaultValue={state.values['note'] ?? ''}
          placeholder="Rev B still unchanged; checked against the changelog"
        />
      </label>
    </GestureForm>
  );
}

/** Assign: to the reader in one press, or to someone named. Two forms, so each is one gesture. */
export function AssignForms({ target }: { readonly target: Target }) {
  const [mine, assignMe, assigningMe] = useGesture();
  const [named, assignNamed, assigningNamed] = useGesture();
  return (
    <div className="kf-work-form kf-assign-forms" data-work-form="assign">
      <h3 className="kf-work-form-title">Assign</h3>
      <GestureForm
        target={target}
        kind="assign"
        state={mine}
        action={assignMe}
        pending={assigningMe}
        label="Assign to me"
        pendingLabel="Assigning…"
        className="kf-work-form-inline"
      >
        <input type="hidden" name="to" value="me" />
      </GestureForm>
      <GestureForm
        target={target}
        kind="assign"
        state={named}
        action={assignNamed}
        pending={assigningNamed}
        label="Assign"
        pendingLabel="Assigning…"
        className="kf-work-form-inline"
      >
        <label className="kf-work-field">
          <span>Or to</span>
          <input
            name="name"
            className="kf-control"
            required
            defaultValue={named.values['name'] ?? ''}
            placeholder="a username, or the start of a name"
            autoComplete="off"
          />
        </label>
      </GestureForm>
    </div>
  );
}
