import type { AgentEvent } from "../../src/agent/index.js";
import type { Result } from "../../src/types/index.js";

/** A complete `Result`. Defaults to a clean stop with no content; override any field via `over`. */
export function makeResult(over: Partial<Result> = {}): Result {
  return {
    runId: "r1",
    content: "",
    messages: [],
    stopReason: "done",
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    usageLog: [],
    generationIds: [],
    ...over,
  };
}

/** An `agent:start` event. `parentRunId` is set only when given. */
export function agentStart(
  runId = "r1",
  over: { agentName?: string; parentRunId?: string } = {},
): Extract<AgentEvent, { type: "agent:start" }> {
  return {
    type: "agent:start",
    runId,
    agentName: over.agentName ?? "a",
    startedAt: 0,
    ...(over.parentRunId !== undefined && { parentRunId: over.parentRunId }),
  };
}

/** An `agent:end` event. `result` defaults to `makeResult({ runId })`. */
export function agentEnd(
  runId = "r1",
  result: Result = makeResult({ runId }),
): Extract<AgentEvent, { type: "agent:end" }> {
  return { type: "agent:end", runId, result, startedAt: 0, endedAt: 0, elapsedMs: 0 };
}
