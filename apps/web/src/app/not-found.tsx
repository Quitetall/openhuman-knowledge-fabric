import type { Metadata } from 'next';
import { StatusPage } from './components/status-page';

export const metadata: Metadata = { title: 'Page not found' };

/** Any address with no page behind it. A record page has its own: see record-not-found.tsx. */
export default function NotFound() {
  return <StatusPage title="Page not found" sentence="There’s no page at this address." />;
}
