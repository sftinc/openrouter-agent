Consumer-side utilities for an `AgentEvent` stream: display fallback, typed dispatch, plain-text streaming, the NDJSON codec, and the Node and Web HTTP adapters. Everything here is exported from the package root. Nothing else in `src/` imports this folder.

## The NDJSON stream is a wire contract

Browser clients decode it by hand (see `examples/full-demo/public/chat.js`), so the shape can't change quietly.

- One `JSON.stringify(event)` per line, each ending in `\n`.
- Default headers: `Content-Type: application/x-ndjson`, `Cache-Control: no-cache`, `X-Accel-Buffering: no`. Caller headers win.
- **When the source throws**, `serializeEventsAsNDJSON` writes one last line `{ type: "error", runId: "server", error: { message: "internal error" } }`, logs the real error with `console.error`, and ends without rethrowing.
- **When a line fails to parse**, `readEventStream` yields `{ type: "error", runId: "client", error: { message } }` and keeps going.
- **When the consumer stops early**, `readEventStream` cancels the body and releases its reader in a `finally`, so the connection is freed.
- These synthetic errors are not followed by `agent:end` and carry no `display`.

Headers go out before the first event, so once a stream has started a failure can only appear in the stream, never as an HTTP status.

## Adapters and handlers

- **`responseAdapters.ts` owns abort-on-disconnect.** `pipeEventsToNodeResponse` aborts on the response's `close` (when not already ended) and `error`; `eventsToWebResponse` aborts in the stream's `cancel()`.
- **`http.ts` owns the run.** `handleAgentRun` (Node) and `handleAgentRunWebResponse` (Web) create the `AbortController`, call `agent.run`, echo the session id in `X-Session-Id`, and turn a synchronous `SessionBusyError` into a 409 with a JSON body `{ error: "session busy", sessionId }`. The two are near copies: change both. Only the Node one has `onSessionBusy`.
- **Don't import `node:http`.** `NodeResponseLike` is a structural type so this module loads in Workers and browsers.

## Other files

- `consumeEvents.ts` switches over every `AgentEvent` type and ends in a `never` check, so a new event variant fails to compile until it has a case here and a handler in `AgentEventHandlers`.
- `streamText.ts` yields `message:delta` content, and falls back to the final assistant message only when no delta ever arrived.
- `defaultDisplay` is defined in `src/agent/events.ts` and imported through the agent folder index; this folder re-exports it and wraps it in `displayOf`.
