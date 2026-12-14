/**
 * Core conversation type definitions for `@sftinc/openrouter-agent`.
 *
 * This module declares the discriminated-union {@link Message} shape exchanged
 * with OpenRouter (and any OpenAI-compatible chat completions endpoint), the
 * supporting {@link ContentPart} and {@link ToolCall} sub-shapes, the cumulative
 * token/cost {@link Usage} record, the final {@link Result} returned by
 * `Agent.run()`, and the runtime arrays/aliases used for role and stop-reason
 * validation.
 *
 * The shapes here are intentionally aligned with the OpenAI-compatible chat
 * completions request and response schemas that OpenRouter speaks. See
 * https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion
 * for the upstream wire contract.
 *
 * @module types/Message
 */

/**
 * A single chat message exchanged with the LLM.
 *
 * `Message` is a discriminated union over the `role` field. Each variant
 * mirrors one of the four message kinds accepted by OpenRouter's chat
 * completions endpoint. The variants are:
 *
 * - `system` — instructional preamble authored by the application. The
 *   loop strips system messages from history and input, and sends the
 *   system prompt only on the wire, so a session never holds one.
 * - `user` — input from the human end-user. May be a plain string, or an
 *   array of {@link ContentPart} objects for multimodal (text + image)
 *   inputs.
 * - `assistant` — output produced by the model. `content` is `null` when the
 *   turn consisted exclusively of `tool_calls`.
 * - `tool` — the result of executing a tool requested by the assistant. Must
 *   reference the originating call via `tool_call_id`.
 *
 * The optional `name` field is forwarded verbatim to OpenRouter and is used
 * by some providers to identify a participant within a role (e.g. multi-user
 * transcripts, named tools).
 *
 * @example Plain user turn
 * ```ts
 * const m: Message = { role: "user", content: "Hello!" };
 * ```
 *
 * @example Assistant turn that requested a tool
 * ```ts
 * const m: Message = {
 *   role: "assistant",
 *   content: null,
 *   tool_calls: [{
 *     id: "call_abc",
 *     type: "function",
 *     function: { name: "get_weather", arguments: '{"city":"SF"}' },
 *   }],
 * };
 * ```
 *
 * @example Tool result
 * ```ts
 * const m: Message = {
 *   role: "tool",
 *   tool_call_id: "call_abc",
 *   content: '{"tempF":68}',
 * };
 * ```
 *
 * @see {@link ContentPart}
 * @see {@link ToolCall}
 */
export type Message =
  /**
   * System message — application-authored guidance for the model.
   *
   * @property role - Discriminator. Always `"system"`.
   * @property content - The system prompt text. Required and must be a string.
   * @property name - Optional participant name forwarded to the provider.
   */
  | { role: "system"; content: string; name?: string }
  /**
   * User message — input from the end-user.
   *
   * @property role - Discriminator. Always `"user"`.
   * @property content - Either a plain string, or an array of
   *   {@link ContentPart} objects for multimodal inputs (mixed text + images).
   * @property name - Optional participant name; useful for multi-user
   *   transcripts forwarded to providers that support it.
   */
  | { role: "user"; content: string | ContentPart[]; name?: string }
  /**
   * Assistant message — output produced by the model.
   *
   * @property role - Discriminator. Always `"assistant"`.
   * @property content - The assistant's natural-language reply, or `null` when
   *   the turn produced only tool calls and no visible text.
   * @property tool_calls - Optional list of tool invocations the model has
   *   asked the host to execute. Each entry is a {@link ToolCall}. When
   *   present, the host must respond with one `tool` message per call before
   *   the next assistant turn.
   * @property name - Optional participant name forwarded to the provider.
   * @property reasoning - Optional plain-text reasoning the model produced
   *   before its reply. Comes from the model; send it back as stored.
   * @property reasoning_details - Optional structured reasoning entries
   *   ({@link ReasoningDetail}). Comes from the model; send them back
   *   unchanged on later turns.
   * @property refusal - Optional refusal message when the model declined to
   *   answer. Comes from the model; send it back as stored.
   * @property annotations - Optional citations and file records
   *   ({@link Annotation}) attached to the reply. Comes from the model; send
   *   them back as stored.
   */
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: ToolCall[];
      name?: string;
      reasoning?: string | null;
      reasoning_details?: ReasoningDetail[];
      refusal?: string | null;
      annotations?: Annotation[];
    }
  /**
   * Tool message — the result of executing a previously requested tool call.
   *
   * @property role - Discriminator. Always `"tool"`.
   * @property content - Stringified tool output. Conventionally JSON, though
   *   any string is permitted by the OpenRouter spec.
   * @property tool_call_id - The `id` of the {@link ToolCall} this message
   *   answers. Required by OpenRouter — must match exactly so the model can
   *   correlate the response with its prior request.
   * @property name - Optional tool name; some providers use this to display
   *   the tool that produced the output.
   */
  | { role: "tool"; content: string; tool_call_id: string; name?: string };

/**
 * One element of a multimodal `user` message body.
 *
 * Discriminated union over `type`:
 * - `"text"` — a chunk of plain text.
 * - `"image_url"` — an image referenced by URL (or data URI). The optional
 *   `detail` field follows OpenAI's vision conventions (e.g. `"low"`,
 *   `"high"`, `"auto"`); providers that don't recognize it ignore it.
 * - `"file"` — a file, given inline as `file_data` (URL or base64 data URI) or
 *   by a provider `file_id`, with an optional `filename`.
 * - `"input_audio"` — base64 audio with its `format` (e.g. `"wav"`, `"mp3"`).
 * - `"video_url"` — a video referenced by URL (or data URI). The optional
 *   `processing` field is `"agentic"` or `"static"`; other strings pass through.
 *
 * Used as the array form of `Message.content` for `role: "user"` turns.
 *
 * @example
 * ```ts
 * const parts: ContentPart[] = [
 *   { type: "text", text: "What is in this image?" },
 *   { type: "image_url", image_url: { url: "https://example.com/cat.png", detail: "high" } },
 * ];
 * ```
 *
 * @see {@link Message}
 */
export type ContentPart =
  /**
   * A plain-text chunk in a multimodal user message.
   *
   * @property type - Discriminator. Always `"text"`.
   * @property text - The text content of this chunk.
   */
  | { type: "text"; text: string }
  /**
   * An image reference in a multimodal user message.
   *
   * @property type - Discriminator. Always `"image_url"`.
   * @property image_url - Image source.
   * @property image_url.url - HTTP(S) URL or `data:` URI for the image.
   * @property image_url.detail - Optional resolution hint (e.g. `"low"`,
   *   `"high"`, `"auto"`). Provider-dependent; ignored when unsupported.
   */
  | { type: "image_url"; image_url: { url: string; detail?: string } }
  /**
   * A file in a multimodal user message.
   *
   * @property type - Discriminator. Always `"file"`.
   * @property file.filename - Optional file name; helps the provider pick a parser.
   * @property file.file_data - Optional URL or base64 `data:` URI holding the file.
   * @property file.file_id - Optional provider file id, used instead of `file_data`.
   */
  | { type: "file"; file: { filename?: string; file_data?: string; file_id?: string } }
  /**
   * Audio input in a multimodal user message.
   *
   * @property type - Discriminator. Always `"input_audio"`.
   * @property input_audio.data - Base64-encoded audio bytes.
   * @property input_audio.format - Audio format, e.g. `"wav"` or `"mp3"`.
   */
  | { type: "input_audio"; input_audio: { data: string; format: string } }
  /**
   * A video reference in a multimodal user message.
   *
   * @property type - Discriminator. Always `"video_url"`.
   * @property video_url.url - HTTP(S) URL or `data:` URI for the video.
   * @property video_url.processing - Optional hint: `"agentic"` or `"static"`;
   *   other strings are passed through.
   */
  | {
      type: "video_url";
      video_url: { url: string; processing?: "agentic" | "static" | (string & {}) };
    };

/**
 * A single tool invocation requested by the assistant.
 *
 * Appears inside the `tool_calls` array of an assistant {@link Message}. The
 * host is expected to execute the named function with the supplied arguments
 * and reply with a `role: "tool"` message whose `tool_call_id` matches `id`.
 *
 * @property id - Unique identifier for this call, generated by the model.
 *   Used to correlate the subsequent `tool` message back to this request.
 * @property type - Discriminator. Always `"function"`. Reserved for future
 *   tool kinds in the OpenAI/OpenRouter spec.
 * @property function - The function call payload.
 * @property function.name - Name of the function to invoke. Must match a tool
 *   the host advertised in its `tools` request parameter.
 * @property function.arguments - JSON-encoded string of the function's
 *   arguments. The host is responsible for parsing — the model is not
 *   guaranteed to emit valid JSON.
 *
 * @example
 * ```ts
 * const call: ToolCall = {
 *   id: "call_abc123",
 *   type: "function",
 *   function: { name: "search", arguments: '{"q":"bun runtime"}' },
 * };
 * ```
 *
 * @see {@link Message}
 */
export type ToolCall = {
  /** Unique identifier for this tool call. Echoed back as `tool_call_id`. */
  id: string;
  /** Tool kind. Always `"function"` in the current OpenRouter spec. */
  type: "function";
  /** The function name + JSON-encoded arguments to invoke. */
  function: {
    /** Name of the function to invoke. Must match a tool advertised to the model. */
    name: string;
    /** JSON-encoded argument object as a string. May be malformed — host must validate. */
    arguments: string;
  };
};

type ReasoningDetailBase = {
  /** Optional id the provider assigned to this entry. */
  id?: string | null;
  /** Deprecated on the wire; still sent back unchanged. */
  format?: string | null;
  /** Position of this entry within the reply's reasoning. */
  index?: number;
};

/**
 * One structured reasoning entry on an assistant {@link Message}.
 *
 * Discriminated union over `type`: `"reasoning.text"`, `"reasoning.summary"`,
 * `"reasoning.encrypted"` and `"reasoning.server_tool_call"`. Entries come from
 * the model and must be sent back unchanged on later turns, or providers that
 * require them (for example Anthropic with tool use) can reject the request.
 *
 * @example
 * ```ts
 * import type { ReasoningDetail } from "./types";
 *
 * const detail: ReasoningDetail = { type: "reasoning.summary", summary: "Checked the units." };
 * ```
 *
 * @see {@link Message}
 */
export type ReasoningDetail =
  /** Raw reasoning text, with an optional provider signature. */
  | (ReasoningDetailBase & {
      type: "reasoning.text";
      text?: string | null;
      signature?: string | null;
    })
  /** A short summary of the reasoning. */
  | (ReasoningDetailBase & { type: "reasoning.summary"; summary: string })
  /** Encrypted reasoning the provider needs back verbatim. */
  | (ReasoningDetailBase & { type: "reasoning.encrypted"; data: string })
  /** A server-side tool call made during reasoning, with its result. */
  | (ReasoningDetailBase & {
      type: "reasoning.server_tool_call";
      tool_name: string;
      arguments: string;
      result: string;
      tool_call_id?: string | null;
      [key: string]: unknown;
    });

/**
 * URL citation attached to an assistant message. Populated by OpenRouter when
 * a server tool (e.g. web search) returns sources, normalized across providers.
 *
 * @example
 * ```ts
 * import type { UrlCitationAnnotation } from "./types";
 *
 * const a: UrlCitationAnnotation = {
 *   type: "url_citation",
 *   url_citation: { url: "https://example.com", title: "Example", start_index: 0, end_index: 7 },
 * };
 * ```
 *
 * @see {@link Annotation}
 */
export interface UrlCitationAnnotation {
  /** Discriminator. Always `"url_citation"`. */
  type: "url_citation";
  /** Citation payload. */
  url_citation: {
    /** Absolute URL of the cited source. */
    url: string;
    /** Page title as found by the search backend. */
    title: string;
    /** Inclusive start index of the cited span within the assistant content. */
    start_index: number;
    /** Exclusive end index of the cited span within the assistant content. */
    end_index: number;
    /** Optional snippet from the source. */
    content?: string;
    /** `true` when the source was found but not cited in the reply. */
    uncited?: true;
  };
}

/**
 * Parsed-file record attached to an assistant message. Sending it back on a
 * later turn lets OpenRouter skip re-parsing the file.
 *
 * @example
 * ```ts
 * import type { FileAnnotation } from "./types";
 *
 * const a: FileAnnotation = {
 *   type: "file",
 *   file: { hash: "abc123", name: "a.pdf", content: [{ type: "text", text: "Page one" }] },
 * };
 * ```
 *
 * @see {@link Annotation}
 */
export interface FileAnnotation {
  /** Discriminator. Always `"file"`. */
  type: "file";
  /** Parsed file payload. */
  file: {
    /** Content hash OpenRouter uses to recognize the file. */
    hash: string;
    /** Optional original file name. */
    name?: string;
    /** Parsed content: text and image parts. */
    content: Array<
      { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }
    >;
  };
}

/**
 * Web-search citation attached to an assistant message by providers that run
 * their own search.
 *
 * @example
 * ```ts
 * import type { WebSearchCitationAnnotation } from "./types";
 *
 * const a: WebSearchCitationAnnotation = {
 *   type: "web_search_citation",
 *   web_search_citation: { url: "https://example.com", title: null },
 * };
 * ```
 *
 * @see {@link Annotation}
 */
export interface WebSearchCitationAnnotation {
  /** Discriminator. Always `"web_search_citation"`. */
  type: "web_search_citation";
  /** Citation payload. */
  web_search_citation: {
    /** Absolute URL of the cited source. */
    url: string;
    /** Page title, or `null` when the provider gave none. */
    title: string | null;
    /** Optional text the provider quoted from the source. */
    cited_text?: string;
    /** Optional opaque index the provider needs back verbatim. */
    encrypted_index?: string;
  };
}

/**
 * Any annotation on an assistant {@link Message}: a {@link UrlCitationAnnotation},
 * {@link FileAnnotation} or {@link WebSearchCitationAnnotation}. Discriminate on
 * `type`.
 *
 * @example
 * ```ts
 * import type { Annotation } from "./types";
 *
 * const urls = (annotations: Annotation[]) =>
 *   annotations.flatMap((a) => (a.type === "url_citation" ? [a.url_citation.url] : []));
 * ```
 *
 * @see {@link Message}
 */
export type Annotation = UrlCitationAnnotation | FileAnnotation | WebSearchCitationAnnotation;

/**
 * Cumulative token and cost accounting for a single agent run.
 *
 * Every LLM call performed during a run contributes to a single `Usage`
 * record; numeric fields, nested detail records included, are summed across
 * calls. `cost` is `0` (not absent) when every call cost `0`. The shape mirrors
 * OpenRouter's `ResponseUsage` field on a chat-completion response, with
 * the additional invariant that the agent reports the union of every field
 * any provider returned during the run.
 *
 * Optional fields are omitted (rather than zeroed) when no provider in the
 * run reported them.
 *
 * @see {@link Result.usage}
 */
export interface Usage {
  /** Total tokens the provider counted as input across all calls. */
  prompt_tokens: number;
  /** Total tokens the provider counted as output across all calls. */
  completion_tokens: number;
  /** prompt_tokens + completion_tokens, for convenience. */
  total_tokens: number;
  /** Optional provider-reported cost in USD. Summed across calls. */
  cost?: number;
  /**
   * Fine-grained breakdown of prompt tokens. Each sub-field is optional and
   * only present when at least one call in the run reported it.
   */
  prompt_tokens_details?: {
    /** Tokens served from the provider's prompt cache. */
    cached_tokens?: number;
    /** Tokens written into the provider's prompt cache on this turn. */
    cache_write_tokens?: number;
    /** Audio-modality input tokens (provider-dependent). */
    audio_tokens?: number;
    /** Video-modality input tokens (provider-dependent). */
    video_tokens?: number;
  };
  /**
   * Fine-grained breakdown of completion tokens. Each sub-field is optional
   * and only present when at least one call in the run reported it.
   */
  completion_tokens_details?: {
    /** Hidden chain-of-thought / reasoning tokens billed as completions. */
    reasoning_tokens?: number;
    /** Audio-modality output tokens (provider-dependent). */
    audio_tokens?: number;
    /** Image-modality output tokens (provider-dependent). */
    image_tokens?: number;
    /** Predicted-output tokens that appeared in the completion. */
    accepted_prediction_tokens?: number;
    /** Predicted-output tokens that did not appear in the completion. */
    rejected_prediction_tokens?: number;
  };
  /**
   * OpenRouter server-side tool usage. Counts tools invoked by OpenRouter's
   * own infrastructure (not host-executed tools).
   */
  server_tool_use_details?: {
    /** Number of tool calls the model requested. */
    tool_calls_requested?: number;
    /** Number of tool calls OpenRouter executed. */
    tool_calls_executed?: number;
    /** Number of OpenRouter-hosted web search requests issued. */
    web_search_requests?: number;
  };
  /**
   * Usage of deferred tools, reported separately from the main counts.
   * Present only when at least one call in the run reported it.
   */
  deferred_tools_details?: {
    /** Number of turns that used deferred tools. */
    turns: number;
    /** Prompt tokens those turns used. */
    prompt_tokens: number;
    /** Completion tokens those turns used. */
    completion_tokens: number;
    /** Total tokens those turns used. */
    total_tokens: number;
  };
  /**
   * Cost broken down by upstream pricing component. Provider-dependent.
   *
   * OpenRouter can send `null` for the whole object, and for
   * `upstream_inference_cost` and `server_tool_cost`. A `null` on a
   * per-call entry is kept as sent, so code reading `usageLog[i]` must handle
   * it. `Result.usage` sums only numbers, so its `cost_details` never holds a
   * `null` from a call.
   */
  cost_details?: {
    /** Total upstream cost in USD before OpenRouter markup. `null` when OpenRouter does not report it. */
    upstream_inference_cost?: number | null;
    /** Upstream prompt-token cost in USD. */
    upstream_inference_prompt_cost?: number;
    /** Upstream completion-token cost in USD. */
    upstream_inference_completions_cost?: number;
    /** Cost of OpenRouter server-side tools in USD. `null` when OpenRouter does not report it. */
    server_tool_cost?: number | null;
  } | null;
  /**
   * Whether this specific call was billed to the user's BYOK provider key.
   * Booleans are skipped when usage is summed, so this field is **not** on
   * `Result.usage`; consult per-entry `usageLog[i].usage.is_byok` for the
   * per-call value.
   */
  is_byok?: boolean;
}

/**
 * The result of an agent run.
 *
 * Returned by `Agent.run()` and surfaced as the payload of the `agent:end`
 * event. Captures the final assistant text, the full message transcript
 * produced during the run, the reason the loop terminated, cumulative
 * {@link Usage}, every OpenRouter generation id observed, and — only for
 * `stopReason === "error"` — a structured error.
 *
 * @see {@link Usage}
 */
export interface Result {
  /** Run id of this run. Stable for the lifetime of one `Agent.run()` invocation. */
  runId: string;
  /**
   * The final assistant text message after all tool calls in this run.
   * Empty string if the run produced no assistant text (e.g. `error` before
   * any turn completed, or the last turn was all tool calls).
   */
  content: string;
  /** Full conversation including all tool messages from this run. */
  messages: Message[];
  /**
   * Why the loop stopped. `done` is the clean path; the others indicate a
   * truncation, cancellation, provider-imposed limit, content-policy block,
   * or runtime error respectively. `max_turns` means the turn cap was hit,
   * and `max_cost` that the run's cost reached the spending cap
   * (`maxCost`) before a model call; both are clean stops that save the
   * session.
   */
  stopReason: "done" | "max_turns" | "max_cost" | "aborted" | "length" | "content_filter" | "error";
  /**
   * Accumulated usage across every LLM call this run made — including calls
   * via `deps.chat`, embedding calls via `deps.embed`, transcription calls
   * via `deps.transcribe`, Decisions calls via `deps.decide`, and the
   * rolled-up usage of every subagent. `is_byok` is **not** aggregated; per-entry
   * `usageLog[i].usage.is_byok` is preserved.
   */
  usage: Usage;
  /**
   * Per-call breakdown. One entry per LLM call this run made directly. Calls
   * made inside subagents are summarized as a single `"agent"` entry whose
   * `usage` equals the subagent's aggregate; the subagent's own breakdown is
   * on its inner `Result` and reachable via the `INNER_RESULT_KEY` Symbol
   * attached to the entry. Use {@link flattenUsageLog} to recurse.
   */
  usageLog: UsageLogEntry[];
  /**
   * The id of each turn's response, in order, including the ids of retried
   * attempts (calls made through `deps.chat` are not included).
   */
  generationIds: string[];
  /**
   * Populated iff `stopReason === "error"`.
   *
   * @property code - Optional HTTP-style status or provider error code.
   * @property message - Human-readable error description.
   * @property metadata - Optional provider-supplied diagnostic blob.
   */
  error?: { code?: number; message: string; metadata?: Record<string, unknown> };
}

/**
 * Origin tag for a {@link UsageLogEntry}. Discriminates which kind of LLM
 * call the entry accounts for.
 *
 * - `"turn"` — a streaming turn from the run that owns this log.
 * - `"tool"` — an LLM call a tool made via `deps.chat`.
 * - `"agent"` — a nested {@link Agent} invoked as a tool. Carries the
 *   subagent's full {@link Result.usage} as a single summary entry; the
 *   subagent's own per-call detail lives on its inner `Result`.
 * - `"embed"` — an embeddings call made via `deps.embed`.
 * - `"transcribe"` — a transcription call made via `deps.transcribe`.
 * - `"decide"` — a Decisions call made via `deps.decide`.
 *
 * Note: a `"tool"` entry represents an LLM call **made by** a tool, not the
 * tool invocation itself (tool invocations don't consume tokens; only their
 * nested completions do). Same for `"agent"` — it's the rolled-up cost of
 * the subagent's work, not the cost of "calling" it.
 */
export type UsageLogSource = "turn" | "tool" | "agent" | "embed" | "transcribe" | "decide";

/**
 * A single LLM call's contribution to a run's accumulated usage.
 *
 * One entry is appended for every chat, embedding, transcription or
 * Decisions call the run made,
 * regardless of where in the call tree it originated. Entries are kept
 * in chronological order of completion.
 *
 * The run-level invariant: `result.usage ≈ Σ result.usageLog[i].usage`,
 * field-by-field for fields defined on at least one entry. `is_byok` is
 * excluded from the aggregate (see {@link Usage.is_byok}).
 *
 * @example
 * ```ts
 * import type { UsageLogEntry } from "./types";
 *
 * function totalCostUSD(log: UsageLogEntry[]): number {
 *   return log.reduce((s, e) => s + (e.usage.cost ?? 0), 0);
 * }
 * ```
 *
 * @see {@link UsageLogSource}
 * @see {@link Result.usageLog}
 */
export interface UsageLogEntry {
  /** Origin of the LLM call this entry accounts for. */
  source: UsageLogSource;
  /** Run id of the run that produced this entry. For `"agent"` entries this is the **subagent's** runId. */
  runId: string;
  /** Outer run id when this entry was produced inside a subagent (or, for `"agent"` entries, the parent's runId). Undefined for top-level activity. */
  parentRunId?: string;
  /** OpenRouter generation id, when the provider returned one. Present on `"turn"` entries; opportunistic on `"tool"`, `"embed"` and `"decide"`; absent on `"transcribe"`. */
  generationId?: string;
  /** Identifier of the tool call this LLM call belongs to. Present on `"tool"`, `"agent"`, `"embed"`, `"transcribe"`, `"decide"`. Absent on `"turn"`. */
  toolUseId?: string;
  /** Tool name. Present whenever {@link UsageLogEntry.toolUseId} is. */
  toolName?: string;
  /** Embedding model id. Present only on `"embed"` entries. */
  embeddingModel?: string;
  /** Transcription model id. Present only on `"transcribe"` entries. */
  transcriptionModel?: string;
  /** Model id that served the Decisions call. Present only on `"decide"` entries. Same value as {@link UsageLogEntry.model}; kept for backward compatibility. */
  decisionModel?: string;
  /**
   * Model that served the call, as OpenRouter reports it in the response's
   * `model` field: the concrete model, not a requested alias such as
   * `"~openai/gpt-latest"`, and after any fallback in `models`. When the
   * response names none, the requested model (the request's `model`, else
   * the client's chat default) if known. Set on `"turn"`, `"tool"` and
   * `"decide"` entries; unset on `"agent"` (use {@link flattenUsageLog} for the
   * subagent's own entries), `"embed"` and `"transcribe"` (see
   * {@link UsageLogEntry.embeddingModel} and
   * {@link UsageLogEntry.transcriptionModel}).
   */
  model?: string;
  /**
   * Upstream provider that served the call (e.g. `"OpenAI"`), from the
   * response's `provider` field. Set on `"turn"`, `"tool"` and `"decide"`
   * entries when OpenRouter returns one.
   */
  provider?: string;
  /** Per-call usage. For `"agent"` entries this is the subagent's aggregated `Result.usage`. */
  usage: Usage;
}

/**
 * Symbol attached to a tool's `metadata` (and to `"agent"`
 * {@link UsageLogEntry} objects) when the tool wraps a subagent. The value
 * is the inner subagent {@link Result}. Use to drill from a parent's
 * `tool:end` event or usage-log entry into the subagent's own activity.
 *
 * The slot is attached non-enumerably (via `Object.defineProperty`), so it
 * stays invisible to `JSON.stringify`, `Object.keys`, `console.log`, and
 * any spread/clone — i.e. `{...entry}` or `structuredClone(entry)` will
 * NOT carry the inner Result through. Read the Symbol directly on the
 * original object: `(entry as Record<PropertyKey, unknown>)[INNER_RESULT_KEY]`.
 *
 * Why a Symbol on `metadata` rather than a closure variable?
 * `Tool.ts` documents that tool instances are immutable and may be reused
 * across concurrent runs. A single shared closure (`let lastResult`) would
 * race when the same child Agent is invoked concurrently from multiple
 * parents: the second run's `execute` would overwrite the first's captured
 * Result before the first run's loop emitted `tool:end`. Binding the Result
 * to the per-invocation `metadata` object identity — which the loop
 * forwards verbatim from `execute`'s ToolResult to the success/error
 * display hooks — keeps each invocation's Result attached to its own
 * invocation. Garbage-collected naturally when the metadata object
 * becomes unreachable.
 *
 * @see {@link flattenUsageLog} for the high-level helper that recurses
 *   through `"agent"` entries using this slot.
 */
export const INNER_RESULT_KEY: unique symbol = Symbol("agentInnerResult");
