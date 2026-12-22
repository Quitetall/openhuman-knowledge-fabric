import Link from 'next/link';
import { StatusPage } from '../../components/status-page';

/**
 * A work list address that names no list this person can see. As for a record, one sentence for
 * a list that does not exist and one this person may not read (KF-ADR-0044 decision 6).
 */
export default function WorkListNotFound() {
  return (
    <StatusPage title="Work list not found" sentence="That list doesn’t exist or you can’t see it.">
      <Link href="/work" className="kf-button kf-button-primary">
        All work lists
      </Link>
    </StatusPage>
  );
}
