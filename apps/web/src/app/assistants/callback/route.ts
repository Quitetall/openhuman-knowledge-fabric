import { NextResponse, type NextRequest } from 'next/server';
import {
  ASSISTANT_TRANSACTION_COOKIE,
  ASSISTANT_TRANSACTION_PATH,
  NEW_CONNECTION_COOKIE,
  NEW_CONNECTION_LIFETIME_SECONDS,
  openAssistantTransaction,
  openWebSession,
  publicUrl,
  sealNewConnection,
  SESSION_COOKIE,
} from '../../../lib/auth';
import { loadAssistantConfig } from '../../../lib/assistants/config';
import {
  AssistantServiceError,
  assistantRedirectUri,
  createConnection,
  renewConnections,
} from '../../../lib/assistants/manage';
import { dogfoodConfig } from '../../../lib/session';

export const dynamic = 'force-dynamic';

function cleared(response: NextResponse): NextResponse {
  response.cookies.set(ASSISTANT_TRANSACTION_COOKIE, '', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: ASSISTANT_TRANSACTION_PATH,
    expires: new Date(0),
  });
  return response;
}

function back(request: NextRequest, key: 'refused' | 'done', words: string): NextResponse {
  const url = publicUrl(request, '/assistants');
  url.searchParams.set(key, words);
  return cleared(NextResponse.redirect(url));
}

/**
 * `GET /assistants/callback`: the realm sends the person back with a code for the hosted MCP
 * server's client. The web application holds no secret for that client: it hands the code and its
 * verifier to kf-mcp with the person's own access token, and kf-mcp redeems it, checks the grant is
 * this person's and offline, and the context is theirs, and returns the connection token once
 * (KF-ADR-0047 decisions 1 and 2). The token is shown on the next page view only.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  let config;
  let assistants;
  try {
    config = dogfoodConfig();
    assistants = loadAssistantConfig();
  } catch {
    return back(request, 'refused', 'This Knowledge Fabric is not set up to connect assistants.');
  }
  if (assistants === undefined) {
    return back(request, 'refused', 'This Knowledge Fabric does not offer assistant connections.');
  }
  const transaction = await openAssistantTransaction(
    request.cookies.get(ASSISTANT_TRANSACTION_COOKIE)?.value,
    config.sessionKey,
  );
  if (transaction === undefined) {
    return back(
      request,
      'refused',
      'That took too long, or was started in another browser. Start again.',
    );
  }
  const params = request.nextUrl.searchParams;
  if (params.get('state') !== transaction.state) {
    return back(
      request,
      'refused',
      'That sign-in step was not the one this page started. Start again.',
    );
  }
  if (params.get('error') !== null) {
    return back(request, 'refused', 'The sign-in service did not allow the connection.');
  }
  const session = await openWebSession(
    request.cookies.get(SESSION_COOKIE)?.value,
    config.sessionKey,
  );
  if (session === undefined || session.subject !== transaction.subject) {
    return cleared(NextResponse.redirect(publicUrl(request, '/auth/login?next=%2Fassistants')));
  }
  const grant = {
    code: params.get('code') ?? '',
    codeVerifier: transaction.verifier,
    redirectUri: assistantRedirectUri(config.redirectUri),
  };
  try {
    if (transaction.intent === 'renew') {
      const renewed = await renewConnections(assistants, session.accessToken, grant);
      return back(
        request,
        'done',
        `Renewed. Your connections work until ${renewed.expiresAt.slice(0, 10)} if used, with nothing to change in your assistant.`,
      );
    }
    const made = await createConnection(assistants, session.accessToken, {
      ...grant,
      name: transaction.name,
      context: transaction.context,
    });
    const response = back(request, 'done', `Connection “${made.connection.name}” made.`);
    const nowSeconds = Math.floor(Date.now() / 1000);
    response.cookies.set(
      NEW_CONNECTION_COOKIE,
      await sealNewConnection(
        {
          subject: session.subject,
          connectionId: made.connection.id,
          name: made.connection.name,
          token: made.token,
        },
        nowSeconds,
        config.sessionKey,
      ),
      {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        expires: new Date((nowSeconds + NEW_CONNECTION_LIFETIME_SECONDS) * 1000),
      },
    );
    return response;
  } catch (error: unknown) {
    if (error instanceof AssistantServiceError) return back(request, 'refused', error.message);
    return back(request, 'refused', 'The connection could not be made. Try again.');
  }
}
