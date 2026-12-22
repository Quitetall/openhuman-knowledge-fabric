import { useSyncExternalStore } from 'react';

/** Nothing to subscribe to: whether script runs does not change while the page is open. */
function unchanging(): () => void {
  return () => {};
}

/**
 * False in the server's rendering and the first render in the browser, true once script runs.
 * A form uses it for what only script can keep true — a hint about keys, a field that becomes
 * required when a choice changes — and is complete without it. The same rule as `<DateTime>`:
 * `useSyncExternalStore`'s server snapshot, so there is no hydration mismatch and no inline script.
 */
export function useScripted(): boolean {
  return useSyncExternalStore(
    unchanging,
    () => true,
    () => false,
  );
}
