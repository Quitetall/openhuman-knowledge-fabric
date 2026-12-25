/** Public web identity surface retained for existing route and component imports. */

export {
  ASSISTANT_TRANSACTION_COOKIE,
  ASSISTANT_TRANSACTION_PATH,
  CLASSIFICATIONS,
  CONTEXT_HINT_COOKIE,
  CONTEXT_HINT_LIFETIME_SECONDS,
  ID_TOKEN_HINT_COOKIE,
  IDENTITY_LABEL_COOKIE,
  MAX_WEB_COOKIE_VALUE_BYTES,
  NEW_CONNECTION_COOKIE,
  OIDC_TRANSACTION_COOKIE,
  SESSION_COOKIE,
} from './auth/types';
export type {
  AuthorityContext,
  Classification,
  ContextHint,
  DogfoodIdentityConfig,
  OidcTransaction,
  WebIdentityConfig,
  WebSession,
} from './auth/types';
export { loadWebIdentityConfig } from './auth/config';
export { fromOwnPages, publicOrigin, publicUrl } from './auth/origin';
export {
  DEFAULT_RETURN_TO,
  makePkceTransaction,
  sanitizeReturnTo,
  validateContextSelection,
} from './auth/context';
export {
  NEW_CONNECTION_LIFETIME_SECONDS,
  openAssistantTransaction,
  openNewConnection,
  sealAssistantTransaction,
  sealNewConnection,
  type AssistantTransaction,
  type NewConnectionNotice,
  openContextHint,
  openIdentityLabel,
  openIdTokenHint,
  openOidcTransaction,
  openWebSession,
  sealContextHint,
  sealIdentityLabel,
  sealIdTokenHint,
  sealOidcTransaction,
  sealWebSession,
} from './auth/cookies';
export { decideContext, type ContextDecision } from './auth/auto-context';
export {
  classificationWords,
  identityLabel,
  identityLine,
  roleWords,
  CLASSIFICATION_SHORT,
  CLASSIFICATION_WORDS,
  type IdentityLabel,
  type IdentityLine,
} from './auth/identity-label';
