/**
 * The Content-Security-Policy every page is served with.
 *
 * Scripts run only with this response's nonce ('strict-dynamic' then trusts what those scripts
 * load), so an injected <script> or event-handler attribute does not execute. Next.js reads the
 * nonce back out of this header during server rendering and stamps it on its own scripts and
 * inline styles, which works because every route is dynamically rendered (the root layout is
 * `force-dynamic`); a statically prerendered page would carry no nonce and be blocked.
 *
 * Three deliberate allowances:
 *
 * - `style-src-attr 'unsafe-inline'`. The UI is styled with React `style` props, which reach
 *   the browser as style ATTRIBUTES on server-rendered HTML; no nonce can cover an attribute.
 *   Style attributes cannot run script, so this keeps the page rendering without reopening XSS.
 * - `form-action` names the identity provider. Sign-out is a same-origin form POST answered by
 *   a 303 to the provider's end-session endpoint, and browsers apply form-action to that
 *   redirect. Without the provider's origin the provider session would silently survive.
 *
 * - `connect-src` names the reader's computer's loopback addresses, so the page can ask the model
 *   the reader runs there (ADR 0046). It is the reader's own machine and nothing else: no LAN
 *   address, no host name but `localhost`.
 *
 * `frame-ancestors 'none'` is here and also set by nginx, so framing stays refused even if a
 * response somehow leaves without this header.
 */
/**
 * Where the page may fetch a model on the reader's own computer (ADR 0046 decision 4): the
 * loopback names, any port. `upgrade-insecure-requests` leaves these alone, because a loopback URL
 * is potentially trustworthy and browsers do not upgrade it; nor do they block it as mixed content.
 */
export const READER_MODEL_SOURCES = [
  'http://127.0.0.1:*',
  'http://localhost:*',
  'https://127.0.0.1:*',
  'https://localhost:*',
] as const;

export function contentSecurityPolicy(
  nonce: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const development = env['NODE_ENV'] === 'development';
  // Only where the public origin is https. Behind nginx it is, and the upgrade closes any
  // http:// subresource a page might name. On a plain-http production build (the browser test,
  // a workstation `next start`) it would rewrite this app's own redirects to an https port
  // that does not exist.
  const publicHttps = (env['KF_WEB_OIDC_REDIRECT_URI'] ?? '').startsWith('https:');
  const formTargets = ["'self'"];
  const issuer = env['KF_WEB_OIDC_ISSUER'];
  if (issuer !== undefined && issuer !== '') {
    try {
      formTargets.push(new URL(issuer).origin);
    } catch {
      // Unparseable issuer: the OIDC routes refuse it themselves. The policy stays at 'self'.
    }
  }
  const directives = [
    "default-src 'self'",
    // React's development build uses eval for error overlays; production does not.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    // The development overlay injects un-nonced <style> elements; production Next does not.
    development ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' blob: data:",
    // A voice note is played back from the recording in the page before it is sent (capture).
    "media-src 'self' blob:",
    "font-src 'self'",
    // Hot reload is a websocket back to the dev server. The reader's own model is reached from
    // the page on their computer's loopback address, and only there (ADR 0046): CSP cannot name
    // [::1], so an IPv6 loopback address is refused by the browser, not reached.
    `connect-src 'self' ${READER_MODEL_SOURCES.join(' ')}${development ? ' ws:' : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    `form-action ${formTargets.join(' ')}`,
    "frame-ancestors 'none'",
    ...(publicHttps && !development ? ['upgrade-insecure-requests'] : []),
  ];
  return directives.join('; ');
}
