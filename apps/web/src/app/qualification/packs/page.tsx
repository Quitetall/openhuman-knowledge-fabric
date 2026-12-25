import type { Metadata } from 'next';
import Link from 'next/link';
import { ApiError } from '../../../lib/api';
import { getPackList, type PackList, type PackSummary } from '../../../lib/api/qualification';
import { roleWords } from '../../../lib/auth/identity-label';
import { webCaller } from '../../../lib/session';
import { DateTime } from '../../components/date-time';
import { closingWords, packStanding } from './words';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Qualification packs' };

/**
 * `/qualification/packs` — the qualification packs the reader may read (ADR 0038 decisions 3, 4
 * and 13; SAS §24A).
 *
 * Each pack by its title, with its state in words, who maintains it, how a person's
 * qualification closes, who drafted the newest revision and who approved it, and how many
 * requirements it holds; each opens its review page. Drafting a new pack is linked when the API
 * says this reader may draft one. Nothing here reads a person's qualification: a pack says what
 * is required, never who is meeting it.
 */
export default async function PacksPage() {
  const caller = await webCaller('/qualification/packs');
  let list: PackList | undefined;
  try {
    list = await getPackList(caller);
  } catch (error: unknown) {
    if (!(error instanceof ApiError)) throw error;
  }
  return (
    <main className="kf-page kf-page-reading">
      <h1 className="kf-title">Qualification packs</h1>
      <p className="kf-lede">
        What must be true before a person is ready for their work, one pack per role. A pack is a
        draft until another person with the authority to approve packs approves it; only then is
        anyone assigned it.
      </p>
      {list === undefined ? (
        <p role="status" className="kf-status kf-status-warning" data-packs="unavailable">
          The packs could not be read just now. Reload the page in a moment.
        </p>
      ) : (
        <>
          {list.draftAvailable ? (
            <p>
              <Link className="kf-button kf-button-primary" href="/qualification/packs/new">
                Draft a pack
              </Link>
            </p>
          ) : null}
          {list.packs.length === 0 ? (
            <p className="kf-muted" data-packs="none">
              There are no packs you can read yet.
              {list.draftAvailable ? ' Draft the first one.' : ''}
            </p>
          ) : (
            <ul className="kf-records" data-packs={list.packs.length}>
              {list.packs.map((pack) => (
                <PackItem key={pack.packId} pack={pack} />
              ))}
            </ul>
          )}
        </>
      )}
      <p className="kf-footnote">
        <Link href="/people">People</Link>: who is here and who is joining.{' '}
        <Link href="/start-here">Start Here</Link>: your own qualification.
      </p>
    </main>
  );
}

function PackItem({ pack }: { readonly pack: PackSummary }) {
  const standing = packStanding(pack);
  return (
    <li className="kf-record" data-pack-item>
      <span className="kf-record-title">
        <Link href={`/qualification/packs/${encodeURIComponent(pack.packId)}`}>{pack.title}</Link>{' '}
        <span className={`kf-badge ${standing.badge}`} data-pack-standing>
          {standing.words}
        </span>
      </span>
      <span className="kf-record-meta">
        Revision {pack.revision}, {pack.requirements}{' '}
        {pack.requirements === 1 ? 'requirement' : 'requirements'}. Maintained by{' '}
        {roleWords(pack.ownerRole)}. {closingWords(pack)}
      </span>
      <span className="kf-record-meta">
        Drafted by{' '}
        {pack.draftedByReader ? 'you' : (pack.draftedBy.name ?? 'someone you cannot see')} on{' '}
        <DateTime iso={pack.draftedAt} />.{' '}
        {pack.approvedBy === null || pack.approvedAt === null ? (
          'Not yet approved.'
        ) : (
          <>
            Approved by {pack.approvedBy.name ?? 'someone you cannot see'} on{' '}
            <DateTime iso={pack.approvedAt} />.
          </>
        )}
      </span>
    </li>
  );
}
