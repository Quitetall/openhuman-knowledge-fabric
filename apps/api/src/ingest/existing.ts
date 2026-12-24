/**
 * "Is this file already here?" — answered by its bytes, for the person asking, and for nobody else.
 *
 * A folder import is resumable because of this question. A person who imports a folder, loses the
 * connection at file 40 of 120 and imports the folder again must not get forty records twice; a
 * folder holding the same scan under two names must not hold it twice. Both callers ask with the
 * file's SHA-256 before anything is stored: `POST /ingest` when the body sets `skipIfPresent`, and
 * `kf ingest <folder>` on either path. A file whose exact bytes are already a record is answered
 * with that record and records nothing.
 *
 * WHO MAY BE TOLD. The lookup runs under the asker's own bound principal, so row security limits it
 * to their organization and clearance, and the read grant (ADR 0016) limits it to what they may
 * read. A record with the same bytes that they may not read is NOT named, and is not hinted at: the
 * file is added as a new record, exactly as it would be if that record did not exist. Telling them
 * "this is already here, but you can't see it" would disclose that someone holds that file.
 *
 * WHAT IT DOES NOT DO. It is a check before an act, not a lock: two people importing the same new
 * file at the same instant can both find nothing and both add it. That is two attributed acts, not
 * a lost one, and the next import finds either. Any version of a record counts — a file that was
 * once a record's content is "already here" even if the record has since been revised — and the
 * oldest such record readable is the one named.
 */

import { readGrantedSubset } from '@kf/authorization';
import { bindPrincipal, type Principal, type Tx } from '@kf/database';

/** At most this many same-digest records are checked against the read grant. */
const CANDIDATES = 20;

export interface ExistingArtifact {
  readonly artifactId: string;
  readonly title: string | null;
}

/**
 * The oldest artifact the bound principal may read whose bytes are `sha256`, or undefined. The
 * transaction must not be bound yet: this binds it as `principal`.
 */
export async function readableArtifactWithBytes(
  tx: Tx,
  principal: Principal,
  sha256: string,
): Promise<ExistingArtifact | undefined> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) return undefined;
  await bindPrincipal(tx, principal);
  const rows = await tx.query<{ id: string; title: string | null }>(
    `select /* ingest.existing-by-digest */ o.id::text as id, o.title
       from content.artifact_version v
       join core.object o on o.id = v.artifact_id
      where v.sha256 = $1
        and o.organization_id = $2
      group by o.id, o.title, o.created_at
      order by o.created_at, o.id
      limit ${String(CANDIDATES)}`,
    [sha256, principal.organizationId],
  );
  const readable = await readGrantedSubset(tx, principal, rows);
  const first = readable[0];
  return first === undefined ? undefined : { artifactId: first.id, title: first.title };
}
