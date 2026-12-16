/**
 * `runLoop` — the streaming agent driver.
 *
 * Implements the per-turn cycle: stream a completion, fold its chunks with
 * `assembleCompletionsResponse`, emit lifecycle events, dispatch tool invocations, persist sessions
 * transactionally on clean termination, and produce a final {@link Result}.
 *
 * This module is the lower-level engine behind {@link Agent.run}. Most
 * consumers should use `Agent` rather than calling `runLoop` directly.
 */
import { debugOn } from "../lib/index.js";
import { INNER_RESULT_KEY } from "../types/index.js";
import type { Message, Result, Usage, UsageLogEntry } from "../types/index.js";
import type {
  CompletionChunk,
  CompletionsResponse,
  DecisionsRequest,
  DecisionsResponse,
  EmbedRequest,
  EmbedResponse,
  LLMConfig,
  NonStreamingChoice,
  OpenRouterClient,
  OpenRouterTool,
  RequestOptions,
  OpenRouterError,
  ServerTool,
  TranscriptionRequest,
  TranscriptionResponse,
} from "../openrouter/index.js";
import {
  assembleCompletionsResponse,
  completionsResponseError,
  withRetry,
  createRetryBudget,
  resolveRetryConfig,
  RetryableProviderError,
  type RetryConfig,
} from "../openrouter/index.js";
import type { ToolCall } from "../types/index.js";
import { Tool } from "../tool/index.js";
import type { ToolDeps, ToolResult } from "../tool/index.js";
import type { SessionStore } from "../session/index.js";
import type { AgentDisplayHooks, EventDisplay, EventEmit, ToolApprovalRequest } from "./events.js";
import {
  generateId,
  mergeNumericRecords,
  buildToolResultMessage,
  buildToolErrorMessage,
  withoutUndefined,
} from "../lib/index.js";
import type { CacheConfig } from "./applyCacheControl.js";
import { applyCacheControl } from "./applyCacheControl.js";

/**
 * The tools that stop on the run's signal themselves and return their aborted
 * {@link Result}, so {@link executeToolCall} awaits them instead of racing them
 * against the signal. `Agent`'s constructor adds every instance, subclasses
 * included. It lives here so `loop.ts` never imports `Agent.ts`.
 *
 * @example
 * ```ts
 * import { subagents } from "./loop.js";
 *
 * const isSubagent = subagents.has(tool);
 * ```
 */
export const subagents = new WeakSet<object>();

/**
 * Mapping from OpenRouter `finish_reason` values to our internal
 * {@link Result.stopReason}. The loop looks up only the cut-off reasons
 * (`length`, `content_filter`) here; a `stop` turn ends the run as `done` only
 * when it has no tool calls. The `tool_calls` finish reason is intentionally
 * absent: when tool calls are present the loop continues for another turn.
 */
const FINISH_REASON_TO_STOP: Record<string, Result["stopReason"]> = {
  stop: "done",
  length: "length",
  content_filter: "content_filter",
};

/**
 * Static configuration for a {@link runLoop} invocation. Built once per
 * Agent.run call by {@link Agent} and held constant for the lifetime of
 * the loop.
 */
export interface RunLoopConfig {
  /** Agent name reported on `agent:start` events and used in default display titles. */
  agentName: string;
  /**
   * Default system prompt; overridable per-run via {@link RunLoopOptions.system}.
   *
   * Either a string (used verbatim) or a function called with the run's
   * resolved {@link RunLoopOptions.context} that returns the system-prompt
   * string. The function is invoked once per LLM request, so functions that
   * embed time-sensitive values (e.g. the user's current local time) are
   * re-evaluated on every turn.
   */
  systemPrompt?: string | ((context: Record<string, unknown> | undefined) => string);
  /** Base OpenRouter client overrides (model, temperature, provider routing, etc.). */
  client: LLMConfig;
  /**
   * Registered tools, sent to the model in this order. Empty array if the
   * agent has no tools. A {@link ServerTool} is sent as given; OpenRouter runs
   * it, so the loop never dispatches a call for it.
   */
  tools: (Tool<any> | ServerTool)[];
  /** Cap on LLM-call/tool-execution cycles. Hitting it terminates with `stopReason: "max_turns"`. */
  maxTurns: number;
  /** Optional session backing store; required only when callers also pass `sessionId`. */
  sessionStore?: SessionStore;
  /**
   * The OpenRouter streaming surface. Structurally typed — tests and other
   * environments can supply a mock implementing `createStream`, `embed`,
   * `transcribe` and `decide`.
   */
  openrouter: {
    /**
     * Issue a streaming completion. Must yield chunks in OpenRouter's SSE
     * shape (see {@link CompletionChunk}). The optional `signal` aborts the
     * underlying HTTP request when the run is cancelled.
     */
    createStream: (
      request: { messages: Message[]; tools?: OpenRouterTool[] } & LLMConfig,
      signalOrOptions?: AbortSignal | RequestOptions,
    ) => AsyncIterable<CompletionChunk>;
    /**
     * Issue a non-streaming embeddings call. Used by tools via
     * {@link ToolDeps.embed}. The optional `signal` aborts the underlying
     * HTTP request when the run is cancelled.
     */
    embed: (request: EmbedRequest, signal?: AbortSignal) => Promise<EmbedResponse>;
    /**
     * Issue a non-streaming transcription call. Used by tools via
     * {@link ToolDeps.transcribe}. The optional `signal` aborts the underlying
     * HTTP request when the run is cancelled.
     */
    transcribe: (
      request: TranscriptionRequest,
      signal?: AbortSignal,
    ) => Promise<TranscriptionResponse>;
    /**
     * Issue a Decisions call. Used by tools via {@link ToolDeps.decide}. The
     * optional `signal` aborts the underlying HTTP request when the run is
     * cancelled.
     *
     * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
     *
     * @experimental
     */
    decide: (request: DecisionsRequest, signal?: AbortSignal) => Promise<DecisionsResponse>;
  };
  /**
   * The {@link OpenRouterClient} this run resolved. Handed to every tool as
   * {@link ToolDeps.openrouter}, which is how a subagent runs on the calling
   * run's client. The loop itself calls only {@link RunLoopConfig.openrouter}.
   */
  openrouterClient?: OpenRouterClient;
  /** Optional display hooks merged into lifecycle events. */
  display?: AgentDisplayHooks;
  /**
   * Optional default retry policy applied to every turn's LLM call.
   * `Agent` passes the client's resolved `retry` with the agent's `retry`
   * merged on top. Per-call overrides via {@link RunLoopOptions.retry} merge
   * on top of this (an `undefined` field is skipped). A field set in neither
   * falls through to `DEFAULT_RETRY_CONFIG`.
   */
  retry?: RetryConfig;
  /**
   * Optional cache configuration. When set, the agent's outgoing request
   * is rewritten to attach Anthropic-style `cache_control` markers on the
   * system prompt and/or the last tool definition. See {@link CacheConfig}.
   */
  cache?: CacheConfig;
  /**
   * Whether a turn's tool calls run at the same time. `undefined` or `true`
   * starts them together; only `false` runs them one at a time, in the
   * model's order. Either way the tool messages are appended in the model's
   * order. Set from `AgentConfig.parallelTools`.
   */
  parallelTools?: boolean;
  /**
   * Spending cap in US dollars. Checked before each turn's model call against
   * the run's accumulated `usage.cost`; see {@link RunLoopOptions.maxCost}.
   * Set from `AgentConfig.maxCost`.
   */
  maxCost?: number;
}

/**
 * Per-call options for {@link runLoop}. All fields are optional and may
 * override values from {@link RunLoopConfig}.
 */
export interface RunLoopOptions {
  /**
   * If set, the run resumes the conversation persisted under this id (loaded
   * from {@link RunLoopConfig.sessionStore}) and writes back on a clean
   * terminal stop reason.
   *
   * It is also sent to OpenRouter as `session_id` on every chat request of
   * the run, unless a `client` layer or the client's chat defaults set one. An
   * id longer than 256 characters is never sent; the `runId` goes instead. A
   * subagent sends its own run id. If ids hold personal data, change them or
   * set `client: { session_id }`.
   */
  sessionId?: string;
  /**
   * Override for the system prompt. Wins over both
   * {@link RunLoopConfig.systemPrompt} and any `system` message embedded in
   * an `input: Message[]`.
   *
   * Either a string (used verbatim) or a function called with the run's
   * resolved {@link RunLoopOptions.context} that returns the system-prompt
   * string. The function is invoked once per LLM request.
   */
  system?: string | ((context: Record<string, unknown> | undefined) => string);
  /**
   * Optional cancellation signal. When aborted, the loop terminates with
   * `stopReason: "aborted"` and skips session persistence.
   */
  signal?: AbortSignal;
  /** Per-call override for {@link RunLoopConfig.maxTurns}. */
  maxTurns?: number;
  /** Per-call OpenRouter overrides; merged on top of {@link RunLoopConfig.client}. */
  client?: LLMConfig;
  /**
   * Outer run id when this run is a subagent invocation. Reported on the
   * resulting `agent:start` event so consumers can reconstruct the run tree.
   */
  parentRunId?: string;
  /**
   * Per-call retry override. Merged field-by-field on top of
   * {@link RunLoopConfig.retry}, then on top of `DEFAULT_RETRY_CONFIG`.
   */
  retry?: RetryConfig;
  /**
   * Caller-supplied data made available to tools (via
   * {@link ToolDeps.context}) and to the function form of
   * {@link RunLoopConfig.systemPrompt} / {@link RunLoopOptions.system}.
   * Propagated verbatim into every subagent invocation. Never sent to the
   * LLM. Must be a plain object when set.
   */
  context?: Record<string, unknown>;
  /**
   * Answers approval requests for this run's tool calls. Called for each
   * call to a tool whose `needsApproval` asks, after the arguments pass
   * validation and the `tool:approval` event is emitted, with the
   * {@link ToolApprovalRequest} and the run's signal.
   *
   * Only resolving to exactly `true` runs the call. Anything else declines
   * it, so it fails closed: `false` or any other value gives the tool error
   * `the user declined this tool call`; a throw or a rejection gives
   * `approval failed: <message>`. With no `approve`, a call that needs
   * approval is declined with `this tool needs approval and no approver is
   * configured`, without a `tool:approval` event. A declined call does not
   * end the run; the model sees the error and goes on.
   *
   * The wait is raced against {@link RunLoopOptions.signal}: an abort while
   * it is pending cancels the call (tool error `cancelled`) and ends the
   * run, and an answer that comes after the abort is ignored. In a parallel
   * batch several approvals may be pending at once, and a call waiting for
   * one does not hold back its siblings. Sub-agents ask through the same
   * `approve`, with their own `runId` in the request.
   *
   * @example
   * ```ts
   * import { Agent } from "@sftinc/openrouter-agent";
   *
   * declare const agent: Agent;
   * declare function confirm(question: string): Promise<boolean>;
   *
   * const result = await agent.run("Tidy up /tmp.", {
   *   approve: async (request) => confirm(`Run ${request.toolName}?`),
   * });
   * ```
   */
  approve?: (request: ToolApprovalRequest, signal?: AbortSignal) => Promise<boolean>;
  /**
   * Per-call override for {@link RunLoopConfig.maxCost}: a spending cap in US
   * dollars.
   *
   * Before each turn's model call the loop compares the run's accumulated
   * `Result.usage.cost` with the cap and, at or over it, stops with
   * `stopReason: "max_cost"`. That cost includes `deps.chat`, `embed`,
   * `transcribe`, `decide` and sub-agent costs; usage without a `cost`
   * counts as `0`. `0` stops before the first call. It is a clean stop: the
   * session is saved. The check runs only between calls, so a run can pass
   * the cap by one model call plus its tool batch (approvals included).
   * `done`, `aborted`, `error`, `length`, `content_filter` and, on the last
   * allowed turn, `max_turns` win over it. A sub-agent has its own cap from
   * its own config; this one is not passed down.
   *
   * @example
   * ```ts
   * import { Agent } from "@sftinc/openrouter-agent";
   *
   * declare const agent: Agent;
   *
   * const result = await agent.run("Research this.", { maxCost: 0.25 });
   * if (result.stopReason === "max_cost") console.log(`spent $${result.usage.cost}`);
   * ```
   */
  maxCost?: number;
}

/**
 * The `approve` of the run that built each {@link ToolDeps}, so a sub-agent
 * can ask through its parent run's approver. {@link runLoop} sets it for
 * every deps object it builds when the run has an `approve`; `Agent`'s
 * sub-agent `execute` reads it and passes it to its nested run. It is not a
 * `ToolDeps` field, so tools never see it.
 *
 * @example
 * ```ts
 * import { approvers } from "./loop.js";
 *
 * const approve = approvers.get(deps);
 * ```
 */
export const approvers = new WeakMap<ToolDeps, NonNullable<RunLoopOptions["approve"]>>();

/**
 * Generate a fresh run id with the `run-` prefix.
 *
 * @returns A new opaque id suitable for `runId` on {@link AgentEvent}s.
 */
function newRunId(): string {
  return generateId("run-");
}

/**
 * Construct a zero-initialized {@link Usage} accumulator.
 *
 * @returns A `Usage` with all token counts at `0` and no optional fields.
 */
function zeroUsage(): Usage {
  return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
}

/**
 * Sum two {@link Usage} values with {@link mergeNumericRecords}.
 *
 * Every number is summed key by key, nested detail records included, so a
 * field OpenRouter adds later is summed with no code change. Booleans
 * (`is_byok`), strings and `null` are skipped.
 *
 * @param a The running total. Returned unchanged if `b` is `undefined`.
 * @param b The increment to add. May be `undefined` (no-op).
 * @returns A new `Usage` representing `a + b`. `cost` is `0` when every call
 *   cost `0`, and absent when no call reported one.
 */
function addUsage(a: Usage, b: Usage | undefined): Usage {
  return b ? mergeNumericRecords(a, b)! : a;
}

/**
 * Coerce an arbitrary tool return value into a structured {@link ToolResult}.
 *
 * Accepts:
 * - A bare string (treated as `content`).
 * - An object with `error: string` (treated as a tool failure; preserves `metadata`).
 * - An object with `content` (preserves `metadata`).
 * - Anything else (treated as opaque `content`).
 *
 * @param raw The raw value returned by `Tool.execute`.
 * @returns A normalized {@link ToolResult} suitable for the loop to emit
 *   and forward to the model.
 */
function normalizeToolResult(raw: unknown): ToolResult {
  if (typeof raw === "string") return { content: raw };
  if (raw !== null && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if ("error" in obj && typeof obj.error === "string") {
      return { error: obj.error, metadata: obj.metadata as Record<string, unknown> | undefined };
    }
    if ("content" in obj) {
      return {
        content: obj.content,
        metadata: obj.metadata as Record<string, unknown> | undefined,
      };
    }
  }
  return { content: raw };
}

/**
 * Read the `code`, `message` and `metadata` off a thrown value, in the shape
 * of {@link Result.error} and the `error` of a `retry` event. `code` and
 * `metadata` are always keys of the result, `undefined` when the value has
 * none.
 *
 * @param err The thrown value: typically an `Error`, an {@link OpenRouterError}
 *   or a `RetryableProviderError`; a thrown string or number has
 *   no `message`. `null` and `undefined` throw a `TypeError`.
 * @returns `message` is `err.message` when present, else `String(err)`.
 *
 * @example
 * ```ts
 * const e = errorEnvelope(Object.assign(new Error("rate limited"), { code: 429 }));
 * // => { code: 429, message: "rate limited", metadata: undefined }
 * ```
 */
function errorEnvelope(err: unknown): {
  code?: number;
  message: string;
  metadata?: Record<string, unknown>;
} {
  const e = err as { code?: number; message?: string; metadata?: Record<string, unknown> };
  return { code: e.code, message: e.message ?? String(err), metadata: e.metadata };
}

/**
 * Run a display-resolution callback under a try/catch so a buggy hook can
 * never take down the surrounding run.
 *
 * @template T Return type of the wrapped callback.
 * @param fn Callback that may throw.
 * @returns The callback's return value, or `undefined` if it threw.
 */
function safeDisplay<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

/**
 * Race a tool's `execute` promise against the run's abort signal, so a tool
 * that ignores the signal can't hold the run open.
 *
 * Side effects: adds one `abort` listener to `signal` and removes it once
 * `work` settles. Attaches a no-op `catch` to `work`, so an abandoned tool
 * that rejects later doesn't raise an unhandled rejection.
 *
 * @template T Resolution type of `work`.
 * @param work The tool's in-flight promise. A plain value is accepted too.
 * @param signal The run's abort signal. When `undefined`, `work` is returned
 *   as is.
 * @returns A promise that settles like `work`, unless the signal fires first:
 *   then it rejects with `Error("cancelled")`, at once if the signal has
 *   already fired.
 */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  const p = Promise.resolve(work);
  p.catch(() => {});
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new Error("cancelled"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("cancelled"));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Merge a display hook's partial output with the display-level `title`
 * default, for a tool or for the agent. `title` is evaluated first, then
 * `pickHook` runs. Returns a fully-resolved {@link EventDisplay} only if a
 * string title results (the hook's own `title`, else the default). All hook
 * calls run under {@link safeDisplay}, so a throwing hook can't take down the
 * run.
 *
 * @template A The argument handed to the `title` function form: a tool's
 *   validated arguments, or the agent's `run()` input.
 * @template H The hooks type: `ToolDisplayHooks` or {@link AgentDisplayHooks}.
 * @param hooks The display hooks to consult. `undefined` (a tool without
 *   `display`, an unknown tool name, an agent without `display`) returns
 *   `undefined` at once.
 * @param titleArg The argument passed to `hooks.title` when it is a function.
 * @param pickHook Selector that calls the phase-specific hook (`start`,
 *   `success`, `error`, `end`, `retry`) and returns its partial display.
 * @returns A fully-resolved {@link EventDisplay}, or `undefined` if no
 *   string title could be produced or any hook threw.
 *
 * @example
 * ```ts
 * const display = resolveDisplay(
 *   { title: (n: number) => `Job ${n}`, start: () => ({ content: "queued" }) },
 *   7,
 *   (d) => d.start?.()
 * );
 * // => { title: "Job 7", content: "queued" }
 * ```
 */
function resolveDisplay<A, H extends { title?: string | ((arg: A) => string) }>(
  hooks: H | undefined,
  titleArg: A,
  pickHook: (hooks: H) => Partial<EventDisplay> | undefined,
): EventDisplay | undefined {
  if (!hooks) return undefined;
  return safeDisplay(() => {
    const defaultTitle = typeof hooks.title === "function" ? hooks.title(titleArg) : hooks.title;
    const partial = pickHook(hooks);
    const title = partial?.title ?? defaultTitle;
    if (typeof title !== "string") return undefined;
    return { title, content: partial?.content };
  });
}

/**
 * Pick the agent terminal-state hook for a given `Result`. `success` and
 * `error` apply only to their stopReason; everything else (including
 * `aborted` and `max_turns`) falls through to `end`. If no specific hook
 * matches, `end` is the universal fallback.
 *
 * @param display The agent's display hooks (already known to be defined).
 * @param result The terminal {@link Result} being reported.
 * @returns The partial display payload from the chosen hook, or
 *   `undefined` if no applicable hook is configured.
 */
function pickAgentEndHook(
  display: AgentDisplayHooks,
  result: Result,
): Partial<EventDisplay> | undefined {
  if (result.stopReason === "done" && display.success) return display.success(result);
  if (result.stopReason === "error" && display.error) return display.error(result);
  return display.end?.(result);
}

/**
 * Runs a single tool call from the assistant's response: validates args,
 * executes the tool, normalizes the result, emits start/end events, and
 * returns the `role: "tool"` message to append to the conversation.
 * Extracted from runLoop's main loop so the per-turn flow stays readable.
 *
 * Side effects: emits exactly one `tool:start` and one `tool:end` event on
 * `emit`, preceded by one `tool:approval` when the call is put to `approve`.
 * Logs the result with `console.log` when `OPENROUTER_DEBUG` is set.
 *
 * Approval: for a registered tool with valid arguments and a
 * `needsApproval`, the check runs after validation and before `startedAt` is
 * taken. A predicate gets the validated arguments and its result is read
 * with `Boolean`; then, if it asks, `approve` is called and only exactly
 * `true` runs the call. Both waits are raced against `signal`. A denial
 * (declined, no approver, approver or predicate threw, abort) skips
 * `execute`: the call still gets `tool:start`, then an error `tool:end` with
 * `elapsedMs` `0`. A tool with no `needsApproval` reaches `tool:start`
 * without awaiting anything.
 *
 * Cancellation: if `deps.signal` has fired by the time `tool:start` has been
 * emitted, `execute` is not called and the call ends with the tool error
 * `"cancelled"`. Otherwise `execute` is raced against the signal; on abort
 * the tool is abandoned (it keeps running in the background) and the call
 * ends with `"cancelled"`. A subagent ({@link Agent}) is not raced: it stops
 * on the signal itself, so it is awaited and returns its aborted `Result`.
 *
 * @param toolCall The OpenRouter tool-call shape from the assistant message,
 *   carrying the model-supplied id and JSON-string arguments.
 * @param toolByName Lookup of registered tools by name. An entry missing
 *   here surfaces as a `"tool ... is not registered"` error to the model.
 * @param buildDeps Builds the tool dependencies (signal, runId, parent emit,
 *   completion helpers, call id and start time) forwarded to `Tool.execute`.
 *   It receives the `startedAt` that goes on `tool:start`, so
 *   `deps.startedAt` matches it.
 * @param runId The current run id, copied onto emitted events.
 * @param emit The event sink for the run.
 * @param signal The run's abort signal; the approval waits are raced
 *   against it. `undefined` when the run has none.
 * @param approve The run's {@link RunLoopOptions.approve}. `undefined`
 *   declines every call that needs approval.
 * @returns An object with two fields:
 *   - `message`: the `role: "tool"` {@link Message} to append to the
 *     conversation for the model to consume on the next turn.
 *   - `metadata`: the optional metadata bag returned by the tool's
 *     {@link ToolResult} (success or error path), forwarded so the caller
 *     can detect subagent rollups via {@link INNER_RESULT_KEY}. Undefined
 *     when the tool did not return metadata.
 */
async function executeToolCall(
  toolCall: { id: string; function: { name: string; arguments: string } },
  toolByName: Map<string, Tool>,
  buildDeps: (startedAt: number) => ToolDeps,
  runId: string,
  emit: EventEmit,
  signal: AbortSignal | undefined,
  approve: RunLoopOptions["approve"],
): Promise<{ message: Message; metadata?: Record<string, unknown> }> {
  const toolUseId = toolCall.id;
  const toolName = toolCall.function.name;
  const tool = toolByName.get(toolName);

  let parsedArgs: unknown;
  let argError: string | undefined;
  try {
    parsedArgs = JSON.parse(toolCall.function.arguments || "{}");
  } catch (e) {
    parsedArgs = {};
    argError = `arguments were not valid JSON: ${e instanceof Error ? e.message : String(e)}`;
  }

  let validated: unknown;
  if (tool && !argError) {
    try {
      const r = tool.inputSchema.safeParse(parsedArgs);
      if (r.success) validated = r.data;
      else argError = r.error.message;
    } catch (e) {
      argError = e instanceof Error ? e.message : String(e);
    }
  }
  // Hooks only run for arguments that passed validation.
  const hookDisplay = (
    pick: (d: NonNullable<Tool["display"]>) => Partial<EventDisplay> | undefined,
  ) => (argError ? undefined : resolveDisplay(tool?.display, validated, pick));
  // Computed once, for tool:approval, the request and tool:start.
  const startDisplay = hookDisplay((d) => d.start?.(validated));

  // Why an approval check stopped the call. Kept apart from argError, so the
  // display hooks still run for a denied call. Only a tool that needs
  // approval awaits here: for any other, tool:start stays synchronous.
  let denial: string | undefined;
  const check = tool && !argError ? tool.needsApproval : undefined;
  if (check) {
    let needs = true;
    if (typeof check === "function") {
      try {
        needs = Boolean(
          await raceAbort(
            Promise.resolve().then(() => check(validated)),
            signal,
          ),
        );
      } catch (e) {
        denial = signal?.aborted
          ? "cancelled"
          : `needsApproval failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    if (!denial && needs) {
      if (!approve) {
        denial = "this tool needs approval and no approver is configured";
      } else {
        const request: ToolApprovalRequest = {
          runId,
          toolUseId,
          toolName,
          input: validated,
          display: startDisplay,
        };
        emit({ type: "tool:approval", ...request });
        try {
          const answer = await raceAbort(
            Promise.resolve().then(() => approve(request, signal)),
            signal,
          );
          if (answer !== true) denial = "the user declined this tool call";
        } catch (e) {
          denial = signal?.aborted
            ? "cancelled"
            : `approval failed: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
    }
    // An answer that came with or after an abort is ignored.
    if (!denial && signal?.aborted) denial = "cancelled";
  }

  const toolStartedAt = Date.now();
  const deps = buildDeps(toolStartedAt);

  emit({
    type: "tool:start",
    runId,
    toolUseId,
    toolName,
    input: parsedArgs,
    startedAt: toolStartedAt,
    display: startDisplay,
  });

  let result: ToolResult;
  let message: Message;
  if (!tool) {
    result = { error: `tool "${toolName}" is not registered with this agent` };
    message = buildToolErrorMessage(toolCall.id, result.error);
  } else {
    try {
      if (argError) throw new Error(argError);
      if (denial) throw new Error(denial);
      // A `tool:start` handler may have aborted the run.
      if (deps.signal?.aborted) throw new Error("cancelled");
      const work = tool.execute(validated, deps);
      // A subagent stops on the signal itself and returns its Result (usage,
      // agent:end), so it is awaited rather than abandoned.
      const raw = await (subagents.has(tool) ? work : raceAbort(work, deps.signal));
      result = normalizeToolResult(raw);
      message =
        "error" in result
          ? buildToolErrorMessage(toolCall.id, result.error)
          : buildToolResultMessage(toolCall.id, result.content);
    } catch (e) {
      result = { error: e instanceof Error ? e.message : String(e) };
      message = buildToolErrorMessage(toolCall.id, result.error);
    }
  }

  if (debugOn()) {
    const payload =
      "error" in result
        ? { error: result.error, metadata: result.metadata }
        : { content: result.content, metadata: result.metadata };
    try {
      // eslint-disable-next-line no-console
      console.log(`[tool] ${toolName} result: \x1b[32m${JSON.stringify(payload)}\x1b[0m`);
    } catch {
      // the debug log is best-effort
    }
  }

  // One-key variant (`error` or `content`), spread right after `toolName` and reused by the display closure.
  const outcome = "error" in result ? { error: result.error } : { content: result.content };
  const { metadata } = result;
  // A denied call never ran, so it took no time.
  const toolEndedAt = denial ? toolStartedAt : Date.now();
  // `outcome` sits right after `toolName`: the NDJSON wire output shows the key order.
  emit({
    type: "tool:end",
    runId,
    toolUseId,
    toolName,
    ...outcome,
    metadata,
    startedAt: toolStartedAt,
    endedAt: toolEndedAt,
    elapsedMs: toolEndedAt - toolStartedAt,
    display: hookDisplay((d) =>
      "error" in outcome
        ? d.error?.(validated, outcome.error, metadata)
        : d.success?.(validated, outcome.content, metadata),
    ),
  });
  return { message, metadata };
}

/**
 * Compute the initial conversation state for a run: the resolved system
 * prompt and the seed message list (session history + new input, with
 * embedded system messages stripped from both).
 *
 * Precedence for the system prompt: `systemOverride` > embedded system
 * message in `input` (when `input` is `Message[]`) > `systemFromConfig`.
 *
 * @param input Either the user prompt string or a seeded message list.
 * @param systemOverride Per-call system override from
 *   {@link RunLoopOptions.system}.
 * @param systemFromConfig Default system prompt from
 *   {@link RunLoopConfig.systemPrompt}.
 * @param sessionMessages Persisted prior messages from the session store,
 *   or `null` if no session is in use. Their assistant messages lose
 *   `reasoning` and `reasoning_details`: a thinking block is signed against
 *   the request that produced it, and the system prompt or tools may differ now.
 * @returns An object with three fields:
 *   - `system`: the resolved system prompt value — either a `string`,
 *     a `(ctx) => string` function (evaluated lazily by `wireMessages`
 *     once per LLM request), or `undefined` if none.
 *   - `messages`: the ordered seed message array for the loop (no
 *     system-role messages — the system prompt is prepended only on the
 *     wire). Order is `[...sessionMessages (system-stripped), ...newInput
 *     (system-stripped)]`.
 *   - `sessionCount`: the count of session-derived messages prepended to
 *     the seed (post system-strip). Used by the caller to slice them off
 *     `Result.messages` so the reported result reflects only this run's
 *     contribution rather than the full historical transcript.
 */
function resolveInitialMessages(
  input: string | Message[],
  systemOverride: string | ((ctx: Record<string, unknown> | undefined) => string) | undefined,
  systemFromConfig: string | ((ctx: Record<string, unknown> | undefined) => string) | undefined,
  sessionMessages: Message[] | null,
): {
  system: string | ((ctx: Record<string, unknown> | undefined) => string) | undefined;
  messages: Message[];
  sessionCount: number;
} {
  const messages: Message[] = [];

  let systemValue: string | ((ctx: Record<string, unknown> | undefined) => string) | undefined;
  if (systemOverride !== undefined) {
    systemValue = systemOverride;
  } else if (Array.isArray(input)) {
    const sys = input.find((m) => m.role === "system");
    if (sys && typeof sys.content === "string") systemValue = sys.content;
    else systemValue = systemFromConfig;
  } else {
    systemValue = systemFromConfig;
  }

  let sessionCount = 0;
  if (sessionMessages) {
    for (const m of sessionMessages) {
      if (m.role === "assistant") {
        // Thinking blocks are signed against the request they came from, and some
        // providers reject them once the system prompt or tools change. Only the
        // current run's tool loop needs them, so earlier runs' are dropped.
        const { reasoning: _r, reasoning_details: _rd, ...rest } = m;
        messages.push(rest);
        sessionCount++;
      } else if (m.role !== "system") {
        messages.push(m);
        sessionCount++;
      }
    }
  }

  if (Array.isArray(input)) {
    for (const m of input) {
      if (m.role === "system") continue;
      messages.push(m);
    }
  } else {
    messages.push({ role: "user", content: input });
  }

  return { system: systemValue, messages, sessionCount };
}

/**
 * Find the most recent assistant text message in the conversation.
 *
 * @param messages The full message log.
 * @returns The string content of the last `assistant`-role message whose
 *   `content` is a string, or `""` if none exist (e.g. the assistant only
 *   produced tool calls).
 */
function lastAssistantContent(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === "assistant" && typeof m.content === "string") {
      return m.content;
    }
  }
  return "";
}

/** Fills a missing tool-call id with a fresh `call_…` id, so every call can be answered by id. */
const withToolCallIds = (calls: ToolCall[]): ToolCall[] =>
  calls.map((tc) => ({ ...tc, id: tc.id || generateId("call_") }));

/**
 * Execute one full agent run from start to terminal `agent:end`.
 *
 * Lifecycle:
 *  1. Emit `agent:start` with the assigned `runId`.
 *  2. Load prior session messages (if `sessionId` and `sessionStore` are set),
 *     dropping `reasoning` and `reasoning_details` from their assistant messages.
 *  3. Loop up to `maxTurns` times:
 *     - Stream a completion, collecting its chunks and emitting `message:delta`
 *       per non-empty text chunk, then fold the turn with
 *       `assembleCompletionsResponse`. Only the successful attempt's chunks
 *       are folded; a retried attempt leaves nothing behind.
 *     - Emit the assembled assistant message as `message` (or
 *       `message:preamble` when it has tool calls). It keeps `reasoning`,
 *       `reasoning_details`, `refusal` and `annotations` when the model sent
 *       them, so they are saved and replayed on this run's next request; a missing
 *       tool-call id is filled with a `call_…` id.
 *     - On a chunk-level or choice-level error, or finish_reason `"error"`
 *       (reported as code 502): terminate with `stopReason: "error"`. Before
 *       the first content delta it is retried first, unless its code can't
 *       succeed on a retry (400, 401, ...).
 *     - On finish_reason `"length"` or `"content_filter"` (a cut-off turn):
 *       drop the turn's tool calls (they would never be answered), save the
 *       assistant message without them, and terminate with that reason via
 *       {@link FINISH_REASON_TO_STOP}.
 *     - If there are no tool calls: terminate with `"done"`.
 *     - Otherwise (including finish_reason `"stop"` with tool calls) run the
 *       turn's tool calls via {@link executeToolCall}, all at once (one at a
 *       time when {@link RunLoopConfig.parallelTools} is `false`), append the
 *       tool messages in the model's order, and continue.
 *  4. If the loop exits without setting `stopReason`, terminate with
 *     `"max_turns"`. At the top of each turn, if `maxCost` is set and the
 *     run's accumulated `usage.cost` has reached it, terminate with
 *     `"max_cost"` instead of making the call (on the last allowed turn the
 *     run ends `"max_turns"`, since no call follows).
 *  5. On a clean stop reason (`done` / `max_turns` / `max_cost` / `length` /
 *     `content_filter`), persist the conversation back to the session
 *     store. On `error` or `aborted`, the session is left untouched so the
 *     client can safely retry with the same input. A session store `get` or
 *     `set` that throws ends the run with `stopReason: "error"` (an `error`
 *     event, then `agent:end`); a failed `get` skips every turn.
 *  6. Emit `agent:end` with the final {@link Result}.
 *
 * Cancellation: the loop respects `options.signal`. An aborted run
 * terminates with `stopReason: "aborted"` (no `error` event is emitted).
 * An abort during a tool batch ends the batch at once: every running tool
 * except a subagent is abandoned (it keeps running in the background) and
 * ends with a `tool:end` carrying `"cancelled"`. Calls not yet started (one at a time, or when the
 * abort came before the batch) are skipped with no `tool:start` or
 * `tool:end`. Every running call (unless it is a subagent) and every skipped
 * call get an `"Error: cancelled"` tool message. A running subagent is the
 * exception: it stops on the signal itself, so it is awaited, its usage and
 * `agent:end` are kept, and its `tool:end` carries its aborted run's content. An abandoned tool's events and
 * usage are dropped once the final `Result` is built, so nothing is emitted
 * after `agent:end`.
 *
 * @param config Static run configuration assembled by {@link Agent}.
 * @param input Either a user prompt string or a seed message list.
 * @param options Per-call overrides; see {@link RunLoopOptions}.
 * @param emit Event sink. Must accept events synchronously and not throw.
 * @returns A promise that resolves once the terminal `agent:end` has been
 *   emitted, to the run's {@link Result}, the same object as on `agent:end`.
 *   It never rejects for run-level errors — errors are reported via the
 *   `error` and `agent:end` events.
 *
 * @example
 * ```ts
 * import { runLoop } from "./agent";
 *
 * const result = await runLoop(config, "Hello", {}, (ev) => console.log(ev.type));
 * console.log(result.stopReason);
 * ```
 */
export async function runLoop(
  config: RunLoopConfig,
  input: string | Message[],
  options: RunLoopOptions,
  emit: EventEmit,
): Promise<Result> {
  const runId = newRunId();
  const sessionKey =
    options.sessionId && options.sessionId.length <= 256 ? options.sessionId : runId;
  const runStartedAt = Date.now();
  const parentRunId = options.parentRunId;
  const maxTurns = options.maxTurns ?? config.maxTurns;
  const maxCost = options.maxCost ?? config.maxCost;
  const signal = options.signal;
  const overrides: LLMConfig = {
    ...config.client,
    ...withoutUndefined(options.client),
  };

  emit({
    type: "agent:start",
    runId,
    parentRunId,
    agentName: config.agentName,
    startedAt: runStartedAt,
    display: resolveDisplay(config.display, input, (d) => d.start?.(input)),
  });

  const emitError = (code: number | undefined, message: string): void => {
    emit({ type: "error", runId, error: code !== undefined ? { code, message } : { message } });
  };

  let stopReason: Result["stopReason"] | null = null;
  let error: Result["error"];
  const failRun = (message: string): void => {
    stopReason = "error";
    error = { message };
    emitError(undefined, message);
  };

  let sessionRecord: Awaited<ReturnType<SessionStore["get"]>> = null;
  if (options.sessionId && config.sessionStore) {
    try {
      sessionRecord = await config.sessionStore.get(options.sessionId);
    } catch (e) {
      failRun(e instanceof Error ? e.message : String(e));
    }
  }
  const sessionMessages = sessionRecord?.messages ?? null;
  const {
    system: systemContent,
    messages,
    sessionCount,
  } = resolveInitialMessages(input, options.system, config.systemPrompt, sessionMessages);
  const runStart = messages.length;

  const wireMessages = (): Message[] => {
    const sys =
      typeof systemContent === "function" ? systemContent(options.context) : systemContent;
    return typeof sys === "string" ? [{ role: "system", content: sys }, ...messages] : messages;
  };

  const toolByName = new Map<string, Tool>();
  for (const t of config.tools) if (t instanceof Tool) toolByName.set(t.name, t);
  const openrouterTools: OpenRouterTool[] | undefined =
    stopReason === null && config.tools.length > 0
      ? config.tools.map((t) => (t instanceof Tool ? t.toOpenRouterTool() : t))
      : undefined;

  let usage = zeroUsage();
  const generationIds: string[] = [];
  const usageLog: UsageLogEntry[] = [];
  // Set just before the Result is built. A tool abandoned on abort may still
  // hold its deps; from then on they drop its events and usage, so nothing
  // follows `agent:end` and the returned Result doesn't change.
  let ended = false;

  // Every usage entry goes through here: it is dropped once the run has ended.
  const record = (e: UsageLogEntry): void => {
    if (ended) return;
    usage = addUsage(usage, e.usage);
    usageLog.push(e);
  };

  // The model a chat request asked for: its own `model`, else the client's
  // chat default. Logged only when the response names no model.
  const requestedModel = (model: string | undefined): string | undefined =>
    model ?? config.openrouterClient?.chat.defaults.model;

  // Index of the assistant message currently invoking a tool batch. Set just
  // before the batch starts and reset to -1 once its results are appended.
  // Sibling calls may run at the same time, so `getMessages()` cuts here and
  // every sibling sees the same snapshot, without the in-flight tool_use.
  let inflightAssistantIdx = -1;

  const buildToolDeps = (toolCallId: string, toolName: string, startedAt: number): ToolDeps => {
    const deps: ToolDeps = {
      toolUseId: toolCallId,
      startedAt,
      chat: async (msgs, opts) => {
        const chunks: CompletionChunk[] = [];
        let res: CompletionsResponse;
        try {
          for await (const chunk of config.openrouter.createStream(
            {
              ...overrides,
              ...withoutUndefined(opts?.client),
              messages: msgs,
              tools: opts?.tools,
            },
            { signal, sessionId: sessionKey },
          )) {
            chunks.push(chunk);
          }
        } finally {
          // Record any usage chunk we received before a stream error / abort —
          // tokens are billed regardless of how the stream terminated.
          res = assembleCompletionsResponse(chunks);
          if (res.usage) {
            record({
              source: "tool",
              runId,
              parentRunId,
              generationId: res.id || undefined,
              toolUseId: toolCallId,
              toolName,
              model: res.model || requestedModel(opts?.client?.model ?? overrides.model),
              provider: res.provider,
              usage: res.usage,
            });
          }
        }
        const streamError = completionsResponseError(res);
        if (streamError) throw streamError;
        const m = res.choices[0]?.message;
        return {
          content: m?.content ?? null,
          usage: res.usage ?? zeroUsage(),
          tool_calls: m?.tool_calls && withToolCallIds(m.tool_calls),
          annotations: m?.annotations,
        };
      },
      embed: async (request) => {
        const response = await config.openrouter.embed(request, signal);
        // Defensive: a malformed provider response without `usage` should not
        // break the tool. Skip the entry and return the response intact.
        if (response.usage) {
          // Embeddings produce no completion tokens; surface as 0 so the
          // sum-of-entries invariant on Result.usage holds field-by-field.
          const u: Usage = {
            prompt_tokens: response.usage.prompt_tokens,
            completion_tokens: 0,
            total_tokens: response.usage.total_tokens,
            cost: response.usage.cost,
            prompt_tokens_details: response.usage.prompt_tokens_details,
          };
          record({
            source: "embed",
            runId,
            parentRunId,
            generationId: response.id || undefined,
            toolUseId: toolCallId,
            toolName,
            embeddingModel: response.model,
            usage: u,
          });
        }
        return response;
      },
      transcribe: async (request) => {
        const response = await config.openrouter.transcribe(request, signal);
        if (response.usage) {
          const u: Usage = {
            prompt_tokens: response.usage.input_tokens,
            completion_tokens: response.usage.output_tokens,
            total_tokens: response.usage.total_tokens,
            cost: response.usage.cost,
          };
          record({
            source: "transcribe",
            runId,
            parentRunId,
            toolUseId: toolCallId,
            toolName,
            transcriptionModel: request.model,
            usage: u,
          });
        }
        return response;
      },
      decide: async (request) => {
        const response = await config.openrouter.decide(request, signal);
        // Defensive, as in `embed`: no usage, no entry.
        if (response.usage) {
          const { cost, cost_details, is_byok, input_tokens_details } = response.usage;
          const prompt_tokens = response.usage.input_tokens ?? 0;
          const completion_tokens = response.usage.output_tokens ?? 0;
          const u: Usage = {
            prompt_tokens,
            completion_tokens,
            total_tokens: prompt_tokens + completion_tokens,
            cost,
            cost_details,
            is_byok,
          };
          if (input_tokens_details) {
            u.prompt_tokens_details = { cached_tokens: input_tokens_details.cached_tokens };
          }
          record({
            source: "decide",
            runId,
            parentRunId,
            generationId: response.id || undefined,
            toolUseId: toolCallId,
            toolName,
            model: response.model,
            provider: response.provider,
            decisionModel: response.model,
            usage: u,
          });
        }
        return response;
      },
      emit: (event) => {
        if (!ended) emit(event);
      },
      signal,
      runId,
      parentRunId,
      getMessages: () => {
        // Strip the in-flight assistant tool_use. The batch's tool messages are
        // appended only once every sibling has finished, so cutting at
        // inflightAssistantIdx gives every sibling the same snapshot.
        if (inflightAssistantIdx >= 0) {
          return messages.slice(0, inflightAssistantIdx);
        }
        return messages.slice();
      },
      context: options.context,
      openrouter: config.openrouterClient,
    };
    // A sub-agent reads it to ask through this run's approver.
    if (options.approve) approvers.set(deps, options.approve);
    return deps;
  };

  // Runs one call of a batch and returns its tool message. A call that starts
  // after an abort is skipped (no tool:start or tool:end) but still gets a
  // result, so the history stays valid. Up to tool:start this runs
  // synchronously (unless the tool needs approval), so an abort from a
  // tool:start handler skips the next call.
  const runCall = async (toolCall: ToolCall): Promise<Message> => {
    if (signal?.aborted) return buildToolErrorMessage(toolCall.id, "cancelled");
    const { message, metadata } = await executeToolCall(
      toolCall,
      toolByName,
      (startedAt) => buildToolDeps(toolCall.id, toolCall.function.name, startedAt),
      runId,
      emit,
      signal,
      options.approve,
    );

    // Subagent rollup: if the tool wraps an Agent, the inner Result is
    // attached to metadata via INNER_RESULT_KEY (a non-enumerable Symbol).
    // Fold its usage into the run aggregate and record a single "agent"
    // entry as the call finishes, so the log keeps the order things happened.
    const subResult = metadata
      ? ((metadata as Record<PropertyKey, unknown>)[INNER_RESULT_KEY] as Result | undefined)
      : undefined;
    if (subResult) {
      const entry: UsageLogEntry = {
        source: "agent",
        runId: subResult.runId,
        parentRunId: runId,
        toolUseId: toolCall.id,
        toolName: toolCall.function.name,
        usage: subResult.usage,
      };
      Object.defineProperty(entry, INNER_RESULT_KEY, {
        value: subResult,
        enumerable: false,
        writable: false,
        configurable: true,
      });
      record(entry);
    }
    return message;
  };

  // Resolve retry config once for the whole run; per-turn budgets are
  // allocated fresh inside the loop.
  const callerRetry: RetryConfig = { ...config.retry, ...withoutUndefined(options.retry) };
  const retryConfig = resolveRetryConfig(callerRetry);

  for (let turn = 0; stopReason === null && turn < maxTurns; turn++) {
    if (signal?.aborted) {
      stopReason = "aborted";
      break;
    }
    if (maxCost !== undefined && (usage.cost ?? 0) >= maxCost) {
      stopReason = "max_cost";
      break;
    }

    const budget = createRetryBudget(retryConfig);

    // Per-attempt state — re-initialized every retry so a failed attempt's
    // chunks (content, reasoning, tool calls) never leak into the turn. The
    // accumulated `generationIds` array is shared so failed attempts that
    // received an id are still recorded.
    let chunks: CompletionChunk[] = [];
    let assembled: CompletionsResponse | undefined;
    let turnError: OpenRouterError | undefined;
    let generationId: string | null = null;
    let servedModel: string | undefined;
    let servedProvider: string | undefined;
    let turnUsage: Usage | undefined;
    // Sticky across attempts within a turn: once any content delta has been
    // emitted to the consumer, the B2 boundary is crossed permanently for
    // this turn and retries must stop. Do NOT reset this on `attempt > 1`.
    let hasEmittedContentDelta = false;

    try {
      await withRetry(
        async (attempt) => {
          if (attempt > 1) {
            chunks = [];
            assembled = undefined;
            turnError = undefined;
            generationId = null;
            servedModel = undefined;
            servedProvider = undefined;
            turnUsage = undefined;
          }

          const cached = applyCacheControl(wireMessages(), openrouterTools, config.cache);
          for await (const chunk of config.openrouter.createStream(
            { ...overrides, messages: cached.messages, tools: cached.tools },
            { signal, retryBudget: budget, retryConfig: callerRetry, sessionId: sessionKey },
          )) {
            chunks.push(chunk);
            if (!generationId && chunk.id) generationId = chunk.id;
            if (!servedModel && chunk.model) servedModel = chunk.model;
            if (chunk.provider) servedProvider = chunk.provider;
            if (chunk.usage) turnUsage = chunk.usage;
            const content = chunk.choices?.[0]?.delta?.content;
            if (typeof content === "string" && content.length > 0) {
              hasEmittedContentDelta = true;
              emit({ type: "message:delta", runId, content });
            }
          }

          // A provider error (chunk-level, choice-level or a bare
          // finish_reason "error") is retried only before the first content
          // delta. After it, the turn keeps the error and the loop reports it below.
          assembled = assembleCompletionsResponse(chunks);
          turnError = completionsResponseError(assembled);
          if (!hasEmittedContentDelta && turnError) {
            const { message, code, metadata } = turnError;
            throw new RetryableProviderError({ message, code, metadata });
          }
        },
        {
          budget,
          // Wrap the configured `isRetryable` so that once we have emitted a
          // content delta this turn (past the B2 boundary), no error is
          // retryable — the loop must surface it to the caller.
          config: {
            ...retryConfig,
            isRetryable: (e: unknown) => !hasEmittedContentDelta && retryConfig.isRetryable(e),
          },
          signal,
          onRetry: (info) => {
            if (generationId) generationIds.push(generationId);
            if (turnUsage) {
              record({
                source: "turn",
                runId,
                parentRunId,
                generationId: generationId ?? undefined,
                model: servedModel ?? requestedModel(overrides.model),
                provider: servedProvider,
                usage: turnUsage,
              });
            }
            // Counted now; the turn's `finally` must not count them again.
            generationId = null;
            servedModel = undefined;
            servedProvider = undefined;
            turnUsage = undefined;
            const retryError = errorEnvelope(info.error);
            emit({
              type: "retry",
              runId,
              turn,
              attempt: info.attempt,
              delayMs: info.delayMs,
              error: retryError,
              ...(config.display?.retry && {
                display: resolveDisplay(config.display, input, (d) =>
                  d.retry!({
                    turn,
                    attempt: info.attempt,
                    delayMs: info.delayMs,
                    error: { code: retryError.code, message: retryError.message },
                  }),
                ),
              }),
            });
          },
        },
      );
    } catch (err) {
      if (signal?.aborted) {
        stopReason = "aborted";
        break;
      }
      stopReason = "error";
      error = errorEnvelope(err);
      emitError(error.code, error.message);
      break;
    } finally {
      // Record any generation id and usage chunk we received before the turn
      // succeeded, errored, or was aborted — tokens are billed regardless of
      // how the stream terminated. Runs even when `catch` issues a `break`.
      if (generationId) generationIds.push(generationId);
      if (turnUsage) {
        record({
          source: "turn",
          runId,
          parentRunId,
          generationId: generationId ?? undefined,
          model: servedModel ?? requestedModel(overrides.model),
          provider: servedProvider,
          usage: turnUsage,
        });
      }
    }

    // A cut-off turn's tool calls may be truncated and will never be answered, so drop them.
    const choice = assembled?.choices[0];
    const finishReason = choice?.finish_reason ?? null;
    const cutOff = finishReason === "length" || finishReason === "content_filter";
    const emptyMessage: NonStreamingChoice["message"] = { role: "assistant", content: null };
    const { role: _role, tool_calls: rawToolCalls, ...fields } = choice?.message ?? emptyMessage;
    const assembledToolCalls = cutOff ? [] : withToolCallIds(rawToolCalls ?? []);
    const hasToolCalls = assembledToolCalls.length > 0;
    const assistantMsg: Message = {
      role: "assistant",
      ...fields,
      ...(hasToolCalls && { tool_calls: assembledToolCalls }),
    };
    messages.push(assistantMsg);
    emit({
      type: hasToolCalls ? "message:preamble" : "message",
      runId,
      message: assistantMsg,
    });

    if (turnError) {
      stopReason = "error";
      error = errorEnvelope(turnError);
      emitError(error.code, error.message);
      break;
    }

    if (cutOff) {
      stopReason = FINISH_REASON_TO_STOP[finishReason!]!;
      break;
    }

    if (!hasToolCalls) {
      stopReason = "done";
      break;
    }

    inflightAssistantIdx = messages.length - 1;
    const results: Message[] = [];
    if (config.parallelTools === false) {
      for (const toolCall of assembledToolCalls) results.push(await runCall(toolCall));
    } else {
      results.push(...(await Promise.all(assembledToolCalls.map(runCall))));
    }
    messages.push(...results);
    inflightAssistantIdx = -1;

    // Checked here too, so an abort on the last allowed turn isn't reported
    // (and saved) as max_turns.
    if (signal?.aborted) {
      stopReason = "aborted";
      break;
    }

    // Loop continues for next turn.
  }

  if (stopReason === null) stopReason = "max_turns";

  // Transactional persist: only write back to the session on a clean terminal
  // stop reason. On "error" or "aborted" the session stays exactly as it was
  // before this run so the client can safely retry with the same user message.
  const persistable =
    stopReason === "done" ||
    stopReason === "max_turns" ||
    stopReason === "max_cost" ||
    stopReason === "length" ||
    stopReason === "content_filter";
  if (persistable && options.sessionId && config.sessionStore) {
    try {
      await config.sessionStore.set(options.sessionId, messages);
    } catch (e) {
      failRun(e instanceof Error ? e.message : String(e));
    }
  }

  ended = true;
  const result: Result = {
    runId,
    content: lastAssistantContent(messages.slice(runStart)),
    messages: messages.slice(sessionCount),
    stopReason,
    usage,
    usageLog,
    generationIds,
    error,
  };

  const runEndedAt = Date.now();
  emit({
    type: "agent:end",
    runId,
    result,
    startedAt: runStartedAt,
    endedAt: runEndedAt,
    elapsedMs: runEndedAt - runStartedAt,
    display: resolveDisplay(config.display, input, (d) => pickAgentEndHook(d, result)),
  });
  return result;
}
