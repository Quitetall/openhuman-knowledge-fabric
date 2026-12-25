'use client';

import { useEffect, useState } from 'react';

/**
 * The connection token, shown once. As soon as this is drawn the cookie that carried it is
 * cleared, so reloading the page shows nothing: a person who lost it revokes it and makes another.
 * `data-forgotten` marks the moment the clearing is done; a reload before it (a fraction of a
 * second) can still show the token, in the same browser, from its own HttpOnly cookie.
 */
export function NewConnection({
  name,
  token,
  claudeCode,
  claudeDesktop,
}: {
  readonly name: string;
  readonly token: string;
  readonly claudeCode: string;
  readonly claudeDesktop: string;
}) {
  const [said, setSaid] = useState('');
  const [forgotten, setForgotten] = useState(false);
  useEffect(() => {
    // A fetch, not a server action: see ./forget/route.ts.
    fetch('/assistants/forget', { method: 'POST', credentials: 'same-origin' }).then(
      (response) => setForgotten(response.ok),
      () => undefined,
    );
  }, []);
  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(
      () => setSaid('Copied.'),
      () => setSaid('Could not copy; select the text and copy it by hand.'),
    );
  };
  return (
    <section
      aria-labelledby="new-connection"
      className="kf-status"
      data-new-connection=""
      data-forgotten={forgotten ? '' : undefined}
    >
      <h2 id="new-connection">Your connection token for “{name}”</h2>
      <p>
        <strong>Copy it now: it is shown only this once.</strong> Anyone who has it can read and
        write in Knowledge Fabric as you, so keep it like a password. If you lose it, revoke this
        connection below and make another.
      </p>
      <p>
        <code className="kf-code" data-connection-token="">
          {token}
        </code>{' '}
        <button type="button" className="kf-button kf-button-small" onClick={() => copy(token)}>
          Copy token
        </button>
      </p>
      <h3>Claude Code</h3>
      <p>Open PowerShell (or a terminal) and run this one line:</p>
      <pre className="kf-code" data-claude-code-command="">
        {claudeCode}
      </pre>
      <button type="button" className="kf-button kf-button-small" onClick={() => copy(claudeCode)}>
        Copy command
      </button>
      <h3>Claude Desktop</h3>
      <p>
        Needs Node.js on this computer. In Claude Desktop open Settings, then Developer, then Edit
        Config, paste this into the file (or add its <code>knowledge-fabric</code> entry to the
        servers already there), save, and restart Claude Desktop:
      </p>
      <pre className="kf-code" data-claude-desktop-config="">
        {claudeDesktop}
      </pre>
      <button
        type="button"
        className="kf-button kf-button-small"
        onClick={() => copy(claudeDesktop)}
      >
        Copy configuration
      </button>
      <p role="status" aria-live="polite" className="kf-footnote">
        {said}
      </p>
    </section>
  );
}
