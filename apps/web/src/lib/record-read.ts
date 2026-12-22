/**
 * Reading the one record a page's address names, and what a failed read means to the person.
 *
 * A record page (`/objects/:id`, `/documents/:id`, `/projects/:id`) has one input: the id in its
 * address. The API answers every "no" about that id alike — an unknown id and one this reader may
 * not see are both `404 not_found`, so nobody learns that a record exists for somebody else — and
 * the page says the same one thing: that record doesn't exist or you can't see it, with HTTP 404.
 * Every other failure (the API down, a fault, a reply that broke its contract) is the error
 * page's to report, and it never repeats what the API said.
 *
 * An id that is not a UUID never reaches the API. Until 2026-12-22 it did: the Object View
 * answered `400 projection_refused`, and the page printed the projection engine's own words,
 * "projection object_view parameter 'object_id': expected a uuid", with HTTP 200.
 *
 * The 404 is a real status only while nothing above the page has started the response. A
 * `loading.tsx` above a record page puts it under a Suspense boundary: the response streams with
 * `200` before the read finishes, and `notFound()` can then only render the not-found page under
 * that `200` (Next's streaming contract, node_modules/next/dist/docs/01-app/02-guides/streaming.md
 * "The HTTP contract"). That is why a missing document answered 200 before 2026-12-22, and why
 * record pages have no `loading.tsx` and the app has none at its root.
 */

import type { Metadata } from 'next';
import { notFound, unstable_rethrow } from 'next/navigation';
import { ApiError } from './api';

/** The id shape the API's projection engine accepts for an object (packages/projections). */
const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRecordId(value: string): boolean {
  return RECORD_ID.test(value);
}

/**
 * `unavailable`: the record doesn't exist or this person can't see it — shown as not found.
 * `failed`: anything else — shown by the error page.
 */
export type RecordFailure = 'unavailable' | 'failed';

export function recordFailure(error: unknown): RecordFailure {
  if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
    return 'unavailable';
  }
  return 'failed';
}

/**
 * Run `read` for the record `id` names. A malformed id, or a read the API answers with
 * "not found" or "not yours", ends in `notFound()`; any other failure is thrown on unchanged.
 */
export async function readRecord<T>(id: string, read: () => Promise<T>): Promise<T> {
  if (!isRecordId(id)) notFound();
  try {
    return await read();
  } catch (error: unknown) {
    if (recordFailure(error) === 'unavailable') notFound();
    throw error;
  }
}

/**
 * A record page's tab title: the record's own title, or `fallback` — a plain word such as
 * "Document" — and never its id. `title` should be the page's own read wrapped in React `cache`,
 * so the title costs no second request. A not-found or sign-in redirect from that read is
 * rethrown for Next to answer; any other failure leaves the fallback, and the page reports it.
 */
export async function recordMetadata(
  fallback: string,
  title: () => Promise<string | undefined>,
): Promise<Metadata> {
  try {
    const own = (await title())?.trim();
    return { title: own === undefined || own === '' ? fallback : own };
  } catch (error: unknown) {
    unstable_rethrow(error);
    return { title: fallback };
  }
}
