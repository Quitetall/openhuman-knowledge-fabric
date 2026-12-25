import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { ApiError, getDocumentDownload } from '../../../lib/api';
import { publicOrigin } from '../../../lib/auth/origin';
import { parseReadCursor, readCursorCookie } from '../../../lib/read-cursor';
import { webCaller } from '../../../lib/session';
import { safeDownloadResponse } from '../../documents/download-proxy';

const FORMATS = new Set(['markdown', 'pdf']);
const REFUSALS = new Set(['busy', 'too_large', 'not_compiled', 'pdf_failed']);

/**
 * The master document as one file (KF-ADR-0045 decision 7): `?format=markdown|pdf`, nothing
 * else forwarded. The links in the file point below this deployment's configured origin, and the
 * reader's own cursor marks what changed since they last read, as on the page. A refusal comes
 * back to the page as a notice rather than as a bare error.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const params = request.nextUrl.searchParams;
  const format = params.getAll('format').length === 1 ? params.get('format') : null;
  const origin = publicOrigin(request);
  const back = (code: string) =>
    Response.redirect(new URL(`/master-document?export=${code}`, origin), 303);
  if (format === null || !FORMATS.has(format)) return back('format');
  const caller = await webCaller('/master-document');
  const since = parseReadCursor((await cookies()).get(readCursorCookie(caller))?.value);
  const query = new URLSearchParams({ format, base: origin });
  if (since !== undefined) query.set('since', since);
  try {
    return safeDownloadResponse(
      await getDocumentDownload(`/master-document/export?${query.toString()}`, caller),
    );
  } catch (error: unknown) {
    if (error instanceof ApiError) return back(REFUSALS.has(error.code) ? error.code : 'failed');
    throw error;
  }
}
