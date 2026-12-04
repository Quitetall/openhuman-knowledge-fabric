import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// A static render never calls the server action; the stub keeps its server-only imports out.
vi.mock('./actions', () => ({ chat: vi.fn() }));

const { AgentChat } = await import('./agent-chat');

const HINT = 'Ask about anything you can read';

describe('the agent chat introduction', () => {
  it('is said once on /agent, where the page already introduces it', () => {
    const html = renderToStaticMarkup(createElement(AgentChat, { returnTo: '/agent' }));
    expect(html).not.toContain(HINT);
  });

  it('is kept in the dock, which has no introduction of its own', () => {
    const html = renderToStaticMarkup(createElement(AgentChat, { returnTo: '/', compact: true }));
    expect(html).toContain(HINT);
  });
});
