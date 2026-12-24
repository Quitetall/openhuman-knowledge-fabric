'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { NEW_CONNECTION_COOKIE } from '../../lib/auth';
import { loadAssistantConfig } from '../../lib/assistants/config';
import { AssistantServiceError, revokeConnection } from '../../lib/assistants/manage';
import { currentWebSession, webCaller } from '../../lib/session';

/**
 * Revoke one of the signed-in person's connections. kf-mcp checks it is theirs (the access token
 * names them) and refuses the token on its very next request (KF-ADR-0047 decision 5).
 */
export async function revoke(form: FormData): Promise<void> {
  const caller = await webCaller('/assistants');
  const id = form.get('connectionId');
  const name = form.get('name');
  const config = loadAssistantConfig();
  if (config === undefined || typeof id !== 'string' || caller.authentication !== 'oidc') {
    redirect('/assistants?refused=Nothing+was+revoked.');
  }
  try {
    await revokeConnection(config, caller.bearerToken, id);
  } catch (error: unknown) {
    if (error instanceof AssistantServiceError) {
      redirect(`/assistants?${new URLSearchParams({ refused: error.message }).toString()}`);
    }
    throw error;
  }
  const words = `Revoked${typeof name === 'string' && name !== '' ? ` “${name}”` : ''}. It stops working at once.`;
  redirect(`/assistants?${new URLSearchParams({ done: words }).toString()}`);
}

/** The new token has been shown: forget it, so it is never shown again. */
export async function forgetNewConnection(): Promise<void> {
  const session = await currentWebSession();
  if (session === undefined) return;
  (await cookies()).set(NEW_CONNECTION_COOKIE, '', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    expires: new Date(0),
  });
}
