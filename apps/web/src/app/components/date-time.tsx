'use client';

import { useSyncExternalStore } from 'react';
import { formatDateTime, formatDateTimeUtc } from '../../lib/date-time';

/** The locale and zone do not change while a page is open, so there is nothing to subscribe to. */
function unchanging(): () => void {
  return () => {};
}

/**
 * An instant, written for the person reading it (lib/date-time.ts).
 *
 * The server's rendering, and the first render in the browser, write it in UTC and say so; React
 * then renders again with the browser's locale and zone. That second render is
 * `useSyncExternalStore`'s server-snapshot rule, not a hydration mismatch, and it needs no inline
 * script, which the page's nonce-only script policy would refuse. Without script the reader keeps
 * the UTC form, which is still correct.
 */
export function DateTime({ iso }: { readonly iso: string }) {
  const text = useSyncExternalStore(
    unchanging,
    () => formatDateTime(iso),
    () => formatDateTimeUtc(iso),
  );
  return <time dateTime={iso}>{text}</time>;
}
