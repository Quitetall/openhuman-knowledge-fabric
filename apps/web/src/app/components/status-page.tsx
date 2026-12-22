import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The body of the app-wide not-found, error and loading pages: a heading, one plain sentence,
 * and the way back to Home and Search. It never shows an id, an error message or a code
 * (SAS §24B); whatever went wrong is in the server's log, not on the page.
 */
export function StatusPage({
  title,
  sentence,
  busy = false,
  children,
}: {
  readonly title: string;
  readonly sentence: ReactNode;
  readonly busy?: boolean;
  /** An extra first action, such as "Try again". */
  readonly children?: ReactNode;
}) {
  return (
    <main className="kf-page kf-page-narrow" aria-busy={busy || undefined}>
      <section className="kf-landing">
        <h1 className="kf-title">{title}</h1>
        <p className="kf-lede" {...(busy ? { role: 'status' } : {})}>
          {sentence}
        </p>
        <nav aria-label="Where to go next" className="kf-recovery">
          {children}
          <Link
            href="/"
            className={children === undefined ? 'kf-button kf-button-primary' : 'kf-button'}
          >
            Go to Home
          </Link>
          <Link href="/search" className="kf-button">
            Search
          </Link>
        </nav>
      </section>
    </main>
  );
}
