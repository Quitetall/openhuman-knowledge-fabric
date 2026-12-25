import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { Suspense } from 'react';
import { loadWebIdentityConfig } from '../lib/auth';
import { DENSITY_COOKIE, parseDensity, type Density } from '../lib/density';
import { currentWebSession } from '../lib/session';
import { NeedsYouCount } from './components/needs-you-count';
import { SessionStatus } from './components/session-status';
import { setDensity } from './density/actions';
import { THEME_COLOR_DARK, THEME_COLOR_LIGHT } from './theme-color';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Knowledge Fabric',
    template: '%s | Knowledge Fabric',
  },
  description: 'Institutional information platform — OH-DOC-000002-1-R01',
  // The tab icon and the home-screen icon; the installable app's own are in manifest.ts.
  icons: {
    icon: [{ url: '/icons/knowledge-fabric.svg', type: 'image/svg+xml' }],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
  },
  applicationName: 'Knowledge Fabric',
  // Added to an iPhone's Home Screen from Safari, it opens as an app of its own, titled as here,
  // under the ordinary status bar (black-translucent would put the page beneath the clock).
  appleWebApp: { capable: true, title: 'Knowledge Fabric', statusBarStyle: 'default' },
};

/** The installed app's title bar follows globals.css: the accent in light, the ground in dark. */
export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: THEME_COLOR_LIGHT },
    { media: '(prefers-color-scheme: dark)', color: THEME_COLOR_DARK },
  ],
};

// Identity and authority context are request-scoped. Never evaluate their runtime
// configuration while producing a static build artifact.
export const dynamic = 'force-dynamic';

/** The density switch (KF-SAS-RQ-276): a form, so it works without script. */
function DensitySwitch({ density }: { readonly density: Density }) {
  const other: Density = density === 'compact' ? 'comfortable' : 'compact';
  return (
    <form action={setDensity} className="kf-density">
      <input type="hidden" name="density" value={other} />
      <button
        type="submit"
        className="kf-density-button"
        aria-label={`Density is ${density}. Switch to ${other}.`}
        data-density-switch={other}
      >
        {density === 'compact' ? 'Roomier view' : 'Compact view'}
      </button>
    </form>
  );
}

/** A link in the primary navigation. Plain words; every target is a page anyone may open. */
function NavLink({ href, children }: { readonly href: string; readonly children: ReactNode }) {
  return (
    <Link href={href} className="kf-nav-link">
      {children}
    </Link>
  );
}

/**
 * The masthead: who is signed in, then where to go. The same links for everyone (KF-SAS-RQ-262):
 * what each page holds is the API's answer for the person, never the navigation's choice. The
 * pages a person uses every day come first; the rest wait under "More".
 */
async function Masthead({ density }: { readonly density: Density }) {
  const signedIn =
    loadWebIdentityConfig().profile === 'development' || (await currentWebSession()) !== undefined;
  return (
    <header className="kf-masthead">
      <div className="kf-masthead-top">
        <Link href="/" className="kf-wordmark">
          Knowledge Fabric
        </Link>
        <Suspense fallback={<span className="kf-session-status">…</span>}>
          <SessionStatus />
        </Suspense>
      </div>
      {signedIn ? (
        <nav aria-label="Primary" className="kf-primary-nav">
          <NavLink href="/">Home</NavLink>
          <NavLink href="/agent">Ask</NavLink>
          <NavLink href="/search">Search</NavLink>
          <NavLink href="/work">Work</NavLink>
          <NavLink href="/add">Add files</NavLink>
          <NavLink href="/capture">Quick note</NavLink>
          <Link href="/needs-you" className="kf-nav-link">
            Needs you
            <Suspense fallback={null}>
              <NeedsYouCount />
            </Suspense>
          </Link>
          <details className="kf-more-menu">
            <summary className="kf-nav-link">More</summary>
            <div className="kf-more-list">
              <Link href="/master-document">Your master document</Link>
              <Link href="/people">People</Link>
              <Link href="/qualification/packs">Qualification packs</Link>
              <Link href="/settings/notifications">Notifications</Link>
              <Link href="/help/install">Install the app</Link>
              <Link href="/documents">Controlled documents</Link>
              <Link href="/ml/runs">Model training runs</Link>
              <Link href="/ai-answers">AI answers</Link>
              <Link href="/your-model">Your model</Link>
              <Link href="/assistants">Connect an assistant</Link>
              <Link href="/status">Service status</Link>
              <DensitySwitch density={density} />
            </div>
          </details>
        </nav>
      ) : null}
    </header>
  );
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const density = parseDensity((await cookies()).get(DENSITY_COOKIE)?.value);
  return (
    <html lang="en" data-density={density}>
      <body>
        <Masthead density={density} />
        {children}
      </body>
    </html>
  );
}
