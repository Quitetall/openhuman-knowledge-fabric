'use client';

import { useEffect, useRef } from 'react';
import { markRead } from './actions';

/**
 * A first visit starts the reader's cursor at the reading they were shown (KF-ADR-0045 decision
 * 6): sent from their browser after the page arrived, never by rendering it, so a prefetch starts
 * nothing. The action sets the cookie only when there is none yet.
 */
export function StartReading({ asOf }: { readonly asOf: string }) {
  const form = useRef<HTMLFormElement>(null);
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    form.current?.requestSubmit();
  }, []);
  return (
    <form ref={form} action={markRead} hidden data-start-reading="">
      <input type="hidden" name="asOf" value={asOf} />
      <input type="hidden" name="first" value="1" />
    </form>
  );
}
