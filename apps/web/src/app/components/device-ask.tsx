'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { AI_ANSWERS_PATH } from '../../lib/agent/answers-setting';
import { useSavedReaderModel } from '../../lib/reader-model/saved';

/**
 * The ask box's buttons and note, aware of the model saved on this device (ADR 0046). Rendered on
 * the server as if none were saved, which is what a browser without script gets: "Ask" when this
 * deployment has a model, "Search" always. With a model saved here, "Ask" is offered whatever the
 * deployment has, and the question carries `device=1` so Home lets this device answer it.
 */
export function AskButtons({ canAsk }: { readonly canAsk: boolean }) {
  const saved = useSavedReaderModel();
  const onDevice = saved !== null && saved !== undefined;
  const ask = canAsk || onDevice;
  return (
    <div className="kf-askbox-actions">
      {onDevice ? <input type="hidden" name="device" value="1" /> : null}
      {ask ? (
        <button
          type="submit"
          name="mode"
          value="ask"
          className="kf-button kf-button-primary kf-button-large"
        >
          Ask
        </button>
      ) : null}
      <button
        type="submit"
        name="mode"
        value="search"
        className={`kf-button kf-button-large${ask ? '' : ' kf-button-primary'}`}
      >
        Search
      </button>
    </div>
  );
}

export function AskNote({ canAsk }: { readonly canAsk: boolean }) {
  const saved = useSavedReaderModel();
  if (saved !== null && saved !== undefined) {
    return (
      <p className="kf-askbox-note" data-reader-model="saved">
        Answers are written by {saved.model} on this computer, only from records you can see, and
        list their sources. <Link href="/your-model">Change</Link>
      </p>
    );
  }
  return (
    <p className="kf-askbox-note">
      {canAsk ? (
        <>
          Answers come only from records you can see, and list their sources.{' '}
          <Link href="/your-model">Use a model on your computer</Link>
        </>
      ) : (
        <>
          Written answers aren’t set up here yet; Search finds every record you can see.{' '}
          <Link href={AI_ANSWERS_PATH}>Turn on AI answers</Link> or{' '}
          <Link href="/your-model">use a model on your computer</Link>
        </>
      )}
    </p>
  );
}

/**
 * What is said only while this device has no model of its own: "written answers are off here" is
 * not true of a device whose model answers.
 */
export function UnlessReaderModel({ children }: { readonly children: ReactNode }) {
  const saved = useSavedReaderModel();
  return saved === null || saved === undefined ? children : null;
}
