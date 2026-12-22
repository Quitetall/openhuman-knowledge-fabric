import { redirect } from 'next/navigation';
import { describe, expect, it } from 'vitest';
import { ApiError, type Caller } from '../../../lib/api';
import type { Dashboard } from '../../../lib/api/experience';
import { dashboardFor } from './load';

const CALLER = {} as Caller;
const DASHBOARD = { layout: [], panels: [] } as unknown as Dashboard;

describe("Home's dashboard", () => {
  it('is what the API returned', async () => {
    await expect(dashboardFor(CALLER, () => Promise.resolve(DASHBOARD))).resolves.toBe(DASHBOARD);
  });

  it.each([
    new ApiError(500, 'internal_error', 'raw API words', undefined),
    new ApiError(
      502,
      'invalid_api_response',
      'API response did not match its contract.',
      undefined,
    ),
    new TypeError('fetch failed'),
  ])('is `failed`, not a crash, when the read fails (%s)', async (error) => {
    await expect(dashboardFor(CALLER, () => Promise.reject(error))).resolves.toBe('failed');
  });

  it('still lets a sign-in redirect through', async () => {
    await expect(
      dashboardFor(CALLER, () => Promise.resolve().then(() => redirect('/auth/login?next=/'))),
    ).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;/) });
  });
});
