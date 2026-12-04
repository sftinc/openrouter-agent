/**
 * Type definitions shared between the agent loop and tool implementations.
 *
 * Defines the normalized {@link ToolResult} shape produced from any tool's
 * return value, and the {@link ToolDeps} bundle of dependencies the loop
 * injects into every `Tool.execute()` call (LLM completion callback, abort
 * signal, run identifiers, message snapshot, and an event emitter for
 * tools that bubble their own events into the parent stream).
 *
 * @module tool/types
 */
import type { Message, ToolCall, Usage } from "../types/index.js";
import type {
  Annotation,
  DecisionsRequest,
  DecisionsResponse,
  EmbedRequest,
  EmbedResponse,
  LLMConfig,
  OpenRouterClient,
  OpenRouterTool,
  TranscriptionRequest,
  TranscriptionResponse,
} from "../openrouter/index.js";
import type { AgentEvent } from "../agent/index.js";

/**
 * Normalized tool result. Tools may return any value: a bare string, number,
 * object, or array becomes the success payload. To signal failure, either
 * throw (the loop catches) or return `{ error: "message" }`. `metadata` is
 * optional and never sent to the model — it's for events, UI, and logs.
 *
 * A string return from a tool handler is sugar for `{ content: string }`.
 * A non-string return that isn't already a ToolResult is wrapped as
 * `{ content: value }`. Non-string `content` is JSON-stringified before
 * being sent to the model.
 *
 * The two arms are mutually exclusive — a result is either a success
 * (with `content`) or a failure (with `error`), never both.
 */
export type ToolResult =
  | {
      /**
       * The success payload returned to the model. May be any JSON-serializable
       * value; non-string values are JSON-stringified at the wire boundary.
       */
      content: unknown;
      /**
       * Optional auxiliary data attached to the `tool:end` event (its success
       * variant). Never included in the message sent back to the model.
       */
      metadata?: Record<string, unknown>;
    }
  | {
      /**
       * Human-readable failure message. Forwarded to the model in the
       * `role: "tool"` reply so it can recover or apologize.
       */
      error: string;
      /**
       * Optional auxiliary data attached to the `tool:end` event (its error
       * variant). Never included in the message sent back to the model.
       */
      metadata?: Record<string, unknown>;
    };

/**
 * Dependencies injected into every tool's `execute()` call. The loop always
 * sets every field. `chat`, `embed`, `transcribe`, `decide`, `toolUseId` and
 * `startedAt` are required; the rest are optional so a direct `execute` call
 * can pass fewer. Agents used as subagents rely on `emit` and `runId` to
 * bubble their own events up into the parent's stream.
 *
 * Tools generally need only `chat` (for nested LLM calls) and `signal`
 * (to honor cancellation); `embed`, `transcribe` and `decide` cover the
 * other OpenRouter endpoints and log their usage the same way. The
 * remaining fields exist for advanced cases such as wrapping an `Agent`
 * as a tool.
 */
export interface ToolDeps {
  /**
   * Issue a one-shot LLM completion using the active agent's OpenRouter
   * client and default model/options. Useful for tools that want to ask
   * the model a follow-up question without spawning a full subagent.
   *
   * @param messages The full conversation to send. Caller is responsible
   *   for assembling system/user/assistant turns; the loop does not inject
   *   anything here.
   * @param options Optional per-call overrides.
   * @param options.client Override the {@link LLMConfig} (model, sampling
   *   params, provider routing, etc.) for just this call.
   * @param options.tools Override the OpenRouter tool list advertised on
   *   this call. Pass `[]` to forbid tool use.
   * @returns The completion's `content` (or `null` on tool-only turns),
   *   {@link Usage} accounting, any `tool_calls` the model produced, and
   *   any `annotations` such as URL citations.
   *   A tool call the model returned without an id gets a generated
   *   `call_…` id.
   * @throws OpenRouterError When the provider reports an error mid-stream:
   *   the provider's `code`, `message` and `metadata`, or code `502` with
   *   "Unknown error from provider" for a bare `finish_reason: "error"`. The
   *   partial response assembled before the error is on `err.body`. The
   *   call is not retried, and its usage is still logged.
   */
  chat: (
    messages: Message[],
    options?: { client?: LLMConfig; tools?: OpenRouterTool[] },
  ) => Promise<{
    content: string | null;
    usage: Usage;
    tool_calls?: ToolCall[];
    annotations?: Annotation[];
  }>;
  /**
   * Issue an embeddings call using the active agent's OpenRouter client and
   * configured `embeddings` defaults. Usage from the response is folded into
   * the run's `Result.usage` and recorded as a `"embed"` entry on
   * `Result.usageLog`, attributed to the calling tool.
   *
   * @param request The embedding request. `model` falls through client
   *   `embeddings.model` default → the default
   *   embeddings model.
   * @returns The parsed {@link EmbedResponse}.
   * @throws Whatever {@link EmbeddingsNamespace.create} throws.
   * @example
   * ```ts
   * const res = await deps.embed({ input: "hello" });
   * const vec = res.data[0].embedding;
   * ```
   */
  embed: (request: EmbedRequest) => Promise<EmbedResponse>;
  /**
   * Issue a transcription call using the active agent's OpenRouter client
   * and configured `audio.transcriptions` defaults. Usage from the response
   * is folded into `Result.usage` and recorded as a `"transcribe"` entry on
   * `Result.usageLog`, attributed to the calling tool.
   *
   * @param request The transcription request. `input_audio` is required;
   *   `model` falls through client default → the default
   *   transcription model.
   * @returns The parsed {@link TranscriptionResponse}.
   * @throws Whatever {@link TranscriptionsNamespace.create} throws.
   * @example
   * ```ts
   * const res = await deps.transcribe({
   *   input_audio: { data: base64, format: "wav" },
   *   language: "en",
   * });
   * console.log(res.text);
   * ```
   */
  transcribe: (request: TranscriptionRequest) => Promise<TranscriptionResponse>;
  /**
   * Ask a Decisions model typed questions about some content, using the
   * active agent's OpenRouter client and its configured `decisions`
   * defaults. Usage from the response is folded into `Result.usage` and
   * recorded as a `"decide"` entry on `Result.usageLog`, attributed to the
   * calling tool. A call that throws records no usage.
   *
   * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
   *
   * @experimental
   * @param request The Decisions request. `model` falls through client
   *   `decisions.model` default → the default decisions model.
   * @returns The parsed {@link DecisionsResponse}: one answer per question,
   *   under the question's key. A `refusal` answer is data, not an error.
   * @throws Whatever {@link DecisionsNamespace.create} throws.
   * @example
   * ```ts
   * const res = await deps.decide({
   *   state: "Checkout shows a blank page.",
   *   questions: { ok: { type: "noul", instructions: "Is this a bug report?" } },
   * });
   * const ok = res.answers.ok;
   * if (ok?.type === "noul") console.log(ok.noul);
   * ```
   */
  decide: (request: DecisionsRequest) => Promise<DecisionsResponse>;
  /**
   * Identifier of this tool call: the same value as this call's
   * `tool:start.toolUseId`. With `startedAt`, it lets a tool emit a
   * `tool:progress` event that a consumer can match to its `tool:start`.
   * Required, so a hand-built `ToolDeps` must supply it.
   *
   * @example
   * ```ts
   * import { Tool } from "@sftinc/openrouter-agent";
   * import { z } from "zod";
   *
   * const slow = new Tool({
   *   name: "slow",
   *   description: "A long job that reports progress.",
   *   inputSchema: z.object({}),
   *   execute: async (_args, deps) => {
   *     deps.emit?.({
   *       type: "tool:progress",
   *       runId: deps.runId!,
   *       toolUseId: deps.toolUseId,
   *       startedAt: deps.startedAt,
   *       elapsedMs: Date.now() - deps.startedAt,
   *     });
   *     return "done";
   *   },
   * });
   * ```
   */
  toolUseId: string;
  /**
   * Wall-clock epoch ms when this call started: the same value as this
   * call's `tool:start.startedAt`. Required, so a hand-built `ToolDeps` must
   * supply it. See `toolUseId` for an example.
   */
  startedAt: number;
  /**
   * Push an {@link AgentEvent} into the calling run's event stream. Set on
   * every call made from an `Agent` run; optional only so a tool can be
   * tested with a hand-built `ToolDeps`. A subagent (an `Agent` used as a
   * tool) uses it to pass its own events, such as nested tool calls, up to
   * the outer consumer. Events emitted after the run has ended are dropped.
   */
  emit?: (event: AgentEvent) => void;
  /**
   * Abort signal tied to the current run. Aborts when the run's `signal`
   * (`AgentRunOptions.signal`) aborts. Tools performing I/O should pass
   * this through to `fetch`, child processes, etc. so cancellation
   * propagates promptly.
   *
   * The run doesn't wait for a tool that ignores it: on abort the tool is
   * abandoned and the call ends with the tool error `"cancelled"`. A
   * subagent (an `Agent` used as a tool) is awaited instead, since it stops
   * on the signal itself and returns its aborted `Result`. An
   * abandoned tool keeps running in the background, but once the run has
   * ended its `emit` events and the usage of its `chat`, `embed`,
   * `transcribe` and `decide` calls are dropped.
   */
  signal?: AbortSignal;
  /**
   * Identifier of the current run. Same value as the `runId` on every
   * agent event for this run. Useful for correlating logs.
   */
  runId?: string;
  /**
   * Identifier of the parent run when this tool is executing inside a
   * subagent. Undefined for top-level runs.
   */
  parentRunId?: string;
  /**
   * Snapshot of the loop's in-memory messages at the moment of the call:
   * prior session history, the user input, and every completed
   * assistant/tool turn produced earlier in this run.
   *
   * The assistant message currently invoking this tool is excluded so the
   * snapshot is always a valid conversation that can be forwarded to any
   * LLM provider (Anthropic in particular rejects an unmatched `tool_use`
   * block, which would otherwise occur because the in-flight tool has no
   * `tool_result` yet — it _is_ the result). For parallel tool calls in a
   * batch, sibling tools' results are also excluded so the snapshot stays
   * a valid conversation; tools that need their own invocation context
   * receive it via `Tool.execute`'s validated `args` parameter.
   *
   * The system prompt is never included; it is only injected at the
   * OpenRouter wire boundary. Returns a fresh array each call; mutating it
   * does not affect the loop.
   *
   * @returns A defensive copy of the conversation visible to this tool
   *   call, ending at the last completed turn.
   */
  getMessages?: () => Message[];
  /**
   * Caller-supplied data for the current run, made available to tools and
   * propagated verbatim into every subagent invocation. Set once at the
   * top-level {@link Agent.run} call via {@link AgentRunOptions.context};
   * never seen by the LLM.
   *
   * Shared by reference with sibling tools, subagents and the caller; treat
   * it as read-only. `undefined` when the caller did not supply one.
   *
   * @example
   * ```ts
   * import { Tool } from "./tool";
   * import { z } from "zod";
   *
   * const calendar = new Tool({
   *   name: "search_calendar",
   *   description: "Find events on the user's calendar.",
   *   inputSchema: z.object({ query: z.string() }),
   *   execute: async ({ query }, deps) => {
   *     const ctx = deps.context ?? {};
   *     return await calendarApi.search({
   *       userId: ctx.userId as string,
   *       timezone: (ctx.timezone as string) ?? "UTC",
   *       query,
   *     });
   *   },
   * });
   * ```
   */
  context?: Record<string, unknown>;
  /**
   * The OpenRouter client the current run resolved: the run's
   * `openrouter` option, else its agent's, else the one registered with
   * `setOpenRouterClient`, else one built from `OPENROUTER_API_KEY`.
   * `chat`, `embed`, `transcribe` and `decide` already go through it. A subagent
   * (an `Agent` used as a tool) runs on it unless the subagent was built with
   * its own `openrouter`, so a per-run (per-tenant) client reaches every
   * subagent. Set on every call made from an `Agent` run; optional only so a
   * tool can be tested with a hand-built `ToolDeps`.
   *
   * @example
   * ```ts
   * import { Tool } from "./tool";
   * import { z } from "zod";
   *
   * const raw = new Tool({
   *   name: "raw_complete",
   *   description: "Call the run's client directly, without usage logging.",
   *   inputSchema: z.object({ prompt: z.string() }),
   *   execute: async ({ prompt }, deps) => {
   *     const res = await deps.openrouter!.chat.create({
   *       messages: [{ role: "user", content: prompt }],
   *     });
   *     return res.choices[0]?.message.content ?? "";
   *   },
   * });
   * ```
   */
  openrouter?: OpenRouterClient;
}
