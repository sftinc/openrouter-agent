/**
 * `@sftinc/openrouter-agent` — package entrypoint.
 *
 * A small, typed Node.js + TypeScript agent-loop wrapper around
 * [OpenRouter](https://openrouter.ai). Provide a model, a system prompt, and
 * a set of {@link Tool}s; the loop drives the assistant ↔ tool conversation,
 * streams structured {@link AgentEvent}s as it progresses, and persists
 * conversation history through a pluggable {@link SessionStore}.
 *
 * The public surface is intentionally narrow:
 *
 * - **OpenRouter client** — {@link setOpenRouterClient}, {@link OpenRouterClient},
 *   {@link OpenRouterError}, plus the request/response and configuration
 *   types ({@link LLMConfig}, {@link OpenRouterClientOptions},
 *   {@link OpenRouterTool}, {@link CompletionsRequest},
 *   {@link CompletionsResponse}).
 * - **Tool layer** — {@link Tool} and its config/dependency/result types
 *   ({@link ToolConfig}, {@link ToolDisplayHooks}, {@link ToolDeps},
 *   {@link ToolResult}).
 * - **Agent layer** — {@link Agent}, its config/options ({@link AgentConfig},
 *   {@link AgentRunOptions}), the event vocabulary
 *   ({@link AgentEvent}, {@link AgentDisplayHooks}, {@link EventDisplay},
 *   {@link EventEmit}, {@link ToolApprovalRequest}, {@link defaultDisplay}),
 *   and the event-consumer helpers ({@link consumeAgentEvents},
 *   {@link AgentEventHandlers}, {@link displayOf}).
 * - **Sessions** — the {@link SessionStore} interface, the bundled
 *   {@link InMemorySessionStore}, and the {@link SessionBusyError} thrown
 *   *synchronously* from `Agent.run()` when a second concurrent run is started
 *   for the same `sessionId` (wrap the call site, not the `await`).
 * - **Conversation types** — wire-shape primitives ({@link Message},
 *   {@link ContentPart}, {@link ToolCall}, {@link Usage}) and the
 *   {@link Result} returned from `Agent.run()`.
 *
 * Internal helpers in `src/lib/` (id generation, metric merging, tool-message
 * builders) are not re-exported from this entrypoint, except
 * {@link flattenUsageLog}; consumers should not depend on them.
 *
 * ## Subfolder map
 *
 * - `src/openrouter/` — HTTP client, wire types, default-client registry.
 * - `src/tool/` — {@link Tool} class and tool-result/dependency types.
 * - `src/agent/` — {@link Agent}, the run loop, and event types.
 * - `src/session/` — pluggable session persistence.
 * - `src/helpers/` — event display, consumption, NDJSON codec, HTTP adapters.
 * - `src/types/` — shared message / content-part / usage / result shapes.
 * - `src/lib/` — internal shared utilities; only {@link flattenUsageLog} is
 *   exported from the package.
 *
 * @example
 * Quick start — register the project's OpenRouter client once at startup,
 * define tools, and run an {@link Agent}:
 * ```ts
 * import { z } from "zod";
 * import { setOpenRouterClient, Tool, Agent } from "@sftinc/openrouter-agent";
 *
 * setOpenRouterClient({
 *   title: "my-app",
 *   chat: {
 *     max_completion_tokens: 2000,
 *     temperature: 0.3,
 *   },
 * });
 *
 * const calculator = new Tool({
 *   name: "calculator",
 *   description: "Evaluate a basic arithmetic expression.",
 *   inputSchema: z.object({ expression: z.string() }),
 *   execute: async ({ expression }) =>
 *     String(Function(`"use strict"; return (${expression});`)()),
 * });
 *
 * const agent = new Agent({
 *   name: "demo-assistant",
 *   description: "A helpful assistant with a calculator.",
 *   systemPrompt: "You are concise and helpful.",
 *   tools: [calculator],
 * });
 *
 * const result = await agent.run("What is 347 * 29?");
 * console.log(result.content, result.stopReason, result.usage);
 * ```
 *
 * @example
 * Streaming events from a run. `agent.run()` returns an {@link AgentRun}
 * handle that is both `PromiseLike<Result>` and `AsyncIterable<AgentEvent>`,
 * so the same call site can be either awaited or iterated:
 * ```ts
 * import type { AgentEvent } from "@sftinc/openrouter-agent";
 *
 * for await (const event of agent.run("hello", { sessionId: "user-42" })) {
 *   if (event.type === "tool:start") console.log("→", event.toolName);
 *   if (event.type === "agent:end")  console.log("stop:", event.result.stopReason);
 * }
 * ```
 *
 * @packageDocumentation
 */

/**
 * OpenRouter client surface.
 *
 * Re-exports the value-level pieces of the OpenRouter integration:
 *
 * - {@link setOpenRouterClient} — register the project-wide
 *   {@link OpenRouterClient} (or build one from options). Every
 *   {@link Agent} run without its own `openrouter` client reads it when the
 *   run starts.
 * - {@link OpenRouterClient} — thin HTTP client for OpenRouter's
 *   `/chat/completions`, embeddings, audio transcription and alpha Decisions
 *   endpoints and the home for project-wide LLM defaults (model, sampling
 *   knobs, etc.) and OpenRouter auth/attribution headers.
 * - {@link OpenRouterError} — thrown by the client on a non-2xx response or
 *   a provider error in the body; carries the status or provider code, the
 *   parsed body, and provider metadata.
 * - {@link DEFAULT_CHAT_MODEL}, {@link DEFAULT_EMBEDDINGS_MODEL},
 *   {@link DEFAULT_TRANSCRIPTION_MODEL} and {@link DEFAULT_DECISIONS_MODEL}
 *   (experimental) — the model ids the client sends when neither the request
 *   nor the client's defaults name one.
 */
export {
  setOpenRouterClient,
  OpenRouterClient,
  DEFAULT_CHAT_MODEL,
  DEFAULT_EMBEDDINGS_MODEL,
  DEFAULT_TRANSCRIPTION_MODEL,
  DEFAULT_DECISIONS_MODEL,
  OpenRouterError,
  StreamTruncatedError,
  IdleTimeoutError,
  defaultIsRetryable,
  RetryableProviderError,
} from "./openrouter/index.js";
/**
 * OpenRouter type surface.
 *
 * Re-exports the type-level shapes used to talk to OpenRouter's chat
 * completions API and to configure the client / per-call overrides:
 *
 * - {@link LLMConfig} — every wire-body field except `messages` and `tools`
 *   (model, sampling knobs, `reasoning`, `response_format`, `tool_choice`,
 *   `plugins`, etc.). Used as the override shape at every layer
 *   (project client, agent, run, tool call).
 * - {@link CacheControl} — the `{ type: "ephemeral", ttl? }` prompt-cache
 *   marker used by `LLMConfig.cache_control` and `AgentConfig.cache`.
 * - {@link OpenRouterClientOptions} — transport fields (`apiKey`, `title`,
 *   `referer`, `retry`) plus per-namespace defaults (`chat`, `embeddings`,
 *   `audio`, `decisions`), accepted by `new OpenRouterClient(options)` and
 *   {@link setOpenRouterClient}.
 * - {@link OpenRouterTool} — the wire shape advertised to the model for a
 *   callable tool (a function tool or a {@link ServerTool}).
 * - {@link ServerTool} — an OpenRouter-hosted tool (`{ type: "openrouter:…",
 *   parameters? }`) such as `openrouter:datetime` or `openrouter:web_search`.
 * - {@link CompletionsRequest} — the request body posted to
 *   `/chat/completions`: `LLMConfig` + `messages` + optional `tools`.
 * - {@link CompletionsResponse} — the parsed response body returned from
 *   `client.chat.create()`.
 * - {@link DecisionsRequest}, {@link DecisionsResponse} and
 *   {@link DecisionsDefaults}, with the question, answer and asset types
 *   they use — the shapes of `client.decisions.create()`. OpenRouter marks
 *   this endpoint alpha; its shape may change, and this API may change in a
 *   minor release.
 */
export type {
  CacheControl,
  LLMConfig,
  OpenRouterClientOptions,
  OpenRouterTool,
  ServerTool,
  CompletionsRequest,
  CompletionsResponse,
  RetryConfig,
  RetryBudget,
  CompletionChunk,
  StreamingChoice,
  ToolCallDelta,
  NonStreamingChoice,
  ErrorResponse,
  FunctionTool,
  RequestOptions,
  EmbedRequest,
  EmbedResponse,
  EmbeddingsDefaults,
  TranscriptionRequest,
  TranscriptionResponse,
  TranscriptionsDefaults,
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
} from "./openrouter/index.js";
/**
 * Tool layer.
 *
 * Re-exports the {@link Tool} class — a typed, async function the model is
 * allowed to call. Inputs are validated with a Zod schema; the JSON Schema
 * sent to the model is generated automatically via Zod 4's `z.toJSONSchema()`.
 * The {@link Agent}'s loop advertises the tool to the model, parses and
 * validates each `tool_call`, runs `execute`, and feeds the result back as a
 * `role: "tool"` conversation message.
 */
export { Tool } from "./tool/index.js";
/**
 * Tool type surface.
 *
 * Re-exports the type-level shapes used when defining or consuming tools:
 *
 * - {@link ToolConfig} — constructor argument for `new Tool(...)`
 *   (`name`, `description`, `inputSchema`, `execute`, optional `display`
 *   and `needsApproval`).
 * - {@link ToolDisplayHooks} — optional UI metadata bundle
 *   (`title`, `start`, `success`, `error`) attached to tool
 *   events so consumers can render structured tool cards.
 * - {@link ToolDeps} — the second argument every `execute` receives:
 *   inner `chat` for nested LLM calls, `embed` for embeddings,
 *   `transcribe` for audio transcription, `decide` for alpha Decisions
 *   calls, `toolUseId` and `startedAt` (this call's id and start time, as on
 *   its `tool:start`), `emit` for custom events, the
 *   run's `signal` / `runId` / `parentRunId`, `getMessages` for a live
 *   snapshot of the loop's conversation, the caller's `context`, and
 *   `openrouter`, the calling run's client.
 * - {@link ToolResult} — the normalized success/error shape `execute` may
 *   return (`{ content, metadata? }` or `{ error, metadata? }`); plain
 *   strings and other values are coerced into this shape.
 */
export type { ToolConfig, ToolDisplayHooks, ToolDeps, ToolResult } from "./tool/index.js";
/**
 * Agent layer (primary entry point).
 *
 * Re-exports the {@link Agent} class — owner of the run loop, the tool
 * registry, and the session store. Each run resolves its
 * {@link OpenRouterClient} when it starts: the run's `openrouter` option, the
 * agent's, the one registered via {@link setOpenRouterClient}, else one built
 * from `OPENROUTER_API_KEY`. An `Agent` exposes a single run method: `agent.run(input, options?)`
 * returns an {@link AgentRun} handle that is *both* `PromiseLike<Result>` and
 * `AsyncIterable<AgentEvent>`. Either `await` it for the final {@link Result},
 * or `for await` it to observe {@link AgentEvent}s as they happen — choose
 * one consumption shape per call (a single `AgentRun` is single-consumer).
 *
 * `Agent` also extends {@link Tool}, so an agent can be passed straight into
 * another agent's `tools` array as a subagent.
 */
export { Agent, AgentRun } from "./agent/index.js";
/**
 * Symbol used to attach a subagent's inner {@link Result} to its tool
 * `metadata` and to the parent run's `"agent"` {@link UsageLogEntry}. The
 * slot is non-enumerable; use it to drill from a parent's tool-end or
 * usage-log entry into the subagent's own activity (e.g. via
 * {@link flattenUsageLog}).
 */
export { INNER_RESULT_KEY } from "./types/index.js";
/**
 * Agent type surface.
 *
 * Re-exports the type-level shapes used to construct and invoke an
 * {@link Agent}:
 *
 * - {@link AgentConfig} — constructor argument for `new Agent(...)`
 *   (`name`, `description`, optional `client` / `systemPrompt` / `tools` /
 *   `parallelTools` / `inputSchema` / `maxTurns` / `maxCost` / `sessionStore` /
 *   `display` / `asTool` / `retry` / `cache`).
 * - {@link AgentRunOptions} — second argument to `agent.run`
 *   (`sessionId`, `system`, `signal`, `maxTurns`, `maxCost`, per-run `client`
 *   overrides, `retry`, `context`, `approve`, internal `parentRunId`).
 * - {@link AgentRun} — the handle returned from `agent.run`; satisfies both
 *   `PromiseLike<Result>` and `AsyncIterable<AgentEvent>`.
 */
export type {
  AgentConfig,
  AgentRunOptions,
  CacheConfig,
  CacheControlInput,
} from "./agent/index.js";
/**
 * Session layer.
 *
 * Re-exports the value-level pieces of the session subsystem:
 *
 * - {@link InMemorySessionStore} — the bundled `SessionStore` implementation
 *   suitable for local development and single-process servers. Production
 *   deployments should implement {@link SessionStore} on top of Redis,
 *   Postgres, or similar.
 * - {@link SessionBusyError} — thrown *synchronously* from `Agent.run()`
 *   (before the {@link AgentRun} handle is returned) when a second
 *   concurrent run is started for the same `sessionId`. Wrap the call site
 *   in a `try/catch` rather than wrapping the `await`. Surface this as HTTP
 *   409 from your server.
 */
export { InMemorySessionStore, SessionBusyError } from "./session/index.js";
/**
 * Session type surface.
 *
 * Re-exports the {@link SessionStore} interface — the contract used by
 * {@link Agent} to read conversation history at the start of a run and
 * write the new tail back on a clean finish. The interface is three async
 * methods: `get`, `set`, `delete`. The system role is never persisted; on a
 * failed/aborted run, the session is not written back, so retrying the same
 * user message is safe.
 *
 * - {@link SessionRecord} — the value `SessionStore.get` resolves to: the
 *   stored `messages` plus ISO-8601 `createdAt` / `updatedAt`.
 * - {@link InMemorySessionStoreOptions} — construction options for
 *   {@link InMemorySessionStore} (`ttlMs` for idle TTL, `now` for clock
 *   injection).
 */
export type { SessionStore, SessionRecord, InMemorySessionStoreOptions } from "./session/index.js";
/**
 * Event display and consumption helpers.
 *
 * - {@link defaultDisplay} — fallback that produces a sensible
 *   `{ title, content? }` for any {@link AgentEvent} without an explicit
 *   `display` field.
 * - {@link displayOf} — preferred call-site helper; returns
 *   `event.display ?? defaultDisplay(event)` so consumers cannot accidentally
 *   drop the SDK fallback.
 * - {@link consumeAgentEvents} — typed dispatcher over an
 *   `AsyncIterable<AgentEvent>` that routes each event to a per-variant
 *   handler defined by {@link AgentEventHandlers}.
 * - {@link streamText} — async-iterable of assistant text chunks; yields
 *   each `message:delta.content` and falls back to the final assistant message
 *   when no deltas arrive.
 * - {@link serializeEvent} / {@link serializeEventsAsNDJSON} /
 *   {@link readEventStream} — NDJSON codec for streaming events over HTTP.
 *   The serializer yields a synthetic error line on iterator throw; the
 *   reader yields a synthetic error event on malformed lines, so consumers
 *   never see a hard parse failure terminating the iteration.
 * - {@link pipeEventsToNodeResponse} / {@link eventsToWebResponse} —
 *   low-level adapters that stream events as NDJSON to a Node
 *   `ServerResponse` or a Web `Response` respectively. Both share
 *   {@link ResponseAdapterOptions} and wire abort on transport close.
 * - {@link handleAgentRun} / {@link handleAgentRunWebResponse} — Node and
 *   Web high-level handlers that compose `agent.run` + abort wiring +
 *   `SessionBusyError` → 409 mapping and delegate the stream to the
 *   appropriate low-level adapter. Drop down to
 *   {@link pipeEventsToNodeResponse} / {@link eventsToWebResponse} when
 *   you need custom request handling.
 */
export {
  defaultDisplay,
  displayOf,
  consumeAgentEvents,
  streamText,
  serializeEvent,
  serializeEventsAsNDJSON,
  readEventStream,
  pipeEventsToNodeResponse,
  eventsToWebResponse,
  handleAgentRun,
  handleAgentRunWebResponse,
} from "./helpers/index.js";
export type { AgentEventHandlers } from "./helpers/index.js";
export type { NodeResponseLike, ResponseAdapterOptions } from "./helpers/index.js";
export type { HandleAgentRunOptions, HandleAgentRunNodeOptions } from "./helpers/index.js";
/**
 * Agent event vocabulary.
 *
 * Re-exports the type-level shapes describing what the loop emits:
 *
 * - {@link AgentDisplayHooks} — optional `start` / `end` UI hooks on
 *   {@link AgentConfig} that decorate `agent:start` and `agent:end` events.
 * - {@link AgentEvent} — discriminated union of the run's events
 *   (`agent:start`, `message:delta`, `message:preamble`, `message`, `retry`,
 *   `tool:approval`, `tool:start`, `tool:end` success/error, `error`,
 *   `agent:end`), plus
 *   `tool:progress`, which the loop never emits and a tool may emit through
 *   `deps.emit`. Every event carries a `runId` and nested subagent events
 *   carry a `parentRunId`.
 * - {@link EventDisplay} — `{ title, content? }` shape attached to events
 *   for direct UI rendering.
 * - {@link EventEmit} — the `(event: AgentEvent) => void` callback shape used
 *   internally to push events into the stream (also exposed to tools via
 *   `deps.emit`).
 * - {@link ToolApprovalRequest} — a tool call waiting for approval
 *   (`runId`, `toolUseId`, `toolName`, the validated `input`, `display`):
 *   what the run's `approve` option receives and what a `tool:approval`
 *   event carries.
 */
export type {
  AgentDisplayHooks,
  AgentEvent,
  EventDisplay,
  EventEmit,
  ToolApprovalRequest,
} from "./agent/index.js";
/**
 * Conversation primitives and run result.
 *
 * Re-exports the type-level shapes that describe messages on the wire and
 * the value returned from `Agent.run()`:
 *
 * - {@link Message} — a single conversation message (`system`, `user`,
 *   `assistant`, or `tool` role) with string or {@link ContentPart}[]
 *   content and optional `tool_calls` / `tool_call_id`.
 * - {@link ContentPart} — a single piece of structured message content
 *   (text, image, etc.) used inside multimodal `content` arrays.
 * - {@link ToolCall} — the wire shape of a model-emitted tool invocation
 *   (id, type, function name + JSON-string arguments).
 * - {@link ReasoningDetail} — a structured reasoning entry on an assistant
 *   message; send entries back unchanged on later turns.
 * - {@link Annotation} — a citation or parsed-file record on an assistant
 *   message (`url_citation`, `file` or `web_search_citation`).
 * - {@link Usage} — token and cost totals returned by OpenRouter; the loop
 *   accumulates these across every completion in a run.
 * - {@link Result} — the final value returned from `Agent.run()`:
 *   `runId`, `content`, full `messages`, `stopReason`, `usage`, the per-call
 *   `usageLog`, `generationIds`, and optional `error` (when
 *   `stopReason === "error"`).
 * - {@link UsageLogSource} / {@link UsageLogEntry} — discriminator and shape
 *   for the per-call entries appended to {@link Result.usageLog}. Each entry
 *   accounts for one LLM call (`turn`, `tool`, `agent`, `embed`,
 *   `transcribe`, or `decide`) and folds
 *   field-by-field into {@link Result.usage}.
 */
export type {
  Message,
  ContentPart,
  ToolCall,
  ReasoningDetail,
  Annotation,
  Usage,
  Result,
  UsageLogSource,
  UsageLogEntry,
} from "./types/index.js";

/**
 * Helpers for working with {@link Result.usageLog}.
 *
 * Re-exports {@link flattenUsageLog} from `src/lib/`. Subagent invocations
 * appear in `usageLog` as a single `"agent"` summary entry; this helper
 * recurses into each subagent's inner log (reachable via the
 * {@link INNER_RESULT_KEY} Symbol on the entry) and returns a flat array of
 * leaf entries (`"turn"`, `"tool"`, `"embed"`, `"transcribe"`, `"decide"`).
 */
export { flattenUsageLog } from "./lib/index.js";
