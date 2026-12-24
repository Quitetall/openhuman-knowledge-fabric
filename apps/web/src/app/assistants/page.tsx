import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { classificationWords, NEW_CONNECTION_COOKIE, openNewConnection } from '../../lib/auth';
import { AssistantConfigRefused, loadAssistantConfig } from '../../lib/assistants/config';
import {
  AssistantServiceError,
  listConnections,
  MAX_CONNECTION_NAME,
  type ConnectionRow,
} from '../../lib/assistants/manage';
import { claudeCodeCommand, claudeDesktopConfigText } from '../../lib/assistants/setup';
import { formatDateTime } from '../../lib/date-time';
import { currentWebSession, dogfoodConfig, webCaller } from '../../lib/session';
import { revoke } from './actions';
import { NewConnection } from './new-connection';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Connect an assistant' };

const STATUS_WORDS: Record<ConnectionRow['status'], string> = {
  live: 'Working',
  revoked: 'Revoked',
  expired: 'Expired: renew below',
};

function when(iso: string | null): string {
  return iso === null ? 'Never' : formatDateTime(iso);
}

/**
 * `/assistants`: connect Claude (or another MCP client) on your own computer to Knowledge Fabric
 * (KF-ADR-0047). You name the connection, sign-in confirms it is you, and you get a connection
 * token, shown once, with the exact Claude Code command and Claude Desktop configuration. Your
 * connections are listed with when each was made, last used and expires, and each can be revoked:
 * a revoked token is refused on its next request.
 *
 * A connection acts as you, in the organization, assignment and level you are working in now, and
 * never beyond what you may do: Knowledge Fabric's API decides every request as it decides yours.
 */
export default async function AssistantsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const caller = await webCaller('/assistants');
  const params = await searchParams;
  const done = typeof params['done'] === 'string' ? params['done'] : undefined;
  const refused = typeof params['refused'] === 'string' ? params['refused'] : undefined;
  let config;
  let configProblem: string | undefined;
  try {
    config = loadAssistantConfig();
  } catch (error: unknown) {
    configProblem = error instanceof AssistantConfigRefused ? error.message : 'unreadable settings';
  }
  let connections: ConnectionRow[] | undefined;
  let serviceProblem: string | undefined;
  if (config !== undefined && caller.authentication === 'oidc') {
    try {
      connections = await listConnections(config, caller.bearerToken);
    } catch (error: unknown) {
      serviceProblem =
        error instanceof AssistantServiceError
          ? error.message
          : 'The assistant service did not answer.';
    }
  }
  const session = await currentWebSession();
  let fresh;
  if (session !== undefined && config !== undefined) {
    fresh = await openNewConnection(
      (await cookies()).get(NEW_CONNECTION_COOKIE)?.value,
      dogfoodConfig().sessionKey,
      session.subject,
    );
  }
  const live = connections?.filter((c) => c.status !== 'revoked') ?? [];
  const renewable = live.length > 0;
  return (
    <main className="kf-page kf-page-narrow" data-assistants="">
      <h1 className="kf-title">Connect an assistant</h1>
      <p className="kf-lede">
        Let Claude on your own computer read and work in Knowledge Fabric for you. It sees only what
        you may see and can do only what you may do; everything it does is recorded as yours, made
        through the assistant.
      </p>
      {done === undefined ? null : (
        <p role="status" className="kf-notice kf-outcome">
          {done}
        </p>
      )}
      {refused === undefined ? null : (
        <p role="alert" className="kf-notice kf-outcome">
          Not done: {refused}
        </p>
      )}
      {config === undefined ? (
        <p className="kf-notice" data-assistants-off="">
          {configProblem === undefined
            ? 'This Knowledge Fabric does not offer assistant connections. Ask the person who runs it.'
            : `Assistant connections are not set up correctly here (${configProblem}). Ask the person who runs it.`}
        </p>
      ) : (
        <>
          {fresh === undefined ? null : (
            <NewConnection
              name={fresh.name}
              token={fresh.token}
              claudeCode={claudeCodeCommand(config.publicUrl, fresh.token)}
              claudeDesktop={claudeDesktopConfigText(config.publicUrl, fresh.token)}
            />
          )}
          <section aria-labelledby="make">
            <h2 id="make">Make a connection</h2>
            <p>
              Name it after where you will use it. It works as you, in{' '}
              {caller.authentication === 'oidc'
                ? `your current role, at most at “${classificationWords(caller.maxClassification)}”`
                : 'your current role'}
              . To connect in another role, switch role first.
            </p>
            <form method="post" action="/assistants/connect" data-connect-form="">
              <input type="hidden" name="intent" value="create" />
              <label className="kf-work-field">
                <span>Name</span>
                <input
                  name="name"
                  className="kf-control"
                  required
                  maxLength={MAX_CONNECTION_NAME}
                  placeholder="Claude on my laptop"
                  autoComplete="off"
                />
              </label>
              <button type="submit" className="kf-button kf-button-primary">
                Make connection token
              </button>
            </form>
            <p className="kf-footnote">
              Assistants reach Knowledge Fabric at <code>{config.publicUrl.toString()}</code>.
              Claude on the web (claude.ai) cannot: its connectors run in Anthropic’s cloud, outside
              this private network. Use Claude Code or Claude Desktop on a computer on this network.
            </p>
          </section>
          <section aria-labelledby="yours">
            <h2 id="yours">Your connections</h2>
            {serviceProblem === undefined ? null : (
              <p role="alert" className="kf-notice">
                {serviceProblem}
              </p>
            )}
            {connections === undefined || connections.length === 0 ? (
              <p>{serviceProblem === undefined ? 'You have no connections yet.' : null}</p>
            ) : (
              <div className="kf-table-scroll">
                <table className="kf-table" data-connections="">
                  <thead>
                    <tr>
                      <th scope="col">Name</th>
                      <th scope="col">Made</th>
                      <th scope="col">Last used</th>
                      <th scope="col">Expires</th>
                      <th scope="col">State</th>
                      <th scope="col">
                        <span className="kf-sr-only">Revoke</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {connections.map((c) => (
                      <tr key={c.id} data-connection={c.id} data-connection-status={c.status}>
                        <td>{c.name}</td>
                        <td>{when(c.createdAt)}</td>
                        <td data-last-used={c.lastUsedAt ?? ''}>{when(c.lastUsedAt)}</td>
                        <td>{c.status === 'revoked' ? '—' : when(c.expiresAt)}</td>
                        <td>{STATUS_WORDS[c.status]}</td>
                        <td>
                          {c.status === 'revoked' ? null : (
                            <form action={revoke}>
                              <input type="hidden" name="connectionId" value={c.id} />
                              <input type="hidden" name="name" value={c.name} />
                              <button
                                type="submit"
                                className="kf-button kf-button-small"
                                data-revoke={c.id}
                              >
                                Revoke
                              </button>
                            </form>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {renewable ? (
              <form method="post" action="/assistants/connect" data-renew-form="">
                <input type="hidden" name="intent" value="renew" />
                <p>
                  A connection lapses when it goes unused for a few days, and in any case some days
                  after the sign-in that made it; this Knowledge Fabric’s sign-in settings decide
                  how long. Renewing keeps every token, so nothing changes in your assistant. If
                  renewing is refused, sign out, sign in again, and renew.
                </p>
                <button type="submit" className="kf-button">
                  Renew my connections
                </button>
              </form>
            ) : null}
          </section>
        </>
      )}
    </main>
  );
}
