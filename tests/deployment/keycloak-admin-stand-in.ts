/**
 * A stand-in for the parts of Keycloak 26.4's admin API that scripts/deploy/configure-google-idp
 * calls, as a `fetch`: realms, authentication flows and their executions and configs, realm
 * localization texts and identity-provider instances. It keeps state the way Keycloak does
 * (executions listed depth-first with a level and an index, a stored client secret answered as
 * `**********`), records every request, and can be told to echo a request body back in an error,
 * which is how a test proves a secret in a body never reaches the output.
 *
 * It is a stand-in, not a model: the live browser test (apps/web/e2e/google-sign-in-live.test.mjs)
 * runs the same script against a real Keycloak 26.4.7.
 */

export interface StandInRequest {
  readonly method: string;
  readonly path: string;
  readonly body: string;
}

interface Execution {
  id: string;
  requirement: string;
  authenticator?: string;
  flowId?: string;
  configId?: string;
  priority: number;
}

interface Flow {
  id: string;
  alias: string;
  description: string;
  providerId: string;
  topLevel: boolean;
  executions: Execution[];
}

const MASK = '**********';

export class KeycloakAdminStandIn {
  readonly requests: StandInRequest[] = [];
  readonly flows = new Map<string, Flow>();
  readonly configs = new Map<
    string,
    { id: string; alias: string; config: Record<string, string> }
  >();
  readonly localization = new Map<string, Record<string, string>>();
  readonly providers = new Map<string, Record<string, unknown>>();
  realm: Record<string, unknown>;
  /** When set, a POST or PUT to an identity provider fails with its body as the error message. */
  echoProviderErrors = false;
  #ids = 0;

  constructor(
    readonly password: string,
    realm: Record<string, unknown> = {},
  ) {
    this.realm = {
      realm: 'knowledge-fabric',
      enabled: true,
      firstBrokerLoginFlow: 'first broker login',
      ...realm,
    };
  }

  /** The writes it received: what a run that changes nothing must not send. */
  get writes(): StandInRequest[] {
    return this.requests.filter(
      (request) => request.method !== 'GET' && !request.path.startsWith('/realms/master/'),
    );
  }

  #id(): string {
    this.#ids += 1;
    return `00000000-0000-4000-8000-${String(this.#ids).padStart(12, '0')}`;
  }

  #flowByAlias(alias: string): Flow | undefined {
    return [...this.flows.values()].find((flow) => flow.alias === alias);
  }

  /** Seed a flow tree directly, as an operator's console edits would have left it. */
  seedFlow(
    tree: {
      alias: string;
      description?: string;
      providerId?: string;
      executions: readonly (
        | {
            requirement: string;
            authenticator: string;
            config?: { alias: string; config: Record<string, string> } | null;
          }
        | { requirement: string; flow: Parameters<KeycloakAdminStandIn['seedFlow']>[0] }
      )[];
    },
    topLevel = true,
  ): Flow {
    const flow: Flow = {
      id: this.#id(),
      alias: tree.alias,
      description: tree.description ?? '',
      providerId: tree.providerId ?? 'basic-flow',
      topLevel,
      executions: [],
    };
    this.flows.set(flow.id, flow);
    for (const [index, step] of tree.executions.entries()) {
      const execution: Execution = {
        id: this.#id(),
        requirement: step.requirement,
        priority: index,
      };
      if ('flow' in step) execution.flowId = this.seedFlow(step.flow, false).id;
      else {
        execution.authenticator = step.authenticator;
        if (step.config) {
          const id = this.#id();
          this.configs.set(id, { id, alias: step.config.alias, config: { ...step.config.config } });
          execution.configId = id;
        }
      }
      flow.executions.push(execution);
    }
    return flow;
  }

  #rows(flow: Flow, level = 0): Record<string, unknown>[] {
    return flow.executions.flatMap((execution, index) => {
      if (execution.flowId !== undefined) {
        const sub = this.flows.get(execution.flowId)!;
        return [
          {
            id: execution.id,
            requirement: execution.requirement,
            displayName: sub.alias,
            description: sub.description,
            authenticationFlow: true,
            providerId: sub.providerId,
            flowId: sub.id,
            level,
            index,
            priority: execution.priority,
          },
          ...this.#rows(sub, level + 1),
        ];
      }
      return [
        {
          id: execution.id,
          requirement: execution.requirement,
          displayName: execution.authenticator,
          providerId: execution.authenticator,
          authenticationFlow: false,
          level,
          index,
          priority: execution.priority,
          ...(execution.configId === undefined ? {} : { authenticationConfig: execution.configId }),
        },
      ];
    });
  }

  #execution(id: string): Execution | undefined {
    for (const flow of this.flows.values()) {
      const found = flow.executions.find((execution) => execution.id === id);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input : input.url,
    );
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : '';
    this.requests.push({ method, path: url.pathname, body });
    const reply = (status: number, json?: unknown, headers: Record<string, string> = {}) =>
      new Response(json === undefined ? null : JSON.stringify(json), {
        status,
        headers: { 'content-type': 'application/json', ...headers },
      });

    if (url.pathname === '/realms/master/protocol/openid-connect/token') {
      const form = new URLSearchParams(body);
      return form.get('password') === this.password && form.get('client_id') === 'admin-cli'
        ? reply(200, { access_token: 'stand-in-admin-token' })
        : reply(401, { error: 'invalid_grant' });
    }
    if (!url.pathname.startsWith('/admin/realms/knowledge-fabric')) return reply(404);
    const path = decodeURIComponent(url.pathname.slice('/admin/realms/knowledge-fabric'.length));
    const parsed = body === '' ? undefined : safeJson(body);

    if (path === '') {
      if (method === 'GET') return reply(200, this.realm);
      if (method === 'PUT') {
        this.realm = parsed as Record<string, unknown>;
        return reply(204);
      }
    }
    if (path === '/authentication/flows') {
      if (method === 'GET') {
        return reply(
          200,
          [...this.flows.values()]
            .filter((flow) => flow.topLevel)
            .map(({ id, alias, description, providerId, topLevel }) => ({
              id,
              alias,
              description,
              providerId,
              topLevel,
            })),
        );
      }
      if (method === 'POST') {
        const rep = parsed as { alias: string; description?: string; providerId?: string };
        if (this.#flowByAlias(rep.alias) !== undefined) return reply(409);
        this.seedFlow({ alias: rep.alias, description: rep.description ?? '', executions: [] });
        return reply(201);
      }
    }
    let match = /^\/authentication\/flows\/(.+)\/executions(\/execution|\/flow)?$/.exec(path);
    if (match !== null) {
      const flow = this.#flowByAlias(match[1]!);
      if (flow === undefined) return reply(404);
      if (method === 'GET' && match[2] === undefined) return reply(200, this.#rows(flow));
      if (method === 'PUT' && match[2] === undefined) {
        const rep = parsed as { id: string; requirement: string };
        const execution = this.#execution(rep.id);
        if (execution === undefined) return reply(404);
        execution.requirement = rep.requirement;
        return reply(204);
      }
      if (method === 'POST' && match[2] === '/execution') {
        const rep = parsed as { provider: string };
        flow.executions.push({
          id: this.#id(),
          requirement: 'DISABLED',
          authenticator: rep.provider,
          priority: flow.executions.length,
        });
        return reply(201);
      }
      if (method === 'POST' && match[2] === '/flow') {
        const rep = parsed as { alias: string; description?: string; type?: string };
        if (this.#flowByAlias(rep.alias) !== undefined) return reply(409);
        const sub = this.seedFlow(
          {
            alias: rep.alias,
            description: rep.description ?? '',
            providerId: rep.type ?? 'basic-flow',
            executions: [],
          },
          false,
        );
        flow.executions.push({
          id: this.#id(),
          requirement: 'DISABLED',
          flowId: sub.id,
          priority: flow.executions.length,
        });
        return reply(201);
      }
    }
    match = /^\/authentication\/executions\/([^/]+)\/config$/.exec(path);
    if (match !== null && method === 'POST') {
      const execution = this.#execution(match[1]!);
      if (execution === undefined) return reply(404);
      const rep = parsed as { alias: string; config: Record<string, string> };
      const id = this.#id();
      this.configs.set(id, { id, alias: rep.alias, config: { ...rep.config } });
      execution.configId = id;
      return reply(201);
    }
    match = /^\/authentication\/config\/([^/]+)$/.exec(path);
    if (match !== null && method === 'GET') {
      const config = this.configs.get(match[1]!);
      return config === undefined ? reply(404) : reply(200, config);
    }
    match = /^\/localization\/([^/]+)(?:\/(.+))?$/.exec(path);
    if (match !== null) {
      const locale = match[1]!;
      if (method === 'GET' && match[2] === undefined) {
        return reply(200, this.localization.get(locale) ?? {});
      }
      if (method === 'PUT' && match[2] !== undefined) {
        this.localization.set(locale, { ...this.localization.get(locale), [match[2]]: body });
        return reply(204);
      }
    }
    if (path === '/identity-provider/instances' && method === 'POST') {
      if (this.echoProviderErrors) return reply(400, { errorMessage: body });
      const rep = parsed as { alias: string };
      if (this.providers.has(rep.alias)) return reply(409);
      this.providers.set(rep.alias, { ...rep, internalId: this.#id() });
      return reply(201);
    }
    match = /^\/identity-provider\/instances\/([^/]+)$/.exec(path);
    if (match !== null) {
      const stored = this.providers.get(match[1]!);
      if (method === 'GET') {
        if (stored === undefined) return reply(404, { error: 'not found' });
        const config = { ...(stored['config'] as Record<string, string>) };
        if (config['clientSecret'] !== undefined) config['clientSecret'] = MASK;
        return reply(200, { ...stored, config });
      }
      if (method === 'PUT') {
        if (this.echoProviderErrors) return reply(400, { errorMessage: body });
        if (stored === undefined) return reply(404);
        const rep = parsed as Record<string, unknown> & { config: Record<string, string> };
        const previous = (stored['config'] as Record<string, string>)['clientSecret'];
        const secret = rep.config['clientSecret'] === MASK ? previous : rep.config['clientSecret'];
        this.providers.set(match[1]!, {
          ...rep,
          config: { ...rep.config, ...(secret === undefined ? {} : { clientSecret: secret }) },
        });
        return reply(204);
      }
    }
    return reply(405, { error: `stand-in has no ${method} ${path}` });
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
