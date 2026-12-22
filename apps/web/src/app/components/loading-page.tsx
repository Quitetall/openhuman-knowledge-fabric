import { StatusPage } from './status-page';

/**
 * The loading page, for the routes that have a `loading.tsx`. A route whose page can answer 404
 * or redirect must not have one above it: see lib/record-read.ts.
 */
export function LoadingPage() {
  return (
    <StatusPage
      title="Loading"
      busy
      sentence={
        <>
          <span className="kf-spinner" aria-hidden="true" />
          Getting this page ready…
        </>
      }
    />
  );
}
