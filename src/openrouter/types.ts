/**
 * @file Type definitions for the OpenRouter chat completions API surface.
 *
 * Mirrors OpenRouter's HTTP request/response schemas — see
 * https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion
 * — so callers can construct typed requests and consume both streaming
 * (`CompletionChunk`) and non-streaming (`CompletionsResponse`) responses
 * with full type safety.
 *
 * The {@link LLMConfig} interface in particular is the canonical "knobs"
 * shape — the `Agent` and `OpenRouterClient` both treat it as their unit
 * of configuration. `messages` and `tools` are intentionally split out
 * (`messages` is owned by the agent loop, `tools` by the {@link Tool}
 * registry on the agent).
 */

import type { Annotation, Message, ReasoningDetail, ToolCall, Usage } from "../types/index.js";

/**
 * Anthropic-style prompt-cache marker. `ttl` picks how long the cached
 * prefix lives: `"5m"` (the provider default) or `"1h"`; other values pass
 * through for lifetimes OpenRouter adds later.
 *
 * Used by {@link LLMConfig.cache_control} (automatic caching of the whole
 * request) and by `CacheConfig` on an `Agent` (explicit markers on the
 * system prompt and the tools block).
 *
 * @example
 * ```ts
 * import type { CacheControl } from "@sftinc/openrouter-agent";
 *
 * const longLived: CacheControl = { type: "ephemeral", ttl: "1h" };
 * ```
 *
 * @see {@link LLMConfig.cache_control}
 */
export type CacheControl = { type: "ephemeral"; ttl?: "5m" | "1h" | (string & {}) };

/**
 * User-facing configuration mirroring OpenRouter's chat completions
 * request schema, minus `messages` and `tools` (handled by the loop
 * and the Agent respectively). Every field is optional. See
 * https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion
 * for the full upstream schema.
 *
 * A pass-through type: the library spreads it into the request body and
 * reads nothing from it. The index signature lets any other request field
 * compile (typos included), but it cannot widen a field that is already
 * typed below.
 *
 * Used as defaults from the client's `chat` option, overridden per agent,
 * per run and per call.
 *
 * @example
 * ```ts
 * import type { LLMConfig } from "@sftinc/openrouter-agent";
 *
 * const config: LLMConfig = {
 *   model: "openai/gpt-6.1-terra",
 *   max_completion_tokens: 2000,
 *   reasoning: { effort: "low" },
 *   cache_control: { type: "ephemeral" },
 * };
 * ```
 */
export interface LLMConfig {
  /** Any other request field passes through to the body unchanged. */
  [key: string]: unknown;
  /**
   * Model slug (e.g. `"openai/gpt-6.1-terra"`). Falls back to the
   * chat namespace's hardcoded default `"openai/gpt-6.1-terra"` when omitted at
   * every layer.
   */
  model?: string;
  /**
   * Hard cap on completion tokens, reasoning tokens included. Provider
   * dependent; if omitted the provider picks its own default.
   */
  max_completion_tokens?: number;
  /**
   * Sampling temperature. Range: `[0, 2]`. Higher = more random. Defaults
   * to the provider's own default (typically `1.0`) when omitted.
   */
  temperature?: number;
  /**
   * Nucleus sampling cutoff. Range: `(0, 1]`. Defaults to provider default
   * (typically `1.0`) when omitted.
   */
  top_p?: number;
  /**
   * Top-k sampling cutoff. Not supported on OpenAI models — silently
   * ignored there. No default; provider picks its own when omitted.
   */
  top_k?: number;
  /**
   * Minimum token probability cutoff. Not supported on OpenAI models. No
   * default when omitted.
   */
  min_p?: number;
  /**
   * Alternative top-k/top-p hybrid. Not supported on OpenAI models. No
   * default when omitted.
   */
  top_a?: number;
  /**
   * Penalty in `[-2, 2]` applied per-token-frequency. Positive values
   * discourage repetition. Defaults to `0` (off) when omitted.
   */
  frequency_penalty?: number;
  /**
   * Penalty in `[-2, 2]` applied per-token-presence. Positive values
   * discourage already-seen tokens regardless of count. Defaults to `0`
   * (off) when omitted.
   */
  presence_penalty?: number;
  /**
   * Multiplicative penalty in `(0, 2]` applied to repeated tokens. Values
   * above `1.0` discourage repetition. Defaults to `1.0` (off) when
   * omitted.
   */
  repetition_penalty?: number;
  /**
   * RNG seed for deterministic sampling (provider-dependent support — most
   * providers are best-effort). No default when omitted.
   */
  seed?: number;
  /**
   * Stop string(s). The first match terminates the response and is not
   * included in the output. No default when omitted.
   */
  stop?: string | string[];
  /**
   * Per-token-id bias map. Keys are tokenizer ids, values are biases in
   * `[-100, 100]` added to logits pre-softmax. See OpenAI logit_bias docs.
   */
  logit_bias?: Record<number, number>;
  /**
   * If set, return top-N alternative tokens per position. Max `20`. Not
   * exposed by every provider.
   */
  top_logprobs?: number;
  /**
   * Whether the model may emit several tool calls in one response. Provider
   * default when omitted.
   */
  parallel_tool_calls?: boolean;
  /**
   * Sent to OpenRouter as its sticky-routing key: requests that share it go
   * to the same provider, which helps prompt-cache hits. An `Agent` run sends
   * its `sessionId` (at most 256 characters) or its `runId` unless a `client`
   * layer or the client's chat defaults set it.
   */
  session_id?: string;
  /**
   * Top-level automatic prompt caching for the whole request, as opposed to
   * the explicit block markers set by `cache` on an `Agent`. Provider
   * support varies.
   */
  cache_control?: CacheControl;
  /**
   * Force a structured response. `json_object` is loose (free-form JSON);
   * `json_schema` validates against a JSON Schema with optional `strict`
   * mode; `grammar` and `python` are for providers that support them. See
   * OpenRouter's structured-outputs documentation.
   */
  response_format?:
    | { type: "text" }
    | { type: "json_object" }
    | { type: "python" }
    | { type: "grammar"; grammar: string }
    | {
        type: "json_schema";
        json_schema: { name: string; description?: string; strict?: boolean; schema: object };
      };
  /**
   * How the model should pick a tool. `"none"` disables tool-calling for
   * this turn; `"auto"` (default when tools are present) lets the model
   * decide; `"required"` forces some tool call; the function object forces
   * a specific function by name; `{ type: "openrouter:…" }` selects a
   * server tool. Some models reject a forced choice with a 400.
   */
  tool_choice?:
    | "none"
    | "auto"
    | "required"
    | { type: "function"; function: { name: string } }
    | { type: `openrouter:${string}` };
  /**
   * Expected prefix of the response, for latency optimization on some
   * providers (predicted outputs). `null` clears it. Ignored where
   * unsupported.
   */
  prediction?: { type: "content"; content: string | { type: "text"; text: string }[] } | null;
  /**
   * Reasoning controls for reasoning-capable models. Some models reject
   * disabled reasoning with a 400.
   *
   * - `effort`: budget knob (`max` | `xhigh` | `high` | `medium` | `low` |
   *   `minimal` | `none`). Unsupported levels are mapped to the nearest
   *   supported one by OpenRouter.
   * - `max_tokens`: hard cap on reasoning tokens.
   * - `enabled`: `false` disables reasoning (defaults to enabled on
   *   capable models).
   * - `exclude`: the model still reasons but the reasoning is left out of
   *   the response.
   * - `summary`: how much summary of the reasoning to return.
   * - `context`: which turns' reasoning the model sees again.
   * - `mode`: `"standard"` or `"pro"`.
   */
  reasoning?: {
    effort?:
      "max" | "xhigh" | "high" | "medium" | "low" | "minimal" | "none" | (string & {}) | null;
    max_tokens?: number | null;
    enabled?: boolean;
    exclude?: boolean;
    summary?: "auto" | "concise" | "detailed" | (string & {}) | null;
    context?: "auto" | "all_turns" | "current_turn" | (string & {}) | null;
    mode?: "standard" | "pro" | (string & {}) | null;
  };
  /**
   * Stable end-user identifier for OpenRouter attribution and abuse
   * monitoring. Not used for billing.
   */
  user?: string;
  /**
   * Fallback models tried in order when a request fails; nothing else is
   * needed. See OpenRouter's model-routing documentation for ordering
   * semantics.
   */
  models?: string[];
  /**
   * Provider routing constraints. Common keys include `allow_fallbacks`,
   * `require_parameters`, `data_collection`, `order`, `sort`. Pass-through
   * `Record<string, unknown>` so future provider keys do not require a
   * type bump. See OpenRouter's provider-routing documentation.
   */
  provider?: Record<string, unknown>;
  /**
   * Plugin pipeline. Each entry has a required `id` plus plugin-specific
   * fields. See OpenRouter's plugins documentation. `response-healing`
   * never applies here because this client always streams. For web search,
   * use the `openrouter:web_search` server tool instead of a plugin.
   */
  plugins?: Array<{ id: string; [key: string]: unknown }>;
  /**
   * Optional debug flags. When `echo_upstream_body` is true, OpenRouter
   * echoes back the transformed upstream request body in the response for
   * inspection.
   */
  debug?: { echo_upstream_body?: boolean };
}

/**
 * Function tool declaration — a client-side tool your agent implements.
 * The model emits a {@link ToolCall} naming this function; your code is
 * responsible for executing it and supplying the result back as a
 * `tool`-role {@link Message}. See OpenRouter's tool-calling documentation.
 */
export interface FunctionTool {
  /** Discriminator: always the literal string `"function"`. */
  type: "function";
  /** Function declaration the model sees. */
  function: {
    /**
     * Name the model uses to invoke this tool. Must be unique within a
     * single request and use only letters, digits, `_` and `-`, at most 64
     * characters.
     */
    name: string;
    /** Natural-language description shown to the model. */
    description: string;
    /**
     * JSON Schema (subset) describing the function arguments. Models will
     * emit `arguments` as a JSON string conforming to this schema.
     */
    parameters: object;
  };
}

/**
 * An OpenRouter-hosted server tool, such as `openrouter:datetime` or
 * `openrouter:web_search`. OpenRouter runs it on its own infrastructure and
 * sends no `tool_calls` for it, so your code never executes it and the agent
 * loop never sees a call for it. The `openrouter:` prefix keeps it apart from
 * a {@link FunctionTool}.
 *
 * `parameters` is passed to OpenRouter untouched, so any option a server tool
 * accepts can be set without a type change. For `openrouter:web_search`,
 * `user_location` is a flat object:
 * `{ type: "approximate", country, city, region, timezone }`.
 *
 * @example
 * ```ts
 * import type { ServerTool } from "@sftinc/openrouter-agent";
 *
 * const search: ServerTool = {
 *   type: "openrouter:web_search",
 *   parameters: { max_results: 5, user_location: { type: "approximate", country: "US" } },
 * };
 * ```
 *
 * @see {@link OpenRouterTool}
 */
export interface ServerTool {
  /** Discriminator: the tool id, always prefixed `openrouter:` (e.g. `"openrouter:datetime"`). */
  type: `openrouter:${string}`;
  /** Tool configuration, sent to OpenRouter as given. Optional; omitted by default. */
  parameters?: Record<string, unknown>;
}

/**
 * Any tool OpenRouter accepts: either a client-side {@link FunctionTool}
 * (you implement `execute`) or an OpenRouter-hosted {@link ServerTool}.
 */
export type OpenRouterTool = FunctionTool | ServerTool;

/**
 * Non-streaming choice shape from OpenRouter — one entry per
 * `n`-of-completion (typically a single entry for `n=1`). Returned in
 * {@link CompletionsResponse.choices}.
 */
export interface NonStreamingChoice {
  /**
   * Normalized finish reason across providers (`"stop"`, `"length"`,
   * `"tool_calls"`, `"content_filter"`, `"error"`, …). `null` while the
   * choice is still in flight (not applicable to non-streaming responses).
   */
  finish_reason: string | null;
  /** Provider-specific raw finish reason, unmapped. Useful for debugging. */
  native_finish_reason: string | null;
  /** Assistant message produced by the model. */
  message: {
    /** Free-form text. May be `null` if the turn produced only tool calls. */
    content: string | null;
    /** Role of the producer — typically `"assistant"`. */
    role: string;
    /** Tool calls the model emitted, if any. */
    tool_calls?: ToolCall[];
    /** Plain-text reasoning the model produced before its reply, if any. */
    reasoning?: string | null;
    /**
     * Structured reasoning entries, if any. Send them back unchanged on
     * later turns; see {@link ReasoningDetail}.
     */
    reasoning_details?: ReasoningDetail[];
    /** Refusal message when the model declined to answer, if any. */
    refusal?: string | null;
    /** Annotations (e.g. URL citations from server tools). */
    annotations?: Annotation[];
  };
  /** Populated when `finish_reason === "error"`. */
  error?: ErrorResponse;
}

/**
 * Error payload returned by OpenRouter inside a choice or as the body of
 * a non-2xx response. See {@link OpenRouterError} for the thrown form.
 */
export interface ErrorResponse {
  /** HTTP-style status code (mirrors the response status). */
  code: number;
  /** Human-readable error message. */
  message: string;
  /** Provider-specific extra detail (rate-limit info, moderation flags, …). */
  metadata?: Record<string, unknown>;
}

/**
 * Full non-streaming response from `/chat/completions`. Returned by
 * {@link ChatNamespace.complete}.
 */
export interface CompletionsResponse {
  /** Server-assigned generation id. Use to look up the generation in OpenRouter logs. */
  id: string;
  /** One {@link NonStreamingChoice} per `n` (default `n=1`). */
  choices: NonStreamingChoice[];
  /** Unix epoch (seconds) when the response was created. */
  created: number;
  /** The model that actually served the request (may differ from the requested slug after fallback). */
  model: string;
  /** Object discriminator. Always `"chat.completion"` for this endpoint. */
  object: "chat.completion";
  /** Provider fingerprint (OpenAI-style). Absent on most non-OpenAI models. */
  system_fingerprint?: string;
  /** Token usage and (optionally) cost — populated when the provider reports it. */
  usage?: Usage;
  /**
   * Upstream provider that served the response (e.g. `"OpenAI"`,
   * `"Anthropic"`). Surfaced verbatim by OpenRouter on streaming chunks
   * and preserved here when assembled by {@link ChatNamespace.complete}.
   */
  provider?: string;
  /**
   * Top-level error reported during the response (e.g. server-tool failure
   * mid-stream). Distinct from per-choice {@link NonStreamingChoice.error}
   * — this surfaces errors that aren't tied to a specific choice. Latest
   * error wins when multiple chunks report one.
   */
  error?: ErrorResponse;
}

/**
 * Request body POSTed to `/chat/completions`. Extends {@link LLMConfig}
 * with the two fields the agent loop owns: `messages` (the conversation)
 * and `tools` (the registry).
 */
export interface CompletionsRequest extends LLMConfig {
  /** Full conversation history including the current turn. */
  messages: Message[];
  /** Tools available to the model on this turn. */
  tools?: OpenRouterTool[];
  /**
   * Whether to stream via SSE. The client always streams:
   * `chat.completeStream` and `chat.complete` both send `true`. Leave it
   * unset.
   */
  stream?: boolean;
}

/**
 * Incremental tool-call piece from a streaming response. `index` identifies
 * which tool call this piece applies to (tool calls are streamed in
 * parallel keyed by index). `id` and `function.name` typically appear only
 * on the first chunk for a given `index`; `function.arguments` is a JSON
 * string fragment to concatenate in arrival order.
 */
export interface ToolCallDelta {
  /**
   * Stable index identifying which parallel tool call this delta belongs
   * to. Concatenate fragments sharing the same `index`.
   */
  index: number;
  /** Tool-call id assigned by the model. Usually only present on the first delta. */
  id?: string;
  /** Discriminator: `"function"`. Usually only present on the first delta. */
  type?: "function";
  /** Function call payload fragment. */
  function?: {
    /** Function name. Usually only present on the first delta. */
    name?: string;
    /** JSON-string fragment of arguments to be concatenated across deltas. */
    arguments?: string;
  };
}

/**
 * Streaming choice shape from OpenRouter — one per choice within a single
 * SSE chunk.
 */
export interface StreamingChoice {
  /**
   * The choice's wire index. Optional because some chunks omit it; the
   * assembler falls back to the choice's array position.
   */
  index?: number;
  /**
   * Normalized finish reason. `null` while content is still streaming;
   * non-null on the final delta for this choice.
   */
  finish_reason: string | null;
  /** Provider-specific raw finish reason, unmapped. */
  native_finish_reason: string | null;
  /** Incremental update (one piece) of the assistant message under construction. */
  delta: {
    /** Text fragment to append, or `null` for non-text deltas. */
    content: string | null;
    /** Role declaration — typically only present on the very first delta. */
    role?: string;
    /** Tool-call fragments (see {@link ToolCallDelta}). */
    tool_calls?: ToolCallDelta[];
    /** Reasoning text fragment to append, if any. */
    reasoning?: string | null;
    /**
     * Reasoning-detail fragments. A `reasoning.text`, `reasoning.summary`
     * or `reasoning.encrypted` entry may arrive in pieces that share a
     * `type` and `index`; join them per (`type`, `index`) to rebuild the
     * entry. See {@link ReasoningDetail}.
     */
    reasoning_details?: ReasoningDetail[];
    /** Refusal text fragment to append, if any. */
    refusal?: string | null;
    /**
     * Annotations emitted incrementally on this delta — most commonly URL
     * citations from server tools like `openrouter:web_search`. Each
     * delta may carry zero or more annotations; consumers should
     * concatenate annotations across all deltas of the same choice.
     */
    annotations?: Annotation[];
  };
  /** Populated when this choice errored mid-stream. */
  error?: ErrorResponse;
}

/**
 * A single SSE chunk parsed from `/chat/completions` when `stream: true`.
 * Most chunks carry one or more {@link StreamingChoice}. One chunk near the
 * end carries `usage`; its `choices` may be non-empty, so read `usage` from
 * whichever chunk has it.
 */
export interface CompletionChunk {
  /** Server-assigned generation id (same value across all chunks of a stream). */
  id: string;
  /** Object discriminator. Always `"chat.completion.chunk"`. */
  object: "chat.completion.chunk";
  /** Unix epoch (seconds) for the start of the response. */
  created: number;
  /** The model actually serving the response. */
  model: string;
  /** Streaming choices in this chunk. May be empty, and may be non-empty on the chunk that carries `usage`. */
  choices: StreamingChoice[];
  /** Token usage. Present on one chunk near the end, which may also carry `choices`. */
  usage?: Usage;
  /** Upstream provider that served the chunk (e.g. `"OpenAI"`, `"Anthropic"`). */
  provider?: string;
  /** Provider fingerprint (OpenAI-style). Absent on most non-OpenAI models. */
  system_fingerprint?: string;
  /**
   * Top-level error reported on this chunk (e.g. server-tool failure
   * mid-stream). Distinct from {@link StreamingChoice.error} — this
   * variant arrives on chunks that have an empty `choices` array.
   */
  error?: ErrorResponse;
}
