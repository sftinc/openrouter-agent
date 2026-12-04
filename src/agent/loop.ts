/**
 * `runLoop` — the streaming agent driver.
 *
 * Implements the per-turn cycle: stream a completion, accumulate tool-call
 * deltas, emit lifecycle events, dispatch tool invocations, persist sessions
 * transactionally on clean termination, and produce a final {@link Result}.
 *
 * This module is the lower-level engine behind {@link Agent.run}. Most
 * consumers should use `Agent` rather than calling `runLoop` directly.
 */
import type { Message, Result, Usage, UsageLogEntry } from "../types/index.js";
import type {
  CompletionChunk,
  EmbedRequest,
  EmbedResponse,
  ErrorResponse,
  LLMConfig,
  OpenRouterTool,
  RequestOptions,
  ServerTool,
  ToolCallDelta,
  TranscriptionRequest,
  TranscriptionResponse,
} from "../openrouter/index.js";
import { OpenRouterError } from "../openrouter/index.js";
import type { ToolCall } from "../types/index.js";
import { Tool } from "../tool/Tool.js";
import type { ToolDeps, ToolResult } from "../tool/types.js";
import type { SessionStore } from "../session/index.js";
import type { AgentDisplayHooks, AgentEvent, EventDisplay, EventEmit } from "./events.js";
import { generateId, mergeNumericRecords, buildToolResultMessage, buildToolErrorMessage } from "../lib/index.js";
import { Agent, INNER_RESULT_KEY } from "./Agent.js";
import {
  withRetry,
  createRetryBudget,
  resolveRetryConfig,
  RetryableProviderError,
  type RetryConfig,
} from "../openrouter/retry.js";
import type { CacheConfig } from "./applyCacheControl.js";
import { applyCacheControl } from "./applyCacheControl.js";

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
   * environments can supply a mock implementing only `completeStream`.
   */
  openrouter: {
    /**
     * Issue a streaming completion. Must yield chunks in OpenRouter's SSE
     * shape (see {@link CompletionChunk}). The optional `signal` aborts the
     * underlying HTTP request when the run is cancelled.
     */
    completeStream: (
      request: { messages: Message[]; tools?: OpenRouterTool[] } & LLMConfig,
      signalOrOptions?: AbortSignal | RequestOptions
    ) => AsyncIterable<CompletionChunk>;
    /**
     * Issue a non-streaming embeddings call. Used by tools via
     * {@link ToolDeps.embed}. The optional `signal` aborts the underlying
     * HTTP request when the run is cancelled.
     */
    embed: (
      request: EmbedRequest,
      signal?: AbortSignal
    ) => Promise<EmbedResponse>;
    /**
     * Issue a non-streaming transcription call. Used by tools via
     * {@link ToolDeps.transcribe}. The optional `signal` aborts the underlying
     * HTTP request when the run is cancelled.
     */
    transcribe: (
      request: TranscriptionRequest,
      signal?: AbortSignal
    ) => Promise<TranscriptionResponse>;
  };
  /**
   * Outer run id when this run is a subagent invocation. Reported on the
   * resulting `agent:start` event so consumers can reconstruct the run tree.
   */
  parentRunId?: string;
  /** Optional display hooks merged into lifecycle events. */
  display?: AgentDisplayHooks;
  /**
   * Optional default retry policy applied to every turn's LLM call.
   * Per-call overrides via {@link RunLoopOptions.retry} merge on top of this.
   * Falls through to `DEFAULT_RETRY_CONFIG` when both are unset.
   */
  retry?: RetryConfig;
  /**
   * Optional cache configuration. When set, the agent's outgoing request
   * is rewritten to attach Anthropic-style `cache_control` markers on the
   * system prompt and/or the last tool definition. See {@link CacheConfig}.
   */
  cache?: CacheConfig;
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
  /** Outer run id when this run is a subagent invocation. Wins over {@link RunLoopConfig.parentRunId}. */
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
}

/** Drops keys whose value is `undefined`, so an unset field never overrides a default. */
const withoutUndefined = <T extends object>(o: T | undefined): Partial<T> =>
  Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;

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
 * Sum two {@link Usage} values, merging structured detail records and
 * carrying through optional fields (`cost`, `*_details`).
 *
 * @param a The running total. Returned unchanged if `b` is `undefined`.
 * @param b The increment to add. May be `undefined` (no-op).
 * @returns A new `Usage` representing `a + b`. `cost` resolves to
 *   `undefined` when both sides contributed zero (avoids reporting a
 *   spurious `0` cost).
 */
function addUsage(a: Usage, b: Usage | undefined): Usage {
  if (!b) return a;
  return {
    prompt_tokens: a.prompt_tokens + b.prompt_tokens,
    completion_tokens: a.completion_tokens + b.completion_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
    cost: (a.cost ?? 0) + (b.cost ?? 0) || undefined,
    prompt_tokens_details: mergeNumericRecords(a.prompt_tokens_details, b.prompt_tokens_details),
    completion_tokens_details: mergeNumericRecords(a.completion_tokens_details, b.completion_tokens_details),
    server_tool_use: mergeNumericRecords(a.server_tool_use, b.server_tool_use),
    cost_details: mergeNumericRecords(a.cost_details, b.cost_details),
    // is_byok intentionally omitted: it is a per-call boolean and any
    // aggregation rule is lossy on mixed runs. Per-entry
    // `usageLog[i].usage.is_byok` remains accurate.
  };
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
 * Merge a tool phase hook's partial display with the display-level `title`
 * default. Returns a fully-resolved `EventDisplay` with a string title, or
 * undefined if no title can be produced. All hook calls are wrapped in a
 * try/catch so a throwing display hook can't take down the run.
 *
 * @template Args The tool's validated argument type.
 * @param tool The tool whose `display` hooks should be consulted. May be
 *   `undefined` (e.g. for an unknown tool name) — returns `undefined`.
 * @param args The validated tool arguments, threaded into hook callbacks.
 * @param pickHook Selector that picks the phase-specific hook (`start`,
 *   `success`, `error`) from the tool's display config.
 * @returns A fully-resolved {@link EventDisplay}, or `undefined` if no
 *   string title could be produced or any hook threw.
 */
function resolveToolDisplay<Args>(
  tool: Tool<Args> | undefined,
  args: Args,
  pickHook: (d: NonNullable<Tool<Args>["display"]>) => Partial<import("./events.js").EventDisplay> | undefined
): import("./events.js").EventDisplay | undefined {
  if (!tool?.display) return undefined;
  return safeDisplay(() => {
    const d = tool.display!;
    const defaultTitle =
      typeof d.title === "function" ? d.title(args) : d.title;
    const partial = pickHook(d);
    const title = partial?.title ?? defaultTitle;
    if (typeof title !== "string") return undefined;
    return { title, content: partial?.content };
  });
}

/**
 * Merge an agent display hook's partial output with the display-level `title`
 * default. `pickHook` selects the phase-specific hook to call. Returns a
 * fully-resolved `EventDisplay` only if a string `title` can be produced.
 *
 * @param display The agent's display hooks. May be `undefined` — returns
 *   `undefined` immediately.
 * @param input The original `agent.run()` input, threaded into the
 *   `title` function form and `start` hook.
 * @param pickHook Selector that picks the phase-specific hook
 *   (`start`, `success`, `error`, `end`) from the display config.
 * @returns A fully-resolved {@link EventDisplay}, or `undefined` if no
 *   string title could be produced or any hook threw.
 */
function resolveAgentDisplay(
  display: AgentDisplayHooks | undefined,
  input: string | Message[],
  pickHook: (d: AgentDisplayHooks) => Partial<EventDisplay> | undefined
): EventDisplay | undefined {
  if (!display) return undefined;
  return safeDisplay(() => {
    const defaultTitle =
      typeof display.title === "function" ? display.title(input) : display.title;
    const partial = pickHook(display);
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
  result: Result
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
 * `emit`. Logs the result to stderr when `OPENROUTER_DEBUG` is set.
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
 * @param deps Tool dependencies (signal, runId, parent emit, completion
 *   helpers) forwarded to `Tool.execute`.
 * @param runId The current run id, copied onto emitted events.
 * @param emit The event sink for the run.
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
  deps: ToolDeps,
  runId: string,
  emit: EventEmit
): Promise<{ message: Message; metadata?: Record<string, unknown> }> {
  const toolUseId = toolCall.id;
  const toolName = toolCall.function.name;
  const tool = toolByName.get(toolName);
  const toolStartedAt = Date.now();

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
  const hookDisplay = (pick: (d: NonNullable<Tool["display"]>) => Partial<EventDisplay> | undefined) =>
    argError ? undefined : resolveToolDisplay(tool, validated, pick);

  emit({
    type: "tool:start",
    runId,
    toolUseId,
    toolName,
    input: parsedArgs,
    startedAt: toolStartedAt,
    display: hookDisplay((d) => d.start?.(validated)),
  });

  let result: ToolResult;
  let message: Message;
  if (!tool) {
    result = { error: `tool "${toolName}" is not registered with this agent` };
    message = buildToolErrorMessage(toolCall.id, result.error);
  } else {
    try {
      if (argError) throw new Error(argError);
      // A `tool:start` handler may have aborted the run.
      if (deps.signal?.aborted) throw new Error("cancelled");
      const work = tool.execute(validated, deps);
      // A subagent stops on the signal itself and returns its Result (usage,
      // agent:end), so it is awaited rather than abandoned.
      const raw = await (tool instanceof Agent ? work : raceAbort(work, deps.signal));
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

  if (process.env.OPENROUTER_DEBUG) {
    const payload =
      "error" in result
        ? { error: result.error, metadata: result.metadata }
        : { content: result.content, metadata: result.metadata };
    try {
      // eslint-disable-next-line no-console
      console.log(
        `[tool] ${toolName} result: \x1b[32m${JSON.stringify(payload)}\x1b[0m`
      );
    } catch {
      // the debug log is best-effort
    }
  }

  if ("error" in result) {
    const err = result.error;
    const toolEndedAt = Date.now();
    emit({
      type: "tool:end",
      runId,
      toolUseId,
      toolName,
      error: err,
      metadata: result.metadata,
      startedAt: toolStartedAt,
      endedAt: toolEndedAt,
      elapsedMs: toolEndedAt - toolStartedAt,
      display: hookDisplay((d) => d.error?.(validated, err, result.metadata)),
    });
    return { message, metadata: result.metadata };
  }

  const out = result.content;
  const toolEndedAt = Date.now();
  emit({
    type: "tool:end",
    runId,
    toolUseId,
    toolName,
    content: out,
    metadata: result.metadata,
    startedAt: toolStartedAt,
    endedAt: toolEndedAt,
    elapsedMs: toolEndedAt - toolStartedAt,
    display: hookDisplay((d) => d.success?.(validated, out, result.metadata)),
  });
  return { message, metadata: result.metadata };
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
 *   or `null` if no session is in use.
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
  sessionMessages: Message[] | null
): {
  system: string | ((ctx: Record<string, unknown> | undefined) => string) | undefined;
  messages: Message[];
  sessionCount: number;
} {
  const messages: Message[] = [];

  let systemValue:
    | string
    | ((ctx: Record<string, unknown> | undefined) => string)
    | undefined;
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
      if (m.role !== "system") {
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

/**
 * Fold one streaming tool-call delta into the per-index buffer. The
 * provider sends fragments (id once, name once, arguments in many chunks)
 * keyed by `index`; this function reassembles them into a single
 * {@link ToolCallDelta} per index.
 *
 * Mutates `buf` in place. Argument fragments are concatenated; first-seen
 * `id` and `type` win.
 *
 * @param buf Per-index buffer keyed by the model-supplied tool call index.
 * @param delta The incoming streamed fragment to merge.
 */
function mergeToolCallDelta(
  buf: Map<number, ToolCallDelta>,
  delta: ToolCallDelta
): void {
  const existing = buf.get(delta.index);
  if (!existing) {
    buf.set(delta.index, {
      index: delta.index,
      id: delta.id,
      type: delta.type,
      function: {
        name: delta.function?.name,
        arguments: delta.function?.arguments ?? "",
      },
    });
    return;
  }
  if (existing.id === undefined && delta.id !== undefined) existing.id = delta.id;
  if (existing.type === undefined && delta.type !== undefined) existing.type = delta.type;
  if (delta.function?.name && !existing.function?.name) {
    existing.function = { ...existing.function, name: delta.function.name };
  }
  if (delta.function?.arguments) {
    existing.function = {
      ...existing.function,
      arguments: (existing.function?.arguments ?? "") + delta.function.arguments,
    };
  }
}

/**
 * Convert the per-index merge buffer into a flat, ordered list of
 * {@link ToolCall}s ready to attach to the assistant message and dispatch.
 *
 * Order: ascending by the original `index` from the provider stream.
 * Missing `id`, `type`, `function.name`, or `function.arguments` are
 * defaulted so the structure always type-checks (downstream code handles
 * empty values defensively).
 *
 * @param buf Per-index buffer populated by {@link mergeToolCallDelta}.
 * @returns Ordered, fully-shaped tool call array. Empty when no tool calls
 *   were produced this turn.
 */
function assembleToolCalls(buf: Map<number, ToolCallDelta>): ToolCall[] {
  const out: ToolCall[] = [];
  const indices = [...buf.keys()].sort((a, b) => a - b);
  for (const i of indices) {
    const d = buf.get(i)!;
    out.push({
      id: d.id || generateId("call_"),
      type: d.type ?? "function",
      function: {
        name: d.function?.name ?? "",
        arguments: d.function?.arguments ?? "",
      },
    });
  }
  return out;
}

/**
 * Execute one full agent run from start to terminal `agent:end`.
 *
 * Lifecycle:
 *  1. Emit `agent:start` with the assigned `runId`.
 *  2. Load prior session messages (if `sessionId` and `sessionStore` are set).
 *  3. Loop up to `maxTurns` times:
 *     - Stream a completion, accumulating content and tool-call deltas.
 *     - Emit `message:delta` per text chunk and a final `message` for the
 *       assembled assistant message.
 *     - On a chunk-level, choice-level or finish_reason `"error"`: terminate with
 *       `stopReason: "error"`. Before the first content delta it is retried
 *       first, unless its code can't succeed on a retry (400, 401, ...).
 *     - On finish_reason `"length"` or `"content_filter"` (a cut-off turn):
 *       drop the turn's tool calls (they would never be answered), save the
 *       assistant message without them, and terminate with that reason via
 *       {@link FINISH_REASON_TO_STOP}.
 *     - If there are no tool calls: terminate with `"done"`.
 *     - Otherwise (including finish_reason `"stop"` with tool calls) dispatch
 *       each tool call via {@link executeToolCall}, append the tool messages,
 *       and continue.
 *  4. If the loop exits without setting `stopReason`, terminate with
 *     `"max_turns"`.
 *  5. On a clean stop reason (`done` / `max_turns` / `length` /
 *     `content_filter`), persist the conversation back to the session
 *     store. On `error` or `aborted`, the session is left untouched so the
 *     client can safely retry with the same input. A session store `get` or
 *     `set` that throws ends the run with `stopReason: "error"` (an `error`
 *     event, then `agent:end`); a failed `get` skips every turn.
 *  6. Emit `agent:end` with the final {@link Result}.
 *
 * Cancellation: the loop respects `options.signal`. An aborted run
 * terminates with `stopReason: "aborted"` (no `error` event is emitted).
 * An abort during a tool batch ends the batch at once: the running tool is
 * abandoned (it keeps running in the background) and it and every call not
 * yet started get an `"Error: cancelled"` tool message; the calls not yet
 * started get no `tool:start` or `tool:end`. A running subagent is the
 * exception: it stops on the signal itself, so it is awaited and its usage
 * and `agent:end` are kept. An abandoned tool's events and
 * usage are dropped once the final `Result` is built, so nothing is emitted
 * after `agent:end`.
 *
 * @param config Static run configuration assembled by {@link Agent}.
 * @param input Either a user prompt string or a seed message list.
 * @param options Per-call overrides; see {@link RunLoopOptions}.
 * @param emit Event sink. Must accept events synchronously and not throw.
 * @returns A promise that resolves once the terminal `agent:end` has been
 *   emitted. The promise itself never rejects for run-level errors —
 *   errors are reported via the `error` and `agent:end` events.
 */
export async function runLoop(
  config: RunLoopConfig,
  input: string | Message[],
  options: RunLoopOptions,
  emit: EventEmit
): Promise<void> {
  const runId = newRunId();
  const runStartedAt = Date.now();
  const parentRunId = options.parentRunId ?? config.parentRunId;
  const maxTurns = options.maxTurns ?? config.maxTurns;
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
    display: resolveAgentDisplay(config.display, input, (d) => d.start?.(input)),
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
  const { system: systemContent, messages, sessionCount } = resolveInitialMessages(
    input,
    options.system,
    config.systemPrompt,
    sessionMessages
  );
  const runStart = messages.length;

  const wireMessages = (): Message[] => {
    const sys =
      typeof systemContent === "function" ? systemContent(options.context) : systemContent;
    return typeof sys === "string"
      ? [{ role: "system", content: sys }, ...messages]
      : messages;
  };

  const toolByName = new Map<string, Tool>();
  for (const t of config.tools) if (t instanceof Tool) toolByName.set(t.name, t);
  let openrouterTools: OpenRouterTool[] | undefined;
  try {
    if (stopReason === null && config.tools.length > 0) openrouterTools = config.tools.map((t) => (t instanceof Tool ? t.toOpenRouterTool() : t));
  } catch (e) {
    failRun(e instanceof Error ? e.message : String(e));
  }

  let usage = zeroUsage();
  const generationIds: string[] = [];
  const usageLog: UsageLogEntry[] = [];
  // Set just before the Result is built. A tool abandoned on abort may still
  // hold its deps; from then on they drop its events and usage, so nothing
  // follows `agent:end` and the returned Result doesn't change.
  let ended = false;

  // Index of the assistant message currently invoking a tool batch. Set to the
  // messages-array index of the invoking assistant message just before the
  // tool-call dispatch loop and reset to -1 afterward. Shared across all
  // sibling tool calls in the batch (dispatched sequentially, but issued by
  // the model as one parallel batch) so every sibling receives an identical
  // strip regardless of how many earlier siblings have already pushed results.
  let inflightAssistantIdx = -1;

  const buildToolDeps = (toolCallId: string, toolName: string): ToolDeps => ({
    complete: async (msgs, opts) => {
      let content = "";
      const toolBuf = new Map<number, ToolCallDelta>();
      let u: Usage | undefined;
      let genId: string | null = null;
      let streamError: ErrorResponse | undefined;
      let errored = false;
      try {
        for await (const chunk of config.openrouter.completeStream(
          {
            ...overrides,
            ...withoutUndefined(opts?.client),
            messages: msgs,
            tools: opts?.tools,
          },
          signal
        )) {
          if (!genId && chunk.id) genId = chunk.id;
          if (chunk.usage) u = chunk.usage;
          streamError = chunk.error ?? streamError;
          const sc = chunk.choices?.[0];
          if (!sc) continue;
          streamError = sc.error ?? streamError;
          if (sc.finish_reason === "error") errored = true;
          if (typeof sc.delta.content === "string") content += sc.delta.content;
          if (sc.delta.tool_calls) {
            for (const d of sc.delta.tool_calls) mergeToolCallDelta(toolBuf, d);
          }
        }
      } finally {
        // Record any usage chunk we received before a stream error / abort —
        // tokens are billed regardless of how the stream terminated.
        if (u && !ended) {
          usage = addUsage(usage, u);
          usageLog.push({
            source: "tool",
            runId,
            parentRunId,
            generationId: genId ?? undefined,
            toolUseId: toolCallId,
            toolName,
            usage: u,
          });
        }
      }
      if (streamError || errored) {
        throw new OpenRouterError({
          code: streamError?.code ?? 502,
          message: streamError?.message ?? "Unknown error from provider",
          metadata: streamError?.metadata,
        });
      }
      const tool_calls = assembleToolCalls(toolBuf);
      return {
        content: content.length > 0 ? content : null,
        usage: u ?? zeroUsage(),
        tool_calls: tool_calls.length > 0 ? tool_calls : undefined,
      };
    },
    embed: async (request) => {
      const response = await config.openrouter.embed(request, signal);
      // Defensive: a malformed provider response without `usage` should not
      // break the tool. Skip the entry and return the response intact.
      if (response.usage && !ended) {
        // Embeddings produce no completion tokens; surface as 0 so the
        // sum-of-entries invariant on Result.usage holds field-by-field.
        const u: Usage = {
          prompt_tokens: response.usage.prompt_tokens,
          completion_tokens: 0,
          total_tokens: response.usage.total_tokens,
          cost: response.usage.cost,
          prompt_tokens_details: response.usage.prompt_tokens_details,
        };
        usage = addUsage(usage, u);
        usageLog.push({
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
      if (response.usage && !ended) {
        const u: Usage = {
          prompt_tokens: response.usage.input_tokens,
          completion_tokens: response.usage.output_tokens,
          total_tokens: response.usage.total_tokens,
          cost: response.usage.cost,
        };
        usage = addUsage(usage, u);
        usageLog.push({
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
    emit: (event) => {
      if (!ended) emit(event);
    },
    signal,
    runId,
    parentRunId,
    getMessages: () => {
      // Strip the in-flight assistant tool_use and any partial tool-result
      // messages accumulated so far in the same batch. inflightAssistantIdx is
      // set to the exact index of the invoking assistant message before the
      // first sibling tool runs and remains fixed for every parallel sibling.
      // Truncating at that index ensures every parallel call receives the same
      // snapshot (everything up to but not including the invoking assistant
      // message), regardless of how many sibling results have already been
      // appended by earlier tools in the batch.
      if (inflightAssistantIdx >= 0) {
        return messages.slice(0, inflightAssistantIdx);
      }
      return messages.slice();
    },
    context: options.context,
  });

  // Resolve retry config once for the whole run; per-turn budgets are
  // allocated fresh inside the loop.
  const callerRetry: RetryConfig = { ...(config.retry ?? {}), ...(options.retry ?? {}) };
  const retryConfig = resolveRetryConfig(callerRetry);

  for (let turn = 0; stopReason === null && turn < maxTurns; turn++) {
    if (signal?.aborted) {
      stopReason = "aborted";
      break;
    }

    const budget = createRetryBudget(retryConfig);

    // Per-attempt buffers — re-initialized every retry so half-finished state
    // never leaks across attempts. The accumulated `generationIds` array is
    // shared so failed attempts that received an id are still recorded.
    let contentBuf = "";
    let toolCallBuf = new Map<number, ToolCallDelta>();
    let finishReason: string | null = null;
    let turnError: { code?: number; message: string; metadata?: Record<string, unknown> } | undefined;
    let generationId: string | null = null;
    let turnUsage: Usage | undefined;
    // Sticky across attempts within a turn: once any content delta has been
    // emitted to the consumer, the B2 boundary is crossed permanently for
    // this turn and retries must stop. Do NOT reset this on `attempt > 1`.
    let hasEmittedContentDelta = false;

    try {
      await withRetry(
        async (attempt) => {
          if (attempt > 1) {
            contentBuf = "";
            toolCallBuf = new Map();
            finishReason = null;
            turnError = undefined;
            generationId = null;
            turnUsage = undefined;
          }

          const cached = applyCacheControl(
            wireMessages(),
            openrouterTools,
            config.cache
          );
          for await (const chunk of config.openrouter.completeStream(
            { ...overrides, messages: cached.messages, tools: cached.tools },
            { signal, retryBudget: budget, retryConfig: callerRetry }
          )) {
            if (!generationId && chunk.id) generationId = chunk.id;
            if (chunk.usage) turnUsage = chunk.usage;

            if (chunk.error) {
              turnError = {
                code: chunk.error.code,
                message: chunk.error.message,
                metadata: chunk.error.metadata,
              };
            }
            const sc = chunk.choices?.[0];
            if (!sc) continue;

            if (typeof sc.delta.content === "string" && sc.delta.content.length > 0) {
              contentBuf += sc.delta.content;
              hasEmittedContentDelta = true;
              emit({ type: "message:delta", runId, content: sc.delta.content });
            }
            if (sc.delta.tool_calls) {
              for (const d of sc.delta.tool_calls) mergeToolCallDelta(toolCallBuf, d);
            }
            if (sc.finish_reason) finishReason = sc.finish_reason;
            if (sc.error) {
              turnError = {
                code: sc.error.code,
                message: sc.error.message,
                metadata: sc.error.metadata,
              };
            }
          }

          // Translate provider-side errors into a retryable surface IF still
          // inside the B2 window. Past B2, fall through to the existing error
          // path (loop handles `turnError`/`finishReason: "error"` after this
          // try-block).
          if (!hasEmittedContentDelta) {
            if (turnError) {
              throw new RetryableProviderError({
                message: turnError.message,
                code: turnError.code,
                metadata: turnError.metadata,
              });
            }
            if (finishReason === "error") {
              throw new RetryableProviderError({
                message: "Unknown error from provider",
              });
            }
          }
        },
        {
          budget,
          // Wrap the configured `isRetryable` so that once we have emitted a
          // content delta this turn (past the B2 boundary), no error is
          // retryable — the loop must surface it to the caller.
          config: {
            ...retryConfig,
            isRetryable: (e: unknown) =>
              !hasEmittedContentDelta && retryConfig.isRetryable(e),
          },
          signal,
          onRetry: (info) => {
            if (generationId) generationIds.push(generationId);
            const errAny = info.error as { code?: number; message?: string; metadata?: Record<string, unknown> };
            emit({
              type: "retry",
              runId,
              turn,
              attempt: info.attempt,
              delayMs: info.delayMs,
              error: {
                code: errAny.code,
                message: errAny.message ?? String(info.error),
                metadata: errAny.metadata,
              },
              ...(config.display?.retry && {
                display: resolveAgentDisplay(config.display, input, (d) =>
                  d.retry!({
                    turn,
                    attempt: info.attempt,
                    delayMs: info.delayMs,
                    error: { code: errAny.code, message: errAny.message ?? String(info.error) },
                  })
                ),
              }),
            });
          },
        }
      );
    } catch (err) {
      if (signal?.aborted) {
        stopReason = "aborted";
        break;
      }
      stopReason = "error";
      const anyErr = err as { code?: number; message?: string; metadata?: Record<string, unknown> };
      error = {
        code: anyErr.code,
        message: anyErr.message ?? String(err),
        metadata: anyErr.metadata,
      };
      emitError(anyErr.code, error.message);
      break;
    } finally {
      // Record any generation id and usage chunk we received before the turn
      // succeeded, errored, or was aborted — tokens are billed regardless of
      // how the stream terminated. Runs even when `catch` issues a `break`.
      if (generationId) generationIds.push(generationId);
      if (turnUsage) {
        usage = addUsage(usage, turnUsage);
        usageLog.push({
          source: "turn",
          runId,
          parentRunId,
          generationId: generationId ?? undefined,
          usage: turnUsage,
        });
      }
    }

    // A cut-off turn's tool calls may be truncated and will never be answered, so drop them.
    const cutOff = finishReason === "length" || finishReason === "content_filter";
    const assembledToolCalls = cutOff ? [] : assembleToolCalls(toolCallBuf);
    const hasToolCalls = assembledToolCalls.length > 0;
    const assistantMsg: Message = {
      role: "assistant",
      content: contentBuf.length > 0 ? contentBuf : null,
      tool_calls: hasToolCalls ? assembledToolCalls : undefined,
    };
    messages.push(assistantMsg);
    emit({
      type: hasToolCalls ? "message:preamble" : "message",
      runId,
      message: assistantMsg,
    });

    if (turnError) {
      stopReason = "error";
      error = turnError;
      emitError(turnError.code, turnError.message);
      break;
    }

    if (finishReason === "error") {
      stopReason = "error";
      error = { message: "Unknown error from provider" };
      emitError(undefined, error.message);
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
    for (const toolCall of assembledToolCalls) {
      // After an abort, the rest of the batch is skipped (no tool:start or
      // tool:end), but each call still gets a result so the history stays valid.
      if (signal?.aborted) {
        messages.push(buildToolErrorMessage(toolCall.id, "cancelled"));
        continue;
      }
      const perToolDeps = buildToolDeps(toolCall.id, toolCall.function.name);
      const { message: toolMessage, metadata } = await executeToolCall(
        toolCall,
        toolByName,
        perToolDeps,
        runId,
        emit
      );
      messages.push(toolMessage);

      // Subagent rollup: if the tool wraps an Agent, the inner Result is
      // attached to metadata via INNER_RESULT_KEY (a non-enumerable Symbol).
      // Fold its usage into the run aggregate and emit a single "agent"
      // entry summarizing the subagent's work.
      const subResult = metadata
        ? ((metadata as Record<PropertyKey, unknown>)[INNER_RESULT_KEY] as Result | undefined)
        : undefined;
      if (subResult) {
        usage = addUsage(usage, subResult.usage);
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
        usageLog.push(entry);
      }
    }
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
    display: resolveAgentDisplay(config.display, input, (d) => pickAgentEndHook(d, result)),
  });
}
