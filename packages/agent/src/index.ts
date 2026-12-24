/**
 * @kf/agent — the in-app agent (ADR 0040 decisions 7 and 8; SAS §24B; KF-WAR-0006).
 *
 *   answerTurn        one chat turn: retrieve, route by classification, answer, cite, count
 *   searchWords       a question as search words: the question less the words that only ask it
 *   draftFromRequest  the real form for one act from M2's closed list, filled
 *   submitDraft       the person's one gesture: submitted unverified, or proposed into Needs you
 *   chooseBackend     the router; ProviderBackend the egress guard every provider call passes
 *   readGuide         the reader's Start Here guide while their own qualification is open: one
 *                     more source, labelled confidential at least (guide.ts)
 *   prepareReaderTurn / finishReaderTurn
 *                     a turn answered by a model on the reader's own computer, reached by their
 *                     browser: read and prompt here, a sealed single-use turn token, the
 *                     completion checked here (ADR 0046, reader-turn.ts; the loopback rule in
 *                     loopback.ts, also `@kf/agent/loopback` for the browser)
 *
 * No I/O of its own beyond the Fabric API (as the person, through `FabricClient`) and the model
 * backends it is given. It keeps nothing.
 */

export {
  BackendUnavailable,
  EgressRefused,
  ProviderBackend,
  requestClassification,
  type ContextItem,
  type ConversationTurn,
  type ModelBackend,
  type ModelReply,
  type ModelRequest,
  type ProviderBackendOptions,
  type ProviderTransport,
} from './backends.js';
export {
  ABSOLUTE_LIMIT,
  CLASSIFICATIONS,
  DEFAULT_PROVIDER_CEILING,
  PROVIDER_CEILINGS,
  highestOf,
  isProviderCeiling,
  mayLeaveHost,
  rankOf,
  type Classification,
  type MayLeaveHost,
  type ProviderCeiling,
} from './classification.js';
export {
  AnthropicTransport,
  DEFAULT_PROVIDER_MODEL,
  PROVIDER_MODELS,
  providerBaseUrl,
  type AnthropicTransportOptions,
  type ProviderModel,
} from './anthropic.js';
export { LamuBackend, onHostUrl, type LamuOptions } from './lamu.js';
export {
  OpenAICompatibleTransport,
  cloudEndpointUrl,
  isCloudModelName,
  type OpenAICompatibleOptions,
} from './openai-compatible.js';
export { chooseBackend, type Backends, type RouteDecision } from './router.js';
export { checkCitations, renderMessages, renderSources, SYSTEM_PROMPT } from './prompt.js';
export { sealTurn, verifiedClassification, verifiedHistory, type CarriedTurn } from './seal.js';
export { searchWords } from './search-words.js';
export { record, refusalCode, refusalRule, type ApiAnswer, type FabricClient } from './fabric.js';
export {
  KNOWN_READER_SERVERS,
  READER_MODEL_HOSTS,
  ReaderModelRefused,
  isReaderModelOrigin,
  readerModelName,
  readerModelOrigin,
  type ReaderServerKind,
} from './loopback.js';
export {
  MAX_READER_COMPLETION_CHARACTERS,
  READER_CONTEXT_LIMIT,
  READER_TURN_FORMAT,
  READER_TURN_TTL_MS,
  TurnReplayGuard,
  finishReaderTurn,
  prepareReaderTurn,
  readerBackendName,
  readerKey,
  signTurnToken,
  verifyTurnToken,
  withoutThinking,
  type FinishDependencies,
  type PreparedReaderTurn,
  type ReaderAnswer,
  type ReaderBinding,
  type ReaderMessage,
  type ReaderModel,
  type ReaderTurnDependencies,
  type TokenCheck,
} from './reader-turn.js';
export {
  answerTurn,
  gatherTurn,
  providerCeiling,
  DEFAULT_CONTEXT_LIMIT,
  MAX_QUESTION_CHARACTERS,
  type AgentDependencies,
  type AnswerBackendKind,
  type ChatAnswer,
  type GatheredTurn,
  type TurnBudget,
  type Citation,
  type TurnInput,
} from './turn.js';
export { asksToRecord, draftFromRequest, strippedRequest, type DraftOutcome } from './draft.js';
export { submitDraft, type SubmitInput, type SubmitOutcome } from './submit.js';
export {
  GUIDE_ACTS,
  GUIDE_MAY,
  GUIDE_MAY_NOT,
  guideItem,
  guideLabel,
  guidePermits,
  guideSystem,
  parseGuide,
  readGuide,
  type Guide,
  type GuideNext,
  type GuideRead,
} from './guide.js';
export { CredentialRefused, readOwnerOnlyFile } from './secret.js';
