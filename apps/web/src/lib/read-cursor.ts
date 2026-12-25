import { createHash } from 'node:crypto';

/**
 * "Since you last read" (KF-ADR-0045 decision 6) is an instant the reader's own browser keeps:
 * one cookie per person and organization, so another person on the same browser, or the same
 * person in another organization, has a cursor of their own. The server keeps no record of who
 * read what; the cookie is sent to the API only as `?since=`.
 *
 * The cookie's name carries a digest of the person and organization, not either id, so the name
 * says nothing about who signed in.
 */
export function readCursorCookie(caller: {
  readonly actorId: string;
  readonly organizationId: string;
}): string {
  const digest = createHash('sha256')
    .update(`kf-master-document-read-v1\0${caller.actorId}\0${caller.organizationId}`)
    .digest('hex')
    .slice(0, 20);
  return `kf-md-read-${digest}`;
}

/** A year: a cursor older than that marks nearly everything, which is still right. */
export const READ_CURSOR_MAX_AGE = 60 * 60 * 24 * 365;

/** An instant as the API accepts one: ISO 8601, not before 2000, not ahead of this clock. */
export function parseReadCursor(value: unknown, now: number = Date.now()): string | undefined {
  if (typeof value !== 'string' || value.length > 40) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}T[0-9:.]+(Z|[+-]\d{2}:\d{2})$/.test(value)) return undefined;
  const at = Date.parse(value);
  if (!Number.isFinite(at) || at < Date.UTC(2000, 0, 1) || at > now + 5 * 60_000) return undefined;
  return new Date(at).toISOString();
}
