import { createHash, randomBytes } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import {
  ASSISTANT_TRANSACTION_COOKIE,
  ASSISTANT_TRANSACTION_PATH,
  openWebSession,
  fromOwnPages,
  publicUrl,
  sealAssistantTransaction,
  SESSION_COOKIE,
} from '../../../lib/auth';
import { loadAssistantConfig } from '../../../lib/assistants/config';
import { assistantRedirectUri, connectionName } from '../../../lib/assistants/manage';
import { discoverOidc } from '../../../lib/oidc';
import { dogfoodConfig } from '../../../lib/session';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 2_048;

function back(request: NextRequest, refused: string): NextResponse {
  const url = publicUrl(request, '/assistants');
  url.searchParams.set('refused', refused);
  return NextResponse.redirect(url, 303);
}

/**
 * `POST /assistants/connect`: start connecting an assistant, or renewing the person's connections
 * (KF-ADR-0047 decision 1). The person is sent to the realm's authorization endpoint for the
 * hosted MCP server's own client, asking for `offline_access`; their sign-in session makes that a
 * redirect. The request — its PKCE verifier, the name, the person, the context they are in now —
 * is sealed into a cookie for the callback, which is the only place it is finished.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  let config;
  let assistants;
  try {
    config = dogfoodConfig();
    assistants = loadAssistantConfig();
  } catch {
    return back(request, 'This Knowledge Fabric is not set up to connect assistants.');
  }
  if (assistants === undefined) {
    return back(request, 'This Knowledge Fabric does not offer assistant connections.');
  }
  if (!fromOwnPages(request)) {
    return NextResponse.json({ error: 'cross_origin_connect_refused' }, { status: 403 });
  }
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'connect_request_too_large' }, { status: 413 });
  }
  const session = await openWebSession(
    request.cookies.get(SESSION_COOKIE)?.value,
    config.sessionKey,
  );
  if (session === undefined) {
    return NextResponse.redirect(publicUrl(request, '/auth/login?next=%2Fassistants'), 303);
  }
  if (session.context === undefined) {
    return NextResponse.redirect(publicUrl(request, '/session/select?next=%2Fassistants'), 303);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return back(request, 'The form did not arrive whole; try again.');
  }
  const intent = form.get('intent') === 'renew' ? 'renew' : 'create';
  const name = intent === 'renew' ? 'renewal' : connectionName(form.get('name'));
  if (name === undefined) {
    return back(
      request,
      'Give the connection a name of 1 to 80 characters, such as “Claude on my laptop”.',
    );
  }
  let metadata;
  try {
    metadata = await discoverOidc(config);
  } catch {
    return back(request, 'The sign-in service did not answer; try again in a minute.');
  }
  const verifier = randomBytes(32).toString('base64url');
  const nowSeconds = Math.floor(Date.now() / 1000);
  const transaction = {
    state: randomBytes(32).toString('base64url'),
    verifier,
    intent,
    subject: session.subject,
    name,
    context: session.context,
    expiresAt: nowSeconds + 10 * 60,
  } as const;
  const authorize = new URL(metadata.authorizationEndpoint);
  authorize.search = new URLSearchParams({
    response_type: 'code',
    client_id: assistants.clientId,
    redirect_uri: assistantRedirectUri(config.redirectUri),
    scope: 'offline_access',
    state: transaction.state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  const response = NextResponse.redirect(authorize, 303);
  response.cookies.set(
    ASSISTANT_TRANSACTION_COOKIE,
    await sealAssistantTransaction(transaction, config.sessionKey),
    {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: ASSISTANT_TRANSACTION_PATH,
      expires: new Date(transaction.expiresAt * 1000),
    },
  );
  return response;
}
