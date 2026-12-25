import type { Metadata } from 'next';
import { StatusReport } from '../components/status-report';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Service status' };

/**
 * `/status` — is this server working, when was it last backed up, when was its activity log last
 * signed, and can search find everything: the API's readiness, measured now, in plain words.
 */
export default async function StatusPage() {
  return (
    <main className="kf-page kf-page-narrow">
      <StatusReport />
    </main>
  );
}
