import type { Metadata } from 'next';
import Link from 'next/link';
import { getSearchResults } from '../../lib/api';
import { getStartHere } from '../../lib/api/qualification';
import { webCaller } from '../../lib/session';
import { StartHereView, type EvidencePicker } from '../components/start-here';

/** How many records the evidence search offers to choose from. */
const EVIDENCE_CHOICES = 8;

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Start Here' };

/**
 * `/start-here` — the signed-in person's qualification, as the protocol's five stages, generated
 * from their record (ADR 0038 decision 11; ADR 0040 decision 12; KF-SAS-RQ-275). An invited person
 * lands here after sign-in. Every person sees the same page; only what their pack places in each
 * stage differs.
 *
 * `?find=<record>:<requirement>&q=<words>` is a search for the record that shows one requirement,
 * run under the person's own grants; the records found are offered on that item to pick from.
 */
export default async function StartHerePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const caller = await webCaller('/start-here');
  const pages = await getStartHere(caller);
  const params = await searchParams;
  const find = typeof params['find'] === 'string' ? params['find'] : undefined;
  const query = typeof params['q'] === 'string' ? params['q'].trim().slice(0, 200) : '';
  let picker: EvidencePicker | undefined;
  if (find !== undefined && query !== '') {
    try {
      const response = await getSearchResults(caller, { text: query, limit: EVIDENCE_CHOICES });
      picker = {
        target: find,
        query,
        found: response.ranked.hits.slice(0, EVIDENCE_CHOICES).map((hit) => ({
          id: hit.objectId,
          title: hit.title,
          kind: hit.objectType,
          state: hit.lifecycleState,
        })),
      };
    } catch {
      picker = { target: find, query, found: 'failed' };
    }
  }
  const done = typeof params['done'] === 'string' ? params['done'] : undefined;
  const refused = typeof params['refused'] === 'string' ? params['refused'] : undefined;
  return (
    <main className="kf-page kf-page-reading">
      <h1 className="kf-title">Start Here</h1>
      <p className="kf-lede">
        Five stages, the same for everyone: what you have joined, your place in it, where the
        authoritative truth lives, how work moves here, and one bounded piece of real work. Your
        agent can explain any of it; a reviewer credits what you show.
      </p>
      {done === undefined ? null : (
        <p role="status" className="kf-notice">
          {done}
        </p>
      )}
      {refused === undefined ? null : (
        <p role="alert" className="kf-notice">
          Refused: {refused}
        </p>
      )}
      {pages.length === 0 ? (
        <p>
          Nothing to qualify for. <Link href="/">Your dashboard</Link>.
        </p>
      ) : (
        pages.map((page) => (
          <StartHereView key={page.recordId} page={page} as="self" picker={picker} />
        ))
      )}
    </main>
  );
}
