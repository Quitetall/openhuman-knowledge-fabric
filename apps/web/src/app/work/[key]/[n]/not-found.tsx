import Link from 'next/link';
import { StatusPage } from '../../../components/status-page';

/** A work item address that names no item this person can see: one sentence for both. */
export default function WorkItemNotFound() {
  return (
    <StatusPage title="Work item not found" sentence="That item doesn’t exist or you can’t see it.">
      <Link href="/work" className="kf-button kf-button-primary">
        All work lists
      </Link>
    </StatusPage>
  );
}
