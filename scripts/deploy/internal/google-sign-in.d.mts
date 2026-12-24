export const REALM: string;
export const GOOGLE_ALIAS: string;
export const ACCOUNT_MAKING_AUTHENTICATORS: readonly string[];
export class Refusal extends Error {}

export interface FlowConfig {
  alias: string;
  config: Record<string, string>;
}
export type FlowStep =
  | { requirement: string; authenticator: string; config: FlowConfig | null; flow?: undefined }
  | { requirement: string; flow: FlowTree; authenticator?: undefined; config?: undefined };
export interface FlowTree {
  alias: string;
  description: string;
  providerId: string;
  executions: FlowStep[];
}
export interface CommittedSignIn {
  flowAlias: string;
  flow: FlowTree;
  localization: Record<string, Record<string, string>>;
}
export interface IdentityProviderRepresentation {
  alias: string;
  displayName: string;
  providerId: string;
  enabled: boolean;
  trustEmail: boolean;
  storeToken: boolean;
  addReadTokenRoleOnCreate: boolean;
  authenticateByDefault: boolean;
  linkOnly: boolean;
  hideOnLogin: boolean;
  firstBrokerLoginFlowAlias: string;
  postBrokerLoginFlowAlias: string;
  config: Record<string, string>;
}
export interface AdminClient {
  get(path: string): Promise<unknown>;
  find(path: string): Promise<unknown>;
  post(
    path: string,
    body: unknown,
  ): Promise<{ status: number; json: unknown; location: string | null }>;
  put(
    path: string,
    body: unknown,
  ): Promise<{ status: number; json: unknown; location: string | null }>;
  putText(
    path: string,
    text: string,
  ): Promise<{ status: number; json: unknown; location: string | null }>;
  delete(path: string): Promise<{ status: number; json: unknown; location: string | null }>;
}

export function authenticatorsOf(tree: FlowTree): string[];
export function committedSignIn(realm: unknown): CommittedSignIn;
export function identityProvider(options: {
  clientId: string;
  clientSecret: string;
  flowAlias: string;
  providerId?: string;
  displayName?: string;
  config?: Record<string, string>;
}): IdentityProviderRepresentation;
export function adminSession(options: {
  origin: string;
  username: string;
  password: string;
  redact?: (text: string) => string;
  fetchImpl?: typeof fetch;
}): Promise<AdminClient>;
export function adminClient(options: {
  origin: string;
  token: string;
  redact?: (text: string) => string;
  fetchImpl?: typeof fetch;
}): AdminClient;
export function liveFlow(
  admin: AdminClient,
  realm: string,
  alias: string,
): Promise<FlowTree | undefined>;
export function flowDifferences(want: FlowTree, have: FlowTree, path?: string): string[];
export function providerDifferences(
  want: IdentityProviderRepresentation,
  have: Record<string, unknown>,
): string[];
export function applyGoogleSignIn(options: {
  admin: AdminClient;
  realm?: string;
  committed: CommittedSignIn;
  provider: IdentityProviderRepresentation;
  dryRun?: boolean;
  replaceSecret?: boolean;
}): Promise<string[]>;
export function verifyGoogleSignIn(options: {
  admin: AdminClient;
  realm?: string;
  committed: CommittedSignIn;
  provider: IdentityProviderRepresentation;
}): Promise<void>;
