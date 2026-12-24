import type { Metadata } from 'next';
import { SIGN_IN_OUTCOMES } from './outcomes';

export const metadata: Metadata = { title: 'Sign-in refused' };

export default async function AuthErrorPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ code?: string }>;
}) {
  const { code } = await searchParams;
  const known = code !== undefined && Object.hasOwn(SIGN_IN_OUTCOMES, code);
  const outcome = known ? SIGN_IN_OUTCOMES[code]! : SIGN_IN_OUTCOMES['unreadable']!;
  return (
    <main style={{ maxWidth: '40rem', margin: '4rem auto', padding: '0 1.5rem' }}>
      <p style={{ color: 'var(--kf-alert)', fontWeight: 700 }}>SIGN-IN REFUSED</p>
      <h1>{outcome.heading}</h1>
      <p
        role="alert"
        aria-live="assertive"
        className="kf-status kf-status-error"
        data-sign-in-outcome={known ? code : 'unreadable'}
      >
        {outcome.message}
      </p>
      {outcome.signedInAtProvider ? (
        // The provider's session is live: "Start a new login" would sign them straight back in
        // as the same account, so the way out is to end it (auth/logout sends id_token_hint).
        <form method="post" action="/auth/logout">
          <button type="submit" className="kf-button kf-button-primary">
            Sign out
          </button>
        </form>
      ) : (
        <a href="/auth/login?next=/">Start a new login</a>
      )}
    </main>
  );
}
