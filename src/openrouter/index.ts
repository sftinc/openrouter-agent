/**
 * @file Public surface of the `openrouter/` module.
 *
 * Consumers should import from this folder (`./openrouter`), not from the
 * individual files inside it, per the project convention in `CLAUDE.md`.
 */

export type {
  CacheControl,
  LLMConfig,
  OpenRouterTool,
  FunctionTool,
  ServerTool,
  CompletionsRequest,
  CompletionsResponse,
  NonStreamingChoice,
  StreamingChoice,
  CompletionChunk,
  ToolCallDelta,
  ErrorResponse,
} from "./types.js";
export type { Annotation, UrlCitationAnnotation } from "../types/index.js";

export { OpenRouterClient } from "./client.js";
export {
  DEFAULT_CHAT_MODEL,
  DEFAULT_EMBEDDINGS_MODEL,
  DEFAULT_TRANSCRIPTION_MODEL,
  DEFAULT_DECISIONS_MODEL,
} from "./models.js";
export type { OpenRouterClientOptions } from "./client.js";
export type { EmbedRequest, EmbedResponse, EmbeddingsDefaults } from "./embeddings.js";
export type { RequestOptions } from "./transport.js";
export type {
  DecisionsGuidance,
  DecisionsRequest,
  DecisionsImageAsset,
  DecisionsQuestion,
  DecisionsNoulQuestion,
  DecisionsChoiceQuestion,
  DecisionsScoreQuestion,
  DecisionsBoxQuestion,
  DecisionsAnswer,
  DecisionsNoulAnswer,
  DecisionsChoiceAnswer,
  DecisionsScoreAnswer,
  DecisionsBoxAnswer,
  DecisionsRefusalAnswer,
  DecisionsUrlCitationAnnotation,
  DecisionsResponse,
  DecisionsDefaults,
} from "./decisions.js";

export type {
  TranscriptionRequest,
  TranscriptionResponse,
  TranscriptionsDefaults,
} from "./audio/index.js";

export { setOpenRouterClient, getOpenRouterClient } from "./default.js";
export { parseSseStream } from "./sse.js";
export { assembleCompletionsResponse } from "./assembleCompletionsResponse.js";
export { completionsResponseError } from "./completionsResponseError.js";
export { OpenRouterError, StreamTruncatedError, IdleTimeoutError } from "./errors.js";
export {
  defaultIsRetryable,
  RetryableProviderError,
  withRetry,
  createRetryBudget,
  resolveRetryConfig,
} from "./retry.js";
export type { RetryConfig, RetryBudget } from "./retry.js";
