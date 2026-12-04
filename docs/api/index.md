# API Reference

Complete, exhaustive reference for every public export of `@sftinc/openrouter-agent`. Each page documents one source folder: every exported value, type, parameter, field, default, and error.

The package's single entrypoint is the package root — every public symbol is re-exported there:

```ts
import { Agent, Tool } from "@sftinc/openrouter-agent";
```

Do not import from internal subpaths (`@sftinc/openrouter-agent/src/...`); they are not part of the supported API surface.

## Pages

| Page                                 | Folder            | Surface                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Agent Layer](./agent.md)            | `src/agent/`      | `Agent`, `AgentConfig`, `AgentRunOptions`, `CacheConfig`, `CacheControlInput`, `AgentRun`, every `AgentEvent` variant (including `message:preamble` and `retry`), `AgentDisplayHooks`, `EventDisplay`, `EventEmit`, loop semantics, retry behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [Tool Layer](./tool.md)              | `src/tool/`       | `Tool`, `ToolConfig`, `ToolDeps`, `ToolResult`, `ToolDisplayHooks`, result coercion, Zod → JSON Schema conversion                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [OpenRouter Client](./openrouter.md) | `src/openrouter/` | `OpenRouterClient` (`chat.complete`, `chat.completeStream`, `embeddings.create`, `audio.transcriptions.create`), `setOpenRouterClient`, `DEFAULT_CHAT_MODEL`, `DEFAULT_EMBEDDINGS_MODEL`, `DEFAULT_TRANSCRIPTION_MODEL`, `OpenRouterError`, `LLMConfig`, `CacheControl`, `OpenRouterClientOptions`, `OpenRouterTool`, `ServerTool`, `CompletionsRequest`, `CompletionsResponse`, `CompletionChunk`, `StreamingChoice`, `ToolCallDelta`, `NonStreamingChoice`, `ErrorResponse`, `FunctionTool`, `EmbedRequest`, `EmbedResponse`, `EmbeddingsDefaults`, `TranscriptionRequest`, `TranscriptionResponse`, `TranscriptionsDefaults`, `RequestOptions`, `RetryConfig`, `RetryBudget`, `defaultIsRetryable`, `StreamTruncatedError`, `IdleTimeoutError`, `RetryableProviderError` |
| [Session Layer](./session.md)        | `src/session/`    | `SessionStore` interface, `InMemorySessionStore`, `SessionBusyError`, contract for custom (Redis / Postgres) implementations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [Conversation Types](./types.md)     | `src/types/`      | `Message`, `ContentPart`, `ToolCall`, `ReasoningDetail`, `Annotation`, `Usage`, `Result` (with `runId` and `usageLog`), `UsageLogSource`, `UsageLogEntry`, `INNER_RESULT_KEY`, `flattenUsageLog`, all `stopReason` values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [Event Helpers](./helpers.md)        | `src/helpers/`    | `defaultDisplay`, `displayOf`, `consumeAgentEvents`, `streamText`, NDJSON codec (`serializeEvent`, `serializeEventsAsNDJSON`, `readEventStream`), HTTP adapters (`pipeEventsToNodeResponse`, `eventsToWebResponse`), high-level handlers (`handleAgentRun`, `handleAgentRunWebResponse`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## Reading order

If you are new to the package, read in this order:

1. [OpenRouter Client](./openrouter.md) — how the project-wide LLM client is configured.
2. [Tool Layer](./tool.md) — how to define a callable tool.
3. [Agent Layer](./agent.md) — the run loop, the primary entry point.
4. [Conversation Types](./types.md) — wire shapes and the `Result` returned from a run.
5. [Session Layer](./session.md) — pluggable conversation persistence.
6. [Event Helpers](./helpers.md) — display fallbacks, NDJSON streaming, and HTTP server integration.

## Conventions

- Every page lists symbols in the order they appear in the corresponding source folder.
- Tables use the columns: **name**, **type**, **required**, **default**, **description**.
- Citations name the source file and the symbol (`src/agent/loop.ts`, `runLoop`), never a line number, so they don't go stale.
- Examples are minimal but runnable; imports always come from `@sftinc/openrouter-agent`.
- Symbols not re-exported from the package root are flagged as folder-internal and may change without a major-version bump.

## See also

- [Root README](../../README.md) — install, quickstart, architecture overview, environment variables.
- [OpenRouter docs](https://openrouter.ai/docs) — upstream wire-shape and provider-routing reference.
- [`examples/`](../../examples/) — runnable scripts: `quickstart/`, `sub-agent/`, `direct-client/` (a one-shot `chat.complete` call), `stream-client/` (a one-shot `chat.completeStream` call), `scoped-sessions/` (a session store scoped to one user), and `full-demo/` (streaming HTTP demo).
