'use client';

import { useState } from 'react';
import { useScripted } from '../../scripted';

/**
 * "Copy as text": the report's markdown on the clipboard, ready to paste into a message. It needs
 * script, so it is drawn only once script runs; without it the same text is under "The report as
 * text" on the page, to select and copy by hand.
 */
export function CopyReport({ text }: { readonly text: string }) {
  const scripted = useScripted();
  const [said, setSaid] = useState('');
  if (!scripted) return null;
  return (
    <>
      <button
        type="button"
        className="kf-button kf-button-small"
        data-copy-report=""
        onClick={() => {
          navigator.clipboard.writeText(text).then(
            () => setSaid('Copied.'),
            () => setSaid('Could not copy; select the text below instead.'),
          );
        }}
      >
        Copy as text
      </button>
      <span role="status" aria-live="polite" className="kf-footnote">
        {said}
      </span>
    </>
  );
}
