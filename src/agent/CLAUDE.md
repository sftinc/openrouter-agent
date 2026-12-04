The agent layer: the `Agent` class, the `AgentRun` handle, the `runLoop` driver, the `AgentEvent` union and the `cache_control` transform. Every other `src/` folder is either a dependency of this one or a consumer of it.

## Run path

`Agent.run()` takes the session lock, then returns `new AgentRun(emit => runLoop(...))`. The lock is released in a `finally` inside that closure.

- **The lock is a module-level `WeakMap<SessionStore, Set<string>>`** (`activeSessions`), keyed by the agent's store instance, so two `Agent` instances that share one store share the lock. It is per store instance within one process; separate processes sharing a backend must serialize per session themselves. `SessionBusyError` is thrown before the `AgentRun` exists, so it is synchronous.
- **The client is resolved per run** (`resolveClient`): `options.openrouter`, then `AgentConfig.openrouter`, then `getOpenRouterClient()`, then a fallback built once per agent at its first run. It is resolved before the session lock, so a missing key throws synchronously and leaves the session free. `buildConfig` takes the client and starts the run's retry policy from `client.retry`, with the agent's `retry` on top (skipping `undefined`).
- **`AgentRun` starts eagerly and buffers every event**, whether or not anyone iterates. `then` delegates to one memoized result promise. `[Symbol.asyncIterator]()` may be called once; a second call throws. The iterator's `return()` does not cancel the run: only the `AbortSignal` does.
- **The result is the `agent:end` whose `runId` matches the first `agent:start`.** Subagent `agent:end` events pass through the same stream and must not settle the outer run.

## Loop rules (`loop.ts`)

- `agent:start` is emitted before the session is loaded.
- **System messages are never part of `messages`.** They are stripped from loaded history and from `Message[]` input, and the system prompt is prepended only on the wire by `wireMessages()`, on every request. Precedence: `options.system`, then a string system message in the input, then `config.systemPrompt`.
- **The session is written only on `done`, `max_turns`, `length` and `content_filter`**, never on `error` or `aborted`. That is what makes retrying the same input safe. On `length` and `content_filter` the assistant's tool calls are dropped before saving, so the session never holds unanswered tool calls; a `stop` turn that has tool calls runs them. `set` receives the full history; `Result.messages` is only this run's slice (`messages.slice(sessionCount)`). A store `get` or `set` that throws ends the run with `error` (via `failRun`), and a failed `get` skips every turn.
- **Retry boundary:** `hasEmittedContentDelta` is sticky for the turn and must not be reset between attempts. Once a content delta has gone out, nothing is retried. Before it, a `chunk.error` or `finish_reason: "error"` is turned into `RetryableProviderError`, which `defaultIsRetryable` retries only for a retryable or missing code (a 400 or 401 surfaces at once). `deps.complete` reads the same errors but never retries: it rejects with `OpenRouterError` (code 502, "Unknown error from provider" for a bare `finish_reason: "error"`). Both get the error from `completionsResponseError`, once per attempt.
- Each attempt collects its chunks, and the turn is folded by `assembleCompletionsResponse`. The assistant message keeps `reasoning`, `reasoning_details`, `refusal` and `annotations`, so history replays them as stored. A missing tool-call id is filled with `call_…` before the message is emitted, saved or run.
- **One retry budget per turn**, passed into `completeStream` so the transport's retries and the loop's draw from the same count. The retry internals (`withRetry`, `createRetryBudget`, `resolveRetryConfig`) are imported from `../openrouter/retry.js` directly because the folder index does not export them.
- **Tools run one at a time.** `deps.getMessages()` cuts at the in-flight assistant message, so every tool call in a batch sees the same snapshot and no unmatched `tool_use`. An abort ends the batch at once: `execute` is raced against the signal (`raceAbort`), and the running call and every skipped call get `"Error: cancelled"` (skipped calls get no `tool:start`/`tool:end`). A subagent (a tool in the `subagents` `WeakSet`, which `Agent`'s constructor fills) is not raced: it stops on the signal itself, so it is awaited and returns its aborted `Result`, keeping its usage, its `agent:end` and the event nesting. A tool that ignores the signal keeps running; once `ended` is set, just before the `Result` is built, its `deps.emit` events and its `complete`/`embed`/`transcribe` usage are dropped, so nothing follows `agent:end`.
- Tool input validation (`inputSchema.safeParse`, inside a `try`, before `tool:start`) and result coercion (`normalizeToolResult`) happen here, not in `Tool`. Arguments that aren't valid JSON are a tool error and the tool doesn't run; an empty or absent string means `{}`.
- All usage goes through one `record` closure, which drops it once `ended` is set. Entries are written in `finally` blocks and in `onRetry`, so a failed or retried call's usage is kept. Usage sums are recursive: nested numbers are summed key by key; booleans (`is_byok`), strings and `null` are skipped.
- Every request, including `deps.complete`, carries `sessionKey` as the `RequestOptions.sessionId` default: the run's `sessionId` when it is at most 256 characters, else the `runId`. The client's chat defaults and every `client` layer still override it, so a longer id is never sent.
- Display hooks go through `safeDisplay`; a throwing hook must not break the run. `EventEmit` is synchronous and must not throw.
- `applyCacheControl` runs on every attempt just before the request. It is pure and returns the same references when it changes nothing. It imports `CacheControl` from `src/openrouter`; a top-level `cache_control` in the agent's `client` config is plain pass-through and never touches this transform. With `cache.tools`, the marker goes on the last `function` tool; server tools never get one.

## Subagents

`Agent extends Tool`. Its `execute` runs a nested `runLoop` with `parentRunId` set to the caller's `runId`, and forwards `signal` and `context`. It runs on its own `openrouter` client, else the calling run's (`deps.openrouter`, set from `RunLoopConfig.openrouterClient`), else the registry or its fallback. It does not forward the parent's per-run `client`, `maxTurns`, `system` or `sessionId`.

- `message`, `message:delta` and `message:preamble` events stay on the inner run. Everything else bubbles to the parent.
- The inner `Result` is attached to the tool result's metadata under the non-enumerable `INNER_RESULT_KEY` symbol, defined in `src/types`. The loop reads it to fold usage into the parent and add one `"agent"` usage-log entry. It lives on the per-call metadata object, not in a closure, because one child agent can be called concurrently by several parents.

## Hazards

- **Adding an `AgentEvent` variant** breaks the exhaustive switch in `src/helpers/consumeEvents.ts` until it is handled there, and `defaultDisplay` in `events.ts` needs a case too. The full-demo browser client keeps a hand copy of `defaultDisplay`.
- `runLoop`, `RunLoopConfig` and `RunLoopOptions` are exported from this folder's index but not from the package root. Tests use them; consumers can't.
