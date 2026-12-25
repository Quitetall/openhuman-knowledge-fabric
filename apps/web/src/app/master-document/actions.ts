'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ApiError } from '../../lib/api';
import { compileMasterRecord } from '../../lib/api/experience';
import { parseReadCursor, READ_CURSOR_MAX_AGE, readCursorCookie } from '../../lib/read-cursor';
import { webCaller } from '../../lib/session';

/**
 * "Compile now": `POST /master-record/compile`, an act recorded as the person. The key arrives
 * with the form, formed once when the page was rendered, so a double submit replays rather than
 * compiling twice.
 */
export async function compileNow(form: FormData): Promise<void> {
  const key = form.get('idempotencyKey');
  const caller = await webCaller('/master-document');
  let outcome = 'compiled';
  try {
    const result = await compileMasterRecord(
      caller,
      typeof key === 'string' && key.length >= 8 ? key : undefined,
    );
    // A reuse of the claim already latest changed nothing. A reuse of an earlier claim did: the
    // corpus returned to it, and the document was put together again now (SAS §58).
    if (result.unchanged) outcome = 'unchanged';
  } catch (error: unknown) {
    if (!(error instanceof ApiError && error.isRefusal)) throw error;
    outcome = 'refused';
  }
  redirect(`/master-document?compiled=${outcome}`);
}

/**
 * "Mark as read": the reader's cursor moves to the instant of the reading they were shown, sent
 * with the form, so what changed after it was rendered is still marked next time. A first visit
 * sends it by itself (`StartReading`), and only when there is no cursor yet.
 */
export async function markRead(form: FormData): Promise<void> {
  const caller = await webCaller('/master-document');
  const at = parseReadCursor(form.get('asOf'));
  const jar = await cookies();
  const name = readCursorCookie(caller);
  const first = form.get('first') === '1';
  if (at !== undefined && !(first && parseReadCursor(jar.get(name)?.value) !== undefined)) {
    jar.set(name, at, {
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
      path: '/master-document',
      maxAge: READ_CURSOR_MAX_AGE,
    });
  }
  if (!first) redirect('/master-document?read=1');
}
