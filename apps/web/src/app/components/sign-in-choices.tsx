/**
 * The ways to sign in on the signed-out page: Keycloak's own page (password and one-time code,
 * or a passkey, and every provider the realm lists), and one button per identity provider the
 * deployment names in `KF_WEB_IDP_HINTS`, which goes straight to that provider. Every route
 * starts at `/auth/login`; the `idp` it carries is checked against the same list there.
 */

const PROVIDER_NAMES: Readonly<Record<string, string>> = { google: 'Google' };

/** What a provider is called on its button: its known name, else its alias. */
export function identityProviderName(alias: string): string {
  return PROVIDER_NAMES[alias] ?? alias;
}

export function signInHref(next: string, identityProvider?: string): string {
  const query = new URLSearchParams({ next });
  if (identityProvider !== undefined) query.set('idp', identityProvider);
  return `/auth/login?${query.toString()}`;
}

export function SignInChoices({
  next = '/',
  identityProviders,
}: {
  readonly next?: string;
  readonly identityProviders: readonly string[];
}) {
  return (
    <p className="kf-recovery" data-sign-in-choices="">
      <a href={signInHref(next)} className="kf-button kf-button-primary kf-button-large">
        Sign in
      </a>
      {identityProviders.map((alias) => (
        <a
          key={alias}
          href={signInHref(next, alias)}
          className="kf-button kf-button-large"
          data-identity-provider={alias}
        >
          Sign in with {identityProviderName(alias)}
        </a>
      ))}
    </p>
  );
}
