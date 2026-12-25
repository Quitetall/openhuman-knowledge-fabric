export const SESSION_COOKIE = '__Host-kf_session';
export const OIDC_TRANSACTION_COOKIE = '__Host-kf_oidc_transaction';
/**
 * The provider's ID token, kept only to send as `id_token_hint` at logout. A cookie of its own
 * rather than a field of the session: the session already carries the access token, and both
 * together would not fit one cookie's budget.
 */
export const ID_TOKEN_HINT_COOKIE = '__Host-kf_id_token_hint';
/**
 * The authority context a person last chose, WITHOUT any token, so that renewing an expired
 * session does not send them back through the picker every five minutes. It is a suggestion to
 * the callback, never authority: the callback re-validates it with the API exactly as a fresh
 * selection is validated, and uses it only for the same OIDC subject that chose it.
 */
export const CONTEXT_HINT_COOKIE = '__Host-kf_context_hint';
/**
 * The header's names for the person, their organizations and roles (`identity-label.ts`):
 * display only, never authority, written when the API's menu is read and kept as long as a hint.
 */
export const IDENTITY_LABEL_COOKIE = '__Host-kf_identity_label';
/** Connecting an assistant (KF-ADR-0047): the authorization request, across its redirect. */
/**
 * The assistant grant in flight, sealed, read only by its callback. Cookies are scoped by host, not
 * port, so a cookie on `/` also rides every request to an identity provider on the same host
 * (kf-vps-1's Keycloak on :8444); this one tipped that request past Keycloak's 8 KiB header limit
 * and it answered 431 with a blank page (2026-12-25). Scoped to the callback's path it never goes
 * there. `__Secure-`, not `__Host-`, because `__Host-` requires `Path=/`; it is still host-only
 * (no Domain) and sealed with the session key, so a cookie set from elsewhere cannot open.
 */
export const ASSISTANT_TRANSACTION_COOKIE = '__Secure-kf_assistant_transaction';
export const ASSISTANT_TRANSACTION_PATH = '/assistants/callback';
/** A connection token just made, for the one page view that shows it. */
export const NEW_CONNECTION_COOKIE = '__Host-kf_new_connection';
/** How long a chosen context is offered again after renewal, counted from the choice. */
export const CONTEXT_HINT_LIFETIME_SECONDS = 12 * 60 * 60;
export const MAX_WEB_COOKIE_VALUE_BYTES = 3_800;
export const CLASSIFICATIONS = ['public', 'internal', 'confidential', 'restricted'] as const;

export type Classification = (typeof CLASSIFICATIONS)[number];

interface DevelopmentIdentityConfig {
  readonly profile: 'development';
}

export interface DogfoodIdentityConfig {
  readonly profile: 'dogfood';
  readonly issuer: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly sessionKey: Uint8Array;
  /**
   * The deployment's organization, when the operator names one: a preference, not a limit. The
   * context picker lists every organization the person holds a live assignment in and puts this
   * one first; it grants nothing and hides nothing.
   */
  readonly organizationId?: string;
  /**
   * Identity providers the sign-in page may name (`KF_WEB_IDP_HINTS`, e.g. `google`): each gets
   * a "Sign in with …" button that sends Keycloak's `kc_idp_hint`, so the person goes straight
   * to that provider. A hint not listed here is dropped, never forwarded. Empty when unset.
   */
  readonly identityProviderHints: readonly string[];
}

export type WebIdentityConfig = DevelopmentIdentityConfig | DogfoodIdentityConfig;

export interface AuthorityContext {
  readonly actingRoleId: string;
  readonly organizationId: string;
  readonly maxClassification: Classification;
}

export interface ContextHint extends AuthorityContext {
  readonly subject: string;
}

export interface WebSession {
  readonly version: 1;
  readonly accessToken: string;
  readonly subject: string;
  readonly expiresAt: number;
  readonly context?: AuthorityContext;
}

export interface OidcTransaction {
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
  readonly challenge: string;
  readonly returnTo: string;
  readonly expiresAt: number;
}
