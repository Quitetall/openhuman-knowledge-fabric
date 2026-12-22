'use client';

import { StatusPage } from './components/status-page';

/**
 * Any page that failed for a reason other than "not found". It says so in one sentence and
 * offers to try again; it never shows the error's message or digest, which can carry an API's
 * words or a server detail (SAS §24B). The server has logged the failure.
 */
export default function AppError({
  retry,
}: {
  readonly error: unknown;
  readonly retry: () => void;
}) {
  return (
    <StatusPage title="Something went wrong" sentence="This page couldn’t be loaded just now.">
      <button type="button" className="kf-button kf-button-primary" onClick={retry}>
        Try again
      </button>
    </StatusPage>
  );
}
