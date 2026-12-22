/**
 * A record page's failures, as the person sees them: a malformed, unknown or withheld id is "not
 * found" (Next's 404), anything else reaches the error page unchanged, and no tab title carries an
 * id. These pin the mapping; whether the 404 reaches the browser as a status is e2e/browser.test.mjs.
 */

import { redirect } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { isRecordId, readRecord, recordFailure, recordMetadata } from './record-read';

const ID = '01900000-0000-7000-8000-0000000000aa';

/** What `notFound()` throws: Next answers 404 for exactly this digest. */
function isNotFound(error: unknown): boolean {
  return (error as { digest?: unknown } | null)?.digest === 'NEXT_HTTP_ERROR_FALLBACK;404';
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

const api = (status: number, code: string, message = 'raw API words') =>
  new ApiError(status, code, message, undefined);

describe('a record id', () => {
  it.each([ID, ID.toUpperCase(), '01a29c5d-0000-4000-8000-000000000001'])('accepts %s', (id) => {
    expect(isRecordId(id)).toBe(true);
  });

  it.each([
    'not-an-id',
    '',
    'document-constitution',
    `{${ID}}`,
    `${ID}x`,
    ID.replaceAll('-', ''),
    `${ID}/history`,
  ])('refuses %j before anything reaches the API', (id) => {
    expect(isRecordId(id)).toBe(false);
  });
});

describe('what a failed read means', () => {
  it.each([
    [404, 'not_found'],
    [403, 'forbidden'],
  ])('%i %s: the record does not exist or this person cannot see it', (status, code) => {
    expect(recordFailure(api(status, code))).toBe('unavailable');
  });

  it.each([
    [400, 'projection_refused'],
    [401, 'unidentified'],
    [409, 'master_record_stale'],
    [413, 'projection_refused'],
    [500, 'internal_error'],
    [502, 'invalid_api_response'],
    [503, 'attestor_unavailable'],
  ])('%i %s: a failure for the error page, not "not found"', (status, code) => {
    expect(recordFailure(api(status, code))).toBe('failed');
  });

  it('treats anything that is not an API answer as a failure', () => {
    expect(recordFailure(new TypeError('fetch failed'))).toBe('failed');
    expect(recordFailure(undefined)).toBe('failed');
  });
});

describe('reading the record a page names', () => {
  it('answers 404 for a malformed id without calling the API', async () => {
    const read = vi.fn(() => Promise.resolve('record'));
    expect(isNotFound(await rejection(readRecord('not-an-id', read)))).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([404, 403])('answers 404 when the API says %i', async (status) => {
    const error = await rejection(readRecord(ID, () => Promise.reject(api(status, 'not_found'))));
    expect(isNotFound(error)).toBe(true);
  });

  it('passes any other failure on unchanged, for error.tsx', async () => {
    const fault = api(500, 'internal_error');
    expect(await rejection(readRecord(ID, () => Promise.reject(fault)))).toBe(fault);
    const unreachable = new TypeError('fetch failed');
    expect(await rejection(readRecord(ID, () => Promise.reject(unreachable)))).toBe(unreachable);
  });

  it('passes a sign-in redirect on unchanged', async () => {
    const error = await rejection(
      readRecord(ID, () => Promise.resolve().then(() => redirect('/auth/login'))),
    );
    expect(isNotFound(error)).toBe(false);
    expect(String((error as { digest?: unknown }).digest)).toMatch(/^NEXT_REDIRECT;/);
  });

  it('returns what was read', async () => {
    await expect(readRecord(ID, () => Promise.resolve('record'))).resolves.toBe('record');
  });
});

describe('a record page tab title', () => {
  it("is the record's own title", async () => {
    await expect(recordMetadata('Record', () => Promise.resolve('Pump P-101'))).resolves.toEqual({
      title: 'Pump P-101',
    });
  });

  it.each([undefined, '', '   '])(
    'falls back to the plain word for %j, never the id',
    async (own) => {
      await expect(recordMetadata('Record', () => Promise.resolve(own))).resolves.toEqual({
        title: 'Record',
      });
    },
  );

  it('falls back when the read failed, and leaves the failure to the page', async () => {
    await expect(
      recordMetadata('Document', () => Promise.reject(api(500, 'internal_error'))),
    ).resolves.toEqual({ title: 'Document' });
  });

  it('lets a not-found through, for Next to answer 404', async () => {
    const error = await rejection(
      recordMetadata('Record', () => readRecord('not-an-id', () => Promise.resolve('x'))),
    );
    expect(isNotFound(error)).toBe(true);
  });
});
