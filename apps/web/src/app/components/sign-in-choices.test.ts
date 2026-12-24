import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SignInChoices, signInHref } from './sign-in-choices';

describe('the signed-out page’s sign-in choices', () => {
  it('offers Keycloak’s page alone when no identity provider is listed', () => {
    const html = renderToStaticMarkup(createElement(SignInChoices, { identityProviders: [] }));
    expect(html).toContain('href="/auth/login?next=%2F"');
    expect(html).not.toContain('Sign in with');
  });

  it('adds Sign in with Google, through /auth/login, when the deployment lists it', () => {
    const html = renderToStaticMarkup(
      createElement(SignInChoices, { identityProviders: ['google'] }),
    );
    expect(html).toContain('Sign in with Google');
    expect(html).toContain('href="/auth/login?next=%2F&amp;idp=google"');
    expect(html).toContain('data-identity-provider="google"');
    expect(signInHref('/search?q=a', 'google')).toBe(
      '/auth/login?next=%2Fsearch%3Fq%3Da&idp=google',
    );
  });
});
