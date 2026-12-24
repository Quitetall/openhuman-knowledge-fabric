/**
 * What `/auth/error` says for each code the sign-in routes send there (auth/login,
 * auth/callback), in the person's terms. Nothing from the failure itself is shown: the provider's
 * own error text is not reflected, and the codes are this application's.
 */
export interface SignInOutcome {
  readonly heading: string;
  readonly message: string;
  /**
   * The person did sign in at the identity provider and its session is still live, so the page
   * offers to end it rather than to start again.
   */
  readonly signedInAtProvider: boolean;
}

export const SIGN_IN_OUTCOMES: Readonly<Record<string, SignInOutcome>> = {
  unreadable: {
    heading: 'Sign-in did not finish',
    message: 'Sign-in stopped before it finished, and nothing was changed. Start a new login.',
    signedInAtProvider: false,
  },
  provider_unavailable: {
    heading: 'Sign-in is unavailable',
    message:
      'The sign-in service could not be reached, or is not set up correctly. Try again in a minute; if it keeps happening, tell whoever runs Knowledge Fabric.',
    signedInAtProvider: false,
  },
  transaction_missing: {
    heading: 'This sign-in expired',
    message: 'The sign-in took too long, or this page was already used once. Start a new login.',
    signedInAtProvider: false,
  },
  provider_refused: {
    heading: 'Sign-in was refused',
    message: 'The sign-in service refused this sign-in, and nothing was changed.',
    signedInAtProvider: false,
  },
  state_mismatch: {
    heading: 'Sign-in did not finish',
    message:
      'The answer from the sign-in service did not belong to this browser session, so it was not used. Start a new login.',
    signedInAtProvider: false,
  },
  token_rejected: {
    heading: 'Sign-in did not finish',
    message: 'The answer from the sign-in service could not be verified, so it was not used.',
    signedInAtProvider: false,
  },
  // The API's `unknown_subject`: the provider vouched for an account that no person in
  // Knowledge Fabric is linked to. Linking is the owner's act (`kf invite`, `kf:grant-authority`).
  unknown_subject: {
    heading: 'No Knowledge Fabric account for this sign-in',
    message:
      'You signed in, but that account is not linked to anyone in Knowledge Fabric, so there is nothing to show you. Ask whoever invited you to link it. If you used the wrong account, sign out and try another.',
    signedInAtProvider: true,
  },
  // The API's `revoked_identity`: the link existed and was withdrawn (`kf:revoke-identity`).
  revoked_identity: {
    heading: 'This account no longer opens Knowledge Fabric',
    message:
      'You signed in, but the link between that account and your place in Knowledge Fabric was withdrawn. Ask whoever manages access.',
    signedInAtProvider: true,
  },
};
