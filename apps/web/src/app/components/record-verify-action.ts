'use server';

import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { ApiError } from '../../lib/api';
import { verifyOne } from '../../lib/api/needs-you';
import { webCaller } from '../../lib/session';
import {
  ONE_CLICK_REASON,
  RECORD_ID,
  verifyRefusalKey,
  verifyReturnPath,
  type VerifyOutcomeKey,
} from './record-verify-outcome';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The record page's one-click Verify: Needs you's own act (`POST /needs-you/verify`), at the
 * version the page was read at, with the reason Needs you offers by default. The API and the
 * database decide; this only reports, in words, what they said.
 */
export async function verifyFromRecord(form: FormData): Promise<void> {
  const recordId = text(form, 'recordId');
  if (!RECORD_ID.test(recordId)) redirect('/');
  const back = verifyReturnPath(text(form, 'returnTo'), recordId);
  const caller = await webCaller(back);
  let outcome: VerifyOutcomeKey = 'done';
  try {
    await verifyOne(caller, {
      recordId,
      expectedVersion: Number(text(form, 'expectedVersion')),
      reason: ONE_CLICK_REASON,
      idempotencyKey: text(form, 'gestureId') || randomUUID(),
    });
  } catch (error: unknown) {
    if (!(error instanceof ApiError && error.isRefusal)) throw error;
    outcome = verifyRefusalKey(error);
  }
  redirect(`${back}?verify=${outcome}`);
}
