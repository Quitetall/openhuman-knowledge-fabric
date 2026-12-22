import { unstable_rethrow } from 'next/navigation';
import type { Caller } from '../../../lib/api';
import { getDashboard, type Dashboard } from '../../../lib/api/experience';

/**
 * Home's dashboard, or `failed`. Home is where everyone lands, so a dashboard the API could not
 * serve is one sentence on the page, with the ask box above it still working, rather than an
 * error page. A sign-in redirect is still Next's to perform.
 */
export async function dashboardFor(
  caller: Caller,
  read: (caller: Caller) => Promise<Dashboard> = getDashboard,
): Promise<Dashboard | 'failed'> {
  try {
    return await read(caller);
  } catch (error: unknown) {
    unstable_rethrow(error);
    return 'failed';
  }
}
