# @sftinc/openrouter-agent

A small, typed Node.js + TypeScript agent-loop wrapper around [OpenRouter](https://openrouter.ai). Provide a model, a system prompt, and a set of tools; the loop drives the assistant ↔ tool conversation, streams structured events as it progresses, and persists conversation history through a pluggable session store.

The public surface is intentionally narrow. There is one canonical entrypoint — the package root — and one canonical run method (`agent.run(input)`) that is both awaitable and async-iterable.

- **Runtime:** Node.js `>= 22` (uses native `fetch`, `AbortSignal`, `ReadableStream`).
- **License:** MIT (see `LICENSE`).

## Table of contents

- [Install](#install)
- [Environment](#environment)
- [Quickstart](#quickstart)
- [Prompt caching](#prompt-caching)
- [Streaming events](#streaming-events)
- [Reliability and retries](#reliability-and-retries)
- [Subagents](#subagents)
- [Tool approval](#tool-approval)
- [Serving over HTTP](#serving-over-http)
- [Architecture](#architecture)
- [API reference](#api-reference)
- [Examples](#examples)
- [Development](#development)
- [For AI coding agents](#for-ai-coding-agents)

## Install

```bash
npm install @sftinc/openrouter-agent zod
```

`zod` `^4.6.6` is a peer dependency that your project installs itself (npm 7 or newer installs it automatically), so your app and the package share one copy. It is the only validation library accepted for tool input schemas, and the package generates JSON Schema from your Zod schemas via Zod 4's `z.toJSONSchema()`.

Types need `@types/node` (or the `DOM` lib) in your project: the published `.d.ts` files use `Response`, `ReadableStream` and `AbortSignal`.

## Environment

| Variable             | Required                                | Description                                                                                                                                                                                                                    |
| -------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OPENROUTER_API_KEY` | Yes (unless `apiKey` passed explicitly) | OpenRouter API key. The lazy default client and any `new OpenRouterClient()` call without an explicit `apiKey` falls back to this.                                                                                             |
| `OPENROUTER_DEBUG`   | No                                      | When set to a truthy value, the package logs response bodies (a transcription's request settings too, never its audio), tool results and error responses. Embedding vectors are left out. Verbose — leave unset in production. |

## Quickstart

Register a project-wide OpenRouter client at startup, define one or more tools, and run an agent:

```ts
import { z } from "zod";
import { setOpenRouterClient, Tool, Agent } from "@sftinc/openrouter-agent";

setOpenRouterClient({
  referer: "https://github.com/sftinc/openrouter-agent",
  title: "my-app",
  chat: {
    max_completion_tokens: 2000,
    temperature: 0.3,
  },
});

const calculator = new Tool({
  name: "calculator",
  description: "Evaluate a basic arithmetic expression.",
  inputSchema: z.object({ expression: z.string() }),
  execute: async ({ expression }) => String(Function(`"use strict"; return (${expression});`)()),
});

const agent = new Agent({
  name: "demo-assistant",
  description: "A helpful assistant with a calculator.",
  systemPrompt: "You are concise and helpful.",
  tools: [calculator],
});

const result = await agent.run("What is 347 * 29?");

console.log(result.content); // assistant's final text
console.log(result.stopReason); // "done" | "max_turns" | "max_cost" | "length" | "content_filter" | "error" | "aborted"
console.log(result.usage); // token + cost totals across the whole run
```

`setOpenRouterClient(...)` is the simplest path; for tests or multi-tenant servers, construct an `OpenRouterClient` and pass it as `openrouter` on `AgentConfig` or on `run()` options.

## Prompt caching

When an agent makes repeated requests with a large static prefix — a long system prompt, a stable tool catalog, or both — the provider can serve that prefix from its prompt cache instead of re-processing it on every call. That typically translates into both lower latency and meaningfully lower per-call cost. Opt in with `AgentConfig.cache`:

```ts
import { Agent } from "@sftinc/openrouter-agent";

const agent = new Agent({
  name: "writer",
  description: "Drafts against a long, stable brief.",
  systemPrompt: "...a long static brief that rarely changes...",
  tools: [/* a stable tool set */],
  cache: {
    systemPrompt: true, // sugar for { type: "ephemeral" }
    tools: true,
  },
});
```

`cache.systemPrompt: true` rewrites the outgoing system message into Anthropic's content-parts form and attaches a single `cache_control` breakpoint to it; `cache.tools: true` attaches one breakpoint to the last function tool (never a server tool), which caches the entire tools block. Both sub-fields default to off when unset, and `true` is sugar for the explicit `{ type: "ephemeral" }` form (use the object form to add a `ttl` of `"5m"` or `"1h"`). The agent caches the **static prefix only** — it does not cache conversation history; turn-by-turn messages still flow through normally.

Block markers work on Anthropic, Google and Alibaba models and are converted for OpenAI GPT-5.6 and later, which drops `ttl`. See [`cache` and prompt caching](./docs/api/agent.md#cache-and-prompt-caching) for the full field-level reference.

## Streaming events

`agent.run(input)` returns an `AgentRun` handle that is **both** `PromiseLike<Result>` and `AsyncIterable<AgentEvent>`. You choose how to consume it:

```ts
import { Agent } from "@sftinc/openrouter-agent";

const agent = new Agent({ name: "planner", description: "Plans trips." });

// Awaitable form — wait for the final Result.
const result = await agent.run("Plan a three-day trip to Kyoto.");

// Iterable form — observe events as they happen.
for await (const event of agent.run("Plan a three-day trip to Kyoto.")) {
  if (event.type === "tool:start") console.log("→", event.toolName);
  if (event.type === "message:delta") process.stdout.write(event.content);
  if (event.type === "agent:end") console.log("\nstop:", event.result.stopReason);
}
```

A single `AgentRun` is single-consumer — choose one shape per call. Note that `SessionBusyError` is thrown **synchronously** by `agent.run(...)` (before the handle is returned) when a second concurrent run targets the same `sessionId`, so wrap the call site, not the `await`:

```ts
import { Agent, SessionBusyError } from "@sftinc/openrouter-agent";

const agent = new Agent({ name: "planner", description: "Plans trips." });
const input = "Plan a three-day trip to Kyoto.";

try {
  const run = agent.run(input, { sessionId: "user-42" });
  const result = await run;
} catch (err) {
  if (err instanceof SessionBusyError) {
    // map to HTTP 409 in a server context
  } else {
    throw err;
  }
}
```

For the full event vocabulary (`agent:start`, `message`, `message:delta`, `message:preamble`, `tool:approval`, `tool:start`, `tool:progress`, `tool:end` success/error, `retry`, `error`, `agent:end`), see [docs/api/agent.md](./docs/api/agent.md).

A tool can emit `tool:progress` through `deps.emit`, using `deps.toolUseId` and `deps.startedAt` to match its `tool:start`.

## Reliability and retries

Each LLM call inside a turn is retried automatically for transient failures, but only while it is still safe to do so. The boundary is **the first content delta** — once any `message:delta` has been emitted to the client for the current turn, the call is committed. Failures before that point may retry; failures after that point surface as `stopReason: "error"` (and the session is not persisted, so the same input can still be retried by the caller).

What retries cover, by default:

- HTTP `408`, `429`, `500`, `502`, `503`, `504`, `524`, `529` from OpenRouter.
- Pre-headers transport errors (DNS, ECONNRESET, ECONNREFUSED, ETIMEDOUT, TLS).
- `StreamTruncatedError` — connection drops mid-SSE without a terminal `finish_reason` / `[DONE]`.
- `IdleTimeoutError` — no chunk arrives within the configured idle window.
- Mid-stream provider errors (`finish_reason: "error"` or `chunk.error`) seen before any content delta, when the error's code is retryable or missing (a 400 or 401 surfaces at once).

What never retries: `4xx` other than `408`/`429`, `content_filter`, and any `AbortError`.

Defaults:

| Knob             | Default                       | Notes                                                             |
| ---------------- | ----------------------------- | ----------------------------------------------------------------- |
| `maxAttempts`    | `3`                           | Initial attempt + 2 retries. Set to `1` to disable retries.       |
| `initialDelayMs` | `500`                         | Base for exponential backoff.                                     |
| `maxDelayMs`     | `8000`                        | Caps a single backoff delay and honored `Retry-After`.            |
| `idleTimeoutMs`  | `60_000`                      | SSE idle window before raising `IdleTimeoutError`.                |
| `isRetryable`    | exported `defaultIsRetryable` | Predicate covering the cases above. Override per-Agent if needed. |

Backoff is **exponential with full jitter** (`delayMs = random(0, min(maxDelayMs, initialDelayMs * 2^(attempt-1)))`), with `Retry-After` honored as a floor (re-capped at `maxDelayMs`).

```ts
import { Agent, defaultIsRetryable, type RetryConfig } from "@sftinc/openrouter-agent";

const agent = new Agent({
  name: "demo",
  description: "demo",
  retry: {
    maxAttempts: 5,
    initialDelayMs: 250,
    idleTimeoutMs: 30_000,
  } satisfies RetryConfig,
});

// Per-run override (shallow-merged on top of the Agent default).
const result = await agent.run("Plan a trip.", {
  retry: { maxAttempts: 1 }, // disable for this call
});
```

Each retried-and-classified-retryable failure emits one `retry` event before the backoff sleep, carrying `{ runId, turn, attempt, delayMs, error }`. The give-up after exhausting the budget emits the existing `error` event — there is no `retry` event for the give-up. HTTP and connection retries made inside the client emit no `retry` event.

`AbortSignal` always wins: an abort during the backoff sleep gives up immediately and surfaces as `stopReason: "aborted"` with no further attempts.

### Spending cap

`maxCost` caps a run's spend in US dollars. Before each turn's model call the loop compares the run's `usage.cost` (`deps.chat`, `embed`, `transcribe`, `decide` and sub-agent calls included) with it, and at or over the cap the run stops with `stopReason: "max_cost"`, a clean stop that saves the session. The check runs only between calls, so a run can pass the cap by one model call plus its tool batch, approvals included. Set it on the agent, or per run with `agent.run(input, { maxCost })`.

```ts
import { Agent } from "@sftinc/openrouter-agent";

const agent = new Agent({ name: "researcher", description: "research", maxCost: 0.5 });
const result = await agent.run("Research this.");
if (result.stopReason === "max_cost") console.log(`stopped at $${result.usage.cost}`);
```

## Subagents

`Agent` extends `Tool`, so any agent can be passed as a tool to another agent:

```ts
import { Agent } from "@sftinc/openrouter-agent";

const researcher = new Agent({
  name: "researcher",
  description: "Find authoritative answers to factual questions.",
  systemPrompt: "Cite sources in every answer.",
  tools: [/* … */],
});

const orchestrator = new Agent({
  name: "orchestrator",
  description: "Plan and delegate.",
  systemPrompt: "Delegate research to the researcher subagent.",
  tools: [researcher], // ← agent used as a tool
});
```

Events emitted from inside a subagent carry a `parentRunId` linking them back to the outer run. The outer `agent:end` event resolves only when the outer `runId` finishes; subagent `agent:end` events do not terminate the parent stream.

## Tool approval

Mark a tool with `needsApproval` and pass `approve` to the run. The loop asks before the tool runs, after its arguments pass validation, and emits a `tool:approval` event while it waits:

```ts
import { createInterface } from "node:readline/promises";
import { z } from "zod";
import { Agent, Tool } from "@sftinc/openrouter-agent";

const deleteFile = new Tool({
  name: "delete_file",
  description: "Delete a file from disk.",
  inputSchema: z.object({ path: z.string() }),
  needsApproval: true, // or a function of the validated arguments
  execute: async ({ path }) => `deleted ${path}`,
});

const files = new Agent({ name: "files", description: "Manage files.", tools: [deleteFile] });

const rl = createInterface({ input: process.stdin, output: process.stdout });
let queue: Promise<unknown> = Promise.resolve(); // one question at a time
const result = await files.run("Delete ./cache.json", {
  approve: (request, signal) => {
    const question = `Run ${request.toolName} ${JSON.stringify(request.input)}? (y/n) `;
    const answer = queue.then(() => rl.question(question, { signal }));
    queue = answer.catch(() => {});
    return answer.then((a) => a.trim() === "y");
  },
});
rl.close();
console.log(result.content);
```

It fails closed: only `approve` resolving to `true` runs the call, and a run without `approve` declines every call that needs approval. A declined call ends with a tool error the model sees, and the run goes on. `approve` can be called again before an earlier call has been answered, since a turn's tool calls run in parallel, so several approvals can be pending at once; the sample above queues its prompts for that reason. A subagent's tools are asked through the same `approve` as the run that called it.

## Serving over HTTP

The package ships streaming HTTP helpers for both Node `http`/`http2` and the Web `Response` model. Events are serialized as NDJSON, one event per line, with a synthetic terminal error event on either side if the stream breaks.

Node (Express, Fastify, raw `http`):

```ts
import type { IncomingMessage, ServerResponse } from "node:http";
import { Agent, handleAgentRun } from "@sftinc/openrouter-agent";

const agent = new Agent({ name: "chat", description: "A chat assistant." });

// An Express-style handler (`req.body` is parsed JSON): app.post("/api/chat", chat)
export async function chat(
  req: IncomingMessage & { body: { input: string; sessionId?: string } },
  res: ServerResponse,
) {
  await handleAgentRun(agent, req.body.input, res, { sessionId: req.body.sessionId });
}
```

Web (Cloudflare Workers, Deno, Bun, Next.js App Router):

```ts
import { Agent, handleAgentRunWebResponse } from "@sftinc/openrouter-agent";

const agent = new Agent({ name: "chat", description: "A chat assistant." });

export async function POST(request: Request) {
  const { input, sessionId } = (await request.json()) as { input: string; sessionId?: string };
  return handleAgentRunWebResponse(agent, input, { sessionId });
}
```

Both helpers wire `AbortSignal` to the underlying transport (so a closed connection aborts the run), set NDJSON `Content-Type` headers, and map `SessionBusyError` to HTTP `409`. For lower-level control, drop down to `pipeEventsToNodeResponse` / `eventsToWebResponse`. See [docs/api/helpers.md](./docs/api/helpers.md) for full options and a browser-side decoder example.

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                        @sftinc/openrouter-agent                  │
│                                                                  │
│   src/agent/      Agent class, run loop, AgentEvent vocabulary   │
│       │                                                          │
│       ├─ extends ─────► src/tool/      Tool class, ToolDeps      │
│       │                                                          │
│       ├─ uses ───────► src/openrouter/ OpenRouterClient (HTTP)   │
│       │                                                          │
│       ├─ uses ───────► src/session/    SessionStore persistence  │
│       │                                                          │
│       └─ emits ──────► src/types/      Message, Result, Usage    │
│                                                                  │
│   src/helpers/    Display fallbacks, NDJSON codec, HTTP adapters │
│   src/lib/        Internal utilities (NOT public)                │
└──────────────────────────────────────────────────────────────────┘
```

Concretely, an `Agent`:

1. Resolves the client when a run starts: the run's `openrouter`, the agent's, the registered one, else one built from `OPENROUTER_API_KEY`.
2. On each `run`, loads prior history from its `SessionStore` (defaulting to `InMemorySessionStore`), strips any persisted `system` messages, prepends the agent's `systemPrompt`, and appends the new user input.
3. Posts the conversation to OpenRouter, observes `tool_calls`, validates each call's arguments with Zod, runs the turn's tool calls together (one at a time with `parallelTools: false`), and feeds each result back as a `role: "tool"` message.
4. Repeats until the model returns a final assistant message, hits `maxTurns`, reaches `maxCost`, errors, or is aborted.
5. On a clean stop only (`done` / `max_turns` / `max_cost` / `length` / `content_filter`), persists the new tail back to the session — failed and aborted runs leave the session untouched, so retry is safe.

## API reference

The full API reference lives in [`docs/api/`](./docs/api/index.md). Every public export, parameter, field, default, and error is documented.

| Page                                          | Covers                                                                                                                                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Agent Layer](./docs/api/agent.md)            | `Agent`, `AgentConfig`, `AgentRunOptions`, `AgentRun`, every `AgentEvent` variant, loop semantics                                                                                                                      |
| [Tool Layer](./docs/api/tool.md)              | `Tool`, `ToolConfig`, `ToolDeps`, `ToolResult`, `ToolDisplayHooks`, result coercion, validation                                                                                                                        |
| [OpenRouter Client](./docs/api/openrouter.md) | `OpenRouterClient` (`chat.create`, `chat.createStream`, `embeddings.create`, `audio.transcriptions.create`, `decisions.create` (alpha)), `setOpenRouterClient`, `OpenRouterError`, `LLMConfig`, request/response types |
| [Session Layer](./docs/api/session.md)        | `SessionStore`, `InMemorySessionStore`, `SessionBusyError`, custom-store sketches                                                                                                                                      |
| [Conversation Types](./docs/api/types.md)     | `Message`, `ContentPart`, `ToolCall`, `Usage`, `Result`, all `stopReason` values                                                                                                                                       |
| [Event Helpers](./docs/api/helpers.md)        | Display, consumption, NDJSON codec, Node/Web HTTP adapters and handlers                                                                                                                                                |

Start at [`docs/api/index.md`](./docs/api/index.md) for the navigation index and recommended reading order.

## Examples

Runnable examples ship in `examples/`:

- `examples/quickstart/` — minimal Agent with one custom Tool (a calculator).

  ```bash
  npm run demo:quickstart
  ```

- `examples/sub-agent/` — an Agent passed into another Agent's `tools` array; the parent invokes the child like any tool.

  ```bash
  npm run demo:sub-agent
  ```

- `examples/direct-client/` — one `OpenRouterClient.chat.create` call (no `Agent` loop), a plain text generation.

  ```bash
  npm run demo:direct-client -- "your prompt"
  ```

- `examples/stream-client/` — one `chat.createStream` call that prints content deltas as they arrive.

  ```bash
  npm run demo:stream-client -- "your prompt"
  ```

- `examples/scoped-sessions/` — a session store scoped to the signed-in user, so one client can't read another's session.

  ```bash
  npm run demo:scoped-sessions
  ```

- `examples/full-demo/` — Node HTTP server with a full-featured browser chat: live streaming, a run trace with tool arguments and results, sub-agents, tool approval, parallel calls, a spending cap, several chats, attachments and voice notes. The reference integration for `handleAgentRun`.

  ```bash
  npm run demo:full-demo
  # → http://localhost:3000
  ```

All examples expect `OPENROUTER_API_KEY` in a local `.env` file (loaded via `--env-file` in the `npm` scripts).

## Development

```bash
npm install         # install dependencies
npm run typecheck   # src, tests, examples and doc snippets
npm test            # run the Vitest suite once
npm run test:watch  # watch mode
npm run build       # emit dist/
```

Run a single test file: `npm test -- tests/agent/loop.test.ts`
Run a single test by name: `npm test -- -t "tool handler throws"`

The repository's contributor conventions (folder layout, JSDoc rules) live in [`CLAUDE.md`](./CLAUDE.md). They apply to AI-assisted edits and human PRs equally.

## For AI coding agents

This package is designed to be readable by both humans and AI coding agents (Claude Code, Copilot, Cursor, etc.). To work with it efficiently:

1. **Treat `docs/api/` as the source of truth.** Every public export, parameter, field, default, and error is documented there with the source file and symbol for each export.
2. **Treat the package root as the only supported import path.** Do not import from `@sftinc/openrouter-agent/src/...`. Symbols flagged "folder-internal" in the API docs may move without a major-version bump.
3. **One run method, two shapes.** `agent.run(input, options?)` returns an `AgentRun`. Either `await` it for a `Result`, or `for await` it for events. Do not look for a separate `runStream` — there isn't one.
4. **`SessionBusyError` throws synchronously** from `agent.run(...)` itself (before the handle is returned). Wrap the call, not the `await`.
5. **`Agent extends Tool`** — to compose subagents, just put one `Agent` in another's `tools` array. Subagent events bubble up with `parentRunId` set; the outer `agent:end` is filtered by outer `runId`.
6. **Sessions strip the `system` role.** The agent's `systemPrompt` is configuration, not history. It is never written to a `SessionStore` and is stripped on defensive load.
7. **Failed and aborted runs do not write back to the session.** Retrying the same user input on the same `sessionId` is safe.
8. **Transient LLM-call failures retry automatically before any `message:delta`.** See [Reliability and retries](#reliability-and-retries). Failures _after_ the first content delta are committed and surface as `stopReason: "error"`. Tune via `AgentConfig.retry` or per-run `AgentRunOptions.retry`; `RetryConfig`, `defaultIsRetryable`, `StreamTruncatedError`, and `IdleTimeoutError` are all package-root exports.
9. **Tools validate inputs with Zod, advertise draft-7 JSON Schema built from the schema's input side.** Use Zod 4 schemas; non-Zod schemas are not supported.

When in doubt, consult [`docs/api/agent.md`](./docs/api/agent.md) for run-loop semantics and [`docs/api/index.md`](./docs/api/index.md) for the full navigation map.
