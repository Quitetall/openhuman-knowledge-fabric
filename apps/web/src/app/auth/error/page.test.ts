import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AuthErrorPage from './page';

async function render(code?: string): Promise<string> {
  const element = await AuthErrorPage({
    searchParams: Promise.resolve(code === undefined ? {} : { code }),
  });
  return renderToStaticMarkup(element);
}

describe('/auth/error', () => {
  it('tells a person whose sign-in is linked to nobody what to do, and offers Sign out', async () => {
    const html = await render('unknown_subject');
    expect(html).toContain('No Knowledge Fabric account for this sign-in');
    expect(html).toContain('not linked to anyone in Knowledge Fabric');
    expect(html).toContain('Ask whoever invited you to link it.');
    // Start again would sign the same account straight back in; Sign out ends it.
    expect(html).toContain('action="/auth/logout"');
    expect(html).not.toContain('Start a new login');
    expect(html).toContain('data-sign-in-outcome="unknown_subject"');
  });

  it('says a withdrawn link was withdrawn', async () => {
    const html = await render('revoked_identity');
    expect(html).toContain('was withdrawn');
    expect(html).toContain('action="/auth/logout"');
  });

  it('reads every other code in plain words, and repeats nothing it was handed', async () => {
    expect(await render('transaction_missing')).toContain('This sign-in expired');
    expect(await render('provider_unavailable')).toContain('could not be reached');
    for (const code of [undefined, '<script>alert(1)</script>', 'constructor', '__proto__']) {
      const html = await render(code);
      expect(html).toContain('Sign-in did not finish');
      expect(html).toContain('data-sign-in-outcome="unreadable"');
      expect(html).toContain('href="/auth/login?next=/"');
      expect(html).not.toContain('<script>');
    }
  });
});
