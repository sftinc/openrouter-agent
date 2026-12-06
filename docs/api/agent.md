# Agent Layer (`src/agent/`)

The Agent layer is the primary entry point of `@sftinc/openrouter-agent`. It owns the streaming run loop that drives the assistant ↔ tool conversation, emits a typed stream of structured events, persists conversation history through a pluggable `SessionStore`, and exposes a single dual-purpose handle (`AgentRun`) that is simultaneously awaitable for the final `Result` and async-iterable for every `AgentEvent`. The folder also exports the lower-level `runLoop` driver and the full event vocabulary so that consumers can build their own transports, persistence layers, or UI integrations on top of the same primitives.

## Imports

The canonical way to import the public surface is from the package root:

```ts
import {
  Agent,
  type AgentConfig,
  type AgentRunOptions,
  type AgentEvent,
  type AgentDisplayHooks,
  type EventDisplay,
  type EventEmit,
  type ToolApprovalRequest,
  type Result,
  type RetryConfig,
  defaultIsRetryable,
  SessionBusyError,
  setOpenRouterClient,
} from "@sftinc/openrouter-agent";
```

`RetryConfig` and `defaultIsRetryable` are technically owned by `src/openrouter/` (their primary documentation lives in [openrouter.md](./openrouter.md)) but are referenced throughout this page because they configure agent runs.

Within the package, the folder index re-exports everything (`src/agent/index.ts`):

| Symbol                | Kind                | Source                           |
| --------------------- | ------------------- | -------------------------------- |
| `Agent`               | class               | `src/agent/Agent.ts`             |
| `AgentConfig`         | interface           | `src/agent/Agent.ts`             |
| `AgentRunOptions`     | type alias          | `src/agent/Agent.ts`             |
| `AgentRun`            | class               | `src/agent/AgentRun.ts`          |
| `runLoop`             | function            | `src/agent/loop.ts`              |
| `RunLoopConfig`       | interface           | `src/agent/loop.ts`              |
| `RunLoopOptions`      | interface           | `src/agent/loop.ts`              |
| `AgentEvent`          | discriminated union | `src/agent/events.ts`            |
| `defaultDisplay`      | function            | `src/agent/events.ts`            |
| `AgentDisplayHooks`   | interface           | `src/agent/events.ts`            |
| `EventDisplay`        | interface           | `src/agent/events.ts`            |
| `EventEmit`           | type alias          | `src/agent/events.ts`            |
| `ToolApprovalRequest` | interface           | `src/agent/events.ts`            |
| `CacheConfig`         | interface           | `src/agent/applyCacheControl.ts` |
| `CacheControlInput`   | type alias          | `src/agent/applyCacheControl.ts` |

`defaultDisplay` is defined in `src/agent/events.ts` and exported from this folder's index. The package root re-exports it from `src/helpers/`, which takes it from the folder index.

`INNER_RESULT_KEY` is defined in `src/types/`; see [`INNER_RESULT_KEY`](./types.md#inner_result_key).

---

## `Agent` class

Defined at `src/agent/Agent.ts`. `Agent` extends `Tool`, so an `Agent` instance can be passed wherever a `Tool` is expected. That is how subagents work: drop one `Agent` into another `Agent`'s `tools` array and the parent will invoke it as a tool, with all child events bubbled into the parent's event stream via `deps.emit` (`src/agent/Agent.ts`, `Agent` constructor).

### Constructor

```ts
new Agent<Input = { input: string }>(config: AgentConfig<Input>)
```

The constructor does the following work, in order:

1. Resolves `inputSchema` (default `z.object({ input: z.string() })` — `src/agent/Agent.ts`, `DEFAULT_INPUT_SCHEMA`).
2. Calls `super(...)` to register a `Tool` whose `execute` runs a nested `runLoop`, forwarding child events to the parent via `deps.emit` and returning either `{ content: result.content }` or `{ error }` based on `result.stopReason` (`src/agent/Agent.ts`, `Agent` constructor). The `Tool` constructor converts `inputSchema` to JSON Schema, so `new Agent` throws whatever `z.toJSONSchema()` throws when the schema has no JSON Schema form (for example `z.date()` or `z.bigint()`), even for a top-level agent whose schema is never sent.
3. Stores the per-agent `client` overrides, `openrouter` client, `systemPrompt`, `tools`, `parallelTools`, `maxTurns`, `sessionStore`, and `display`.

The constructor does not read the OpenRouter client registry and does not need `OPENROUTER_API_KEY`. The client is resolved when a run starts; see [`agent.run`](#agentruninput-options).

### `AgentConfig<Input>` fields

Source: `src/agent/Agent.ts`.

| Field           | Type                                                                                                 | Required | Default                                                                                                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`          | `string`                                                                                             | yes      | —                                                                                                                   | Tool name surfaced to parent agents. Must be unique within a tool set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `description`   | `string`                                                                                             | yes      | —                                                                                                                   | Description surfaced to the LLM (and to humans) when this agent is used as a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `client`        | `LLMConfig`                                                                                          | no       | `{}`                                                                                                                | Per-agent OpenRouter overrides (model, temperature, provider routing, `reasoning`, `response_format`, `tool_choice`, `plugins`, ...). Merged on top of the global client defaults at run time.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `openrouter`    | `OpenRouterClient`                                                                                   | no       | `undefined`                                                                                                         | The client this agent's runs use, unless a run passes its own `openrouter`. When unset, a run uses the client registered with `setOpenRouterClient` at the time it starts, else one built from `OPENROUTER_API_KEY` at the agent's first run (kept for its later runs). As a subagent, the agent uses this client, else the calling run's.                                                                                                                                                                                                                                                                                                      |
| `systemPrompt`  | `string \| ((context: Record<string, unknown> \| undefined) => string)`                              | no       | `undefined`                                                                                                         | Default system prompt used for every run. Accepts a verbatim string or a function called with the run's `AgentRunOptions.context`; the function form is invoked once per LLM request so time-sensitive values (e.g. the user's local time) are re-evaluated each turn. Overridable per run via `AgentRunOptions.system`.                                                                                                                                                                                                                                                                                                                        |
| `tools`         | `(Tool<any> \| ServerTool)[]`                                                                        | no       | `[]`                                                                                                                | Tools the agent may call. May contain other `Agent` instances to enable subagents, and `ServerTool`s such as `{ type: "openrouter:web_search" }`, which are sent to OpenRouter as given and run there (the loop dispatches nothing for them).                                                                                                                                                                                                                                                                                                                                                                                                   |
| `parallelTools` | `boolean`                                                                                            | no       | `true`                                                                                                              | Whether the tool calls of one turn run at the same time. With `true`, every call of the turn starts together and the events of concurrent calls (`tool:approval`, `tool:start`, `tool:progress`, `tool:end`, a sub-agent's events) interleave (match them by `toolUseId`). `false` runs them one at a time, in the model's order, for tools that share state. Either way the tool messages are appended in the model's order. This differs from `parallel_tool_calls` in `LLMConfig`: `parallelTools: false` lets the model batch calls and runs them in order; `parallel_tool_calls: false` is sent to the model and stops it batching at all. |
| `inputSchema`   | `z.ZodType<Input>`                                                                                   | no       | `z.object({ input: z.string() })`                                                                                   | Zod schema validating the tool-input shape **only when this agent is invoked as a tool by a parent**. Top-level callers pass `string \| Message[]` directly to `run()` and the schema is not consulted. With a custom schema, the validated arguments reach the child run (and the `display` hooks) as their JSON string (`{"topic":"tides"}`); only the default `{ input }` shape, or a bare `z.string()`, passes the string through as is. Arguments with no JSON form are a tool error (`"sub-agent input is empty"`).                                                                                                                       |
| `maxTurns`      | `number`                                                                                             | no       | `10`                                                                                                                | Maximum LLM-call/tool-execution cycles per run before the loop terminates with `stopReason: "max_turns"`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `maxCost`       | `number`                                                                                             | no       | none                                                                                                                | Spending cap per run in US dollars. Checked before each turn's model call against `Result.usage.cost` (which includes `deps.chat`, `embed`, `transcribe`, `decide` and sub-agent costs; usage without a cost counts as `0`); at or over it the run stops with `stopReason: "max_cost"`, a clean stop that saves the session. `0` stops before the first call. A run can pass the cap by one model call plus its tool batch (approvals included). A sub-agent's cap comes only from its own config. Throws `RangeError` when negative or not finite.                                                                                             |
| `sessionStore`  | `SessionStore`                                                                                       | no       | `new InMemorySessionStore()`                                                                                        | Backing store for conversation history. The store is consulted only when the caller also passes `options.sessionId`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `display`       | `AgentDisplayHooks`                                                                                  | no       | `undefined`                                                                                                         | Optional display hooks that decorate `agent:start` and `agent:end` events with human-readable `display` payloads. See [`AgentDisplayHooks`](#agentdisplayhooks).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `asTool`        | `{ metadata?: (result: Result, input: Input) => Record<string, unknown> \| undefined } \| undefined` | no       | `undefined`                                                                                                         | Customizations that fire only when this agent is invoked as a subagent by a parent. `asTool.metadata` computes structured metadata to attach to the outer `tool:end.metadata` field; called once after the inner run resolves. Receives the inner `Result` and the validated input args. Silently ignored when the agent runs at top level (`agent.run(...)` without a parent dispatching it).                                                                                                                                                                                                                                                  |
| `retry`         | `RetryConfig`                                                                                        | no       | `{ maxAttempts: 3, initialDelayMs: 500, maxDelayMs: 8000, idleTimeoutMs: 60_000, isRetryable: defaultIsRetryable }` | Retry policy for transient LLM-call failures. Precedence, field by field: the run's `retry`, then this, then the run's client's `retry` (`OpenRouterClient.retry`), then the defaults. Retries are scoped to the **pre-first-content-delta** window per turn — once any `message:delta` has been emitted, a subsequent failure is committed (`stopReason: "error"`) and never retried. Set `maxAttempts: 1` to disable retries. See [Retry behavior](#retry-behavior) and [openrouter.md `RetryConfig`](./openrouter.md#retryconfig).                                                                                                           |
| `cache`         | `{ systemPrompt?: boolean \| CacheControl; tools?: boolean \| CacheControl }`                        | no       | `undefined` (both sub-fields off)                                                                                   | Enable provider-side prompt caching for the agent's owned static content. See [`cache` and prompt caching](#cache-and-prompt-caching).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

**`display` bubble-up to outer tool events.** When this agent is invoked as a subagent (passed in another agent's `tools` array), the same `display` payload produced by these hooks is also attached to the parent's outer `tool:start` and `tool:end` events. Configure once, applies in both places. UIs that render only outer tool events (the common case) get the rich titles and content automatically. The inner `Result` is bound to its invocation via per-call `metadata` identity (a non-enumerable Symbol attachment), so a single child Agent shared as a tool across concurrent parent runs renders the right `Result` per parent — there is no shared closure that can be raced (`src/types/Message.ts`, `INNER_RESULT_KEY`).

### `asTool.metadata` example

Surface token usage and source counts on the outer `tool:end` event so the parent UI can render a "researcher used N sources, M tokens" badge:

```ts
import { Agent } from "@sftinc/openrouter-agent";

const researcher = new Agent({
  name: "research_assistant",
  description: "Multi-step research session.",
  systemPrompt: "...",
  tools: [webSearch, currentTime],
  display: {/* rich hooks here also drive outer tool events */},
  asTool: {
    metadata: (result, input) => ({
      topic: input.input,
      stopReason: result.stopReason,
      turns: result.messages.filter((m) => m.role === "assistant").length,
      totalTokens: result.usage.total_tokens,
    }),
  },
});

const orchestrator = new Agent({
  name: "orchestrator",
  description: "...",
  tools: [researcher],
});
```

The model never sees `metadata`; it's a side-channel for the parent's UI / telemetry / billing.

### `cache` and prompt caching

Source: `AgentConfig.cache` in `src/agent/Agent.ts`, `applyCacheControl` in `src/agent/applyCacheControl.ts`.

```ts
cache?: {
  systemPrompt?: boolean | CacheControl;
  tools?: boolean | CacheControl;
}

type CacheControl = { type: "ephemeral"; ttl?: "5m" | "1h" | (string & {}) };
```

Opt-in, agent-owned configuration that asks the upstream provider to cache the request's static prefix on subsequent calls. Both sub-fields default to off when unset; the field as a whole may be omitted entirely. The transform is applied once per LLM request, immediately before the outgoing call — it never mutates the public `Message` / `OpenRouterTool` inputs.

**What each sub-field does:**

- `systemPrompt` — when enabled, the outgoing system message is rewritten from the plain string form into Anthropic's content-parts form and a single `cache_control` breakpoint is attached to the text part. The provider caches the system prompt and reuses it across subsequent requests with the same prefix. No effect on requests that have no system message.
- `tools` — when enabled, a single `cache_control` breakpoint is attached to the **last function** tool of the outgoing tools array; server tools never get one. Anthropic's semantic is that one breakpoint caches everything up to and including its position, so this single marker caches every tool up to that one. No effect when `tools` is undefined, empty or holds only server tools.

**Accepted values per sub-field:**

`true` is sugar for `{ type: "ephemeral" }` — the boolean form covers the common case. Use the object form to set a `ttl` (`"5m"`, the provider default, or `"1h"`). `false` and `undefined` both mean off.

**Provider support:**

Block markers work on Anthropic, Google and Alibaba models and are converted for OpenAI GPT-5.6 and later, which drops `ttl`.

**Automatic caching:**

To cache the whole request automatically instead of marking blocks, set a top-level `cache_control` in the agent's `client` config: `client: { cache_control: { type: "ephemeral" } }`.

**Example:**

```ts
import { Agent } from "@sftinc/openrouter-agent";

const agent = new Agent({
  name: "writer",
  description: "Drafts prose against a long, stable brief.",
  systemPrompt: "...a long static brief that rarely changes...",
  tools: [/* a stable tool set */],
  cache: {
    systemPrompt: true, // boolean sugar
    tools: { type: "ephemeral", ttl: "1h" }, // explicit form with a one-hour ttl
  },
});

// First call seeds the cache; later calls with the same prefix
// hit the provider-side cache for the system prompt and tools block.
await agent.run("Draft the launch announcement.");
await agent.run("Now do a shorter variant for social.");
```

The cache is keyed by the provider on the byte-for-byte content of the prefix, so changes to `systemPrompt` or the tools array invalidate the corresponding entry. Conversation history is **not** part of what this config caches.

A function-form `systemPrompt` that returns different text per request (the time to the second, a request id) changes the cached prefix and defeats `cache.systemPrompt`.

### `CacheConfig`

The type of `AgentConfig.cache`. Both fields are off when unset. Source: `src/agent/applyCacheControl.ts` (`CacheConfig`).

```ts
interface CacheConfig {
  systemPrompt?: CacheControlInput;
  tools?: CacheControlInput;
}
```

### `CacheControlInput`

The value each `CacheConfig` field takes. `true` means `{ type: "ephemeral" }`; `false` and `undefined` mean off; a `CacheControl` object is sent as given. Source: `src/agent/applyCacheControl.ts` (`CacheControlInput`).

```ts
type CacheControlInput = boolean | CacheControl;
```

`CacheControl` is documented in [openrouter.md](./openrouter.md#cachecontrol).

### `agent.run(input, options?)`

Source: `src/agent/Agent.ts`.

```ts
run(input: string | Message[], options?: AgentRunOptions): AgentRun
```

The single run entry point. **There is no separate `runStream` method** — the returned `AgentRun` is both `PromiseLike<Result>` and `AsyncIterable<AgentEvent>`, so the same value supports both consumption styles (`src/agent/AgentRun.ts`, `AgentRun`).

**Behavior:**

- **The OpenRouter client is resolved first.** In order: `options.openrouter`, `AgentConfig.openrouter`, the client registered with `setOpenRouterClient` (read now, so one registered after `new Agent` is used), then a client built from `OPENROUTER_API_KEY` on the first run that needs it, kept for this agent's later runs. This happens before the session is reserved, so a missing key throws synchronously and leaves the session free.
- **Session reservation is synchronous.** If `options.sessionId` is provided and is already running on this agent's session store instance (started by this or any other `Agent` sharing that store), `run` throws `SessionBusyError` **before** returning (`src/agent/Agent.ts`, `acquireSession`). Callers must wrap the call in `try/catch`, not `try { await ... } catch`.
- **Loop kicks off eagerly.** The underlying `runLoop` starts inside the `AgentRun` constructor; events buffer until consumed (`src/agent/AgentRun.ts`, `AgentRun` constructor).
- **Session lock is released in `finally`.** Whether the run succeeds, errors, or aborts, the session id is freed when the run callback settles (`src/agent/Agent.ts`, `Agent.run`).

**Parameters:**

| Parameter | Type                  | Required              | Description                                                                                                                                                                                                                                                                                         |
| --------- | --------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `input`   | `string \| Message[]` | yes                   | A user prompt string (appended as a `user`-role message) **or** a full `Message[]` to seed the conversation. When an array is passed, an embedded `system` message overrides `AgentConfig.systemPrompt`, but `options.system` still wins over both (`src/agent/loop.ts`, `resolveInitialMessages`). |
| `options` | `AgentRunOptions`     | no (defaults to `{}`) | Per-run overrides. See [`AgentRunOptions`](#agentrunoptions).                                                                                                                                                                                                                                       |

**Returns:** `AgentRun` — see [`AgentRun`](#agentrun).

**Throws:**

- `SessionBusyError` — synchronously, if `options.sessionId` is already running on this agent's session store instance. The lock is per store instance within one process; separate processes sharing a backend must serialize runs per session themselves.
- `Error("OPENROUTER_API_KEY is not set...")` — synchronously, when no client resolves (none on the run, the agent or the registry) and no `OPENROUTER_API_KEY` is set. It is thrown before the session lock is taken, so the same `sessionId` can run again once a client or key is available.

**Examples:**

```ts
import { Agent } from "@sftinc/openrouter-agent";

const agent = new Agent({
  name: "writer",
  description: "Drafts short prose.",
  systemPrompt: "You write concise haiku.",
});

// 1. Final result only.
const result = await agent.run("Write a haiku about rain.");
console.log(result.content, result.stopReason, result.usage);

// 2. Stream events with for-await.
for await (const ev of agent.run("Another haiku.")) {
  if (ev.type === "message:delta") process.stdout.write(ev.content);
  if (ev.type === "agent:end") console.log("\n", ev.result.stopReason);
}

// 3. Both — iterate events and await result on the same handle.
const run = agent.run("One more.");
for await (const ev of run) {
  if (ev.type === "tool:start") console.log("→", ev.toolName);
}
const final = await run.result;
```

### `AgentRunOptions`

Source: `src/agent/Agent.ts`. Defined as `Omit<RunLoopOptions, "parentRunId"> & { parentRunId?: string; openrouter?: OpenRouterClient }`, so the full shape is the union of the loop-level fields plus `parentRunId` and `openrouter`.

| Field         | Type                                                                       | Required | Default                                                  | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------- | -------------------------------------------------------------------------- | -------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessionId`   | `string`                                                                   | no       | `undefined`                                              | If set, the run resumes the conversation persisted under this id (loaded from `AgentConfig.sessionStore`) and writes back on a clean terminal stop reason. Holding the same `sessionId` while another run is in flight throws `SessionBusyError` synchronously. It is also sent to OpenRouter as `session_id` on every chat request of the run (the `runId` goes instead when it is absent or longer than 256 characters). A subagent sends its own run id. If your ids embed personal data, change them or override with `client: { session_id }`.                                                                                      |
| `system`      | `string \| ((context: Record<string, unknown> \| undefined) => string)`    | no       | `undefined`                                              | Override for the system prompt. Wins over both `AgentConfig.systemPrompt` and any embedded `system` message in `input`. Accepts a verbatim string or a function called with `AgentRunOptions.context`; invoked once per LLM request (`src/agent/loop.ts`, `runLoop`).                                                                                                                                                                                                                                                                                                                                                                    |
| `signal`      | `AbortSignal`                                                              | no       | `undefined`                                              | Cancellation signal. When aborted, the loop terminates with `stopReason: "aborted"` and **skips session persistence** so the same `input` can be safely retried.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `maxTurns`    | `number`                                                                   | no       | `AgentConfig.maxTurns` (`10`)                            | Per-call override of the maximum LLM/tool turn count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `maxCost`     | `number`                                                                   | no       | `AgentConfig.maxCost` (none)                             | Per-call override of the spending cap in US dollars; see `AgentConfig.maxCost`. A value of `undefined` keeps the agent's cap. Throws `RangeError` synchronously, before the session lock is taken, when negative or not finite.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `client`      | `LLMConfig`                                                                | no       | `undefined`                                              | Per-call OpenRouter overrides; merged on top of `AgentConfig.client` (`src/agent/loop.ts`, `runLoop`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `openrouter`  | `OpenRouterClient`                                                         | no       | `undefined`                                              | The client for this run only, for example one per tenant on a multi-tenant server. Wins over `AgentConfig.openrouter` and the registered client. Its `retry` is the base of the run's retry policy, and subagents run on it unless they were built with their own `openrouter`.                                                                                                                                                                                                                                                                                                                                                          |
| `parentRunId` | `string`                                                                   | no       | `undefined`                                              | If set, the resulting `agent:start` event reports this run as a child of `parentRunId`. Subagent invocations set this automatically inside the tool wrapper; explicit callers rarely need it.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `retry`       | `RetryConfig`                                                              | no       | inherits `AgentConfig.retry`                             | Per-call retry override. Merged field-by-field: any field unspecified here (or set to `undefined`) falls through to the Agent's `retry`, then to the run's client's `retry` (`OpenRouterClient.retry`), then to the built-in defaults. So `agent.run(input, { retry: { maxAttempts: 5 } })` uses 5 attempts and inherits `initialDelayMs`, `maxDelayMs`, `idleTimeoutMs`, and `isRetryable` from the Agent or the client.                                                                                                                                                                                                                |
| `context`     | `Record<string, unknown>`                                                  | no       | `undefined`                                              | Caller-supplied data bag propagated verbatim into every `ToolDeps.context` for this run. Useful for threading per-request state (user id, timezone, tenant, etc.) into tool implementations without the LLM ever seeing it. Never sent to the model. When this agent invokes a subagent, the same `context` object is forwarded into the subagent's `runLoop` so tools at any depth of nesting observe the same value.                                                                                                                                                                                                                   |
| `approve`     | `(request: ToolApprovalRequest, signal?: AbortSignal) => Promise<boolean>` | no       | `undefined` (every call that needs approval is declined) | Answers approval requests for calls to tools with `needsApproval`, after the `tool:approval` event, with the [`ToolApprovalRequest`](#toolapproval) and the run's signal. Only resolving to exactly `true` runs the call; `false` or any other value declines it (`the user declined this tool call`), and a throw or rejection declines it with `approval failed: <message>`. The wait is raced against `signal`: an abort cancels the call and ends the run, and a late answer is ignored. In a parallel batch several approvals may be pending at once. Subagents ask through the same `approve`. See [Lifecycle](#lifecycle) step 4. |

### Context and dynamic system prompts

`agent.run()` accepts an optional `context` object that flows verbatim through every tool and subagent in the call tree. It is never sent to the LLM.

```ts
await agent.run("plan my day", {
  context: { timezone: "America/Los_Angeles", userId: "u_42" },
});
```

Tools read it via `deps.context`:

```ts
new Tool({
  name: "search_calendar",
  description: "...",
  inputSchema: z.object({ query: z.string() }),
  execute: async ({ query }, deps) => {
    const ctx = deps.context ?? {};
    return calendarApi.search({
      userId: ctx.userId as string,
      timezone: (ctx.timezone as string) ?? "UTC",
      query,
    });
  },
});
```

`systemPrompt` and the per-run `system` override accept a function that receives the same `context` and returns the rendered string:

```ts
import { Agent } from "@sftinc/openrouter-agent";

new Agent({
  name: "assistant",
  description: "General assistant.",
  systemPrompt: (ctx) => {
    const tz = (ctx?.timezone as string) ?? "UTC";
    const today = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      dateStyle: "full",
    }).format(new Date());
    return `You are an assistant. Today is ${today} (${tz}).`;
  },
});
```

The function is called once per request to the LLM. `context` is one object shared by reference with sibling tools, subagents and the caller; treat it as read-only.

---

## `AgentRun`

Source: `src/agent/AgentRun.ts`. The dual-purpose handle returned by `Agent.run()`. Implements both `PromiseLike<Result>` and `AsyncIterable<AgentEvent>`.

| Member                            | Signature                   | Description                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `result`                          | `Promise<Result>` (getter)  | Memoized promise for the final `Result`. Resolves when `agent:end` fires for the **outer** run id; rejects if the loop callback rejected, or if it settled without emitting a matching `agent:end` (`"run finished without agent:end event"`) (`src/agent/AgentRun.ts`).                                                                                                                                                          |
| `then(onfulfilled?, onrejected?)` | `PromiseLike<...>`          | `PromiseLike` plumbing so `await run` is equivalent to `await run.result` (`src/agent/AgentRun.ts`).                                                                                                                                                                                                                                                                                                                              |
| `[Symbol.asyncIterator]()`        | `AsyncIterator<AgentEvent>` | Returns an iterator over every emitted event in order. Buffered events drain first; subsequent `next()` calls block on emissions. **Single-consumer:** throws `Error("AgentRun iterator already attached; only one consumer supported")` on the second invocation (`src/agent/AgentRun.ts`). The iterator's `return()` is a no-op for the underlying run — cancellation must be done via `AbortSignal` (`src/agent/AgentRun.ts`). |

**Subagent runId filtering.** Because subagent runs forward every event except `message*` through the parent's `deps.emit`, a single stream may contain interleaved `agent:start`/`agent:end` pairs from multiple runs. `AgentRun` records the first `agent:start.runId` it observes as the _outer_ run id and only resolves `result` when an `agent:end` arrives whose `runId` matches that outer id (`src/agent/AgentRun.ts`, `AgentRun` constructor). This is enforced; do not rely on emission order.

**Error propagation.** If the `start` callback rejects, the captured error rejects both `result` and the iterator's `next()`. Any pending `next()` resolver is woken so the iterator can rethrow synchronously on its next pull (`src/agent/AgentRun.ts`, `AgentRun` constructor and `[Symbol.asyncIterator]`).

**Iterating with break/early-return.** The iterator's `return()` does not abort the underlying loop. If the consumer bails early via `break`, the run continues to completion in the background. To actually cancel, pass an `AbortSignal` via `AgentRunOptions.signal` and call `controller.abort()` (`src/agent/AgentRun.ts`, `[Symbol.asyncIterator]`).

---

## `AgentEvent` discriminated union

Source: `src/agent/events.ts`.

Every event carries a `runId: string`. Subagent-emitted events additionally carry the outer run's id on the `agent:start.parentRunId` field so consumers can reconstruct the run tree. Lifecycle order per run:

```
agent:start
  → ((retry* | message:delta* + (message:preamble | message)) | tool:approval? + tool:start + tool:progress* + tool:end)*
  → error?
  → agent:end
```

The `tool:approval? + tool:start + tool:progress* + tool:end` part holds per call: the calls of one turn run at the same time by default (see `AgentConfig.parallelTools`), so their events interleave and are matched by `toolUseId`.

`agent:end` is always the terminal event. `error` fires at most once per run, immediately before a terminal `agent:end` with `stopReason: "error"`. `retry` may fire zero or more times per turn, **only before** the turn's first `message:delta` (the retry window closes once any content has been emitted to the client). A turn that ultimately succeeds after retries emits its `retry` events first, then the normal `message:delta*` / (`message:preamble` | `message`). A turn that exhausts the retry budget emits its retry events, then a single `error`, then `agent:end`.

### `agent:start`

Source: `src/agent/events.ts`. Fires once, immediately after the `runId` is assigned and before any session load or LLM call (`src/agent/loop.ts`, `runLoop`).

| Field         | Type                        | Description                                                                                                |
| ------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `type`        | `"agent:start"`             | Discriminator.                                                                                             |
| `runId`       | `string`                    | Unique id for this run. Stable for the lifetime of one `runLoop` invocation. Format `run-XXXX`.            |
| `parentRunId` | `string \| undefined`       | Run id of the enclosing parent run when this run is a subagent invocation; `undefined` for top-level runs. |
| `agentName`   | `string`                    | Name of the agent being started, taken from `RunLoopConfig.agentName`.                                     |
| `display`     | `EventDisplay \| undefined` | Resolved display payload from the agent's `start` hook, if any.                                            |
| `startedAt`   | `number`                    | Wall-clock epoch ms captured when the event was emitted.                                                   |

### `agent:end`

Source: `src/agent/events.ts`. Fires once, last, with the final `Result`.

| Field       | Type                        | Description                                                                                                 |
| ----------- | --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `type`      | `"agent:end"`               | Discriminator.                                                                                              |
| `runId`     | `string`                    | Matches the prior `agent:start.runId`.                                                                      |
| `result`    | `Result`                    | Final result: `runId`, `content`, `messages`, `stopReason`, `usage`, `usageLog`, `generationIds`, `error?`. |
| `display`   | `EventDisplay \| undefined` | Resolved display payload from the agent's `success` / `error` / `end` hook (see hook routing below).        |
| `startedAt` | `number`                    | Wall-clock epoch ms when the run started (matches the prior `agent:start.startedAt`).                       |
| `endedAt`   | `number`                    | Wall-clock epoch ms when the event was emitted.                                                             |
| `elapsedMs` | `number`                    | `endedAt - startedAt`.                                                                                      |

### `message:delta`

Source: `src/agent/events.ts`. Fires zero or more times per assistant turn as text tokens arrive from the streaming transport. `content` carries only the **new** text since the previous delta — it is **not** a cumulative buffer (`src/agent/loop.ts`, `runLoop`). Does not fire for tool-call argument deltas.

| Field     | Type                        | Description                                                        |
| --------- | --------------------------- | ------------------------------------------------------------------ |
| `type`    | `"message:delta"`           | Discriminator.                                                     |
| `runId`   | `string`                    | Run id this delta belongs to.                                      |
| `content` | `string`                    | Newly arrived text since the previous delta.                       |
| `display` | `EventDisplay \| undefined` | Optional display payload (the loop itself does not populate this). |

### `message:preamble`

Source: `src/agent/events.ts` (`message:preamble` variant). Fires once per turn whose assembled assistant message has `tool_calls`. Same payload shape as `message`. Followed by `tool:approval` (when the call needs approval), `tool:start` and `tool:end` for each tool call. Semantically the model narrating a plan before invoking tools — not a user-facing reply, and not the run's final output. Subagent `message:preamble` events do **not** bubble up to the parent stream (see [subagent event bubbling](#subagent-event-bubbling)).

| Field     | Type                        | Description                                                                                                           |
| --------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `type`    | `"message:preamble"`        | Discriminator.                                                                                                        |
| `runId`   | `string`                    | Run id this message belongs to.                                                                                       |
| `message` | `Message`                   | The full assistant `Message` (`role: "assistant"`) as appended to the conversation. `tool_calls` is always non-empty. |
| `display` | `EventDisplay \| undefined` | Reserved for future per-message display rendering; currently unused by the loop.                                      |

### `message`

Source: `src/agent/events.ts` (`message` variant). Fires **at most once per run**, on the final turn whose assembled assistant message has no `tool_calls` (the run's final answer). Tool-call turns fire [`message:preamble`](#messagepreamble) instead. Does not fire for `user`- or `tool`-role messages.

| Field     | Type                        | Description                                                                                                                          |
| --------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `type`    | `"message"`                 | Discriminator.                                                                                                                       |
| `runId`   | `string`                    | Run id this message belongs to.                                                                                                      |
| `message` | `Message`                   | The full assistant `Message` (`role: "assistant"`) as appended to the conversation. `tool_calls` is always undefined for this event. |
| `display` | `EventDisplay \| undefined` | Reserved for future per-message display rendering; currently unused by the loop.                                                     |

### `tool:start`

Source: `src/agent/events.ts`. Fires when a tool invocation begins.

| Field       | Type                        | Description                                                                                                                                                                                                                                                    |
| ----------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`      | `"tool:start"`              | Discriminator.                                                                                                                                                                                                                                                 |
| `runId`     | `string`                    | Run id this tool call belongs to.                                                                                                                                                                                                                              |
| `toolUseId` | `string`                    | Stable identifier for this tool invocation. Correlates with the matching `tool:end` and any `tool:progress`. Falls back to a generated `call_…` id when the model didn't supply one; the same id is on the assistant message's tool call and the tool message. |
| `toolName`  | `string`                    | Name of the tool as registered on the agent.                                                                                                                                                                                                                   |
| `input`     | `unknown`                   | Best-effort parsed JSON args. Falls back to `{}` if `JSON.parse` of the model's `arguments` string failed, in which case the call ends with a tool error without running (`src/agent/loop.ts`, `executeToolCall`).                                             |
| `display`   | `EventDisplay \| undefined` | Resolved display payload from the tool's `start` hook, if any.                                                                                                                                                                                                 |
| `startedAt` | `number`                    | Wall-clock epoch ms when the event was emitted.                                                                                                                                                                                                                |

A call whose approval was declined, failed or cancelled still gets `tool:start`, followed at once by an error `tool:end` (see [`tool:approval`](#toolapproval)).

### `tool:approval`

Source: `src/agent/events.ts` (`tool:approval` variant, `ToolApprovalRequest`). Fires when a call to a tool with `needsApproval` is put to the run's `approve` option: after the arguments pass validation (and the tool's predicate, if any, asks), before `tool:start`. The event is `{ type: "tool:approval" } & ToolApprovalRequest`, and `approve` receives the same `ToolApprovalRequest`. It only informs a UI that a call is waiting; the answer comes from `approve`, not from any event handler. It is not emitted when the call needs no approval, or when the run has no `approve` (the call is then declined at once). In a parallel batch several may be pending at once; match them to their `tool:start` / `tool:end` by `toolUseId`.

| Field       | Type                        | Description                                                                                                                    |
| ----------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `type`      | `"tool:approval"`           | Discriminator. Not part of `ToolApprovalRequest`.                                                                              |
| `runId`     | `string`                    | Run id of the run that made the call. For a subagent's tool, the subagent's run (its `agent:start` carries the `parentRunId`). |
| `toolUseId` | `string`                    | The call's id; its `tool:start` and `tool:end` carry the same one.                                                             |
| `toolName`  | `string`                    | Name of the tool as registered on the agent.                                                                                   |
| `input`     | `unknown`                   | The validated arguments (defaults applied): the ones that will run if approved. `tool:start.input` is the parsed JSON.         |
| `display`   | `EventDisplay \| undefined` | What the tool's `display.start` hook gives, the same value `tool:start` carries. The hook runs once per call.                  |

```ts
import { Agent, Tool } from "@sftinc/openrouter-agent";
import { z } from "zod";

const deleteFile = new Tool({
  name: "delete_file",
  description: "Delete a file.",
  inputSchema: z.object({ path: z.string() }),
  needsApproval: true,
  execute: async ({ path }) => `deleted ${path}`,
});
const agent = new Agent({ name: "ops", description: "ops", tools: [deleteFile] });

for await (const ev of agent.run("Delete /tmp/old.log", {
  approve: async (request) => request.toolName === "delete_file",
})) {
  if (ev.type === "tool:approval") console.log("waiting for approval:", ev.toolName, ev.input);
}
```

### `tool:progress`

Source: `src/agent/events.ts`. **Optional.** Only fires when a tool emits one manually via `deps.emit`; the loop itself never produces this variant. A tool fills `toolUseId` and `startedAt` from `deps.toolUseId` and `deps.startedAt`:

```ts
import { Tool } from "@sftinc/openrouter-agent";
import { z } from "zod";

const slow = new Tool({
  name: "slow",
  description: "A long job that reports progress.",
  inputSchema: z.object({}),
  execute: async (_args, deps) => {
    deps.emit?.({
      type: "tool:progress",
      runId: deps.runId!,
      toolUseId: deps.toolUseId,
      startedAt: deps.startedAt,
      elapsedMs: Date.now() - deps.startedAt,
    });
    return "done";
  },
});
```

| Field       | Type                        | Description                                                                                              |
| ----------- | --------------------------- | -------------------------------------------------------------------------------------------------------- |
| `type`      | `"tool:progress"`           | Discriminator.                                                                                           |
| `runId`     | `string`                    | Run id this tool call belongs to.                                                                        |
| `toolUseId` | `string`                    | Identifier matching the originating `tool:start`. A tool sets it from `deps.toolUseId`.                  |
| `elapsedMs` | `number`                    | Milliseconds since the tool started, as reported by the tool.                                            |
| `display`   | `EventDisplay \| undefined` | Optional display payload supplied by the tool.                                                           |
| `startedAt` | `number`                    | Wall-clock epoch ms when the originating `tool:start` was emitted. A tool sets it from `deps.startedAt`. |

### `tool:end` (success)

Source: `src/agent/events.ts`. Discriminate success vs failure with `"error" in event`.

| Field       | Type                                   | Description                                                                                                                                                   |
| ----------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`      | `"tool:end"`                           | Discriminator.                                                                                                                                                |
| `runId`     | `string`                               | Run id this tool call belongs to.                                                                                                                             |
| `toolUseId` | `string`                               | Identifier matching the originating `tool:start`.                                                                                                             |
| `toolName`  | `string`                               | Name of the tool as registered on the agent. Mirrors the value on the originating `tool:start` so `tool:end` is self-describing without a `toolUseId` lookup. |
| `content`   | `unknown`                              | Tool result content (the same value passed back to the model in the `tool` role message).                                                                     |
| `metadata`  | `Record<string, unknown> \| undefined` | Optional structured metadata returned by the tool, surfaced for telemetry/UI.                                                                                 |
| `display`   | `EventDisplay \| undefined`            | Resolved display payload from the tool's `success` hook, if any.                                                                                              |
| `startedAt` | `number`                               | Wall-clock epoch ms when the originating `tool:start` was emitted.                                                                                            |
| `endedAt`   | `number`                               | Wall-clock epoch ms when this `tool:end` was emitted.                                                                                                         |
| `elapsedMs` | `number`                               | `endedAt - startedAt`.                                                                                                                                        |

### `tool:end` (error)

Source: `src/agent/events.ts`. Distinguished from the success variant by the presence of `error` (and the absence of `content`).

| Field       | Type                                   | Description                                                                                                             |
| ----------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `type`      | `"tool:end"`                           | Discriminator.                                                                                                          |
| `runId`     | `string`                               | Run id this tool call belongs to.                                                                                       |
| `toolUseId` | `string`                               | Identifier matching the originating `tool:start`.                                                                       |
| `toolName`  | `string`                               | Name of the tool as registered on the agent. For unregistered-tool errors this is the name the model attempted to call. |
| `error`     | `string`                               | Human-readable error message; this same string is sent back to the model as the tool result.                            |
| `metadata`  | `Record<string, unknown> \| undefined` | Optional structured metadata captured alongside the error.                                                              |
| `display`   | `EventDisplay \| undefined`            | Resolved display payload from the tool's `error` hook, if any.                                                          |
| `startedAt` | `number`                               | Wall-clock epoch ms when the originating `tool:start` was emitted.                                                      |
| `endedAt`   | `number`                               | Wall-clock epoch ms when this `tool:end` was emitted.                                                                   |
| `elapsedMs` | `number`                               | `endedAt - startedAt`.                                                                                                  |

A `tool:end` error fires when: (a) the tool was not registered with the agent (`'tool "X" is not registered with this agent'`), (b) the arguments weren't valid JSON or failed `inputSchema` validation, (c) `Tool.execute` threw / returned `{ error }` or its result couldn't be serialized, or (d) the run was aborted before `execute` was called or while it was running (`"cancelled"`; the tool is abandoned, except a subagent, which is awaited) (`src/agent/loop.ts`, `executeToolCall`).

### `retry`

Source: `src/agent/events.ts`. Fires **once per failed retryable attempt**, _after_ the failure has been classified retryable and _before_ the backoff sleep. Only fires while the turn's retry window is open (no `message:delta` emitted yet for this turn). The give-up after exhausting the budget does **not** emit a `retry` — it emits the existing `error` event, symmetric with how non-retryable failures end.

| Field     | Type                                                                     | Description                                                                                                                                                     |
| --------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`    | `"retry"`                                                                | Discriminator.                                                                                                                                                  |
| `runId`   | `string`                                                                 | Run id this retry belongs to.                                                                                                                                   |
| `turn`    | `number`                                                                 | Zero-based turn index within the run.                                                                                                                           |
| `attempt` | `number`                                                                 | One-based; the attempt that just failed. The next attempt will be `attempt + 1`.                                                                                |
| `delayMs` | `number`                                                                 | Computed backoff delay until the next attempt, in milliseconds. Honors `Retry-After` (capped at `maxDelayMs`).                                                  |
| `error`   | `{ code?: number; message: string; metadata?: Record<string, unknown> }` | The failure being retried. `code` is the provider's error code for a mid-stream provider error (`RetryableProviderError`). It is absent for the other triggers. |
| `display` | `EventDisplay \| undefined`                                              | Resolved display payload from `AgentDisplayHooks.retry`. Set only when that hook is configured; otherwise the key is absent.                                    |

Triggers (all must satisfy `isRetryable`, the per-turn retry budget must have remaining attempts, and the abort signal must not be set):

- `StreamTruncatedError` (stream ends without `[DONE]`, a terminal `finish_reason` or a top-level `error` chunk) raised from the SSE consumer.
- `IdleTimeoutError` (no chunk within `idleTimeoutMs`) raised from the SSE consumer.
- Mid-stream `chunk.error` or `finish_reason: "error"` seen before any `message:delta` has been emitted, when its `code` is retryable (see `defaultIsRetryable`) or missing (translated by the loop into a synthetic retryable error). A non-retryable code such as `400` or `401` ends the run at once with that code and message.
- Any other error thrown while the stream is read, such as a dropped connection or a frame that is not valid JSON. `defaultIsRetryable` retries these.

HTTP 429 and 5xx retries made inside the client emit no `retry` event. The same goes for `408` and for transport errors before headers (DNS, ECONNRESET, ECONNREFUSED, ETIMEDOUT, TLS). The client retries them on the turn's shared budget, and the loop does not retry them again.

`AbortError` is **never** retryable. An abort during the backoff sleep gives up immediately and surfaces via the existing aborted path (`stopReason: "aborted"`, no `error` event, no `retry` event for the give-up).

### `error`

Source: `src/agent/events.ts`. Run-fatal error. Always immediately precedes an `agent:end` with `stopReason: "error"`. Fires at most once per run.

| Field           | Type                        | Description                                                                                                 |
| --------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `type`          | `"error"`                   | Discriminator.                                                                                              |
| `runId`         | `string`                    | Run id this error belongs to.                                                                               |
| `error.code`    | `number \| undefined`       | Provider-supplied error code (typically an HTTP-style status). Present only when the provider returned one. |
| `error.message` | `string`                    | Always present. Human-readable description.                                                                 |
| `display`       | `EventDisplay \| undefined` | Reserved for future error-level display rendering; currently unused by the loop.                            |

Triggers: a chunk-level `sc.error` from the streaming completion, a thrown error during streaming, or `finish_reason === "error"` (`src/agent/loop.ts`, `runLoop`). Aborts do **not** emit `error`; they go straight to `agent:end` with `stopReason: "aborted"`.

---

## `AgentDisplayHooks`

Source: `src/agent/events.ts`. Optional hooks on `AgentConfig.display` that decorate `agent:start` / `agent:end` events with `display` payloads. Every hook is invoked under a `try/catch` so a buggy hook can't take down the run (`src/agent/loop.ts`, `safeDisplay`).

| Field     | Type                                                                                                                             | Required | Description                                                                                                                                                                                                                                                                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `title`   | `string \| ((input: string \| Message[]) => string)`                                                                             | no       | Default title for both `agent:start` and `agent:end`. The function form receives the original `agent.run()` input. Phase-specific hooks can override this by returning their own `title`.                                                                                                                                                                                                              |
| `start`   | `(input: string \| Message[]) => Partial<EventDisplay>`                                                                          | no       | Called when emitting `agent:start`. Receives the original `agent.run()` input. Return any subset of `EventDisplay` fields.                                                                                                                                                                                                                                                                             |
| `success` | `(result: Result) => Partial<EventDisplay>`                                                                                      | no       | Called when emitting `agent:end` with `stopReason === "done"`. Falls back to `end` if omitted.                                                                                                                                                                                                                                                                                                         |
| `error`   | `(result: Result) => Partial<EventDisplay>`                                                                                      | no       | Called when emitting `agent:end` with `stopReason === "error"`. Falls back to `end` if omitted.                                                                                                                                                                                                                                                                                                        |
| `end`     | `(result: Result) => Partial<EventDisplay>`                                                                                      | no       | Universal terminal-state hook. Used for `aborted`, `max_turns`, `max_cost`, `length`, `content_filter`, and as the fallback for `done` / `error` when the dedicated hooks are absent.                                                                                                                                                                                                                  |
| `retry`   | `(info: { turn: number; attempt: number; delayMs: number; error: { code?: number; message: string } }) => Partial<EventDisplay>` | no       | Called when emitting a `retry` event. Receives the same data attached to the event. Use to render UI like `"Retrying… (attempt 2/3)"`. Optional, no built-in default. Falls back to `defaultDisplay` when omitted. `delayMs` is the _scheduled_ backoff — if the run is aborted during the sleep, the next attempt will not actually fire and an `agent:end` with `stopReason: "aborted"` will follow. |

**Outcome routing for `agent:end`** (`src/agent/loop.ts`, `pickAgentEndHook`):

| `stopReason`       | Hook tried | Fallback |
| ------------------ | ---------- | -------- |
| `"done"`           | `success`  | `end`    |
| `"error"`          | `error`    | `end`    |
| `"aborted"`        | `end`      | —        |
| `"max_turns"`      | `end`      | —        |
| `"max_cost"`       | `end`      | —        |
| `"length"`         | `end`      | —        |
| `"content_filter"` | `end`      | —        |

If neither the chosen hook nor the `title` default produces a string `title`, no `display` field is attached to the event (`src/agent/loop.ts`, `resolveDisplay`).

## `EventDisplay`

Source: `src/agent/events.ts`. The pre-rendered, display-friendly representation attached to most events.

| Field     | Type      | Required | Description                                                                                                                                                                          |
| --------- | --------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `title`   | `string`  | yes      | Human-readable single-line label for the event.                                                                                                                                      |
| `content` | `unknown` | no       | Optional payload to render alongside the title (error message, structured summary, markdown, ...). Type is intentionally `unknown`; consumers decide how to render based on context. |

## `EventEmit`

Source: `src/agent/events.ts`.

```ts
type EventEmit = (event: AgentEvent) => void;
```

Synchronous, fire-and-forget callback that pushes events into a consumer (an `AgentRun` buffer or a parent agent's stream). Implementations must not throw. Tools receive an `EventEmit` via `deps.emit` so they can publish custom `tool:progress` events or surface other lifecycle markers.

---

## Loop semantics

Source: `src/agent/loop.ts`. `runLoop` is the lower-level driver behind `Agent.run`. Most consumers never call it directly, but its semantics define the agent's behavior end-to-end.

### Lifecycle

1. **`agent:start`** — emitted immediately with the assigned `runId`, before any I/O (`src/agent/loop.ts`, `runLoop`).
2. **Session load** — if both `options.sessionId` and `config.sessionStore` are set, prior messages are read; a `get` that throws ends the run with `stopReason = "error"` (an `error` event, then `agent:end`) and no turn runs. `system`-role messages from the store are stripped (the system prompt is agent config, not conversation), and so are `reasoning` and `reasoning_details` on stored assistant messages: providers can reject a thinking block once the system prompt or tools differ from the request that produced it, and only the current run's tool loop needs them (`src/agent/loop.ts`, `runLoop` and `resolveInitialMessages`).
3. **Initial messages** — built per `resolveInitialMessages` precedence (`options.system` > embedded `system` in `input` > `config.systemPrompt`). The system message is prepended only on the wire, never stored on the in-memory conversation list (`src/agent/loop.ts`, `resolveInitialMessages`).
4. **Turn loop**, up to `maxTurns`:
   - If `signal.aborted`, set `stopReason = "aborted"` and break.
   - If `maxCost` is set and the run's accumulated `usage.cost` (`0` when no call reported one) is at or over it, set `stopReason = "max_cost"` and break, before the model call. The cap is checked only here, so a call and its tool batch always finish. On the last allowed turn there is no next call, so the run ends `max_turns`, not `max_cost`.
   - Stream a completion (`config.openrouter.createStream`). Collect chunks, emit `message:delta` per non-empty content; fold the turn with the assembler (`assembleCompletionsResponse` in `src/openrouter/assembleCompletionsResponse.ts`). A retried attempt's chunks are dropped, so only the successful attempt is folded.
   - On thrown stream error: if aborted, `stopReason = "aborted"`; otherwise `stopReason = "error"`, emit `error`, break.
   - If `finish_reason` is `length` or `content_filter` (a cut-off turn), drop the turn's tool calls: they may be truncated and would never be answered.
   - Append the assembled assistant message and emit `message` (`message:preamble` when it has tool calls). The message carries `reasoning`, `reasoning_details`, `refusal` and `annotations` when the model sent them, so they are sent back on the rest of this run's requests and saved to the session (a later run drops the reasoning on load, see step 2). A tool call with no id gets a `call_…` id.
   - On a provider error (chunk-level, choice-level, or `finish_reason === "error"`, which is reported as code 502): `stopReason = "error"`, emit `error`, break.
   - On a cut-off turn (`length` → `length`, `content_filter` → `content_filter`): set the mapped `stopReason`, break. The saved assistant message has no `tool_calls`.
   - If no tool calls: `stopReason = "done"`, break.
   - Otherwise run the turn's tool calls via `executeToolCall`, all started together (one at a time, in the model's order, with `AgentConfig.parallelTools: false`), then append their `role: "tool"` messages in the model's order and continue. This includes a `stop` turn that carries tool calls. A subagent's usage is recorded as an `"agent"` usage-log entry when its call finishes.
   - **Approval.** For a tool with `needsApproval`, once the arguments pass validation (invalid arguments fail as before, without asking): the tool's `display.start` hook runs once, and its result is reused on `tool:approval`, the request and `tool:start`. A predicate is called with the validated arguments and its result read with `Boolean(...)`, so any truthy value asks; a predicate that throws fails the call with `needsApproval failed: <message>` without asking. If the call needs approval and the run has an `approve`, `tool:approval` is emitted and `approve(request, signal)` is awaited; only exactly `true` runs the call, so a non-boolean answer declines it (`the user declined this tool call`) and a throw declines it with `approval failed: <message>`. With no `approve`, the call is declined with `this tool needs approval and no approver is configured` and no `tool:approval` event, since nobody could answer it. Both waits are raced against the signal: an abort while one is pending cancels the call (`cancelled`), and an answer that arrives with or after an abort is ignored. A call that is not approved gets `tool:start`, then an error `tool:end` with `elapsedMs` `0`, and an `Error: <reason>` tool message; `execute` is not called and the run goes on. In a parallel batch each call waits on its own, so several approvals may be pending at once and a call waiting for one does not hold back a sibling that needs none.
   - An abort during the batch ends it at once. Each running tool's `execute` is raced against the signal; every running call except a subagent gets a `tool:end` with error `"cancelled"`. A running subagent (an `Agent` used as a tool) stops on the signal itself, so it is awaited and returns its aborted `Result` as usual: its `agent:end` comes before its `tool:end`, the `tool:end` carries its aborted run's content (it is not an error), and its usage is folded in as an `"agent"` usage-log entry. Only calls not yet started (one at a time with `parallelTools: false`, or when the abort came before the batch) are skipped, with no `tool:start` or `tool:end`. Every running call (unless it is a subagent) and every skipped call get a `role: "tool"` message with content `"Error: cancelled"`, so every `tool_call` in `Result.messages` has a result. Then `stopReason = "aborted"`, break, even on the last allowed turn (the run never ends as `max_turns` after an abort).
5. **Loop fall-through** — if the loop exited without setting `stopReason`, set `"max_turns"` (`src/agent/loop.ts`, `runLoop`).
6. **Transactional persistence** — only on a clean terminal stop reason (`done`, `max_turns`, `max_cost`, `length`, `content_filter`) is the conversation written back to the session store; a `set` that throws ends the run with `stopReason = "error"` and an `error` event. On `error` or `aborted` the session is left exactly as it was, so the client can safely retry with the same input (`src/agent/loop.ts`, `runLoop`).
7. **`agent:end`** — emitted last with the final `Result`, including the run's `runId`, `content` (last assistant text), full `messages` produced this run, `stopReason`, accumulated `usage`, the per-call `usageLog` breakdown (with subagent invocations rolled up as single `"agent"` entries; use `flattenUsageLog` to recurse), every observed `generationIds`, and `error?` (only when `stopReason === "error"`). `runLoop` resolves to that same `Result` object once `agent:end` is emitted, and never rejects for run-level errors.

### `Result.messages`

Contains only the messages this run produced — the new user input, the assistant turns, and the `role: "tool"` results from this run's tool calls. Prior session history is **not** included; read it from `sessionStore.get(sessionId)` if needed. The session store still receives the full updated transcript on persist; only the live `Result` object is trimmed.

### `Result.stopReason`

Source: `src/types/Message.ts`.

| Value              | Meaning                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `"done"`           | Clean termination; assistant produced a final text reply (or `finish_reason === "stop"` with no tool calls). |
| `"max_turns"`      | Loop hit `maxTurns` without terminating naturally.                                                           |
| `"max_cost"`       | The run's cost reached `maxCost` before a turn's model call. Session persisted.                              |
| `"aborted"`        | Caller cancelled via `AbortSignal`. Session **not** persisted.                                               |
| `"length"`         | Provider truncated output due to its own length cap.                                                         |
| `"content_filter"` | Provider refused or filtered the response.                                                                   |
| `"error"`          | Runtime or transport error. `Result.error` populated; session **not** persisted.                             |

### Abort / signal

`options.signal` is checked at the top of every turn (`src/agent/loop.ts`, `runLoop`) and propagated to `config.openrouter.createStream` so in-flight HTTP requests are cancelled at the transport layer (same function). An aborted run terminates with `stopReason: "aborted"` and **never** emits an `error` event. An abort during a retry backoff sleep gives up immediately — no further attempts, no `retry` event for the give-up.

An abort during a tool batch ends the run without waiting for the running tools, except subagents: a subagent stops on the signal itself, so it is awaited and keeps its usage and `agent:end`. Every running call except a subagent gets a `tool:end` with error `"cancelled"`; a subagent's `tool:end` carries its aborted run's content. Only calls not yet started (one at a time with `parallelTools: false`, or when the abort came before the batch) are skipped without events. A tool that ignores `deps.signal` is abandoned: it keeps running in the background, but from the moment the final `Result` is built (just before `agent:end`), its `deps.emit` events and the usage of its `deps.chat` / `deps.embed` / `deps.transcribe` / `deps.decide` calls are dropped, so nothing is emitted after `agent:end` and the returned `Result` (including `usageLog`) doesn't change. The session lock is released as soon as the run ends. See [Lifecycle](#lifecycle) step 4 for the `"Error: cancelled"` tool messages.

A pending approval is cancelled the same way: the `approve` call (and a `needsApproval` predicate still running) is raced against the signal, so an abort while it waits gives the call `tool:start`, then a `tool:end` with error `"cancelled"`, and ends the run, even if `approve` never answers. `approve` receives the run's signal as its second argument, so a UI can close its prompt.

### Retry behavior

Each turn allocates a fresh `RetryBudget` from the resolved `RetryConfig` (per-run override merged on top of `AgentConfig.retry`, on top of the run's client's `retry`, with built-in defaults filling any unset fields). The same budget is shared across the two retry layers — the OpenRouter client (connection-level: 4xx-retryable / 5xx / pre-headers transport errors) and the agent loop (stream-level: `StreamTruncatedError`, `IdleTimeoutError`, mid-stream provider errors observed before any `message:delta`). **Budgets do not compound across layers.**

The retry window for a turn is open until the first `message:delta` is emitted. Concretely, the loop tracks `hasEmittedContentDelta` (set the first time `message:delta` is emitted for the current turn). Failures with `hasEmittedContentDelta === false` are eligible for retry; failures with `hasEmittedContentDelta === true` fall through to the existing error path (`stopReason: "error"`, no session persistence, client keeps the partial output it already received). The flag is **sticky across attempts within the same turn** — once any delta has reached the consumer the boundary is crossed permanently for that turn, regardless of what later attempts do.

Backoff:

```
delayMs = random(0, min(maxDelayMs, initialDelayMs * 2^(attempt - 1)))
delayMs = max(delayMs, retryAfterMs ?? 0)   // honor Retry-After
delayMs = min(delayMs, maxDelayMs)          // re-cap after the floor
```

The attempt's collected chunks (content, reasoning, refusal, annotations and tool calls) and the provider error are discarded between attempts of the same turn, so the assistant message is built from the successful attempt only. The failed attempt's `generationId` (if assigned) **and usage** are kept: the id is appended to `Result.generationIds`, and a `"turn"` entry is added to `Result.usageLog` (and summed into `Result.usage`) for each attempt that reported usage, so the run reflects every upstream call made.

### Subagent event bubbling

When an `Agent` is invoked as a tool, the wrapper `execute` (`src/agent/Agent.ts`, `Agent` constructor) runs `runLoop` directly, with no `AgentRun` of its own, and forwards every non-`message*` event to the parent's `deps.emit`. The result is that a single outer event stream contains interleaved events from arbitrarily nested subagent runs. Each `agent:start` carries `parentRunId` (set from `deps.runId` at the wrapper boundary); each `agent:end` carries the matching `runId`. Top-level consumers must filter by `runId` to identify a specific run's terminal event — `AgentRun` does this internally so `await run` always resolves to the _outer_ run's `Result`.

**Which client a subagent uses.** A subagent runs on its own `AgentConfig.openrouter` when it has one. Otherwise it uses the calling run's client (`ToolDeps.openrouter`), so a client passed per run reaches every subagent. Only when neither exists does it fall back to the registered client, then to its own client built from `OPENROUTER_API_KEY`. It does not inherit the parent's per-run `client` (`LLMConfig`), `maxTurns`, `system` or `sessionId`.

**Subagent tools are asked through the parent's `approve`.** A subagent's run takes the calling run's `approve`, so a tool with `needsApproval` at any depth is put to the same approver. The request's `runId` is the subagent's run, and its `tool:approval` event bubbles like any other tool event. An `Agent` used as a tool cannot require approval itself; gate it by gating its tools.

**Subagent message events do not bubble.** When an Agent runs as a subagent, every `message*` event it emits (`message:delta`, `message:preamble`, `message`) is dropped: a subagent has no `AgentRun` of its own, and the wrapper does not forward it to the parent's NDJSON stream. Semantically a subagent is a tool from the parent's perspective; its internal "assistant said X" reasoning addresses the parent loop, not the end user, so it would only confuse a chat UI to render it as an assistant bubble. All other inner events (`agent:start`, `agent:end`, `tool:approval`, `tool:start`, `tool:progress`, `tool:end`, `retry`, `error`) bubble upward unchanged for full observability of subagent activity.

### Error handling summary

| Source                                                                                   | Resulting events                                                                                                                                                                                                                                                                                                                                                                                         | Terminal `stopReason` | Session persisted? |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------ |
| Tool throws / arguments invalid or fail `inputSchema` validation / unknown tool          | `tool:end` (error variant); loop continues                                                                                                                                                                                                                                                                                                                                                               | `done` (or other)     | yes                |
| Approval declined (`approve` resolves anything but `true`)                               | `tool:approval`, `tool:start`, `tool:end` error `the user declined this tool call`; loop continues                                                                                                                                                                                                                                                                                                       | `done` (or other)     | yes                |
| Tool needs approval and the run has no `approve`                                         | `tool:start`, `tool:end` error `this tool needs approval and no approver is configured` (no `tool:approval`); loop continues                                                                                                                                                                                                                                                                             | `done` (or other)     | yes                |
| `approve` throws or rejects / `needsApproval` predicate throws                           | `tool:end` error `approval failed: <message>` / `needsApproval failed: <message>` (the predicate case has no `tool:approval`); loop continues                                                                                                                                                                                                                                                            | `done` (or other)     | yes                |
| Abort while an approval (or a predicate) is pending                                      | `tool:start`, `tool:end` error `"cancelled"`, `"Error: cancelled"` tool message                                                                                                                                                                                                                                                                                                                          | `aborted`             | no                 |
| Retryable mid-stream or provider error before any `message:delta`, with budget remaining | `retry` × N then normal `message:delta` / `message` (turn ultimately succeeds)                                                                                                                                                                                                                                                                                                                           | `done` (or other)     | yes                |
| Retryable mid-stream or provider error before any `message:delta`, budget exhausted      | `retry` × (N − 1) then `error`; loop breaks                                                                                                                                                                                                                                                                                                                                                              | `error`               | no                 |
| Provider returns `error` chunk after a `message:delta`                                   | `error`; loop breaks (not retried — outside the retry window)                                                                                                                                                                                                                                                                                                                                            | `error`               | no                 |
| `createStream` throws (non-abort) after a `message:delta`                                | `error`; loop breaks (not retried — outside the retry window)                                                                                                                                                                                                                                                                                                                                            | `error`               | no                 |
| `createStream` throws (abort)                                                            | none                                                                                                                                                                                                                                                                                                                                                                                                     | `aborted`             | no                 |
| `signal.aborted` between turns or during backoff sleep                                   | none                                                                                                                                                                                                                                                                                                                                                                                                     | `aborted`             | no                 |
| `finish_reason === "error"` after a `message:delta`                                      | `error`; loop breaks (not retried — outside the retry window)                                                                                                                                                                                                                                                                                                                                            | `error`               | no                 |
| Loop exhausts `maxTurns`                                                                 | none                                                                                                                                                                                                                                                                                                                                                                                                     | `max_turns`           | yes                |
| Cost reaches `maxCost`                                                                   | none                                                                                                                                                                                                                                                                                                                                                                                                     | `max_cost`            | yes                |
| Session store `get` or `set` throws or rejects                                           | `error`; the run resolves and `agent:end` still fires (on `get`, no model call is made)                                                                                                                                                                                                                                                                                                                  | `error`               | no                 |
| Non-retryable error code mid-stream, before any content delta                            | `error`; loop breaks without retrying                                                                                                                                                                                                                                                                                                                                                                    | `error`               | no                 |
| Abort during a tool batch                                                                | every running call except a subagent gets `tool:end` `"cancelled"` (a subagent is awaited, since it stops on the signal itself, and its `tool:end` carries its aborted run's content); every running call (unless it is a subagent) and every skipped call get an `"Error: cancelled"` tool message; only calls not yet started (one at a time, or an abort before the batch) are skipped without events | `aborted`             | no                 |

HTTP errors and connection failures that the client retries emit no `retry` event. They spend the same per-turn budget.

---

## Internal helpers

The following are not exported from the package but document the loop's behavior:

| Symbol                                                                             | Source              | Purpose                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FINISH_REASON_TO_STOP`                                                            | `src/agent/loop.ts` | Maps OpenRouter `finish_reason` (`stop`/`length`/`content_filter`) to internal `stopReason`. `tool_calls` is intentionally absent — the loop continues on tool calls.                                                                                                                                                              |
| `newRunId()`                                                                       | `src/agent/loop.ts` | Generates `run-XXXX` ids for events.                                                                                                                                                                                                                                                                                               |
| `zeroUsage()`                                                                      | `src/agent/loop.ts` | Zero-initialized `Usage` accumulator.                                                                                                                                                                                                                                                                                              |
| `addUsage(a, b)`                                                                   | `src/agent/loop.ts` | Accumulates token/cost totals across turns. `cost` becomes `undefined` when both sides contribute zero (avoids spurious `0`).                                                                                                                                                                                                      |
| `normalizeToolResult(raw)`                                                         | `src/agent/loop.ts` | Coerces a tool's raw return into `{ content }` / `{ error }` shape. Accepts bare strings, `{ error: string }`, `{ content }`, or anything else (treated as opaque content).                                                                                                                                                        |
| `subagents`                                                                        | `src/agent/loop.ts` | `WeakSet<object>` of every `Agent` instance, filled by `Agent`'s constructor. `executeToolCall` awaits a tool in it instead of racing it against the abort signal, so a subagent returns its aborted `Result`. Exported from `loop.ts` only, not from this folder's index.                                                         |
| `safeDisplay(fn)`                                                                  | `src/agent/loop.ts` | Wraps display-hook calls so a thrown hook returns `undefined` rather than killing the run.                                                                                                                                                                                                                                         |
| `resolveDisplay(hooks, titleArg, pickHook)`                                        | `src/agent/loop.ts` | Merges a tool's or the agent's phase hook with the `title` default (evaluated first, then the hook); returns a fully-resolved `EventDisplay` only if a string title exists, and `undefined` when `hooks` is `undefined` or a hook throws. `titleArg` is the tool's validated args or the agent's `run()` input.                    |
| `errorEnvelope(err)`                                                               | `src/agent/loop.ts` | Reads `code`, `message` and `metadata` off a thrown value, with `message` falling back to `String(err)`. Shapes the `retry` event's `error`, and the `Result.error` and `error` event of a failed turn.                                                                                                                            |
| `pickAgentEndHook(display, result)`                                                | `src/agent/loop.ts` | Implements the `agent:end` hook routing table.                                                                                                                                                                                                                                                                                     |
| `approvers`                                                                        | `src/agent/loop.ts` | `WeakMap<ToolDeps, approve>`: the run's `approve` for each `ToolDeps` the loop builds. `Agent`'s subagent `execute` reads it and passes it to its nested run, so subagent tools are asked through the parent's approver. Not a `ToolDeps` field. Exported from `loop.ts` only, not from this folder's index.                       |
| `executeToolCall(toolCall, toolByName, buildDeps, runId, emit, signal, approve)`   | `src/agent/loop.ts` | Single-tool dispatcher: validates args, runs the approval check for a tool with `needsApproval`, calls `Tool.execute`, normalizes the result, emits `tool:approval` / `tool:start` / `tool:end`, returns the `role: "tool"` `Message` to append. Logs the result to stdout (`console.log`) when `OPENROUTER_DEBUG` env var is set. |
| `resolveInitialMessages(input, systemOverride, systemFromConfig, sessionMessages)` | `src/agent/loop.ts` | Builds the seed `messages` array and resolves the system prompt with `systemOverride` > embedded `system` > `systemFromConfig` precedence. Strips `system`-role messages from both session history and seed input.                                                                                                                 |
| `lastAssistantContent(messages)`                                                   | `src/agent/loop.ts` | Walks messages backwards and returns the most recent `assistant` message with string content. Returns `""` if none exist (empty `Result.content` on tool-only final turns).                                                                                                                                                        |
