/**
 * `consumeAgentEvents` — typed dispatcher over an `AsyncIterable<AgentEvent>`.
 *
 * Removes the per-consumer `switch (event.type)` boilerplate and gives each
 * handler a fully-narrowed event parameter. Pairs naturally with
 * {@link displayOf} for UI rendering.
 */
import type { AgentEvent } from "../agent/index.js";

/**
 * Per-variant typed handlers. Every handler is optional — events with no
 * matching handler are silently skipped. {@link AgentEventHandlers.onAny}
 * runs after the matching typed handler for every event.
 *
 * Handlers may be sync or async; consumers preserve back-pressure because
 * each handler is awaited before the next event is pulled from the source.
 * A throw from any handler propagates as the rejection of
 * {@link consumeAgentEvents}.
 */
export interface AgentEventHandlers {
  /** Called once at the start of a run. */
  onAgentStart?: (e: Extract<AgentEvent, { type: "agent:start" }>) => void | Promise<void>;
  /** Called once at the end of a run with the final {@link Result}. */
  onAgentEnd?: (e: Extract<AgentEvent, { type: "agent:end" }>) => void | Promise<void>;
  /**
   * Called once per run, when the assistant produces its final answer (a
   * turn that finishes with no `tool_calls`). Tool-call assistant messages
   * fire {@link AgentEventHandlers.onMessagePreamble} instead.
   */
  onMessage?: (e: Extract<AgentEvent, { type: "message" }>) => void | Promise<void>;
  /**
   * Called once per turn whose assembled assistant message has `tool_calls`.
   * Same payload shape as the terminal `onMessage` event. Followed by the
   * corresponding `onToolStart` / `onToolEnd` pairs.
   */
  onMessagePreamble?: (
    e: Extract<AgentEvent, { type: "message:preamble" }>,
  ) => void | Promise<void>;
  /** Called for each streamed text delta from the assistant. */
  onMessageDelta?: (e: Extract<AgentEvent, { type: "message:delta" }>) => void | Promise<void>;
  /**
   * Called when a call to a tool with `needsApproval` is waiting for the
   * run's `approve`, before its `onToolStart`. It only informs: the answer
   * comes from the `approve` run option, not from this handler, and the run
   * does not wait for it.
   */
  onToolApproval?: (e: Extract<AgentEvent, { type: "tool:approval" }>) => void | Promise<void>;
  /** Called once when a tool invocation begins. */
  onToolStart?: (e: Extract<AgentEvent, { type: "tool:start" }>) => void | Promise<void>;
  /** Called when a tool emits a manual progress signal via `deps.emit`. */
  onToolProgress?: (e: Extract<AgentEvent, { type: "tool:progress" }>) => void | Promise<void>;
  /** Called once when a tool invocation ends (success or failure). */
  onToolEnd?: (e: Extract<AgentEvent, { type: "tool:end" }>) => void | Promise<void>;
  /**
   * Called each time the loop retries a failed LLM call. Fires before the
   * next attempt begins, after the computed backoff delay. Only fires before
   * the first `message:delta` for a turn (the retry window closes once any
   * content has been emitted).
   */
  onRetry?: (e: Extract<AgentEvent, { type: "retry" }>) => void | Promise<void>;
  /**
   * Called when a fatal run error occurs. Always precedes an `agent:end`
   * with `stopReason: "error"`. Emitted at most once per run.
   */
  onError?: (e: Extract<AgentEvent, { type: "error" }>) => void | Promise<void>;
  /**
   * Catch-all. Runs AFTER any matching typed handler. Useful for logging or
   * telemetry that should observe every event without enumerating variants.
   */
  onAny?: (e: AgentEvent) => void | Promise<void>;
}

/**
 * Consume an agent event stream, dispatching to typed handlers.
 *
 * @param source Any `AsyncIterable<AgentEvent>` — typically an `AgentRun`
 *   handle from `agent.run(...)`, an HTTP NDJSON parse loop, or a buffered
 *   replay.
 * @param handlers Optional per-variant handlers plus an optional `onAny`.
 * @returns A promise that resolves once `source` completes normally and
 *   every handler has finished. Rejects if any handler throws or if the
 *   source itself throws.
 *
 * @example
 * ```ts
 * await consumeAgentEvents(agent.run("hello"), {
 *   onAgentStart: () => console.log("Thinking…"),
 *   onToolStart:  (e) => console.log("→", e.toolName),
 *   onToolEnd:    (e) => console.log("✓", e.elapsedMs, "ms"),
 *   onAgentEnd:   (e) => console.log("done in", e.elapsedMs, "ms"),
 * });
 * ```
 */
export async function consumeAgentEvents(
  source: AsyncIterable<AgentEvent>,
  handlers: AgentEventHandlers,
): Promise<void> {
  for await (const event of source) {
    switch (event.type) {
      case "agent:start":
        if (handlers.onAgentStart) await handlers.onAgentStart(event);
        break;
      case "agent:end":
        if (handlers.onAgentEnd) await handlers.onAgentEnd(event);
        break;
      case "message":
        if (handlers.onMessage) await handlers.onMessage(event);
        break;
      case "message:preamble":
        if (handlers.onMessagePreamble) await handlers.onMessagePreamble(event);
        break;
      case "message:delta":
        if (handlers.onMessageDelta) await handlers.onMessageDelta(event);
        break;
      case "tool:approval":
        if (handlers.onToolApproval) await handlers.onToolApproval(event);
        break;
      case "tool:start":
        if (handlers.onToolStart) await handlers.onToolStart(event);
        break;
      case "tool:progress":
        if (handlers.onToolProgress) await handlers.onToolProgress(event);
        break;
      case "tool:end":
        if (handlers.onToolEnd) await handlers.onToolEnd(event);
        break;
      case "retry":
        if (handlers.onRetry) await handlers.onRetry(event);
        break;
      case "error":
        if (handlers.onError) await handlers.onError(event);
        break;
      default: {
        // exhaustiveness check — TS errors here if a new AgentEvent variant
        // is added without updating this switch and AgentEventHandlers.
        const _never: never = event;
        void _never;
      }
    }
    if (handlers.onAny) await handlers.onAny(event);
  }
}
