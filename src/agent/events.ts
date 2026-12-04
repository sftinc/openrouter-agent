/**
 * Event vocabulary for the agent module.
 *
 * Defines the {@link AgentEvent} discriminated union streamed by
 * {@link runLoop}, the {@link ToolApprovalRequest} a `tool:approval` event
 * carries, the {@link AgentDisplayHooks} consumed by `Agent` to
 * decorate events with human-readable titles, the {@link EventDisplay} shape
 * those hooks resolve to, the {@link EventEmit} callback type used to push
 * events into the stream, and a {@link defaultDisplay} fallback for
 * consumers that want a one-line description of any event without writing a
 * per-variant switch.
 */
import type { Message, Result } from "../types/index.js";

/**
 * A pre-rendered, display-friendly representation of an event. Attached to
 * most {@link AgentEvent} variants either by the user-supplied
 * {@link AgentDisplayHooks} / `Tool` display hooks or by
 * {@link defaultDisplay} as a fallback.
 */
export interface EventDisplay {
  /** Human-readable single-line label for the event (always required). */
  title: string;
  /**
   * Optional payload to render alongside the title (for example an error
   * message, a structured summary, or markdown). Type is intentionally
   * `unknown` because the loop passes it through opaquely; consumers decide
   * how to render based on context.
   */
  content?: unknown;
}

/**
 * Display hooks for an Agent, mirroring `Tool`'s shape. Each hook returns a
 * `Partial<EventDisplay>` that the loop merges with the `title` default. If
 * neither the hook nor the default produces a string `title`, no `display`
 * field is attached to the corresponding event.
 *
 * Outcome routing for `agent:end`:
 *   - `stopReason === "done"`   → `success` (falls back to `end`)
 *   - `stopReason === "error"`  → `error`   (falls back to `end`)
 *   - `aborted` / `max_turns` / `max_cost` / `length` / `content_filter` → `end`
 *
 * If only `end` is supplied, it handles every terminal state. Hooks are
 * invoked through a try/catch so a throw can't take down the run.
 */
export interface AgentDisplayHooks {
  /**
   * Default title for both `agent:start` and `agent:end`. Per-phase hooks can
   * override it by returning their own `title`. A function form receives the
   * original input passed to `agent.run()`.
   */
  title?: string | ((input: string | Message[]) => string);
  /**
   * Called when emitting `agent:start`. Receives the original `agent.run()`
   * input. Return any subset of {@link EventDisplay} fields to override or
   * augment the default title.
   */
  start?: (input: string | Message[]) => Partial<EventDisplay>;
  /**
   * Called when emitting `agent:end` with `stopReason === "done"`. If
   * omitted, the loop falls back to {@link AgentDisplayHooks.end}.
   */
  success?: (result: Result) => Partial<EventDisplay>;
  /**
   * Called when emitting `agent:end` with `stopReason === "error"`. If
   * omitted, the loop falls back to {@link AgentDisplayHooks.end}.
   */
  error?: (result: Result) => Partial<EventDisplay>;
  /**
   * Universal terminal-state hook. Used for `aborted`, `max_turns`,
   * `max_cost`, `length`, `content_filter`, and as the fallback for `done` / `error`
   * when their dedicated hooks aren't supplied.
   */
  end?: (result: Result) => Partial<EventDisplay>;
  /**
   * Called when emitting a `retry` event. Receives the same data attached to
   * the event. Use to render UI like `"Retrying… (attempt 2/3)"`. If omitted,
   * the loop falls back to {@link defaultDisplay}.
   *
   * Note: `delayMs` is the *scheduled* backoff. If the run is aborted during
   * the sleep window, the displayed next attempt will not actually fire — an
   * `agent:end` with `stopReason: "aborted"` will follow instead. UIs that
   * persist this title should clear or replace it on the terminal event.
   */
  retry?: (info: {
    turn: number;
    attempt: number;
    delayMs: number;
    error: { code?: number; message: string };
  }) => Partial<EventDisplay>;
}

/**
 * A tool call waiting for approval: what the run's `approve` receives, and
 * the payload of the `tool:approval` event.
 *
 * Built after the arguments pass validation, for a tool whose
 * `needsApproval` asks for this call.
 */
export interface ToolApprovalRequest {
  /** Run id of the run that made the call. For a sub-agent's tool, the sub-agent's run. */
  runId: string;
  /** The call's id; its `tool:start` and `tool:end` carry the same one. */
  toolUseId: string;
  /** Name of the tool as registered on the agent. */
  toolName: string;
  /** The validated arguments (defaults applied), the ones that will run if approved. */
  input: unknown;
  /** What the tool's `display.start` hook gives, the same as `tool:start` carries. */
  display?: EventDisplay;
}

/**
 * The discriminated-union stream emitted by `runLoop` and consumed by
 * `Agent.run()` and display hooks. Discriminate on `event.type`.
 *
 * **Lifecycle order** (per run):
 *   `agent:start` → ((`retry*` | `message:delta*` + (`message:preamble` | `message`)) | `tool:approval`? + `tool:start` + `tool:progress*` + `tool:end`)* → (`error`)? → `agent:end`
 *
 * Per tool call: `tool:approval`? → `tool:start` → `tool:progress*` →
 * `tool:end`. A turn's calls run at the same time by default, so their
 * events interleave; match them by `toolUseId`.
 *
 * **Events:**
 * - `agent:start` — fires once, immediately after the runId is assigned,
 *   before any session load or LLM call.
 * - `message:delta` — fires zero or more times per assistant turn as text
 *   tokens arrive from the streaming transport. Each delta carries only the
 *   new text since the previous delta, not the accumulated buffer. Does not
 *   fire for tool-call arg deltas (those are only exposed via the final
 *   `message` / `message:preamble` event's `tool_calls`).
 * - `message:preamble` — fires once per turn whose assembled assistant
 *   message has `tool_calls`. Same payload shape as `message`. Followed by
 *   the corresponding `tool:approval?` / `tool:start` / `tool:end` groups.
 *   Semantically: the model narrating its plan before invoking tools — not a
 *   user-facing reply.
 * - `message` — fires at most once per run, on the turn whose assembled
 *   assistant message has no `tool_calls` (the final answer). Does NOT fire
 *   for user or tool-role messages.
 * - `tool:approval` — fires when a call to a tool with `needsApproval` is
 *   put to the run's `approve`, after validation and before `tool:start`.
 *   Not emitted when the tool needs no approval for the call, or when the
 *   run has no `approve` (the call is then declined). It only informs: the
 *   answer comes from `approve`.
 * - `tool:start` — fires when a tool invocation begins. `input` is the
 *   parsed JSON args. `{}` on a parse failure, and the call then ends with
 *   a tool error without running. A call whose approval was declined,
 *   failed or cancelled still gets `tool:start`, then an error `tool:end`.
 * - `tool:progress` — only fires if a tool emits one manually via
 *   `deps.emit`, filling `toolUseId` and `startedAt` from `deps.toolUseId`
 *   and `deps.startedAt`. The loop itself never emits this.
 * - `tool:end` — fires once per tool invocation. Discriminate success vs
 *   failure via `"error" in event`.
 * - `retry` — fires zero or more times per turn. Only fires before the first
 *   `message:delta` for a turn (the retry window closes once any content has
 *   been emitted). Carries the failed `attempt`, the computed `delayMs`, and
 *   the error envelope.
 * - `error` — fires once at most per run, just before a terminal
 *   `stopReason: "error"`.
 * - `agent:end` — fires once, last, with the final `Result`.
 */
export type AgentEvent =
  | {
      /** Discriminator: marks the start of a run. */
      type: "agent:start";
      /** Unique id for this run. Stable for the lifetime of one `runLoop` invocation. */
      runId: string;
      /**
       * Run id of the enclosing parent run, when this run is a subagent
       * invocation. Undefined for top-level runs.
       */
      parentRunId?: string;
      /** Name of the agent being started, taken from `RunLoopConfig.agentName`. */
      agentName: string;
      /** Resolved display payload from the agent's `start` hook, if any. */
      display?: EventDisplay;
      /** Wall-clock epoch ms captured at the moment this event was emitted. */
      startedAt: number;
    }
  | {
      /** Discriminator: marks the terminal event of a run. */
      type: "agent:end";
      /** Unique id of the run that just ended. Matches the prior `agent:start`. */
      runId: string;
      /** Final {@link Result} including stop reason, accumulated usage, and full message log. */
      result: Result;
      /** Resolved display payload from the agent's terminal hook (`success` / `error` / `end`), if any. */
      display?: EventDisplay;
      /** Wall-clock epoch ms when the run started (matches the prior `agent:start.startedAt`). */
      startedAt: number;
      /** Wall-clock epoch ms when the run ended (this event was emitted). */
      endedAt: number;
      /** `endedAt - startedAt`. Provided so consumers can render durations without subtracting. */
      elapsedMs: number;
    }
  | {
      /** Discriminator: incremental token output from the assistant. */
      type: "message:delta";
      /** Run id this delta belongs to. */
      runId: string;
      /** Newly arrived text since the previous delta. NOT a cumulative buffer. */
      content: string;
      /** Optional display payload supplied by the emitter. */
      display?: EventDisplay;
    }
  | {
      /** Discriminator: a complete assistant message (possibly with `tool_calls`). */
      type: "message";
      /** Run id this message belongs to. */
      runId: string;
      /** The full assistant {@link Message} as it was appended to the conversation. */
      message: Message;
      /** Reserved for future per-message display rendering; currently unused by the loop. */
      display?: EventDisplay;
    }
  | {
      /** Discriminator: an intermediate assistant message that carries `tool_calls`. */
      type: "message:preamble";
      /** Run id this message belongs to. */
      runId: string;
      /** The full assistant {@link Message} as it was appended to the conversation. */
      message: Message;
      /** Reserved for future per-message display rendering; currently unused by the loop. */
      display?: EventDisplay;
    }
  | ({
      /** Discriminator: a call is waiting for the run's `approve` to answer. */
      type: "tool:approval";
    } & ToolApprovalRequest)
  | {
      /** Discriminator: a tool invocation has started. */
      type: "tool:start";
      /** Run id this tool call belongs to. */
      runId: string;
      /** Stable identifier for this tool invocation, used to correlate with `tool:end` (and any `tool:progress`). */
      toolUseId: string;
      /** Name of the tool as registered on the agent. */
      toolName: string;
      /** Best-effort parsed JSON args. Falls back to `{}` if argument parsing failed. */
      input: unknown;
      /** Resolved display payload from the tool's `start` hook, if any. */
      display?: EventDisplay;
      /** Wall-clock epoch ms captured at the moment this event was emitted. */
      startedAt: number;
    }
  | {
      /** Discriminator: optional progress signal a tool may emit manually via `deps.emit`. The loop never produces this on its own. */
      type: "tool:progress";
      /** Run id this tool call belongs to. */
      runId: string;
      /** Identifier matching the originating `tool:start`. A tool sets it from `deps.toolUseId`. */
      toolUseId: string;
      /** Milliseconds since the tool started, as reported by the tool. */
      elapsedMs: number;
      /** Optional display payload supplied by the tool. */
      display?: EventDisplay;
      /** Wall-clock epoch ms when the originating `tool:start` was emitted. A tool sets it from `deps.startedAt`. */
      startedAt: number;
    }
  | {
      /** Discriminator: a tool invocation completed successfully. */
      type: "tool:end";
      /** Run id this tool call belongs to. */
      runId: string;
      /** Identifier matching the originating `tool:start`. */
      toolUseId: string;
      /** Name of the tool as registered on the agent. Mirrors the value on the originating `tool:start` so consumers can render `tool:end` standalone. */
      toolName: string;
      /** Tool result content (the same value passed back to the model in the `tool` role message). */
      content: unknown;
      /** Optional structured metadata returned by the tool, surfaced for telemetry/UI. */
      metadata?: Record<string, unknown>;
      /** Resolved display payload from the tool's `success` hook, if any. */
      display?: EventDisplay;
      /** Wall-clock epoch ms when the originating `tool:start` was emitted. */
      startedAt: number;
      /** Wall-clock epoch ms when this `tool:end` was emitted. */
      endedAt: number;
      /** `endedAt - startedAt`. Provided so consumers can render durations without subtracting. */
      elapsedMs: number;
    }
  | {
      /** Discriminator: a tool invocation failed. Distinguish from the success variant via `"error" in event`. */
      type: "tool:end";
      /** Run id this tool call belongs to. */
      runId: string;
      /** Identifier matching the originating `tool:start`. */
      toolUseId: string;
      /** Name of the tool as registered on the agent. Mirrors the value on the originating `tool:start` so consumers can render `tool:end` standalone. For unregistered-tool errors this is the name the model attempted to call. */
      toolName: string;
      /** Human-readable error message; this same string is sent back to the model. */
      error: string;
      /** Optional structured metadata captured alongside the error. */
      metadata?: Record<string, unknown>;
      /** Resolved display payload from the tool's `error` hook, if any. */
      display?: EventDisplay;
      /** Wall-clock epoch ms when the originating `tool:start` was emitted. */
      startedAt: number;
      /** Wall-clock epoch ms when this `tool:end` was emitted. */
      endedAt: number;
      /** `endedAt - startedAt`. Provided so consumers can render durations without subtracting. */
      elapsedMs: number;
    }
  | {
      /** Discriminator: a retryable LLM-call failure that the loop is about to retry. */
      type: "retry";
      /** Run id this retry belongs to. */
      runId: string;
      /** Zero-based turn index within the run. */
      turn: number;
      /** One-based; the attempt that just failed. The next attempt will be `attempt + 1`. */
      attempt: number;
      /** Computed backoff delay until the next attempt, in milliseconds. */
      delayMs: number;
      /**
       * The failure being retried. `code` is the HTTP status when the
       * underlying error was an `OpenRouterError`; absent for transport-level
       * errors. `metadata` carries provider extras when available.
       */
      error: { code?: number; message: string; metadata?: Record<string, unknown> };
      /** Resolved display payload from `AgentDisplayHooks.retry`, if configured. */
      display?: EventDisplay;
    }
  | {
      /** Discriminator: a run-fatal error. Always immediately precedes an `agent:end` with `stopReason: "error"`. */
      type: "error";
      /** Run id this error belongs to. */
      runId: string;
      /**
       * Error envelope. `code` is included only when the underlying provider
       * supplied one (typically an HTTP-style status). `message` is always
       * present.
       */
      error: { code?: number; message: string };
      /** Reserved for future error-level display rendering; currently unused by the loop. */
      display?: EventDisplay;
    };

/**
 * Fallback display for events that don't carry a `display` field. Prefer
 * {@link displayOf} at call sites — it applies this fallback automatically.
 *
 * @param event Any {@link AgentEvent}.
 * @returns An {@link EventDisplay} with a human-readable title (and optional
 *   content, for errors only). Callers can use this to render a progress
 *   line in a UI without handling every event variant explicitly.
 *
 * @example
 * ```ts
 * import { defaultDisplay } from "@sftinc/openrouter-agent";
 *
 * // Direct use; most callers should reach for `displayOf` instead, which
 * // applies this fallback automatically when `event.display` is unset.
 * const { title } = defaultDisplay(event);
 * console.log(title);
 * ```
 */
export function defaultDisplay(event: AgentEvent): EventDisplay {
  switch (event.type) {
    case "agent:start":
      return { title: `Starting ${event.agentName}` };
    case "agent:end": {
      const seconds = Math.max(1, Math.round(event.elapsedMs / 1000));
      const errored = event.result.stopReason === "error";
      return {
        title: errored ? `Completed with errors in ${seconds}s` : `Completed in ${seconds}s`,
      };
    }
    case "message:delta":
      return { title: "Message delta" };
    case "message":
      return { title: "Message" };
    case "message:preamble":
      return { title: "Preamble" };
    case "tool:approval":
      return { title: `Waiting for approval to run ${event.toolName}` };
    case "tool:start":
      return { title: `Running ${event.toolName}` };
    case "tool:progress":
      return { title: `Still running (${Math.round(event.elapsedMs / 1000)}s)` };
    case "tool:end": {
      const seconds = Math.max(1, Math.round(event.elapsedMs / 1000));
      return {
        title:
          "error" in event
            ? `${event.toolName} failed after ${seconds}s`
            : `Completed ${event.toolName} in ${seconds}s`,
      };
    }
    case "retry": {
      const seconds = Math.max(1, Math.round(event.delayMs / 1000));
      return { title: `Retrying in ${seconds}s (attempt ${event.attempt + 1})` };
    }
    case "error":
      return { title: "Error", content: event.error.message };
  }
}

/**
 * Synchronous callback that pushes an {@link AgentEvent} into a consumer
 * (typically an {@link AgentRun} buffer or a parent agent's event stream).
 * Intentionally fire-and-forget: emitters never await delivery, and
 * implementations must not throw.
 *
 * @param event The event to deliver.
 */
export type EventEmit = (event: AgentEvent) => void;
