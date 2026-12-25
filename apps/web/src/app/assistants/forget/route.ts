import { NextResponse, type NextRequest } from 'next/server';
import { NEW_CONNECTION_COOKIE, publicOrigin } from '../../../lib/auth';

/**
 * The new connection token has been drawn: forget the cookie that carried it, so a reload never
 * shows it again (KF-ADR-0047 decision 1). A route the panel fetches, not a server action: a
 * server action that sets a cookie makes Next.js render the page again, and that render, with
 * the cookie gone, took the token off the screen a moment after it appeared.
 */
export function POST(request: NextRequest): NextResponse {
  if (request.headers.get('origin') !== publicOrigin(request)) {
    return NextResponse.json({ error: 'cross_origin_refused' }, { status: 403 });
  }
  const response = new NextResponse(null, { status: 204 });
  response.cookies.set(NEW_CONNECTION_COOKIE, '', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    expires: new Date(0),
  });
  return response;
}
