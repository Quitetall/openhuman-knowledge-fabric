import type { Tx } from '@kf/database';

/**
 * Each history event with `actor_name`: the title of the actor's own record, read under the
 * reader's row security, or null where the reader may not read that record.
 *
 * A page writes history as sentences ("Audrey Lescure identified it") and shows no identifier
 * unless asked (SAS §24B). The name is read in the transaction that already holds the reader's
 * context, so it discloses nothing the reader could not open themselves: an actor whose record is
 * above the reader's ceiling or in another organization stays unnamed. One query for the distinct
 * actors, not one per event. The audit chain's own columns are unchanged. Shared by the Object
 * View's history facet and `GET /objects/:id/history`, so every record page names actors alike.
 */
export async function withActorNames(
  tx: Tx,
  events: readonly Record<string, unknown>[],
): Promise<readonly Record<string, unknown>[]> {
  const actors = [
    ...new Set(
      events.map((event) => event['actor_id']).filter((id): id is string => typeof id === 'string'),
    ),
  ];
  const rows =
    actors.length === 0
      ? []
      : await tx.query<{ id: string; title: string | null }>(
          `select /* object-view.actor-names */ id, title
             from core.object where id = any($1::uuid[])`,
          [actors],
        );
  const names = new Map(rows.map((row) => [row.id, row.title]));
  return events.map((event) => ({
    ...event,
    actor_name: names.get(String(event['actor_id'])) ?? null,
  }));
}
