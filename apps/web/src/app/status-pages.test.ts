/**
 * The app-wide not-found, error and loading pages: one plain sentence, the way back to Home and
 * Search, and nothing from the failure itself — no message, digest, id or code (SAS §24B).
 */

import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import AppError from './error.js';
import NotFound from './not-found.js';
import { LoadingPage } from './components/loading-page.js';
import { RecordNotFound } from './components/record-not-found.js';
import { StatusPage } from './components/status-page.js';

function descendants(node: ReactNode): ReactElement[] {
  if (!isValidElement(node)) return [];
  const element = node as ReactElement<{ readonly children?: ReactNode }>;
  const rendered =
    typeof element.type === 'function' && element.type === StatusPage
      ? StatusPage(element.props as Parameters<typeof StatusPage>[0])
      : undefined;
  return [
    element,
    ...Children.toArray(element.props.children).flatMap((child) => descendants(child)),
    ...(rendered === undefined ? [] : descendants(rendered)),
  ];
}

function expectWayBack(html: string): void {
  expect(html).toContain('href="/"');
  expect(html).toContain('href="/search"');
}

describe('app-wide status pages', () => {
  it('a missing page says so in one sentence and offers Home and Search', () => {
    const html = renderToStaticMarkup(createElement(NotFound));
    expect(html).toContain('Page not found');
    expect(html).toContain('There’s no page at this address.');
    expectWayBack(html);
  });

  it('a missing or withheld record says the one thing the API lets it say', () => {
    const html = renderToStaticMarkup(createElement(RecordNotFound));
    expect(html).toContain('That record doesn’t exist or you can’t see it.');
    expectWayBack(html);
  });

  it('the error page offers Try again and repeats nothing about the failure', () => {
    const retry = vi.fn();
    const error = Object.assign(
      new Error("projection object_view parameter 'object_id': expected a uuid"),
      { digest: 'private-next-error-digest' },
    );
    const html = renderToStaticMarkup(createElement(AppError, { error, retry }));
    expect(html).toContain('Something went wrong');
    expect(html).toContain('This page couldn’t be loaded just now.');
    expect(html).toContain('Try again');
    expectWayBack(html);
    expect(html).not.toContain(error.message);
    expect(html).not.toContain('expected a uuid');
    expect(html).not.toContain(error.digest);

    const button = descendants(AppError({ error, retry })).find(
      (candidate) => candidate.type === 'button',
    );
    expect(button?.props).toMatchObject({ type: 'button', onClick: retry });
  });

  it('the loading page is announced as busy, in plain words', () => {
    const html = renderToStaticMarkup(createElement(LoadingPage));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain('Getting this page ready…');
    expect(html).not.toMatch(/caller-scoped|projection|retrieving/i);
    expectWayBack(html);
  });
});
