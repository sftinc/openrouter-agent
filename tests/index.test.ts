import { test, expect } from "vitest";

test("the package root exports exactly these runtime values", async () => {
  expect(Object.keys(await import("../src/index.js")).sort()).toEqual([
    "Agent",
    "AgentRun",
    "DEFAULT_CHAT_MODEL",
    "DEFAULT_EMBEDDINGS_MODEL",
    "DEFAULT_TRANSCRIPTION_MODEL",
    "INNER_RESULT_KEY",
    "IdleTimeoutError",
    "InMemorySessionStore",
    "OpenRouterClient",
    "OpenRouterError",
    "RetryableProviderError",
    "SessionBusyError",
    "StreamTruncatedError",
    "Tool",
    "consumeAgentEvents",
    "defaultDisplay",
    "defaultIsRetryable",
    "displayOf",
    "eventsToWebResponse",
    "flattenUsageLog",
    "handleAgentRun",
    "handleAgentRunWebResponse",
    "pipeEventsToNodeResponse",
    "readEventStream",
    "serializeEvent",
    "serializeEventsAsNDJSON",
    "setOpenRouterClient",
    "streamText",
  ]);
});
