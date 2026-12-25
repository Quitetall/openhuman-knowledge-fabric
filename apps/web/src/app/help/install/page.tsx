import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Install the app' };

/**
 * `/help/install` — how to put Knowledge Fabric on a Windows PC (Edge) and an iPhone (Safari) as
 * an app of its own (manifest.ts; `appleWebApp` in layout.tsx). It names nothing and needs no
 * session, so it is the same for everyone, signed in or not.
 *
 * The installed app is the same site in its own window, fetched and access-checked page by page;
 * nothing is kept on the device for offline use (there is deliberately no service worker). Whether
 * signing in on an iPhone returns into the installed app when the sign-in page is on another
 * address is not proven yet (docs/workspace.md, "Signing in from the iPhone app"); the page says
 * what to do if it does not.
 */
export default function InstallPage() {
  return (
    <main className="kf-page kf-page-reading">
      <h1 className="kf-title">Install the app</h1>
      <p className="kf-lede">
        Knowledge Fabric can live on your computer or phone as an app of its own, with its own icon
        and window. There is nothing to download: your browser adds it.
      </p>

      <section aria-labelledby="windows" className="kf-install-section" data-install="windows">
        <h2 id="windows">On a Windows PC, with Microsoft Edge</h2>
        <ol>
          <li>Open Knowledge Fabric in Microsoft Edge and sign in.</li>
          <li>
            At the right of the address bar, select <strong>App available</strong> (a small icon of
            squares), then <strong>Install</strong>. If you do not see it, open the{' '}
            <strong>…</strong> menu, then <strong>Apps</strong>, then{' '}
            <strong>Install Knowledge Fabric</strong>.
          </li>
          <li>
            Knowledge Fabric opens in its own window. You will find it in the Start menu, and you
            can pin it to the taskbar.
          </li>
        </ol>
      </section>

      <section aria-labelledby="iphone" className="kf-install-section" data-install="iphone">
        <h2 id="iphone">On an iPhone, with Safari</h2>
        <ol>
          <li>Open Knowledge Fabric in Safari. Other browsers on the iPhone cannot add it.</li>
          <li>
            Tap the <strong>Share</strong> button (a square with an arrow pointing up). On newer
            iPhones it is under the <strong>…</strong> button.
          </li>
          <li>
            Scroll down and tap <strong>Add to Home Screen</strong>. If you see{' '}
            <strong>Open as Web App</strong>, leave it on. Tap <strong>Add</strong>.
          </li>
          <li>
            Open Knowledge Fabric from its icon on your Home Screen, and sign in there. The app
            keeps its own sign-in, apart from Safari’s, so you sign in once more even if you already
            did in Safari.
          </li>
        </ol>
        <p className="kf-note">
          If signing in leaves you in a Safari page instead of bringing you back to the app, tap{' '}
          <strong>Done</strong>, open the app from your Home Screen again and sign in once more. If
          it happens every time, tell whoever runs your Knowledge Fabric.
        </p>
      </section>

      <section aria-labelledby="what" className="kf-install-section">
        <h2 id="what">What the app is</h2>
        <p>
          The same Knowledge Fabric as in your browser, in a window of its own. It needs the
          internet, or your organization’s network, to work: nothing you read is kept on the device,
          and every page checks again what you are allowed to see.
        </p>
      </section>

      <p className="kf-footnote">
        <Link href="/">Back to Home</Link>
      </p>
    </main>
  );
}
