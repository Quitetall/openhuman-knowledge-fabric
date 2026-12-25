'use server';

import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { ApiError } from '../../../lib/api';
import {
  getNotificationSettings,
  sendTestPush,
  setNotificationPreference,
  setPushDestination,
} from '../../../lib/api/notifications';
import { webCaller } from '../../../lib/session';
import { addressRefusal, testFailure } from './words';

/**
 * The person's own notification gestures. Each answer comes back to the page as words in the
 * query; the phone address never does (it is the capability to read their notifications), and is
 * never logged here.
 *
 *   connectPhone   one test message to the address; only when it is accepted is the address set
 *   disconnectPhone  no address: urgent items reach the person in the daily email
 *   saveChoices    the daily email on or off, the urgent push on or off
 */

const PAGE = '/settings/notifications';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function back(outcome: { done: string } | { refused: string }, anchor = ''): never {
  redirect(`${PAGE}?${new URLSearchParams(outcome).toString()}${anchor}`);
}

export async function connectPhone(form: FormData): Promise<void> {
  const caller = await webCaller(PAGE);
  const destination = text(form, 'destination');
  if (destination === '') back({ refused: 'Paste the address from the ntfy app first.' }, '#phone');
  const servers = await getNotificationSettings(caller)
    .then((settings) => settings.pushServers)
    .catch(() => [] as readonly string[]);
  try {
    await sendTestPush(caller, destination);
  } catch (error: unknown) {
    if (error instanceof ApiError) {
      back({ refused: testFailure(error.code, error.message, servers) }, '#phone');
    }
    throw error;
  }
  try {
    await setPushDestination(caller, destination);
  } catch (error: unknown) {
    if (error instanceof ApiError && error.code === 'invalid_destination') {
      back({ refused: addressRefusal(error.message, servers) }, '#phone');
    }
    if (error instanceof ApiError && error.isRefusal) {
      back({ refused: testFailure(error.code, error.message, servers) }, '#phone');
    }
    throw error;
  }
  back(
    {
      done: 'Your phone is connected, and a test notification was sent to it. If it did not arrive, check that the ntfy app is subscribed to the same topic.',
    },
    '#phone',
  );
}

export async function disconnectPhone(): Promise<void> {
  const caller = await webCaller(PAGE);
  try {
    await setPushDestination(caller, null);
  } catch (error: unknown) {
    if (error instanceof ApiError && error.isRefusal) {
      back({ refused: testFailure(error.code, error.message, []) }, '#phone');
    }
    throw error;
  }
  back(
    { done: 'Your phone is disconnected. Urgent items now reach you in the daily email.' },
    '#phone',
  );
}

export async function saveChoices(form: FormData): Promise<void> {
  const caller = await webCaller(PAGE);
  const digest = text(form, 'digest') === 'off' ? 'off' : 'daily';
  const push = text(form, 'push') === 'off' ? 'off' : 'urgent';
  try {
    await setNotificationPreference(caller, { digest, push, idempotencyKey: randomUUID() });
  } catch (error: unknown) {
    if (error instanceof ApiError && error.isRefusal) {
      back({
        refused:
          error.code === 'forbidden' || error.message.includes('KF-NOTIFY-001')
            ? 'Only you can change how you are told. An assistant acting for you cannot.'
            : 'Your choices could not be saved. Try again in a minute.',
      });
    }
    throw error;
  }
  back({ done: 'Saved.' });
}
