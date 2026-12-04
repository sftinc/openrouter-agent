# Tool Layer (`src/tool/`)

The `tool` folder defines the abstraction agents use to expose callable functions to the model. A `Tool` couples a Zod input schema (used both for runtime validation and for generating the JSON Schema OpenRouter advertises), an async `execute` function the agent loop invokes when the model emits a `tool_call`, and optional display hooks that decorate lifecycle events. Tools are immutable after construction and may be reused across multiple `Agent` instances and concurrent runs. The folder also defines the `ToolResult` normalization shape produced from any tool's return value, and the `ToolDeps` bundle of dependencies the loop injects into every call (LLM completion callback, abort signal, run identifiers, message snapshot, and an event emitter for tools that bubble events into the parent stream).

The `Agent` class extends `Tool`, so an agent can be passed directly into another agent's `tools` array as a subagent — see the cross-reference under [`Tool` class](#tool-class) below.

## Imports

All public symbols are re-exported from the package root and should be imported from there, never from internal paths:

```ts
import {
  Tool,
  type ToolConfig,
  type ToolDisplayHooks,
  type ToolDeps,
  type ToolResult,
} from "@sftinc/openrouter-agent";
```

The folder's barrel file (`src/tool/index.ts`) re-exports `Tool`, `ToolConfig`, `ToolDisplayHooks` from `./Tool.js` and `ToolDeps`, `ToolResult` from `./types.js` (`src/tool/index.ts`). `src/index.ts` exports `Tool` and the four type aliases.

## Public surface map

| Symbol             | Kind      | File                | Re-exported at |
| ------------------ | --------- | ------------------- | -------------- |
| `Tool`             | class     | `src/tool/Tool.ts`  | `src/index.ts` |
| `ToolConfig`       | interface | `src/tool/Tool.ts`  | `src/index.ts` |
| `ToolDisplayHooks` | interface | `src/tool/Tool.ts`  | `src/index.ts` |
| `ToolDeps`         | interface | `src/tool/types.ts` | `src/index.ts` |
| `ToolResult`       | type      | `src/tool/types.ts` | `src/index.ts` |

---

## `Tool` class

Source: `src/tool/Tool.ts`.

A typed, async function the model is allowed to call. Wraps a user `execute` function with a Zod input schema (auto-converted to JSON Schema for OpenRouter) and optional display hooks for UI. Instances are immutable after construction and may be passed to multiple `Agent`s.

```ts
class Tool<Args = unknown> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodType<Args>;
  readonly display?: ToolDisplayHooks<Args>;

  constructor(config: ToolConfig<Args>);
  execute(args: Args, deps: ToolDeps): Promise<unknown>;
  toOpenRouterTool(): FunctionTool;
}
```

**Cross-reference:** `Agent` extends `Tool` (`src/agent/Agent.ts`: `export class Agent<Input = { input: string }> extends Tool<Input>`). An `Agent` can therefore be placed directly in another `Agent`'s `tools: [...]` array as a subagent. The `Agent.execute` override forwards the call into a nested run, bubbling subagent events into the parent stream via `deps.emit`.

### Public fields

| Field           | Type                                                                  | Origin                     | Description                                                                                                                     |
| --------------- | --------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `name`          | `string`                                                              | `ToolConfig.name`          | Stable identifier the model uses to invoke the tool (`src/tool/Tool.ts`).                                                       |
| `description`   | `string`                                                              | `ToolConfig.description`   | Natural-language description sent to the model (`src/tool/Tool.ts`).                                                            |
| `inputSchema`   | `z.ZodType<Args>`                                                     | `ToolConfig.inputSchema`   | Zod schema for validating model-supplied arguments and generating JSON Schema (`src/tool/Tool.ts`).                             |
| `display`       | `ToolDisplayHooks<Args>?`                                             | `ToolConfig.display`       | Optional UI hooks; may be `undefined` (`src/tool/Tool.ts`).                                                                     |
| `needsApproval` | `boolean \| ((args: Args) => boolean \| Promise<boolean>)` (optional) | `ToolConfig.needsApproval` | Whether a call must be approved before it runs, as given; `undefined` never asks. The agent loop reads it (`src/tool/Tool.ts`). |

The user-supplied executor is stored privately as `executeFn` (`src/tool/Tool.ts`) and reached through `Tool.execute()`.

### Constructor

```ts
new Tool<Args>(config: ToolConfig<Args>)
```

Source: `src/tool/Tool.ts`.

Build a tool from a `ToolConfig`. No validation of `name` or `description` is performed here; OpenRouter rejects the request later if either is malformed. Display hooks are stored verbatim.

| Parameter | Type               | Required | Default | Description                                                           |
| --------- | ------------------ | -------- | ------- | --------------------------------------------------------------------- |
| `config`  | `ToolConfig<Args>` | yes      | —       | The tool's name, description, schema, executor, and optional display. |

**Constructor options** (the fields of `ToolConfig<Args>`):

| Field         | Type                                               | Required | Default     | Description                                                                                                                                            |
| ------------- | -------------------------------------------------- | -------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`        | `string`                                           | yes      | —           | Stable identifier. Must be unique within an Agent's tool set. Use letters, digits, `_` and `-`, at most 64 characters (`^[A-Za-z0-9_-]{1,64}$`).       |
| `description` | `string`                                           | yes      | —           | Sent to the model. The LLM uses this to decide when to call the tool — be specific about inputs, side effects, and expected outputs.                   |
| `inputSchema` | `z.ZodType<Args>`                                  | yes      | —           | Zod schema validating model-supplied arguments and source for the JSON Schema advertised to OpenRouter.                                                |
| `execute`     | `(args: Args, deps: ToolDeps) => Promise<unknown>` | yes      | —           | The implementation. Receives validated `args` and a `ToolDeps` bundle. Return value is normalized — see [Tool result coercion](#tool-result-coercion). |
| `display`     | `ToolDisplayHooks<Args>`                           | no       | `undefined` | Optional UI hooks generating `EventDisplay` fragments for the lifecycle events emitted around this tool.                                               |

**Throws:** nothing at call time. The schema is built in the `Tool` constructor, which throws whatever `z.toJSONSchema()` throws if the schema is unsupported (for example `z.date()` or `z.bigint()`); `new Agent` throws the same way.

**Example:**

```ts
import { z } from "zod";
import { Tool } from "@sftinc/openrouter-agent";

const echo = new Tool({
  name: "echo",
  description: "Echo the input back to the model.",
  inputSchema: z.object({ text: z.string() }),
  execute: async ({ text }) => text,
  display: {
    title: ({ text }) => `echo("${text}")`,
  },
});
```

### `Tool.execute(args, deps)`

```ts
execute(args: Args, deps: ToolDeps): Promise<unknown>
```

Source: `src/tool/Tool.ts`.

Invoke the tool. Called by the agent loop after validating `args` against `Tool.inputSchema`. May return a string, a `ToolResult` shape, or any value (auto-wrapped as `{ content }`). Throwing or returning `{ error: string }` both signal failure to the loop. Errors thrown inside `execute` propagate to the loop, which converts them into a `tool:end` (error variant) event and a `role: "tool"` error message appended to the conversation so the model can recover. Sibling calls from the same turn may run at the same time, unless the agent sets `parallelTools: false`.

| Parameter | Type       | Required | Default | Description                                          |
| --------- | ---------- | -------- | ------- | ---------------------------------------------------- |
| `args`    | `Args`     | yes      | —       | The validated input arguments for this call.         |
| `deps`    | `ToolDeps` | yes      | —       | Loop-injected helpers — see [`ToolDeps`](#tooldeps). |

**Returns:** `Promise<unknown>` — the raw tool output (later normalized to a `ToolResult` by the loop; see [Tool result coercion](#tool-result-coercion)).

**Throws:** whatever the user-supplied `execute` function throws. The loop catches it and emits `tool:end` (error variant).

**Example:**

```ts
import { Tool, type ToolDeps } from "@sftinc/openrouter-agent";
import { z } from "zod";

const echo = new Tool({
  name: "echo",
  description: "Echo the text back.",
  inputSchema: z.object({ text: z.string() }),
  execute: async ({ text }) => text,
});

const chat = async () => ({
  content: "",
  usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
});

// Direct invocation (rare — usually the agent loop calls this for you)
const out = await echo.execute(
  { text: "hi" },
  { chat } as unknown as ToolDeps, // only chat is used here
);
```

### `Tool.toOpenRouterTool()`

```ts
toOpenRouterTool(): FunctionTool
```

Source: `src/tool/Tool.ts`.

Return the `FunctionTool` shape OpenRouter expects in the `tools` array of a completion request. The Zod schema was converted to JSON Schema in the constructor via Zod 4's built-in `z.toJSONSchema()` with the `target: "draft-7"` option.

The schema describes the arguments the model sends (`io: "input"`): a `.default()` field is optional and not listed in `required`, and a `.transform()` schema converts. Every object that does not set its own `additionalProperties` (through `.catchall()` or `z.looseObject()`) gets `additionalProperties: false`.

Returns the same object on every call; do not mutate it.

**Parameters:** none.

**Returns:** `FunctionTool` — a `function`-typed tool descriptor of the form:

```ts
{
  type: "function",
  function: {
    name: string,
    description: string,
    parameters: object, // JSON Schema (draft-7)
  }
}
```

**Throws:** nothing. The schema is built in the `Tool` constructor, which throws whatever `z.toJSONSchema()` throws if the schema is unsupported (for example `z.date()` or `z.bigint()`); `new Agent` throws the same way.

**Example:**

```ts
const wireShape = echo.toOpenRouterTool();
// {
//   type: "function",
//   function: {
//     name: "echo",
//     description: "Echo the input back to the model.",
//     parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"], ... }
//   }
// }
```

---

## `ToolConfig<Args>`

Source: `src/tool/Tool.ts`.

Construction-time configuration for a `Tool`. The generic `Args` captures the input shape derived from the Zod schema and is propagated to the `execute` callback and the `ToolDisplayHooks`.

| Field           | Type                                                       | Required | Default                  | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------- | ---------------------------------------------------------- | -------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`          | `string`                                                   | yes      | —                        | Stable identifier. Unique within an Agent's tool set. Use letters, digits, `_` and `-`, at most 64 characters (`^[A-Za-z0-9_-]{1,64}$`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `description`   | `string`                                                   | yes      | —                        | Natural-language description sent to the model.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `inputSchema`   | `z.ZodType<Args>`                                          | yes      | —                        | Zod schema for validating arguments and generating JSON Schema.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `execute`       | `(args: Args, deps: ToolDeps) => Promise<unknown>`         | yes      | —                        | The implementation. Receives validated `args` and `deps`. May return a string, an object, a `ToolResult`, or throw.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `display`       | `ToolDisplayHooks<Args>`                                   | no       | `undefined`              | Optional UI hooks (`start` / `success` / `error`) that produce display fragments for the corresponding `tool:start` and `tool:end` events.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `needsApproval` | `boolean \| ((args: Args) => boolean \| Promise<boolean>)` | no       | `undefined` (never asks) | Whether a call must be approved by the run's `approve` option before it runs. `true` asks for every call; a function gets the validated arguments and decides per call (its result is read with `Boolean`, so any truthy value asks). A function that throws or rejects fails the call with `needsApproval failed: <message>` without asking. Fail-closed: a run with no `approve` declines the call. An `Agent` used as a tool cannot require approval; its own tools are asked through the parent run's `approve`. See [`tool:approval`](./agent.md#toolapproval) and [`AgentRunOptions`](./agent.md#agentrunoptions). |

**Producers:** the user, when constructing a `Tool`.
**Consumers:** `new Tool(config)` (`src/tool/Tool.ts`).

**Example literal:**

```ts
import { z } from "zod";
import type { ToolConfig } from "@sftinc/openrouter-agent";

const cfg: ToolConfig<{ city: string }> = {
  name: "get_weather",
  description: "Fetch the current temperature for a city.",
  inputSchema: z.object({ city: z.string() }),
  execute: async ({ city }) => `It is 21°C in ${city}.`,
  display: {
    title: ({ city }) => `Weather in ${city}`,
  },
};
```

---

## `ToolDisplayHooks<Args>`

Source: `src/tool/Tool.ts`.

Optional hooks that produce per-phase `EventDisplay` fragments for a tool. The agent loop calls the relevant hook (`start`, `success`, or `error`) when emitting a `tool:start` or `tool:end` event (success or error variant) and merges the returned partial onto a base display object; `start` also feeds the `tool:approval` event. A hook's return value is merged with the display-level `title` default; if the hook omits `title`, the default is used. **If neither supplies a title, no display is emitted for that phase.** Hooks receive the arguments after schema validation (defaults applied, coercions done); when the arguments fail validation (or aren't valid JSON), no hook runs and the events carry no `display`. All hooks are synchronous and must not throw — runtime errors inside a hook are swallowed by the loop's defensive wrapper rather than aborting the run.

| Field     | Type                                                                                         | Required | Default     | Description                                                                                                                                                                                                                                               |
| --------- | -------------------------------------------------------------------------------------------- | -------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`   | `string \| ((args: Args) => string)`                                                         | no       | `undefined` | Default title for every phase. Per-phase hooks can override by returning their own `title`. A string is used verbatim; a function receives validated args.                                                                                                |
| `start`   | `(args: Args) => Partial<EventDisplay>`                                                      | no       | `undefined` | Invoked once per call, after validation and before any approval check. Return a partial `EventDisplay`; the result goes on the `tool:start` event, and also on the `tool:approval` event and the request `approve` receives when the call needs approval. |
| `success` | `(args: Args, output: unknown, metadata?: Record<string, unknown>) => Partial<EventDisplay>` | no       | `undefined` | Invoked after `execute()` resolves successfully. Receives the validated args, the normalized `content` of the result, and any tool-supplied `metadata`.                                                                                                   |
| `error`   | `(args: Args, error: unknown, metadata?: Record<string, unknown>) => Partial<EventDisplay>`  | no       | `undefined` | Invoked when `execute()` throws or returns `{ error: string }`, and when the call ends in an error without running (an approval denial, or a cancel before `execute`). Receives the validated args, the error string, and `metadata`.                     |

**Producers:** the user, on `ToolConfig.display`.
**Consumers:** the agent loop's `resolveDisplay` helper (`src/agent/loop.ts`), which calls the appropriate hook and merges its return with a default `{ title }`.

**Example literal:**

```ts
import type { ToolDisplayHooks } from "@sftinc/openrouter-agent";

const display: ToolDisplayHooks<{ city: string }> = {
  title: ({ city }) => `Weather in ${city}`,
  start: ({ city }) => ({ content: `Looking up ${city}...` }),
  success: (_args, output) => ({ content: String(output) }),
  error: (_args, err) => ({ content: `Failed: ${err}` }),
};
```

---

## `ToolDeps`

Source: `src/tool/types.ts`.

Dependencies injected into every tool's `execute()` call. The agent loop always populates every field, optional or not; `chat`, `embed`, `transcribe`, `decide`, `toolUseId` and `startedAt` are required, and a hand-built `ToolDeps` may leave out the rest. User tools can ignore them. Agents used as subagents rely on `emit` and `runId` to bubble their own events up into the parent's stream. Tools generally need only `chat` (for nested LLM calls) and `signal` (to honor cancellation).

| Field         | Type                                                                                                                                                                                           | Required | Default     | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chat`        | `(messages: Message[], options?: { client?: LLMConfig; tools?: OpenRouterTool[] }) => Promise<{ content: string \| null; usage: Usage; tool_calls?: ToolCall[]; annotations?: Annotation[] }>` | yes      | —           | One-shot LLM completion using the active agent's OpenRouter client and default model/options. Caller assembles the full `messages` array; the loop does **not** inject anything. `annotations` are returned when the model sent them (citations from server tools), and a tool call with no id gets a `call_…` id. The call is recorded as a `"tool"` `UsageLogEntry` attributed to the calling tool and folded into `Result.usage`. A provider error mid-stream rejects with `OpenRouterError` (not retried; usage still logged), with the partial response on `err.body`. |
| `embed`       | `(request: EmbedRequest) => Promise<EmbedResponse>`                                                                                                                                            | yes      | —           | Issue an embeddings call using the active agent's OpenRouter client and configured `embeddings` defaults. Usage is folded into `Result.usage` and recorded as an `"embed"` entry on `Result.usageLog`, attributed to the calling tool.                                                                                                                                                                                                                                                                                                                                      |
| `transcribe`  | `(request: TranscriptionRequest) => Promise<TranscriptionResponse>`                                                                                                                            | yes      | —           | Issue a transcription call using the active agent's OpenRouter client and configured `audio.transcriptions` defaults. Usage is folded into `Result.usage` and recorded as a `"transcribe"` entry on `Result.usageLog`, attributed to the calling tool.                                                                                                                                                                                                                                                                                                                      |
| `decide`      | `(request: DecisionsRequest) => Promise<DecisionsResponse>`                                                                                                                                    | yes      | —           | **Experimental.** Ask a Decisions model typed questions about some content, using the active agent's OpenRouter client and configured `decisions` defaults. Usage is folded into `Result.usage` and recorded as a `"decide"` entry on `Result.usageLog`, attributed to the calling tool; a call that throws records none. OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.                                                                                                                                           |
| `toolUseId`   | `string`                                                                                                                                                                                       | yes      | —           | Identifier of this call: the same value as this call's `tool:start.toolUseId`. Use it, with `startedAt`, to emit a `tool:progress` event a consumer can match to its `tool:start`. A hand-built `ToolDeps` must supply it.                                                                                                                                                                                                                                                                                                                                                  |
| `startedAt`   | `number`                                                                                                                                                                                       | yes      | —           | Wall-clock epoch ms when this call started: the same value as this call's `tool:start.startedAt`. A hand-built `ToolDeps` must supply it.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `emit`        | `(event: AgentEvent) => void`                                                                                                                                                                  | no       | `undefined` | Forward an `AgentEvent` into the parent run's event stream. Set on every call made from an `Agent` run; optional only so a tool can be tested with a hand-built `ToolDeps`. A subagent uses it to pass its own events up to the outer consumer. Events emitted after the run has ended are dropped.                                                                                                                                                                                                                                                                         |
| `signal`      | `AbortSignal`                                                                                                                                                                                  | no       | `undefined` | Abort signal tied to the current run. Aborts when the run's `signal` (`AgentRunOptions.signal`) aborts. Pass through to `fetch`, child processes, etc. The run doesn't wait for a tool that ignores it: on abort the tool is abandoned and the call ends with the tool error `"cancelled"` (a subagent is awaited instead, since it stops on the signal itself); once the run has ended, the abandoned tool's `emit` events and its `chat` / `embed` / `transcribe` / `decide` usage are dropped.                                                                           |
| `runId`       | `string`                                                                                                                                                                                       | no       | `undefined` | Identifier of the current run. Same value as the `runId` on every agent event for this run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `parentRunId` | `string`                                                                                                                                                                                       | no       | `undefined` | Identifier of the parent run when this tool is executing inside a subagent. Undefined for top-level runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `getMessages` | `() => Message[]`                                                                                                                                                                              | no       | `undefined` | Snapshot of the loop's in-memory messages at the moment of the call: prior session history, the user input, and every **completed** assistant/tool turn from this run. The assistant message currently invoking this tool is **excluded** so the snapshot is always a valid conversation forwardable to any provider (Anthropic rejects an unmatched `tool_use`). For parallel tool calls in a batch, sibling tools' results are also excluded. **The system prompt is never included.** Returns a fresh array each call; mutating it does not affect the loop.             |
| `context`     | `Record<string, unknown>`                                                                                                                                                                      | no       | `undefined` | Caller-supplied data bag passed through from `RunLoopOptions.context`. Shared by reference with sibling tools, subagents and the caller; treat it as read-only. Never sent to the LLM. `undefined` when the caller did not supply one.                                                                                                                                                                                                                                                                                                                                      |
| `openrouter`  | `OpenRouterClient`                                                                                                                                                                             | no       | `undefined` | The `OpenRouterClient` the current run resolved (the run's `openrouter`, else the agent's, else the registered one, else one built from `OPENROUTER_API_KEY`). `chat`, `embed`, `transcribe` and `decide` already go through it. A subagent runs on it unless it was built with its own `openrouter`, so a per-run client reaches every subagent. Calls made on it directly are not added to the usage log.                                                                                                                                                                 |

`chat`'s `options` sub-fields:

| Sub-field        | Type               | Required | Default     | Description                                                                                   |
| ---------------- | ------------------ | -------- | ----------- | --------------------------------------------------------------------------------------------- |
| `options.client` | `LLMConfig`        | no       | `undefined` | Override the `LLMConfig` (model, sampling params, provider routing, etc.) for just this call. |
| `options.tools`  | `OpenRouterTool[]` | no       | `undefined` | Override the OpenRouter tool list advertised on this call. Pass `[]` to forbid tool use.      |

**Producers:** the agent loop (`src/agent/loop.ts`, `runLoop`) constructs the `ToolDeps` per tool call and passes it as the second argument to `Tool.execute`.
**Consumers:** user `execute` implementations and, in particular, `Agent.execute` when an `Agent` is wrapped as a subagent tool.

**Example literal (the shape a tool sees):**

```ts
import type { ToolDeps } from "@sftinc/openrouter-agent";

const deps: ToolDeps = {
  chat: async (messages, opts) => ({
    content: "...",
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } as any,
  }),
  embed: async (request) => ({/* EmbedResponse from OpenRouter */}) as any,
  transcribe: async (request) => ({/* TranscriptionResponse */}) as any,
  decide: async (request) => ({/* DecisionsResponse */}) as any,
  toolUseId: "call_abc123",
  startedAt: Date.now(),
  signal: new AbortController().signal,
  runId: "run_abc123",
  parentRunId: undefined,
  emit: (event) => {
    /* forwarded to parent stream */
  },
  getMessages: () => [/* defensive copy, ending at the last completed turn */],
};
```

---

## `ToolResult`

Source: `src/tool/types.ts`.

Normalized tool result. Tools may return any value: a bare string, number, object, or array becomes the success payload. To signal failure, either throw (the loop catches) or return `{ error: "message" }`. `metadata` is optional and **never** sent to the model — it's for events, UI, and logs. The two arms are mutually exclusive — a result is either a success (with `content`) or a failure (with `error`), never both.

```ts
type ToolResult =
  | { content: unknown; metadata?: Record<string, unknown> }
  | { error: string; metadata?: Record<string, unknown> };
```

### Success arm

| Field      | Type                      | Required | Default     | Description                                                                                                                           |
| ---------- | ------------------------- | -------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `content`  | `unknown`                 | yes      | —           | The success payload returned to the model. Any JSON-serializable value; non-string values are JSON-stringified at the wire boundary.  |
| `metadata` | `Record<string, unknown>` | no       | `undefined` | Optional auxiliary data attached to the `tool:end` (success variant) event. **Never** included in the message sent back to the model. |

### Error arm

| Field      | Type                      | Required | Default     | Description                                                                                                                         |
| ---------- | ------------------------- | -------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `error`    | `string`                  | yes      | —           | Human-readable failure message. Forwarded to the model in the `role: "tool"` reply (prefixed with `Error: `) so it can recover.     |
| `metadata` | `Record<string, unknown>` | no       | `undefined` | Optional auxiliary data attached to the `tool:end` (error variant) event. **Never** included in the message sent back to the model. |

**Producers:** user `execute` implementations (directly or via the [coercion](#tool-result-coercion) rules), or the agent loop itself when synthesizing `{ error: "tool \"X\" is not registered with this agent" }` for unknown tools (`src/agent/loop.ts`, `executeToolCall`).
**Consumers:** the loop's `tool:end` event emitter — both success and error variants (`src/agent/loop.ts`, `executeToolCall`) — and the `buildToolResultMessage` / `buildToolErrorMessage` helpers (`src/lib/messages.ts`) that produce the `role: "tool"` message.

**Example literals:**

```ts
import type { ToolResult } from "@sftinc/openrouter-agent";

const ok: ToolResult = {
  content: { temperature: 21, units: "C" },
  metadata: { source: "openweather", cached: false },
};

const fail: ToolResult = {
  error: "Upstream timed out after 30s",
  metadata: { httpStatus: 504 },
};
```

---

## Tool result coercion

The agent loop normalizes whatever a `Tool.execute` returns into a `ToolResult` via `normalizeToolResult` (`src/agent/loop.ts`). The rules:

| Returned value                                      | Normalized to                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `string`                                            | `{ content: string }` (`src/agent/loop.ts`, `normalizeToolResult`)                               |
| `null`                                              | `{ content: null }` (falls through to the catch-all branch)                                      |
| Object with `error: string`                         | `{ error, metadata: obj.metadata }` (`src/agent/loop.ts`, `normalizeToolResult`)                 |
| Object with `content` field                         | `{ content: obj.content, metadata: obj.metadata }` (`src/agent/loop.ts`, `normalizeToolResult`)  |
| Any other object (no `error: string`, no `content`) | `{ content: rawObject }` (`src/agent/loop.ts`, `normalizeToolResult`)                            |
| Numbers, booleans, arrays, etc.                     | `{ content: rawValue }` (`src/agent/loop.ts`, `normalizeToolResult`)                             |
| Thrown error from `execute`                         | `{ error: e instanceof Error ? e.message : String(e) }` (`src/agent/loop.ts`, `executeToolCall`) |

Unknown tool name (the model invented a tool not registered with the agent) is short-circuited to `{ error: 'tool "<name>" is not registered with this agent' }` before `execute` is even called (`src/agent/loop.ts`, `executeToolCall`).

After normalization:

- **Success** — the loop builds a `role: "tool"` message via `buildToolResultMessage(toolCallId, content)` (`src/lib/messages.ts`). If `content` is a string it is sent verbatim; otherwise it is `JSON.stringify`'d (`src/lib/messages.ts`). A value JSON cannot represent (`undefined`, a function or a symbol) is sent as the string `"null"`, so the tool message always has string content. A `tool:end` event (success variant) is emitted carrying the same content plus `metadata`.
- **Error** — the loop builds a `role: "tool"` message via `buildToolErrorMessage(toolCallId, error)` whose content is `` `Error: ${error}` `` (`src/lib/messages.ts`). A `tool:end` event (error variant) is emitted carrying `error` and `metadata`. The loop then continues so the model can recover; it does not abort the run.

`metadata` is never written into the message sent back to the model; it is only attached to the corresponding `tool:end` `AgentEvent` (success or error variant).

---

## Validation

Argument validation and JSON Schema generation both run off of `Tool.inputSchema` (a `z.ZodType<Args>`):

1. **JSON Schema generation.** The `Tool` constructor calls `z.toJSONSchema(this.inputSchema, { target: "draft-7", io: "input", override })` (the `override` sets `additionalProperties: false` on objects that don't set their own, and `io: "input"` keeps `.default()` fields out of `required` and lets `.transform()` schemas convert) and embeds the result as the `function.parameters` object of the `FunctionTool` that `Tool.toOpenRouterTool()` returns and the model is shown. It is built once, in the constructor, so `new Tool` (and `new Agent`) throws for a schema with no JSON Schema form (`z.date()`, `z.bigint()`).

2. **Runtime argument validation.** The loop parses the model's `tool_call.function.arguments` (a JSON string), then validates the parsed object with `inputSchema` before invoking `execute`. A validation failure short-circuits to a `tool:end` (error variant) event and a `role: "tool"` error message; `execute` is not called.

3. **Approval check.** Only after the arguments pass validation does the loop read `needsApproval`, so a predicate gets the validated arguments (defaults applied) and the arguments approved are the ones that run. Arguments that fail validation never reach the predicate or the run's `approve`. See [`tool:approval`](./agent.md#toolapproval).

4. **No name validation in the SDK.** `Tool`'s constructor does not validate `name` or `description` (`src/tool/Tool.ts`); OpenRouter rejects malformed names server-side. Tool names should use letters, digits, `_` and `-`, at most 64 characters (`^[A-Za-z0-9_-]{1,64}$`), and be unique within a single agent's tool set.

`zod` is a peer dependency (`^4.6.6`) that your project installs, so your app and the package share one copy; the package imports it via `import { z } from "zod"`. Schemas can be any `z.ZodType<Args>`: object schemas are typical, but primitives, unions, and discriminated unions all work as long as `z.toJSONSchema` can render them under the `draft-7` target.

---

## Internal helpers

The `tool` folder itself exports no internal-only helpers — the only private member is `Tool#executeFn` (`src/tool/Tool.ts`), the user-supplied implementation stored privately so the public surface stays narrow and stable; it is reached through the public `Tool.execute(args, deps)` method.

Helpers that the tool layer collaborates with but that live elsewhere (and are **not** part of the public API) include:

- `normalizeToolResult` (`src/agent/loop.ts`) — coerces arbitrary `execute` return values into the canonical `ToolResult` shape; see [Tool result coercion](#tool-result-coercion).
- `resolveDisplay` (`src/agent/loop.ts`) — calls the appropriate `ToolDisplayHooks` phase hook and merges its return with a base `{ title }`. Swallows hook errors.
- `buildToolResultMessage(toolCallId, output)` (`src/lib/messages.ts`) — produces the `role: "tool"` message sent back to the model on success. JSON-stringifies non-string content; values JSON cannot represent (`undefined`, functions, symbols) become `"null"`.
- `buildToolErrorMessage(toolCallId, error)` (`src/lib/messages.ts`) — produces the `role: "tool"` message sent back to the model on failure, prefixed with `Error: `.

These are all internal to `src/agent/` and `src/lib/` and are deliberately not re-exported from `@sftinc/openrouter-agent`. Consumers should not depend on them.
