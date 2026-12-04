# OpenRouter Client (`src/openrouter/`)

This folder owns the package's transport layer: a thin, typed HTTP client for OpenRouter's `/chat/completions`, `/embeddings`, `/audio/transcriptions` and alpha `/alpha/decisions` endpoints, the wire-shape types that mirror OpenRouter's request/response schemas, a project-singleton registry that is the default client (an agent resolves its client per run: the run, then the agent, then the registry, then a fallback), a small SSE parser used by streaming completions, and a connection-level retry helper (`src/openrouter/retry.ts`, `withRetry`) that handles transient HTTP failures before any chunks are yielded. Higher-level concerns (the agent loop, tool execution, sessions) live elsewhere; this folder stays minimal — no queueing, no rate limiting. The retry surface (`RetryConfig`, `defaultIsRetryable`, `StreamTruncatedError`, `IdleTimeoutError`, `RetryableProviderError`) is fully shipped and exported from the package root.

The folder's own re-export surface lives in `src/openrouter/index.ts`. The package root (`src/index.ts`) re-exports a curated subset of these for external consumers; symbols that are folder-exported but not package-exported are listed under "Internal helpers" at the bottom.

## Imports

The canonical import line for external consumers is:

```ts
import {
  setOpenRouterClient,
  OpenRouterClient,
  DEFAULT_CHAT_MODEL,
  DEFAULT_EMBEDDINGS_MODEL,
  DEFAULT_TRANSCRIPTION_MODEL,
  DEFAULT_DECISIONS_MODEL,
  OpenRouterError,
  StreamTruncatedError,
  IdleTimeoutError,
  defaultIsRetryable,
  // type-only imports
  type LLMConfig,
  type OpenRouterClientOptions,
  type OpenRouterTool,
  type ServerTool,
  type CompletionsRequest,
  type CompletionsResponse,
  type RetryConfig,
  type RetryBudget,
  type CompletionChunk,
  type StreamingChoice,
  type ToolCallDelta,
  type NonStreamingChoice,
  type ErrorResponse,
  type FunctionTool,
  type EmbedRequest,
  type EmbedResponse,
  type EmbeddingsDefaults,
  type TranscriptionRequest,
  type TranscriptionResponse,
  type TranscriptionsDefaults,
  type DecisionsGuidance,
  type DecisionsRequest,
  type DecisionsImageAsset,
  type DecisionsQuestion,
  type DecisionsNoulQuestion,
  type DecisionsChoiceQuestion,
  type DecisionsScoreQuestion,
  type DecisionsBoxQuestion,
  type DecisionsAnswer,
  type DecisionsNoulAnswer,
  type DecisionsChoiceAnswer,
  type DecisionsScoreAnswer,
  type DecisionsBoxAnswer,
  type DecisionsRefusalAnswer,
  type DecisionsUrlCitationAnnotation,
  type DecisionsResponse,
  type DecisionsDefaults,
  type RequestOptions,
} from "@sftinc/openrouter-agent";
```

`StreamTruncatedError`, `IdleTimeoutError`, `defaultIsRetryable`, `RetryConfig`, and `RetryBudget` are part of the retry surface — see [Retry surface](#retry-surface) at the bottom of this page for full documentation.

All examples below assume that import path. Internal callers inside this repo import from the folder index (`./openrouter`), per the project convention in `CLAUDE.md`.

## Migration: from flat client to namespaced client

The `OpenRouterClient` surface is now organized into per-endpoint namespaces. There is no top-level `model`, `embedModel`, `temperature`, or other `LLMConfig` field on the client; every default lives under the namespace that consumes it. The hardcoded `DEFAULT_MODEL` constant has been replaced by one default per endpoint: `DEFAULT_CHAT_MODEL` and its siblings, listed in [Default models](#default-models).

| Before                                                                | After                                                                                              |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `client.complete(...)`                                                | `client.chat.create(...)`                                                                          |
| `client.completeStream(...)`                                          | `client.chat.createStream(...)`                                                                    |
| `client.embed(...)`                                                   | `client.embeddings.create(...)`                                                                    |
| _(new)_                                                               | `client.audio.transcriptions.create(...)`                                                          |
| `new OpenRouterClient({ model, temperature, max_completion_tokens })` | `new OpenRouterClient({ chat: { model, temperature, max_completion_tokens } })`                    |
| `new OpenRouterClient({ embedModel })`                                | `new OpenRouterClient({ embeddings: { model } })`                                                  |
| `import { DEFAULT_MODEL } from "@sftinc/openrouter-agent"`            | `DEFAULT_CHAT_MODEL` and its siblings, see [Default models](#default-models)                       |
| `client.llmDefaults`                                                  | `client.chat.defaults` (also `client.embeddings.defaults`, `client.audio.transcriptions.defaults`) |

---

## `setOpenRouterClient`

Register the project-wide `OpenRouterClient`. Every `Agent` run without its own `openrouter` client reads it when the run starts, so it can be called before or after the agents are built.

### Signature

```ts
function setOpenRouterClient(
  clientOrOptions: OpenRouterClient | OpenRouterClientOptions,
): OpenRouterClient;
```

Source: `src/openrouter/default.ts`.

### Parameters

| Name              | Type                                          | Required | Default | Description                                                                                                                                                             |
| ----------------- | --------------------------------------------- | -------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clientOrOptions` | `OpenRouterClient \| OpenRouterClientOptions` | yes      | —       | Either a pre-built client (used as-is) or an options object that will be passed to `new OpenRouterClient(...)`. The branch is chosen via `instanceof OpenRouterClient`. |

### Return value

The resulting `OpenRouterClient` (the same instance you passed in, or the freshly constructed one). Stored in module scope and shared across the process.

### Errors

- Throws `Error("OPENROUTER_API_KEY is not set...")` indirectly when constructing from options without an `apiKey` and without `process.env.OPENROUTER_API_KEY` (raised by the `Transport` constructor in `src/openrouter/transport.ts`).

### Behavior notes

- Calling this multiple times overwrites the previously registered client. The new client takes effect on the next run of every `Agent`, including agents built before the call; runs already started keep the client they resolved.
- A run or agent with its own `openrouter` client ignores the registry. Multi-tenant servers pass `openrouter` per run (`agent.run(input, { openrouter })`) rather than swapping the registered client.

### Example

```ts
import { setOpenRouterClient } from "@sftinc/openrouter-agent";

setOpenRouterClient({
  apiKey: process.env.OPENROUTER_API_KEY, // optional, falls back to env
  referer: "https://example.com",
  title: "my-app",
  chat: {
    max_completion_tokens: 2000,
    temperature: 0.3,
  },
});
```

See also: `OpenRouterClient`, `OpenRouterClientOptions`, `Agent`.

---

## `OpenRouterClient`

Root HTTP client for OpenRouter. A thin shell around a shared `Transport` plus four namespace classes:

- `client.chat` — `ChatNamespace` for `/chat/completions` (`create`, `createStream`).
- `client.embeddings` — `EmbeddingsNamespace` for `/embeddings` (`create`).
- `client.audio.transcriptions` — `TranscriptionsNamespace` for `/audio/transcriptions` (`create`).
- `client.decisions` — `DecisionsNamespace` for the alpha `/alpha/decisions` (`create`). Experimental: OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.

There is no top-level `model`, `embedModel`, `temperature`, etc. Every default lives under the namespace that consumes it.

### Signature

```ts
class OpenRouterClient {
  constructor(options?: OpenRouterClientOptions);

  readonly chat: ChatNamespace;
  readonly embeddings: EmbeddingsNamespace;
  readonly audio: AudioNamespace; // exposes `audio.transcriptions`
  readonly decisions: DecisionsNamespace; // experimental, alpha endpoint
  readonly retry: Required<RetryConfig>;
}

class ChatNamespace {
  get defaults(): LLMConfig;

  create(
    request: CompletionsRequest,
    signalOrOptions?: AbortSignal | RequestOptions,
  ): Promise<CompletionsResponse>;

  createStream(
    request: CompletionsRequest,
    signalOrOptions?: AbortSignal | RequestOptions,
  ): AsyncGenerator<CompletionChunk, void, void>;
}

class EmbeddingsNamespace {
  get defaults(): EmbeddingsDefaults;

  create(
    request: EmbedRequest,
    signalOrOptions?: AbortSignal | RequestOptions,
  ): Promise<EmbedResponse>;
}

class TranscriptionsNamespace {
  get defaults(): TranscriptionsDefaults;

  create(
    request: TranscriptionRequest,
    signalOrOptions?: AbortSignal | RequestOptions,
  ): Promise<TranscriptionResponse>;
}

class DecisionsNamespace {
  get defaults(): DecisionsDefaults;

  create(
    request: DecisionsRequest,
    signalOrOptions?: AbortSignal | RequestOptions,
  ): Promise<DecisionsResponse>;
}
```

Source: `src/openrouter/client.ts`, `src/openrouter/chat.ts`, `src/openrouter/embeddings.ts`, `src/openrouter/audio/transcriptions.ts`, `src/openrouter/decisions.ts`. The namespace classes are not exported; write `OpenRouterClient["decisions"]` to name one.

### Constructor parameters

| Name      | Type                      | Required | Default | Description                                                                                                                                                                                                                 |
| --------- | ------------------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `options` | `OpenRouterClientOptions` | no       | `{}`    | Transport options (`apiKey`, `referer`, `title`, `retry`) plus per-namespace defaults (`chat`, `embeddings`, `audio.transcriptions`, `decisions`). See the `OpenRouterClientOptions` section below for field-by-field docs. |

The constructor builds a single private `Transport` from `{ apiKey, referer, title, retry }` and hands it to each namespace along with that namespace's defaults. If `apiKey` is absent it falls back to `process.env.OPENROUTER_API_KEY`; if neither is set the `Transport` constructor throws.

### Properties

| Name         | Type                               | Description                                                                                                                                                                                                                                                                                                                                                                                |
| ------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `chat`       | `ChatNamespace`                    | Chat completions.                                                                                                                                                                                                                                                                                                                                                                          |
| `embeddings` | `EmbeddingsNamespace`              | Embeddings.                                                                                                                                                                                                                                                                                                                                                                                |
| `audio`      | `AudioNamespace`                   | `audio.transcriptions`.                                                                                                                                                                                                                                                                                                                                                                    |
| `decisions`  | `DecisionsNamespace`               | Decisions. Experimental: OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.                                                                                                                                                                                                                                                           |
| `retry`      | `Required<RetryConfig>` (readonly) | The resolved retry policy: `options.retry` with every unset field filled from the defaults (`maxAttempts: 3`, `initialDelayMs: 500`, `maxDelayMs: 8000`, `idleTimeoutMs: 60_000`, `isRetryable: defaultIsRetryable`). The transport retries connections with it, and an `Agent` run on this client starts from it: the agent's `retry`, then the run's, are merged on top, field by field. |

The constructor also emits `console.warn` advisories when:

- `title` is provided without `referer` — OpenRouter ignores `X-OpenRouter-Title` unless `HTTP-Referer` is also set.
- `referer` is a localhost URL but `title` is omitted — OpenRouter requires both for localhost attribution.

### Errors

- `Error("OPENROUTER_API_KEY is not set. Pass apiKey to the OpenRouterClient or set the env var.")` — thrown by the constructor when no key is available.
- `OpenRouterError` — thrown by every namespace method on any non-2xx HTTP response.
- `StreamTruncatedError` / `IdleTimeoutError` — thrown by `chat.create` and `chat.createStream` when an SSE stream truncates or stalls.

### Namespace defaults

Each namespace exposes a `defaults` getter that returns a fresh shallow copy of the per-namespace defaults supplied at construction time:

```ts
const client = new OpenRouterClient({
  chat: { model: "vendor/model", temperature: 0.5 },
  embeddings: { model: "vendor/model" },
  audio: { transcriptions: { model: "vendor/model" } },
});
console.log(client.chat.defaults); // { model: "vendor/model", temperature: 0.5 }
console.log(client.embeddings.defaults); // { model: "vendor/model" }
console.log(client.audio.transcriptions.defaults); // { model: "vendor/model" }
```

The agent loop reads `client.chat.defaults` to know which `LLMConfig` fields the client will already supply.

### Method: `chat.create`

Drains `chat.createStream` and assembles a single `CompletionsResponse`. The wire path is always streaming — both `create` and `createStream` POST `stream: true` upstream — but `create` resolves once the stream is fully drained.

#### Parameters

| Name              | Type                            | Required | Default     | Description                                                                                                                                                     |
| ----------------- | ------------------------------- | -------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request`         | `CompletionsRequest`            | yes      | —           | The completion request body. `messages` is required; everything else may be omitted to inherit defaults.                                                        |
| `signalOrOptions` | `AbortSignal \| RequestOptions` | no       | `undefined` | Cancellation/options. Bare `AbortSignal` form is supported for back-compat; the object form lets you share a `RetryBudget` and override `RetryConfig` per call. |

#### Body precedence (lowest → highest)

1. The default chat model (`DEFAULT_CHAT_MODEL`) and `options.sessionId` as `session_id`;
2. this namespace's `LLMConfig` defaults (constructor `chat` option);
3. fields on `request`;
4. `stream: true` (always forced; never overridable).

#### Returns

`Promise<CompletionsResponse>`, folded from the chunks by `assembleCompletionsResponse` (`src/openrouter/assembleCompletionsResponse.ts`).

Assembled per choice: `message.content`, `message.tool_calls`, `message.reasoning` and `message.refusal` (deltas joined), `message.reasoning_details` (fragments of one `reasoning.text`, `reasoning.summary` or `reasoning.encrypted` entry merged by `type` and `index`; other entries kept whole), `message.annotations` (every chunk's, in order), `finish_reason`, `native_finish_reason` and `error`. Assembled once per response: `usage`, `provider`, `system_fingerprint` and the top-level `error`. A field that never arrived is left out.

Not assembled: images, audio, logprobs, the `debug` echo and `openrouter_metadata`. Use `chat.createStream` to read those from the chunks.

#### Throws

`OpenRouterError` on any non-2xx response. Common codes:

- `401` — missing or invalid API key.
- `402` — out of credits.
- `429` — rate limited (check `metadata` for retry hints).
- `503` — upstream provider unavailable.

`OpenRouterError` also when the provider reports an error mid-stream, either top-level (`error`) or on a choice (`choices[i].error`). `code`, `message` and `metadata` are the provider's, and a choice that ends with `finish_reason: "error"` and no error object gets code `502`. The partial response, with whatever output arrived, is on `err.body`.

`StreamTruncatedError` if the SSE stream truncates mid-response.

#### Side effects

- One log line to stdout with the `[openrouter:stream] response:` prefix when `process.env.OPENROUTER_DEBUG` is set, written by `chat.createStream` (yellow when it has tool calls), also when a provider error then makes the call throw.

#### Retry behavior

Same connection-level retry semantics as `chat.createStream` (they share a code path). Retryable HTTP statuses (`408`, `429`, `500`, `502`, `503`, `504`, `524`, `529`) and `fetch` rejections are retried with exponential-jittered backoff under the same `RetryConfig` and shared `RetryBudget`.

#### Example

```ts
import { OpenRouterClient } from "@sftinc/openrouter-agent";

const client = new OpenRouterClient({
  chat: { temperature: 0.2 },
});

const res = await client.chat.create({
  messages: [{ role: "user", content: "Say hi." }],
});
console.log(res.choices[0]?.message.content);
```

### Method: `chat.createStream`

POSTs a chat completion with `stream: true` and yields parsed SSE `CompletionChunk` values as they arrive. One chunk near the end carries `usage`; its `choices` may be non-empty, so read `usage` from whichever chunk has it.

#### Parameters

| Name              | Type                            | Required | Default     | Description                                                                                                                                                     |
| ----------------- | ------------------------------- | -------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request`         | `CompletionsRequest`            | yes      | —           | The completion request body. `messages` is required.                                                                                                            |
| `signalOrOptions` | `AbortSignal \| RequestOptions` | no       | `undefined` | Cancellation/options. Bare `AbortSignal` form is supported for back-compat; the object form lets you share a `RetryBudget` and override `RetryConfig` per call. |

#### Body precedence (lowest → highest)

1. The default chat model (`DEFAULT_CHAT_MODEL`) and `options.sessionId` as `session_id`;
2. this namespace's `LLMConfig` defaults (constructor `chat` option);
3. fields on `request`;
4. `stream: true` (always forced; never overridable).

#### Returns

`AsyncGenerator<CompletionChunk, void, void>`. The generator returns when `[DONE]` is seen or the body closes. On early abandonment (e.g. `break` in the consumer), `response.body.cancel()` is invoked in a `finally` block to release network resources.

#### Throws

- `OpenRouterError` on non-2xx responses (thrown before any chunks are yielded).
- `StreamTruncatedError` with a `"streaming response had no body"` message when the response is OK but `response.body` is `null`.
- Re-throws any error from the SSE parser (e.g. malformed JSON in a `data:` frame).
- `StreamTruncatedError` when the SSE body ends without a `[DONE]` sentinel and without a terminal `finish_reason` and without a chunk carrying a top-level `error` (either counts as the end of the stream). The response body is cancelled when iteration ends, which frees the socket.
- `IdleTimeoutError` when no chunk arrives within the configured `idleTimeoutMs` window. The response body is cancelled when iteration ends, which frees the socket.

#### Retry behavior

When called via `Agent.run`, `chat.createStream` participates in a per-turn `RetryBudget` for **connection-level** failures: `fetch` rejections (DNS, ECONNRESET, ECONNREFUSED, ETIMEDOUT, TLS) and retryable response statuses (`408`, `429`, `500`, `502`, `503`, `504`, `524`, `529`). Each retry honors `Retry-After` (capped at the configured `maxDelayMs`) and uses exponential backoff with full jitter. Stream-level failures (`StreamTruncatedError`, `IdleTimeoutError`, mid-stream provider errors) are retried by the loop layer, not by `chat.createStream` — see [agent.md `Retry behavior`](./agent.md#retry-behavior). The same budget is shared across both layers; budgets do **not** compound.

Direct callers of `chat.createStream` (without `Agent`) get connection-level retries with the default `RetryConfig`. To opt out, construct the client with `{ retry: { maxAttempts: 1 } }`.

#### Side effects

- When `process.env.OPENROUTER_DEBUG` is set, every chunk is captured and reassembled, then logged once the stream ends. That includes a stream that ends without `[DONE]` after a terminal `finish_reason`; a stream that throws mid-way is not logged.

#### Example

```ts
import { OpenRouterClient } from "@sftinc/openrouter-agent";

const client = new OpenRouterClient();

for await (const chunk of client.chat.createStream({
  messages: [{ role: "user", content: "Stream this." }],
})) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
}
```

See also: `OpenRouterError`, `CompletionsRequest`, `CompletionsResponse`, `CompletionChunk`, `parseSseStream`.

### Method: `embeddings.create`

POSTs a non-streaming embeddings request to `https://openrouter.ai/api/v1/embeddings` and resolves to a parsed `EmbedResponse`.

#### Parameters

| Name              | Type                            | Required | Default     | Description                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | ------------------------------- | -------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request`         | `EmbedRequest`                  | yes      | —           | The embed request body. `input` is required. Every request field is sent, including ones the type does not name. `model` falls back to `EmbeddingsDefaults.model`, then to the default embeddings model; `dimensions`, `encoding_format`, `input_type`, `user` and `provider` each fall back to the same field of `EmbeddingsDefaults`. A field set to `undefined` is not sent. |
| `signalOrOptions` | `AbortSignal \| RequestOptions` | no       | `undefined` | Cancellation/options. Bare `AbortSignal` is supported for back-compat.                                                                                                                                                                                                                                                                                                          |

#### Model precedence (lowest → highest)

1. The default embeddings model (`DEFAULT_EMBEDDINGS_MODEL`);
2. `EmbeddingsDefaults.model` (constructor `embeddings` option);
3. `request.model` per call.

#### Returns

`Promise<EmbedResponse>`.

#### Throws

- `OpenRouterError` — on any non-2xx response after retries. Common codes: `400` (bad input/dimensions unsupported), `401` (auth), `402` (credits), `429` (rate limited), `503` (provider down).
- `OpenRouterError` — on a `200` response whose body carries an `error` object. `code`, `message` and `metadata` come from that object and `body` is the parsed response. This case is not retried.

#### Side effects

- Logs the parsed response to stdout with the `[openrouter:embed] response:` prefix when `process.env.OPENROUTER_DEBUG` is set. Embedding vectors are redacted to `<N dims omitted>` to keep logs readable.

#### Retry behavior

Same connection-level retry semantics as `chat.create` / `chat.createStream`. The 2xx JSON parse stays outside the retry loop so a successful embedding is never re-charged.

#### Example

```ts
import { OpenRouterClient } from "@sftinc/openrouter-agent";

const client = new OpenRouterClient({
  apiKey: process.env.OPENROUTER_API_KEY,
});

const res = await client.embeddings.create({
  input: ["hello", "world"],
  dimensions: 1536,
});

const vectors = res.data.map((d) => d.embedding as number[]);
```

See also: `EmbedRequest`, `EmbedResponse`, `EmbeddingsDefaults`, `OpenRouterError`, `RequestOptions`.

### Method: `decisions.create`

> **Alpha.** OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release. Every Decisions symbol is `@experimental`.

POSTs a Decisions request to `https://openrouter.ai/api/alpha/decisions` and resolves to a parsed `DecisionsResponse`. A Decisions model answers typed questions (`noul`, `choice`, `score`, `box`) about the content in `state`, one typed answer per question.

Decisions models are listed at `https://openrouter.ai/api/v1/models?output_modalities=decisions`; the default `/models` listing hides them.

#### Parameters

| Name              | Type                            | Required | Default     | Description                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------- | -------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request`         | `DecisionsRequest`              | yes      | —           | The Decisions request body. `state` and `questions` are required. Every request field is sent, including ones the type does not name. `model` falls back to `DecisionsDefaults.model`, then to the default decisions model; `provider` and `user` each fall back to the same field of `DecisionsDefaults`. A field set to `undefined` is not sent. |
| `signalOrOptions` | `AbortSignal \| RequestOptions` | no       | `undefined` | Cancellation/options. Bare `AbortSignal` is supported for back-compat. `sessionId` is ignored; set `session_id` on the request instead.                                                                                                                                                                                                            |

#### Model precedence (lowest → highest)

1. The default decisions model (`DEFAULT_DECISIONS_MODEL`);
2. `DecisionsDefaults.model` (constructor `decisions` option);
3. `request.model` per call.

#### Returns

`Promise<DecisionsResponse>`: one answer per question, under the question's key. A `refusal` answer means the provider declined that question; it is returned as data, not thrown, and the other answers stand.

#### Throws

- `OpenRouterError` — on any non-2xx response after retries. A `400` for a question type, media part or asset reference the endpoint cannot serve (for example a `box` question on a provider other than TypeSafe Jev) comes back before anything is sent upstream and is not retried by the default `isRetryable`.
- `OpenRouterError` — on a `200` response whose body carries an `error` object. `code`, `message` and `metadata` come from that object and `body` is the parsed response. This case is not retried.
- An `AbortError` when the signal aborts (or the signal's own `reason`, when it was aborted with one).

#### Side effects

- Logs the parsed response to stdout with the `[openrouter:decide] response:` prefix when `process.env.OPENROUTER_DEBUG` is set. The request is never logged, so `state` and `assets` stay out of the logs.

#### Retry behavior

Same connection-level retry semantics as the other namespace methods. The 2xx JSON parse stays outside the retry loop so a successful request is never re-charged.

#### Example

```ts
import { OpenRouterClient } from "@sftinc/openrouter-agent";

const client = new OpenRouterClient();

const res = await client.decisions.create({
  state: { ticket: "My checkout page shows a blank screen after I click Pay." },
  questions: {
    is_bug: { type: "noul", instructions: "Is the customer reporting a software defect?" },
    team: {
      type: "choice",
      instructions: "Which team should own this ticket?",
      criteria: {
        frontend: "Rendering or layout issues.",
        payments: "Checkout or billing issues.",
      },
    },
  },
});

const team = res.answers.team;
if (team?.type === "choice") console.log(team.choice, team.probabilities);
```

See also: `DecisionsRequest`, `DecisionsResponse`, `DecisionsDefaults`, `OpenRouterError`, `RequestOptions`.

### Method: `audio.transcriptions.create`

POSTs a transcription request to `https://openrouter.ai/api/v1/audio/transcriptions` and resolves to a parsed `TranscriptionResponse`.

#### Parameters

| Name              | Type                            | Required | Default     | Description                                                                                                                                                                                                                                                                    |
| ----------------- | ------------------------------- | -------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `request`         | `TranscriptionRequest`          | yes      | —           | The transcription request body. Every field is sent as given. `input_audio` is required (`{ data: <base64>, format }` or `{ url }`). `model`, `language`, `temperature` and `provider` fall back to `TranscriptionsDefaults`; `model` then to the default transcription model. |
| `signalOrOptions` | `AbortSignal \| RequestOptions` | no       | `undefined` | Cancellation/options. Bare `AbortSignal` is supported for back-compat.                                                                                                                                                                                                         |

#### Model precedence (lowest → highest)

1. The default transcription model (`DEFAULT_TRANSCRIPTION_MODEL`);
2. `TranscriptionsDefaults.model` (constructor `audio.transcriptions` option);
3. `request.model` per call.

#### Returns

`Promise<TranscriptionResponse>`.

#### Throws

- `OpenRouterError` — on any non-2xx response after retries.
- `OpenRouterError` — on a `200` response whose body carries an `error` object. `code`, `message` and `metadata` come from that object and `body` is the parsed response. This case is not retried.

#### Side effects

- When `process.env.OPENROUTER_DEBUG` is set, logs request metadata (model, format, language, temperature, provider) and the parsed response. The base64 audio payload is **never** logged.

#### Retry behavior

Same connection-level retry semantics as the other namespace methods.

#### Example

```ts
import fs from "node:fs/promises";
import { OpenRouterClient } from "@sftinc/openrouter-agent";

const client = new OpenRouterClient({
  apiKey: process.env.OPENROUTER_API_KEY,
  audio: { transcriptions: { language: "en" } },
});

const audio = await fs.readFile("voice.wav");
const res = await client.audio.transcriptions.create({
  input_audio: { data: audio.toString("base64"), format: "wav" },
});
console.log(res.text);
```

See also: `TranscriptionRequest`, `TranscriptionResponse`, `TranscriptionsDefaults`, `OpenRouterError`, `RequestOptions`.

---

## `OpenRouterError`

Typed error thrown by the client on any non-2xx response. Extends `Error`.

### Signature

```ts
class OpenRouterError extends Error {
  readonly name: "OpenRouterError";
  readonly code: number;
  readonly body?: unknown;
  readonly metadata?: Record<string, unknown>;
  readonly retryAfterMs?: number;

  constructor(params: {
    code: number;
    message: string;
    body?: unknown;
    metadata?: Record<string, unknown>;
    retryAfterMs?: number;
  });
}
```

Source: `src/openrouter/errors.ts`. The `retryAfterMs` field is parsed from the `Retry-After` response header (HTTP-date or seconds form). Used by the retry helper as a lower bound on the next backoff delay.

### Constructor parameters

| Name                  | Type                      | Required | Default     | Description                                                                                                                                                                                                             |
| --------------------- | ------------------------- | -------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `params.code`         | `number`                  | yes      | —           | HTTP status code that triggered the error.                                                                                                                                                                              |
| `params.message`      | `string`                  | yes      | —           | Human-readable message; becomes `Error.message`. The client prefers `body.error.message` from the response when available, falling back to `"HTTP {status}"` (extracted in `src/openrouter/transport.ts`, `Transport`). |
| `params.body`         | `unknown`                 | no       | `undefined` | Parsed JSON body of the error response, or `undefined` if the body was not JSON.                                                                                                                                        |
| `params.metadata`     | `Record<string, unknown>` | no       | `undefined` | Provider-specific extra detail, extracted from `body.error.metadata`.                                                                                                                                                   |
| `params.retryAfterMs` | `number`                  | no       | `undefined` | Parsed `Retry-After` response header in milliseconds. Used as a lower bound for retry backoff.                                                                                                                          |

### Common codes

| Code  | Meaning                                           |
| ----- | ------------------------------------------------- |
| `401` | Missing or invalid API key.                       |
| `402` | Out of credits.                                   |
| `429` | Rate limited; inspect `metadata` for retry hints. |
| `503` | Upstream provider unavailable.                    |

### Example

```ts
import { OpenRouterError } from "@sftinc/openrouter-agent";

try {
  await client.chat.create({ messages });
} catch (err) {
  if (err instanceof OpenRouterError) {
    if (err.code === 429) console.warn("rate limited", err.metadata);
    else throw err;
  }
}
```

See also: `OpenRouterClient`, `ErrorResponse`.

---

## `OpenRouterClientOptions`

Constructor argument for `OpenRouterClient`. Top-level fields are transport-shared (`apiKey`, `referer`, `title`, `retry`); per-modality defaults live under `chat`, `embeddings`, `audio.transcriptions` and `decisions`. There are no top-level `LLMConfig` fields — every LLM knob lives under `chat`. Source: `src/openrouter/client.ts`.

### Fields

| Field        | Type                                          | Required | Default                          | Description                                                                                                                                                                                                                                                                                |
| ------------ | --------------------------------------------- | -------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apiKey`     | `string`                                      | no       | `process.env.OPENROUTER_API_KEY` | OpenRouter API key. The `Transport` constructor throws if neither this nor the env var is set.                                                                                                                                                                                             |
| `referer`    | `string`                                      | no       | `undefined`                      | Referer URL, sent as the `HTTP-Referer` header for OpenRouter rankings/attribution.                                                                                                                                                                                                        |
| `title`      | `string`                                      | no       | `undefined`                      | Human-readable site/app name, sent as the `X-OpenRouter-Title` header. OpenRouter ignores it unless `referer` is also set; the constructor warns on mismatched configurations (including localhost referers without a title).                                                              |
| `retry`      | `RetryConfig`                                 | no       | built-in defaults                | Retry policy shared across all namespaces. See [Retry surface](#retry-surface).                                                                                                                                                                                                            |
| `chat`       | `LLMConfig`                                   | no       | `{}`                             | Per-call defaults for `client.chat.create` / `client.chat.createStream`. Every `LLMConfig` field (`model`, `temperature`, `max_completion_tokens`, `top_p`, `reasoning`, `response_format`, …) is valid here. Falls back to the default chat model when `model` is omitted at every layer. |
| `embeddings` | `EmbeddingsDefaults`                          | no       | `{}`                             | Per-call defaults for `client.embeddings.create`. Falls back to the default embeddings model when `model` is omitted at every layer.                                                                                                                                                       |
| `audio`      | `{ transcriptions?: TranscriptionsDefaults }` | no       | `{}`                             | Container for audio sub-namespace defaults. `audio.transcriptions` falls back to the default transcription model when `model` is omitted at every layer.                                                                                                                                   |
| `decisions`  | `DecisionsDefaults`                           | no       | `{}`                             | Per-call defaults for `client.decisions.create`. Falls back to the default decisions model when `model` is omitted at every layer. Experimental: OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.                                   |

### Example

```ts
const options: OpenRouterClientOptions = {
  apiKey: process.env.OPENROUTER_API_KEY,
  referer: "https://example.com",
  title: "my-app",
  chat: {
    model: "vendor/model",
    max_completion_tokens: 2000,
    temperature: 0.3,
    reasoning: { effort: "low" },
  },
  embeddings: {
    model: "vendor/model",
    dimensions: 1536,
  },
  audio: {
    transcriptions: { model: "vendor/model", language: "en" },
  },
};
```

See also: `LLMConfig`, `EmbeddingsDefaults`, `TranscriptionsDefaults`, `OpenRouterClient`, `setOpenRouterClient`.

---

## Default models

A call that names no model, at any layer, uses one of these. Each is a `string` constant exported from the package root. It is the default now and may change in a minor release; pin a model in the client's defaults when you need a stable one.

| Constant                      | Id                              | Used by                            | Source                     |
| ----------------------------- | ------------------------------- | ---------------------------------- | -------------------------- |
| `DEFAULT_CHAT_MODEL`          | `openai/gpt-6.1-terra`          | `chat.create`, `chat.createStream` | `src/openrouter/models.ts` |
| `DEFAULT_EMBEDDINGS_MODEL`    | `openai/text-embedding-3-small` | `embeddings.create`                | `src/openrouter/models.ts` |
| `DEFAULT_TRANSCRIPTION_MODEL` | `openai/gpt-transcribe`         | `audio.transcriptions.create`      | `src/openrouter/models.ts` |
| `DEFAULT_DECISIONS_MODEL`     | `typesafe/jev-1.14`             | `decisions.create` (experimental)  | `src/openrouter/models.ts` |

To change a default, edit `src/openrouter/models.ts`, edit this table, and update the test fixtures that name the old id (the failing tests list them).

Look each family up at:

- chat: `https://openrouter.ai/api/v1/models`
- embeddings: `https://openrouter.ai/api/v1/embeddings/models`
- transcription: `https://openrouter.ai/api/v1/audio/transcriptions/models`
- decisions: `https://openrouter.ai/api/v1/models?output_modalities=decisions` (the default `/models` listing hides them)

---

## `LLMConfig`

The canonical "knobs" shape — every wire-body field except `messages` and `tools`. Used as the override unit at three layers: client defaults, agent defaults, and per-call overrides (later layers win; a field set to `undefined` is skipped and does not override an earlier layer). Source: `LLMConfig` in `src/openrouter/types.ts`.

`LLMConfig` has an index signature, so any other request field (for example `stop_server_tools_when` or `some_new_field`) compiles and is sent unchanged. The library only spreads it into the body and reads nothing from it, so a typo compiles too, and the index signature cannot widen a field that is typed below.

### Fields

| Field                   | Type                                                                                                                                                                                                                                                                                                                                                         | Required | Default                            | Description                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`                 | `string`                                                                                                                                                                                                                                                                                                                                                     | no       | the default chat model             | Chat model slug. Falls back through every layer (request → namespace defaults → the default chat model).                                                                                                                                                                                                                                                                                                                     |
| `max_completion_tokens` | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | provider default                   | Hard cap on completion tokens, reasoning tokens included.                                                                                                                                                                                                                                                                                                                                                                    |
| `temperature`           | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | provider default (typically `1.0`) | Sampling temperature, range `[0, 2]`. Higher = more random.                                                                                                                                                                                                                                                                                                                                                                  |
| `top_p`                 | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | provider default (typically `1.0`) | Nucleus sampling cutoff, range `(0, 1]`.                                                                                                                                                                                                                                                                                                                                                                                     |
| `top_k`                 | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | provider default                   | Top-k cutoff. Silently ignored on OpenAI models.                                                                                                                                                                                                                                                                                                                                                                             |
| `min_p`                 | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | provider default                   | Minimum token-probability cutoff. Not supported on OpenAI models.                                                                                                                                                                                                                                                                                                                                                            |
| `top_a`                 | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | provider default                   | Alternative top-k/top-p hybrid. Not supported on OpenAI models.                                                                                                                                                                                                                                                                                                                                                              |
| `frequency_penalty`     | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | `0`                                | Per-token-frequency penalty, range `[-2, 2]`. Positive discourages repetition.                                                                                                                                                                                                                                                                                                                                               |
| `presence_penalty`      | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | `0`                                | Per-token-presence penalty, range `[-2, 2]`. Positive discourages already-seen tokens.                                                                                                                                                                                                                                                                                                                                       |
| `repetition_penalty`    | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | `1.0`                              | Multiplicative repetition penalty, range `(0, 2]`. Above `1.0` discourages repetition.                                                                                                                                                                                                                                                                                                                                       |
| `seed`                  | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | none                               | RNG seed for deterministic sampling. Provider support is best-effort.                                                                                                                                                                                                                                                                                                                                                        |
| `stop`                  | `string \| string[]`                                                                                                                                                                                                                                                                                                                                         | no       | none                               | Stop string(s). The first match terminates the response and is excluded from output.                                                                                                                                                                                                                                                                                                                                         |
| `logit_bias`            | `Record<number, number>`                                                                                                                                                                                                                                                                                                                                     | no       | none                               | Per-token-id bias map; values in `[-100, 100]` added to logits pre-softmax.                                                                                                                                                                                                                                                                                                                                                  |
| `top_logprobs`          | `number`                                                                                                                                                                                                                                                                                                                                                     | no       | none                               | If set, return top-N alternative tokens per position. Max `20`.                                                                                                                                                                                                                                                                                                                                                              |
| `parallel_tool_calls`   | `boolean`                                                                                                                                                                                                                                                                                                                                                    | no       | provider default                   | Whether the model may emit several tool calls in one response.                                                                                                                                                                                                                                                                                                                                                               |
| `session_id`            | `string`                                                                                                                                                                                                                                                                                                                                                     | no       | none                               | Sent to OpenRouter as its sticky-routing key: requests that share it go to the same provider, which helps prompt-cache hits. An `Agent` run sends its `sessionId` (at most 256 characters) or its `runId` unless a `client` layer or the client's chat defaults set it.                                                                                                                                                      |
| `cache_control`         | `CacheControl`                                                                                                                                                                                                                                                                                                                                               | no       | none                               | Top-level automatic prompt caching for the whole request. Provider support varies. See [`cache` and prompt caching](./agent.md#cache-and-prompt-caching).                                                                                                                                                                                                                                                                    |
| `response_format`       | `{ type: "text" } \| { type: "json_object" } \| { type: "python" } \| { type: "grammar"; grammar: string } \| { type: "json_schema"; json_schema: { name: string; description?: string; strict?: boolean; schema: object } }`                                                                                                                                | no       | none                               | Force structured output. `json_object` is loose; `json_schema` validates against a JSON Schema with optional `strict` mode; `grammar` and `python` are for providers that support them.                                                                                                                                                                                                                                      |
| `tool_choice`           | `"none" \| "auto" \| "required" \| { type: "function"; function: { name: string } } \| { type: \`openrouter:${string}\` }`                                                                                                                                                                                                                                   | no       | `"auto"` when tools are present    | How the model picks a tool. `"none"` disables tool-calling for this turn; `"required"` forces some tool call; the function object forces a specific function; the `openrouter:` form selects a server tool. Some models reject a forced choice with a 400.                                                                                                                                                                   |
| `prediction`            | `{ type: "content"; content: string \| { type: "text"; text: string }[] } \| null`                                                                                                                                                                                                                                                                           | no       | none                               | Expected response prefix (predicted outputs) for latency optimization. `null` clears it. Ignored where unsupported.                                                                                                                                                                                                                                                                                                          |
| `reasoning`             | `{ effort?: "max" \| "xhigh" \| "high" \| "medium" \| "low" \| "minimal" \| "none" \| string \| null; max_tokens?: number \| null; enabled?: boolean; exclude?: boolean; summary?: "auto" \| "concise" \| "detailed" \| string \| null; context?: "auto" \| "all_turns" \| "current_turn" \| string \| null; mode?: "standard" \| "pro" \| string \| null }` | no       | enabled on capable models          | Reasoning controls. `effort` is a budget knob and OpenRouter maps an unsupported level to the nearest supported one. `max_tokens` caps reasoning tokens. `enabled: false` disables reasoning; some models reject that with a 400. `exclude: true` keeps the reasoning out of the response. `summary`, `context` and `mode` choose the summary detail, which turns' reasoning the model sees again, and standard or pro mode. |
| `user`                  | `string`                                                                                                                                                                                                                                                                                                                                                     | no       | none                               | Stable end-user identifier for OpenRouter attribution and abuse monitoring.                                                                                                                                                                                                                                                                                                                                                  |
| `models`                | `string[]`                                                                                                                                                                                                                                                                                                                                                   | no       | none                               | Fallback models tried in order when a request fails; nothing else is needed.                                                                                                                                                                                                                                                                                                                                                 |
| `provider`              | `Record<string, unknown>`                                                                                                                                                                                                                                                                                                                                    | no       | none                               | Provider-routing constraints. Common keys: `allow_fallbacks`, `require_parameters`, `data_collection`, `order`, `sort`. Pass-through so future keys do not require a type bump.                                                                                                                                                                                                                                              |
| `plugins`               | `Array<{ id: string; [key: string]: unknown }>`                                                                                                                                                                                                                                                                                                              | no       | none                               | Plugin pipeline. Each entry has a required `id` plus plugin-specific fields. `response-healing` never applies here because this client always streams. For web search use the `openrouter:web_search` server tool, not a plugin.                                                                                                                                                                                             |
| `debug`                 | `{ echo_upstream_body?: boolean }`                                                                                                                                                                                                                                                                                                                           | no       | none                               | Debug flags. `echo_upstream_body: true` makes OpenRouter echo back the transformed upstream request body for inspection.                                                                                                                                                                                                                                                                                                     |

### Example

```ts
const cfg: LLMConfig = {
  model: "vendor/model",
  max_completion_tokens: 4000,
  temperature: 0.2,
  reasoning: { effort: "medium" },
  response_format: {
    type: "json_schema",
    json_schema: {
      name: "Person",
      strict: true,
      schema: {
        type: "object",
        properties: { name: { type: "string" }, age: { type: "number" } },
        required: ["name", "age"],
        additionalProperties: false,
      },
    },
  },
};
```

See also: `CompletionsRequest`, `OpenRouterClientOptions`, `CacheControl`.

### `CacheControl`

```ts
type CacheControl = { type: "ephemeral"; ttl?: "5m" | "1h" | (string & {}) };
```

Prompt-cache marker. `ttl` picks how long the cached prefix lives: `"5m"` (the provider default) or `"1h"`. Other strings pass through for lifetimes OpenRouter adds later. Used by `LLMConfig.cache_control` and by `AgentConfig.cache`.

---

## `OpenRouterTool`

Discriminated union of tool declarations sent to the model. Source: `src/openrouter/types.ts`.

```ts
type OpenRouterTool = FunctionTool | ServerTool;
```

Application code that uses the high-level `Tool` class never builds these by hand — the `Agent` advertises tools by serializing each registered `Tool` into a `FunctionTool`. Build these manually only for OpenRouter-hosted server tools or when bypassing the `Agent`.

### Variant: `FunctionTool` (client-side function tool)

| Field                  | Type         | Required | Default | Description                                                                                                                                                  |
| ---------------------- | ------------ | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `type`                 | `"function"` | yes      | —       | Discriminator.                                                                                                                                               |
| `function.name`        | `string`     | yes      | —       | Name the model uses to invoke this tool. Must be unique within a request. Use letters, digits, `_` and `-`, at most 64 characters (`^[A-Za-z0-9_-]{1,64}$`). |
| `function.description` | `string`     | yes      | —       | Natural-language description shown to the model.                                                                                                             |
| `function.parameters`  | `object`     | yes      | —       | JSON Schema (subset) describing arguments. The model emits `arguments` as a JSON string conforming to this schema.                                           |

### Variant: `ServerTool` (server-side, OpenRouter-hosted)

OpenRouter runs the tool and sends no `tool_calls` for it, so your code never executes it. The `openrouter:` prefix keeps it apart from a `FunctionTool`. `parameters` is passed through untouched, so any option the tool accepts can be set.

| Field        | Type                         | Required | Default | Description                                                                                                                                                                 |
| ------------ | ---------------------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`       | `` `openrouter:${string}` `` | yes      | —       | The tool id, for example `"openrouter:datetime"` or `"openrouter:web_search"`.                                                                                              |
| `parameters` | `Record<string, unknown>`    | no       | omitted | Tool configuration, sent to OpenRouter as given. For `openrouter:web_search`, `user_location` is a flat object: `{ type: "approximate", country, city, region, timezone }`. |

### Example

```ts
const tools: OpenRouterTool[] = [
  {
    type: "function",
    function: {
      name: "get_weather",
      description: "Look up current weather for a city.",
      parameters: {
        type: "object",
        properties: { city: { type: "string" } },
        required: ["city"],
      },
    },
  },
  { type: "openrouter:datetime", parameters: { timezone: "America/New_York" } },
  {
    type: "openrouter:web_search",
    parameters: {
      max_results: 5,
      user_location: { type: "approximate", country: "US", city: "Brooklyn" },
    },
  },
];
```

See also: `Tool` (the high-level wrapper), `CompletionsRequest`, `Annotation`.

---

## `CompletionsRequest`

Body POSTed to `/chat/completions`. Extends `LLMConfig` with the two fields the agent loop owns: `messages` (the conversation) and `tools` (the registry). Source: `src/openrouter/types.ts`.

### Fields

| Field                   | Type               | Required | Default                  | Description                                                                                                                                                                                                                    |
| ----------------------- | ------------------ | -------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `messages`              | `Message[]`        | yes      | —                        | Full conversation history including the current turn.                                                                                                                                                                          |
| `tools`                 | `OpenRouterTool[]` | no       | none                     | Tools available to the model on this turn.                                                                                                                                                                                     |
| `stream`                | `boolean`          | no       | client-method-controlled | Whether to stream via SSE. Both `client.chat.create` and `client.chat.createStream` hardcode `stream: true` upstream; `create` simply drains the stream and returns one assembled response. Callers normally leave this unset. |
| …all `LLMConfig` fields | see `LLMConfig`    | no       | —                        | Per-call overrides for any LLM knob.                                                                                                                                                                                           |

### Example

```ts
const req: CompletionsRequest = {
  model: "vendor/model",
  messages: [
    { role: "system", content: "You are concise." },
    { role: "user", content: "What is 2+2?" },
  ],
  temperature: 0,
};
```

See also: `LLMConfig`, `Message`, `OpenRouterTool`, `OpenRouterClient` (`chat.create`).

---

## `CompletionsResponse`

Full non-streaming response from `/chat/completions`. Returned by `client.chat.create`. Source: `src/openrouter/types.ts`.

### Fields

| Field                | Type                   | Required | Default | Description                                                                                                                                                                                                                                 |
| -------------------- | ---------------------- | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                 | `string`               | yes      | —       | Server-assigned generation id. Use to look up the generation in OpenRouter logs.                                                                                                                                                            |
| `choices`            | `NonStreamingChoice[]` | yes      | —       | One entry per `n` (default `n=1`).                                                                                                                                                                                                          |
| `created`            | `number`               | yes      | —       | Unix epoch (seconds) when the response was created.                                                                                                                                                                                         |
| `model`              | `string`               | yes      | —       | The model that actually served the request (may differ from the requested slug after fallback).                                                                                                                                             |
| `object`             | `"chat.completion"`    | yes      | —       | Object discriminator.                                                                                                                                                                                                                       |
| `system_fingerprint` | `string`               | no       | —       | Provider fingerprint (OpenAI-style). Absent on most non-OpenAI models.                                                                                                                                                                      |
| `usage`              | `Usage`                | no       | —       | Token usage and (optionally) cost. Populated when the provider reports it.                                                                                                                                                                  |
| `provider`           | `string`               | no       | —       | Upstream provider that served the response (e.g. `"OpenAI"`, `"Anthropic"`). Forwarded verbatim by OpenRouter.                                                                                                                              |
| `error`              | `ErrorResponse`        | no       | —       | Top-level error reported during the response (e.g. server-tool failure mid-stream). Distinct from per-choice `NonStreamingChoice.error` — surfaces errors not tied to a specific choice. Latest error wins when multiple chunks report one. |

### `NonStreamingChoice`

| Field                       | Type                | Required | Default | Description                                                                                        |
| --------------------------- | ------------------- | -------- | ------- | -------------------------------------------------------------------------------------------------- |
| `finish_reason`             | `string \| null`    | yes      | —       | Normalized finish reason (`"stop"`, `"length"`, `"tool_calls"`, `"content_filter"`, `"error"`, …). |
| `native_finish_reason`      | `string \| null`    | yes      | —       | Provider-specific raw finish reason (unmapped). Useful for debugging.                              |
| `message.content`           | `string \| null`    | yes      | —       | Free-form text. May be `null` if the turn produced only tool calls.                                |
| `message.role`              | `string`            | yes      | —       | Producer role — typically `"assistant"`.                                                           |
| `message.tool_calls`        | `ToolCall[]`        | no       | —       | Tool calls the model emitted, if any.                                                              |
| `message.reasoning`         | `string \| null`    | no       | —       | Plain-text reasoning the model produced before its reply.                                          |
| `message.reasoning_details` | `ReasoningDetail[]` | no       | —       | Structured reasoning entries. Send them back unchanged on later turns.                             |
| `message.refusal`           | `string \| null`    | no       | —       | Refusal message when the model declined to answer.                                                 |
| `message.annotations`       | `Annotation[]`      | no       | —       | Annotations such as URL citations from server tools.                                               |
| `error`                     | `ErrorResponse`     | no       | —       | Populated when `finish_reason === "error"`.                                                        |

### Example

```ts
const res: CompletionsResponse = await client.chat.create({ messages });
const text = res.choices[0]?.message.content ?? "";
const usage = res.usage; // { prompt_tokens, completion_tokens, total_tokens, ... }
```

See also: `CompletionsRequest`, `NonStreamingChoice`, `Annotation`, `Usage`.

---

## `EmbedRequest`

Body POSTed to `/embeddings`. Every field is sent as given, and the type has an index signature, so a field the type does not name compiles and is sent too. `model` is optional because it falls back through `EmbeddingsDefaults.model` and then to the default embeddings model. Source: `src/openrouter/embeddings.ts` (`EmbedRequest`).

### Fields

| Field             | Type                                                                                           | Required | Default                                                       | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `model`           | `string`                                                                                       | no       | `EmbeddingsDefaults.model`, then the default embeddings model | Embedding model id.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `input`           | `string \| string[] \| string[][] \| number[] \| number[][] \| Array<{ content: Array<...> }>` | yes      | —                                                             | What to embed. A string or strings; `string[][]` (each inner array is the chunks of one document); token ids (`number[]`, `number[][]`); or multimodal inputs, each `{ content: [...] }` holding `{ type: "text"; text }`, `{ type: "image_url"; image_url: { url } }`, `{ type: "input_audio"; input_audio: { data; format? } }`, `{ type: "input_video"; input_video: { data; format? } }` or `{ type: "input_file"; input_file: { data; format? } }` parts. Which shapes work depends on the model. |
| `dimensions`      | `number`                                                                                       | no       | provider default                                              | Output dimensionality. Rejected by models that do not support it.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `encoding_format` | `"float" \| "base64" \| string`                                                                | no       | `"float"`                                                     | `"base64"` returns each vector as a base64 string. Open enum: other strings are sent unchanged.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `input_type`      | `string`                                                                                       | no       | none                                                          | Provider-specific classification (e.g. Cohere `"search_query"`/`"search_document"`/`"classification"`/`"clustering"`, Voyage `"query"`/`"document"`). Open-typed deliberately.                                                                                                                                                                                                                                                                                                                         |
| `user`            | `string`                                                                                       | no       | none                                                          | End-user identifier. OpenRouter uses it; it is never sent to the provider.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `provider`        | `Record<string, unknown>`                                                                      | no       | `EmbeddingsDefaults.provider`                                 | Provider routing preferences (`order`, `only`, `ignore`, `allow_fallbacks`, ...). Sent unchanged.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `session_id`      | `string`                                                                                       | no       | none                                                          | Session identifier for grouping requests. Sent unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `trace`           | `Record<string, unknown>`                                                                      | no       | none                                                          | Tracing metadata. Sent unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `[key: string]`   | `unknown`                                                                                      | no       | —                                                             | Any other field is sent unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### Example

```ts
const req: EmbedRequest = {
  model: "vendor/model",
  input: ["a", "b"],
  dimensions: 1536,
};
```

See also: `OpenRouterClient` (`embeddings.create`), `EmbedResponse`, `EmbeddingsDefaults`.

---

## `EmbedResponse`

Parsed response from `client.embeddings.create`. Faithful to the OpenRouter (OpenAI-compatible) embeddings response — `cost` and `prompt_tokens_details` are inconsistently populated and so are typed as optional, mirroring how `CompletionsResponse` handles partial provider support. Source: `src/openrouter/embeddings.ts` (`EmbedResponse`).

### Fields

| Field                         | Type                                                                           | Required | Default | Description                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------ | -------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                          | `string`                                                                       | yes      | —       | Server-assigned response id.                                                                                                                                                        |
| `error`                       | `ErrorResponse`                                                                | no       | —       | Set when the provider answers HTTP 200 with an error body. `embeddings.create` never resolves with it: it throws an `OpenRouterError` built from it.                                |
| `object`                      | `"list"`                                                                       | yes      | —       | Object discriminator.                                                                                                                                                               |
| `model`                       | `string`                                                                       | yes      | —       | The model that actually served the request.                                                                                                                                         |
| `data`                        | `Array<{ object: "embedding"; index: number; embedding: number[] \| string }>` | yes      | —       | One entry per input, index-aligned. `embedding` is `number[]` for `encoding_format: "float"` (default), `string` for `"base64"`. Discriminate with `typeof embedding === "string"`. |
| `usage.prompt_tokens`         | `number`                                                                       | yes      | —       | Input token count.                                                                                                                                                                  |
| `usage.total_tokens`          | `number`                                                                       | yes      | —       | Same as `prompt_tokens` for embeddings.                                                                                                                                             |
| `usage.cost`                  | `number`                                                                       | no       | —       | Credit cost. Some providers report it, others omit.                                                                                                                                 |
| `usage.prompt_tokens_details` | `{ cached_tokens?: number; [key: string]: number \| undefined }`               | no       | —       | Per-modality / cache breakdown.                                                                                                                                                     |

### Example

```ts
const res = await client.embeddings.create({ model: "m", input: "hi" });
const vec = res.data[0]?.embedding;
if (typeof vec === "string") {
  // base64 — only when encoding_format was "base64"
} else {
  // float vector — the default
}
```

See also: `EmbedRequest`, `EmbeddingsDefaults`, `OpenRouterClient` (`embeddings.create`).

---

## `EmbeddingsDefaults`

Per-namespace defaults applied to every `client.embeddings.create` request unless overridden per call. Field-level resolution: per-call request → these defaults → the default embeddings model (`model` only). Source: `src/openrouter/embeddings.ts` (`EmbeddingsDefaults`).

### Fields

| Field             | Type                            | Required | Default                      | Description                                                                             |
| ----------------- | ------------------------------- | -------- | ---------------------------- | --------------------------------------------------------------------------------------- |
| `model`           | `string`                        | no       | the default embeddings model | Default embedding model.                                                                |
| `dimensions`      | `number`                        | no       | provider default             | Default output dimensionality.                                                          |
| `encoding_format` | `"float" \| "base64" \| string` | no       | `"float"`                    | Default output encoding.                                                                |
| `input_type`      | `string`                        | no       | none                         | Default provider-specific input classification.                                         |
| `user`            | `string`                        | no       | none                         | Default end-user identifier. OpenRouter uses it; it is never sent to the provider.      |
| `provider`        | `Record<string, unknown>`       | no       | none                         | Default provider routing preferences. Replaced whole by `request.provider`, not merged. |

### Example

```ts
const client = new OpenRouterClient({
  embeddings: {
    model: "vendor/model",
    dimensions: 1536,
    encoding_format: "float",
  },
});
```

See also: `EmbedRequest`, `EmbedResponse`, `OpenRouterClientOptions`.

---

## `DecisionsRequest`

Body POSTed to `/api/alpha/decisions`. OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release (`@experimental`). Every field is sent as given, and the type has an index signature, so a field the type does not name compiles and is sent too. `model` is optional because it falls back through `DecisionsDefaults.model` and then to the default decisions model. Source: `src/openrouter/decisions.ts` (`DecisionsRequest`).

### Fields

| Field        | Type                                  | Required | Default                                                     | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------ | ------------------------------------- | -------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `model`      | `string`                              | no       | `DecisionsDefaults.model`, then the default decisions model | Decisions model id. OpenRouter requires one; the defaults fill it.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `state`      | `DecisionsGuidance`                   | yes      | —                                                           | The content to evaluate: a plain string, or a JSON object or array of related context. Images, audio and video go in as `image_url`, `input_audio` and `video_url` parts; PNG and JPEG images can instead go once in `assets` and be referenced by key.                                                                                                                                                                                                                                                            |
| `questions`  | `Record<string, DecisionsQuestion>`   | yes      | —                                                           | The questions, keyed by a name you choose. Answers come back under the same keys.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `assets`     | `Record<string, DecisionsImageAsset>` | no       | none                                                        | Images keyed by reference string. Write a reference wherever the image belongs in `state`, `instructions` or `criteria`; every asset must be referenced at least once, or the request fails with `400` naming the unused key. TypeSafe Jev endpoints read a reference as a whole string value or inside longer text. Every other provider has each whole-string reference resolved to an `image_url` part, so it is accepted only in top-level `state` items, and a reference inside longer text fails with `400`. |
| `provider`   | `Record<string, unknown>`             | no       | `DecisionsDefaults.provider`                                | Provider routing preferences (`order`, `only`, `ignore`, `allow_fallbacks`, ...). Sent unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `trace`      | `Record<string, unknown>`             | no       | none                                                        | Tracing metadata. Sent unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `session_id` | `string`                              | no       | none                                                        | Groups related requests for observability; never sent to the provider. At most 256 characters. `RequestOptions.sessionId` does not fill it.                                                                                                                                                                                                                                                                                                                                                                        |
| `user`       | `string`                              | no       | `DecisionsDefaults.user`                                    | End-user identifier. At most 256 characters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `[key]`      | `unknown`                             | no       | —                                                           | Any other field is sent unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

### Example

```ts
import type { DecisionsRequest } from "@sftinc/openrouter-agent";

const request: DecisionsRequest = {
  state: ["Screenshot of the checkout page:", "screen"],
  assets: { screen: { format: "png", data_base64: "iVBORw0KGgo=" } },
  questions: { blank: { type: "noul", instructions: "Is the page blank?" } },
};
```

See also: `OpenRouterClient` (`decisions.create`), `DecisionsResponse`, `DecisionsDefaults`.

---

## `DecisionsImageAsset`

An image sent once in `DecisionsRequest.assets` and referenced by its key. Alpha, `@experimental`. Source: `src/openrouter/decisions.ts` (`DecisionsImageAsset`).

### Fields

| Field         | Type                                 | Required | Default | Description                                                      |
| ------------- | ------------------------------------ | -------- | ------- | ---------------------------------------------------------------- |
| `type`        | `"image"`                            | no       | omitted | Always `"image"` when set.                                       |
| `format`      | `"png" \| "jpg" \| "jpeg" \| string` | yes      | —       | Image file format.                                               |
| `data_base64` | `string`                             | yes      | —       | The PNG or JPEG file in standard base64, with no `data:` prefix. |

---

## `DecisionsGuidance`

Free-form guidance or content: a plain string, or a JSON object or array of structured guidance. Used for `state`, `instructions`, `criteria` and a score answer's `legend`. Alpha, `@experimental`. Source: `src/openrouter/decisions.ts` (`DecisionsGuidance`).

```ts
type DecisionsGuidance = string | Record<string, unknown> | unknown[];
```

---

## `DecisionsQuestion`

One question in `DecisionsRequest.questions`, discriminated on `type`. Alpha, `@experimental`. Source: `src/openrouter/decisions.ts`.

```ts
type DecisionsQuestion =
  DecisionsNoulQuestion | DecisionsChoiceQuestion | DecisionsScoreQuestion | DecisionsBoxQuestion;
```

### Variant: `DecisionsNoulQuestion` (yes or no)

| Field          | Type                                                                      | Required | Default | Description                                   |
| -------------- | ------------------------------------------------------------------------- | -------- | ------- | --------------------------------------------- |
| `type`         | `"noul"`                                                                  | yes      | —       | Discriminator.                                |
| `instructions` | `DecisionsGuidance \| null`                                               | no       | none    | What to decide.                               |
| `criteria`     | `{ true?: DecisionsGuidance \| null; false?: DecisionsGuidance \| null }` | no       | none    | What counts as true and what counts as false. |

### Variant: `DecisionsChoiceQuestion` (pick one option)

| Field          | Type                                        | Required | Default | Description                                                                     |
| -------------- | ------------------------------------------- | -------- | ------- | ------------------------------------------------------------------------------- |
| `type`         | `"choice"`                                  | yes      | —       | Discriminator.                                                                  |
| `instructions` | `DecisionsGuidance \| null`                 | no       | none    | What to decide.                                                                 |
| `criteria`     | `Record<string, DecisionsGuidance \| null>` | yes      | —       | The options, keyed by the name the answer returns, each with optional guidance. |

### Variant: `DecisionsScoreQuestion` (ordered scale)

| Field          | Type                        | Required | Default | Description                               |
| -------------- | --------------------------- | -------- | ------- | ----------------------------------------- |
| `type`         | `"score"`                   | yes      | —       | Discriminator.                            |
| `instructions` | `DecisionsGuidance \| null` | no       | none    | What to score.                            |
| `criteria`     | `DecisionsGuidance[]`       | yes      | —       | The scale levels, in order. At least one. |

### Variant: `DecisionsBoxQuestion` (bounding box in an image)

Finds one target in an image in `state` and answers with one bounding box. Served by TypeSafe Jev endpoints only; every other provider rejects a box question with `400` before anything is sent upstream.

| Field          | Type                | Required | Default | Description                                                                                            |
| -------------- | ------------------- | -------- | ------- | ------------------------------------------------------------------------------------------------------ |
| `type`         | `"box"`             | yes      | —       | Discriminator.                                                                                         |
| `instructions` | `DecisionsGuidance` | yes      | —       | A description of the target, naming the image in `state` it is in; not a command. Takes no `criteria`. |

---

## `DecisionsResponse`

Parsed response from `client.decisions.create`. Alpha, `@experimental`. Source: `src/openrouter/decisions.ts` (`DecisionsResponse`).

### Fields

| Field                                      | Type                               | Required | Default | Description                                                                                                                             |
| ------------------------------------------ | ---------------------------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                       | `string`                           | no       | —       | Generation id.                                                                                                                          |
| `model`                                    | `string`                           | yes      | —       | The model that served the request.                                                                                                      |
| `provider`                                 | `string`                           | no       | —       | The provider that served the request.                                                                                                   |
| `answers`                                  | `Record<string, DecisionsAnswer>`  | yes      | —       | One answer per question, keyed as in the request's `questions`. A question can come back as a `refusal`.                                |
| `annotations`                              | `DecisionsUrlCitationAnnotation[]` | no       | —       | Sources for the request as a whole, when the provider returns them. Not attributed to individual answers.                               |
| `usage.input_tokens`                       | `number`                           | yes      | —       | Input tokens.                                                                                                                           |
| `usage.output_tokens`                      | `number`                           | yes      | —       | Output tokens.                                                                                                                          |
| `usage.cost`                               | `number`                           | no       | —       | What OpenRouter charges for the request, in credits. On a BYOK request this is the OpenRouter fee only.                                 |
| `usage.cost_details`                       | `Usage["cost_details"]`            | no       | —       | Breakdown of upstream inference costs; may be `null`.                                                                                   |
| `usage.input_tokens_details.cached_tokens` | `number`                           | no       | —       | Of `input_tokens`, those the provider served from its prompt cache.                                                                     |
| `usage.is_byok`                            | `boolean`                          | no       | —       | Whether the request used a Bring Your Own Key configuration.                                                                            |
| `error`                                    | `ErrorResponse`                    | no       | —       | Not in OpenRouter's schema. Set when a 200 body carries an error; `decisions.create` throws an `OpenRouterError` built from it instead. |

### Example

```ts
const res = await client.decisions.create({
  state: "Checkout shows a blank page.",
  questions: { bug: { type: "noul" } },
});
for (const [key, answer] of Object.entries(res.answers)) {
  if (answer.type === "refusal") console.log(key, "declined");
}
```

---

## `DecisionsAnswer`

One answer in `DecisionsResponse.answers`, discriminated on `type`. Alpha, `@experimental`. Source: `src/openrouter/decisions.ts`.

```ts
type DecisionsAnswer =
  | DecisionsNoulAnswer
  | DecisionsChoiceAnswer
  | DecisionsScoreAnswer
  | DecisionsBoxAnswer
  | DecisionsRefusalAnswer;
```

### Variant: `DecisionsNoulAnswer`

| Field        | Type     | Required | Default | Description                             |
| ------------ | -------- | -------- | ------- | --------------------------------------- |
| `type`       | `"noul"` | yes      | —       | Discriminator.                          |
| `noul`       | `number` | yes      | —       | The answer, from 0 (false) to 1 (true). |
| `confidence` | `number` | no       | —       | The model's confidence in the answer.   |

### Variant: `DecisionsChoiceAnswer`

| Field           | Type                     | Required | Default | Description                                             |
| --------------- | ------------------------ | -------- | ------- | ------------------------------------------------------- |
| `type`          | `"choice"`               | yes      | —       | Discriminator.                                          |
| `choice`        | `string`                 | yes      | —       | The chosen option's key from the question's `criteria`. |
| `confidence`    | `number`                 | no       | —       | The model's confidence in the answer.                   |
| `probabilities` | `Record<string, number>` | no       | —       | Probability per option key.                             |

### Variant: `DecisionsScoreAnswer`

| Field           | Type                                | Required | Default | Description                                                                                                           |
| --------------- | ----------------------------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------- |
| `type`          | `"score"`                           | yes      | —       | Discriminator.                                                                                                        |
| `score`         | `number`                            | yes      | —       | The score on the question's scale, where the level at index `i` of `criteria` scores `i`. It can fall between levels. |
| `confidence`    | `number`                            | no       | —       | The model's confidence in the answer.                                                                                 |
| `probabilities` | `Record<string, number>`            | no       | —       | Probability per scale level, keyed by the level's index.                                                              |
| `legend`        | `Record<string, DecisionsGuidance>` | no       | —       | The guidance for each scale level, keyed by the level's index.                                                        |

### Variant: `DecisionsBoxAnswer`

| Field        | Type                                                           | Required | Default | Description                                             |
| ------------ | -------------------------------------------------------------- | -------- | ------- | ------------------------------------------------------- |
| `type`       | `"box"`                                                        | yes      | —       | Discriminator.                                          |
| `box`        | `{ top: number; bottom: number; left: number; right: number }` | yes      | —       | The bounding box, each edge as a fraction of the image. |
| `confidence` | `number`                                                       | no       | —       | The model's confidence in the answer.                   |

### Variant: `DecisionsRefusalAnswer`

The provider declined to answer this question; no value or probabilities are returned. Other questions in the same request can still have answers. `decisions.create` returns it as data and does not throw.

| Field  | Type        | Required | Default | Description    |
| ------ | ----------- | -------- | ------- | -------------- |
| `type` | `"refusal"` | yes      | —       | Discriminator. |

---

## `DecisionsUrlCitationAnnotation`

A web source the provider used for the request. Applies to the whole request, not to a specific answer. Unlike the chat `UrlCitationAnnotation`, it has no `start_index` or `end_index`. Alpha, `@experimental`. Source: `src/openrouter/decisions.ts` (`DecisionsUrlCitationAnnotation`).

| Field                  | Type             | Required | Default | Description           |
| ---------------------- | ---------------- | -------- | ------- | --------------------- |
| `type`                 | `"url_citation"` | yes      | —       | Discriminator.        |
| `url_citation.url`     | `string`         | yes      | —       | The source URL.       |
| `url_citation.title`   | `string`         | no       | —       | The source's title.   |
| `url_citation.content` | `string`         | no       | —       | Text from the source. |

---

## `DecisionsDefaults`

Per-namespace defaults applied to every `client.decisions.create` request unless the request sets the same field. Field-level resolution: per-call request → these defaults → the default decisions model (`model` only). Alpha, `@experimental`. Source: `src/openrouter/decisions.ts` (`DecisionsDefaults`).

### Fields

| Field      | Type                      | Required | Default                     | Description                                                                             |
| ---------- | ------------------------- | -------- | --------------------------- | --------------------------------------------------------------------------------------- |
| `model`    | `string`                  | no       | the default decisions model | Default Decisions model.                                                                |
| `provider` | `Record<string, unknown>` | no       | none                        | Default provider routing preferences. Replaced whole by `request.provider`, not merged. |
| `user`     | `string`                  | no       | none                        | Default end-user identifier.                                                            |

### Example

```ts
import { OpenRouterClient } from "@sftinc/openrouter-agent";

const client = new OpenRouterClient({
  decisions: { provider: { allow_fallbacks: false }, user: "user-42" },
});
```

See also: `DecisionsRequest`, `DecisionsResponse`, `OpenRouterClientOptions`.

---

## `TranscriptionRequest`

Body POSTed to `/audio/transcriptions`. Every field is sent unchanged; the interface has an index signature, so fields not listed here are sent too. `input_audio.data` is base64-encoded raw bytes, **not** a data URI. The client does not transform or validate it. Source: `src/openrouter/audio/transcriptions.types.ts`.

### Fields

| Field                     | Type                                                                   | Required | Default                                                              | Description                                                                           |
| ------------------------- | ---------------------------------------------------------------------- | -------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `model`                   | `string`                                                               | no       | `TranscriptionsDefaults.model`, then the default transcription model | Transcription model slug.                                                             |
| `input_audio`             | `{ data: string; format: string } \| { url: string; format?: string }` | yes      | —                                                                    | Base64 audio bytes (NOT a data URI) with their format, or a URL.                      |
| `language`                | `string`                                                               | no       | `TranscriptionsDefaults.language`, then auto-detected                | ISO-639-1 language hint (e.g. `"en"`, `"ja"`).                                        |
| `temperature`             | `number`                                                               | no       | `TranscriptionsDefaults.temperature`, then provider default          | Sampling temperature in `[0, 1]`.                                                     |
| `prompt`                  | `string`                                                               | no       | none                                                                 | Text that biases the transcription.                                                   |
| `keyterms`                | `string[]`                                                             | no       | none                                                                 | Terms the audio is likely to contain.                                                 |
| `response_format`         | `"json" \| "verbose_json" \| string`                                   | no       | provider default                                                     | `"verbose_json"` adds `segments`, `words` and `entities` where the provider has them. |
| `timestamp_granularities` | `Array<"word" \| "segment" \| string>`                                 | no       | none                                                                 | Timestamp detail to return.                                                           |
| `diarize`                 | `boolean`                                                              | no       | none                                                                 | Label speakers in the output.                                                         |
| `provider`                | `Record<string, unknown>`                                              | no       | `TranscriptionsDefaults.provider`                                    | Provider routing preferences, sent as given.                                          |
| `user`                    | `string`                                                               | no       | none                                                                 | End-user identifier. Never sent to the provider.                                      |
| `session_id`              | `string`                                                               | no       | none                                                                 | Groups related requests under one session.                                            |
| `trace`                   | `Record<string, unknown>`                                              | no       | none                                                                 | Observability trace metadata.                                                         |

### Example

```ts
import fs from "node:fs/promises";

const audio = await fs.readFile("voice.wav");
const req: TranscriptionRequest = {
  model: "vendor/model",
  input_audio: { data: audio.toString("base64"), format: "wav" },
  language: "en",
};
```

See also: `TranscriptionResponse`, `TranscriptionsDefaults`, `OpenRouterClient` (`audio.transcriptions.create`).

---

## `TranscriptionResponse`

Parsed response from `client.audio.transcriptions.create`. `text` is always populated on success; `usage` is typed as optional to mirror defensive handling of providers that omit it. Source: `src/openrouter/audio/transcriptions.types.ts`.

### Fields

| Field                 | Type                                                                                                                                                   | Required             | Default | Description                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`                | `string`                                                                                                                                               | yes                  | —       | The transcribed text.                                                                                                                                          |
| `error`               | `ErrorResponse`                                                                                                                                        | no                   | —       | Set when the provider answers HTTP 200 with an error body. `audio.transcriptions.create` never resolves with it: it throws an `OpenRouterError` built from it. |
| `usage.seconds`       | `number`                                                                                                                                               | no                   | —       | Duration of the input audio in seconds.                                                                                                                        |
| `usage.total_tokens`  | `number`                                                                                                                                               | yes (within `usage`) | —       | Total tokens billed (input + output).                                                                                                                          |
| `usage.input_tokens`  | `number`                                                                                                                                               | yes (within `usage`) | —       | Input tokens billed.                                                                                                                                           |
| `usage.output_tokens` | `number`                                                                                                                                               | yes (within `usage`) | —       | Output tokens generated.                                                                                                                                       |
| `usage.cost`          | `number`                                                                                                                                               | no                   | —       | Optional cost in USD.                                                                                                                                          |
| `task`                | `string`                                                                                                                                               | no                   | —       | Task name (`verbose_json` only).                                                                                                                               |
| `language`            | `string`                                                                                                                                               | no                   | —       | Detected language (`verbose_json` only).                                                                                                                       |
| `duration`            | `number`                                                                                                                                               | no                   | —       | Audio duration in seconds (`verbose_json` only).                                                                                                               |
| `confidence`          | `number`                                                                                                                                               | no                   | —       | Overall confidence (`verbose_json` only, provider-dependent).                                                                                                  |
| `language_confidence` | `number`                                                                                                                                               | no                   | —       | Language detection confidence (`verbose_json` only, provider-dependent).                                                                                       |
| `segments`            | `Array<{ id, start, end, text, seek?, tokens?, temperature?, avg_logprob?, compression_ratio?, no_speech_prob?, channel?, speaker?, speaker_label? }>` | no                   | —       | Timed segments (`verbose_json` only).                                                                                                                          |
| `words`               | `Array<{ word, start, end, type?, confidence?, channel?, speaker?, speaker_label? }>`                                                                  | no                   | —       | Timed words; `type` is `"word"`, `"audio_event"` or another string.                                                                                            |
| `entities`            | `Array<{ text, type, start_char, end_char }>`                                                                                                          | no                   | —       | Named entities (`verbose_json` only, provider-dependent).                                                                                                      |

### Example

```ts
const res = await client.audio.transcriptions.create({
  input_audio: { data: audio.toString("base64"), format: "wav" },
});
console.log(res.text);
if (res.usage?.seconds !== undefined) {
  console.log(`audio length: ${res.usage.seconds}s`);
}
```

See also: `TranscriptionRequest`, `TranscriptionsDefaults`, `OpenRouterClient` (`audio.transcriptions.create`).

---

## `TranscriptionsDefaults`

Per-namespace defaults applied to every `client.audio.transcriptions.create` request unless overridden per call. Field-level resolution: per-call request → these defaults → the default transcription model (`model` only). Source: `src/openrouter/audio/transcriptions.types.ts`.

### Fields

| Field         | Type                      | Required | Default                         | Description                                                                             |
| ------------- | ------------------------- | -------- | ------------------------------- | --------------------------------------------------------------------------------------- |
| `model`       | `string`                  | no       | the default transcription model | Default transcription model.                                                            |
| `language`    | `string`                  | no       | auto-detected                   | Default ISO-639-1 language hint.                                                        |
| `temperature` | `number`                  | no       | provider default                | Default sampling temperature.                                                           |
| `provider`    | `Record<string, unknown>` | no       | none                            | Default provider routing preferences. Replaced whole by `request.provider`, not merged. |

### Example

```ts
const client = new OpenRouterClient({
  audio: {
    transcriptions: {
      model: "vendor/model",
      language: "en",
      temperature: 0,
    },
  },
});
```

See also: `TranscriptionRequest`, `TranscriptionResponse`, `OpenRouterClientOptions`.

---

## `NonStreamingChoice`

A single completion choice from `CompletionsResponse.choices`. Field-by-field documented in the table above under `CompletionsResponse`. Source: `src/openrouter/types.ts`. Exported from the package root.

---

## `StreamingChoice`

A single completion choice within an SSE chunk. Source: `src/openrouter/types.ts`. Exported from the package root.

| Field                     | Type                | Required | Default | Description                                                                                                                                                                                                                         |
| ------------------------- | ------------------- | -------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index`                   | `number`            | no       | —       | The choice's wire index. Optional because some chunks omit it; `assembleCompletionsResponse` falls back to the choice's array position.                                                                                             |
| `finish_reason`           | `string \| null`    | yes      | —       | Normalized finish reason. `null` while content is still streaming; non-null on the final delta for this choice.                                                                                                                     |
| `native_finish_reason`    | `string \| null`    | yes      | —       | Provider-specific raw finish reason (unmapped).                                                                                                                                                                                     |
| `delta.content`           | `string \| null`    | yes      | —       | Text fragment to append, or `null` for non-text deltas.                                                                                                                                                                             |
| `delta.role`              | `string`            | no       | —       | Role declaration — typically only present on the very first delta.                                                                                                                                                                  |
| `delta.tool_calls`        | `ToolCallDelta[]`   | no       | —       | Tool-call fragments.                                                                                                                                                                                                                |
| `delta.reasoning`         | `string \| null`    | no       | —       | Reasoning text fragment to append.                                                                                                                                                                                                  |
| `delta.reasoning_details` | `ReasoningDetail[]` | no       | —       | Reasoning-detail fragments. A `reasoning.text`, `reasoning.summary` or `reasoning.encrypted` entry may arrive in pieces that share a `type` and `index`; join them per (`type`, `index`).                                           |
| `delta.refusal`           | `string \| null`    | no       | —       | Refusal text fragment to append.                                                                                                                                                                                                    |
| `delta.annotations`       | `Annotation[]`      | no       | —       | Annotations emitted incrementally on this delta — most commonly URL citations from server tools like `openrouter:web_search`. Each delta may carry zero or more; consumers should concatenate across all deltas of the same choice. |
| `error`                   | `ErrorResponse`     | no       | —       | Populated when this choice errored mid-stream.                                                                                                                                                                                      |

---

## `CompletionChunk`

A single SSE chunk parsed from `/chat/completions` when `stream: true`. Most chunks carry one or more `StreamingChoice`. One chunk near the end carries `usage`; its `choices` may be non-empty, so read `usage` from whichever chunk has it. Source: `src/openrouter/types.ts`. Exported from the package root.

| Field                | Type                      | Required | Default | Description                                                                                                                                                                 |
| -------------------- | ------------------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                 | `string`                  | yes      | —       | Server-assigned generation id (same value across all chunks of a stream).                                                                                                   |
| `object`             | `"chat.completion.chunk"` | yes      | —       | Object discriminator.                                                                                                                                                       |
| `created`            | `number`                  | yes      | —       | Unix epoch (seconds) for the start of the response.                                                                                                                         |
| `model`              | `string`                  | yes      | —       | The model actually serving the response.                                                                                                                                    |
| `choices`            | `StreamingChoice[]`       | yes      | —       | Streaming choices in this chunk. May be empty, and may be non-empty on the chunk that carries `usage`.                                                                      |
| `usage`              | `Usage`                   | no       | —       | Token usage. Present on one chunk near the end, which may also carry `choices`.                                                                                             |
| `provider`           | `string`                  | no       | —       | Upstream provider that served this chunk (e.g. `"OpenAI"`, `"Anthropic"`).                                                                                                  |
| `system_fingerprint` | `string`                  | no       | —       | Provider fingerprint (OpenAI-style). Absent on most non-OpenAI models.                                                                                                      |
| `error`              | `ErrorResponse`           | no       | —       | Top-level error reported on this chunk (e.g. server-tool failure mid-stream). Distinct from `StreamingChoice.error` — arrives on chunks that have an empty `choices` array. |

---

## `ToolCallDelta`

Incremental tool-call piece from a streaming response. `index` identifies which parallel tool call this fragment applies to. Source: `src/openrouter/types.ts`. Exported from the package root.

| Field                | Type         | Required | Default | Description                                                                                                              |
| -------------------- | ------------ | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------ |
| `index`              | `number`     | yes      | —       | Stable index identifying which parallel tool call this delta belongs to. Concatenate fragments sharing the same `index`. |
| `id`                 | `string`     | no       | —       | Tool-call id. Usually only present on the first delta for a given `index`.                                               |
| `type`               | `"function"` | no       | —       | Discriminator. Usually only present on the first delta.                                                                  |
| `function.name`      | `string`     | no       | —       | Function name. Usually only present on the first delta.                                                                  |
| `function.arguments` | `string`     | no       | —       | JSON-string fragment of arguments to be concatenated across deltas.                                                      |

### Example

```ts
const acc = new Map<number, { id?: string; name?: string; args: string }>();
for await (const chunk of client.chat.createStream({ messages, tools })) {
  for (const sc of chunk.choices) {
    for (const td of sc.delta.tool_calls ?? []) {
      const cur = acc.get(td.index) ?? { args: "" };
      if (td.id) cur.id = td.id;
      if (td.function?.name) cur.name = td.function.name;
      if (td.function?.arguments) cur.args += td.function.arguments;
      acc.set(td.index, cur);
    }
  }
}
```

---

## `ErrorResponse`

Error payload returned by OpenRouter inside a choice or as the body of a non-2xx response. Source: `src/openrouter/types.ts`. Exported from the package root.

| Field      | Type                      | Required | Default | Description                                                            |
| ---------- | ------------------------- | -------- | ------- | ---------------------------------------------------------------------- |
| `code`     | `number`                  | yes      | —       | HTTP-style status code (mirrors the response status).                  |
| `message`  | `string`                  | yes      | —       | Human-readable error message.                                          |
| `metadata` | `Record<string, unknown>` | no       | —       | Provider-specific extra detail (rate-limit info, moderation flags, …). |

See also: `OpenRouterError` (the thrown form).

---

## `Annotation`

See [`Annotation`](./types.md#annotation).

---

## `UrlCitationAnnotation`

See [`UrlCitationAnnotation`](./types.md#urlcitationannotation).

---

## `FunctionTool`

The client-side variant of `OpenRouterTool`, the type `Tool.toOpenRouterTool()` returns. Source: `src/openrouter/types.ts`. Exported from the package root, as is `ServerTool`, the other variant. See the variant tables under `OpenRouterTool` above for every field.

---

## Retry surface

The retry surface lives in `src/openrouter/retry.ts` and `src/openrouter/errors.ts`.

### `RetryConfig`

Knobs governing retry behavior. Surfaced on:

- `OpenRouterClientOptions.retry` — applied to every namespace method (`chat.create`, `chat.createStream`, `embeddings.create`, `audio.transcriptions.create`).
- `AgentConfig.retry` — applied to every run started by an Agent.
- `AgentRunOptions.retry` — per-run shallow-merge override.

Per-run overrides merge field-by-field on top of the Agent default, which merges on top of the built-in defaults. Any field unset at every layer falls through to the default below.

```ts
export interface RetryConfig {
  maxAttempts?: number; // default 3
  initialDelayMs?: number; // default 500
  maxDelayMs?: number; // default 8000
  idleTimeoutMs?: number; // default 60_000
  isRetryable?: (err: unknown) => boolean; // default defaultIsRetryable
}
```

| Field            | Type                        | Required | Default              | Description                                                                                                                                                                                                                                                 |
| ---------------- | --------------------------- | -------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maxAttempts`    | `number`                    | no       | `3`                  | Total attempts including the first. `1` disables retries entirely.                                                                                                                                                                                          |
| `initialDelayMs` | `number`                    | no       | `500`                | Base for exponential-with-full-jitter backoff: `delayMs = random(0, min(maxDelayMs, initialDelayMs * 2^(attempt-1)))`.                                                                                                                                      |
| `maxDelayMs`     | `number`                    | no       | `8000`               | Cap on a single backoff delay. Also caps honored `Retry-After` so a malicious or buggy provider cannot pin the client.                                                                                                                                      |
| `idleTimeoutMs`  | `number`                    | no       | `60_000`             | Idle window for the SSE consumer. If no chunk arrives in this many ms, the consumer raises `IdleTimeoutError`, which `defaultIsRetryable` treats as retryable. Precedence: per-call `retryConfig` / run `retry` → agent `retry` → client `retry` → default. |
| `isRetryable`    | `(err: unknown) => boolean` | no       | `defaultIsRetryable` | Override the retryable-error predicate. Receives the raw error thrown by the underlying fetch / SSE / loop. Returning `false` causes the retry helper to immediately re-throw.                                                                              |

### `defaultIsRetryable`

Default predicate exported from the package root.

```ts
function defaultIsRetryable(err: unknown): boolean;
```

Returns `true` for:

- `OpenRouterError` whose `code` is one of `408`, `429`, `500`, `502`, `503`, `504`, `524`, `529`.
- Any `Error` with no `code` and that is **not** an `AbortError` (treated as a network-level failure: ECONNRESET, ECONNREFUSED, ETIMEDOUT, DNS, TLS).
- `StreamTruncatedError`.
- `IdleTimeoutError`.
- The internal `RetryableProviderError` synthesized by the loop from a mid-stream `chunk.error` or `finish_reason: "error"` that occurred before any `message:delta` was emitted, when its `code` is one of the retryable statuses above or absent. With any other code (`400`, `401`, `402`, `403`, ...) it returns `false`.

Returns `false` for:

- `AbortError` (always — user cancellation).
- `OpenRouterError` whose `code` is in `400`, `401`, `403`, `404`, `409`, `422`, or any other non-retryable 4xx not listed above.
- Any non-`Error` value (`undefined`, `null`, strings, numbers, plain objects).

Note: this predicate retries any `Error` that doesn't match a more-specific case above, including bug-class errors like `TypeError` or `SyntaxError`. The intent is to cover unknown platform-level network failures, but it does mean a deterministically-buggy code path will be retried up to `maxAttempts` times before surfacing. Override `RetryConfig.isRetryable` to narrow if needed.

Note: `finish_reason: "content_filter"` is treated as a clean terminal state (`stopReason: "content_filter"`), not an error — it is never seen by this predicate.

### `StreamTruncatedError`

Thrown by `src/openrouter/sse.ts` (`parseSseStream`) when the response body ends without the `[DONE]` sentinel, without a terminal `finish_reason` and without a top-level `error` chunk. `chat.createStream` (`src/openrouter/chat.ts`) cancels the response body in a `finally` when iteration ends, which frees the socket.

```ts
class StreamTruncatedError extends Error {
  readonly name: "StreamTruncatedError";
  readonly generationId?: string;
  readonly partialContentLength: number;
}
```

| Field                  | Type                  | Description                                                                                      |
| ---------------------- | --------------------- | ------------------------------------------------------------------------------------------------ |
| `generationId`         | `string \| undefined` | OpenRouter generation id observed before truncation, if one was assigned. Useful for log lookup. |
| `partialContentLength` | `number`              | Total `delta.content` length accumulated before the stream was cut.                              |

`defaultIsRetryable` returns `true` for this error.

### `IdleTimeoutError`

Thrown by `src/openrouter/sse.ts` (`parseSseStream`) when no chunk arrives within `RetryConfig.idleTimeoutMs`. `chat.createStream` (`src/openrouter/chat.ts`) cancels the response body in a `finally` when iteration ends, which frees the socket.

```ts
class IdleTimeoutError extends Error {
  readonly name: "IdleTimeoutError";
  readonly idleMs: number;
}
```

| Field    | Type     | Description                                              |
| -------- | -------- | -------------------------------------------------------- |
| `idleMs` | `number` | The configured idle window that elapsed without a chunk. |

`defaultIsRetryable` returns `true` for this error.

### `RetryableProviderError`

Synthetic error class the agent loop throws to mark a mid-stream provider error (`chunk.error` or `finish_reason: "error"`) as retryable when its `code` is retryable or missing. Only the loop emits this; outside callers should treat it the same as any provider-side error. Source: `src/openrouter/retry.ts`. Re-exported from the package root.

```ts
class RetryableProviderError extends Error {
  readonly name: "RetryableProviderError";
  readonly code?: number;
  readonly metadata?: Record<string, unknown>;
}
```

| Field      | Type                                   | Description                                          |
| ---------- | -------------------------------------- | ---------------------------------------------------- |
| `code`     | `number \| undefined`                  | Provider-supplied error code (typically HTTP-style). |
| `metadata` | `Record<string, unknown> \| undefined` | Provider metadata, when available.                   |

`defaultIsRetryable` returns `true` for this error when `code` is `undefined` or one of `408`, `429`, `500`, `502`, `503`, `504`, `524`, `529`, and `false` otherwise.

### `RetryBudget`

Mutable per-turn retry budget. The agent loop allocates one per turn and shares it with the OpenRouter client, so the connection-level and stream-level retry layers draw from the same pool and do not compound. Source: `src/openrouter/retry.ts`. Exported from the package root as a type; pass one in through `RequestOptions.retryBudget`.

| Field       | Type     | Required | Default | Description                                                                                     |
| ----------- | -------- | -------- | ------- | ----------------------------------------------------------------------------------------------- |
| `remaining` | `number` | yes      | —       | Retries left, excluding the in-flight attempt. Decremented just before each retry is scheduled. |
| `total`     | `number` | yes      | —       | Total attempts allowed for the turn (`maxAttempts`). Read-only: set once at creation.           |

```ts
import type { RetryBudget } from "@sftinc/openrouter-agent";

// One budget shared by two calls: together they get at most two retries.
const budget: RetryBudget = { remaining: 2, total: 3 };

await client.chat.create({ messages }, { retryBudget: budget });
await client.chat.create({ messages }, { retryBudget: budget });
console.log(budget.remaining);
```

### `RequestOptions`

Options accepted as the second argument to every namespace method (`chat.create`, `chat.createStream`, `embeddings.create`, `audio.transcriptions.create`, `decisions.create`). Each method also accepts a bare `AbortSignal` for back-compat.

```ts
export interface RequestOptions {
  signal?: AbortSignal;
  retryBudget?: RetryBudget;
  retryConfig?: RetryConfig;
  sessionId?: string;
}
```

| Field         | Type          | Required | Default              | Description                                                                                                                                                                                                |
| ------------- | ------------- | -------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signal`      | `AbortSignal` | no       | `undefined`          | Cancellation signal. An abort rejects with an `AbortError`, or with the signal's own `reason` when it was aborted with one. An abort during a retry backoff wait always rejects with a plain `AbortError`. |
| `retryBudget` | `RetryBudget` | no       | newly allocated      | Shared budget so the loop layer's stream-level retries do not compound with connection-level retries.                                                                                                      |
| `retryConfig` | `RetryConfig` | no       | inherits from client | Per-call override merged field-by-field on top of the client's resolved config, including `idleTimeoutMs` for the stream.                                                                                  |
| `sessionId`   | `string`      | no       | `undefined`          | Default `session_id` for a chat request, below the client's chat defaults and the request. Ignored by embeddings, transcriptions and decisions.                                                            |

### Example: per-Agent retry override

```ts
import {
  Agent,
  defaultIsRetryable,
  StreamTruncatedError,
  type RetryConfig,
} from "@sftinc/openrouter-agent";

const retry: RetryConfig = {
  maxAttempts: 5,
  initialDelayMs: 250,
  maxDelayMs: 5_000,
  idleTimeoutMs: 30_000,
  // Extend the default predicate: also retry on a custom user-defined error.
  isRetryable: (err) => defaultIsRetryable(err) || err instanceof MyTransientError,
};

const agent = new Agent({
  name: "demo",
  description: "demo",
  retry,
});
```

See also: `OpenRouterError`, [agent.md `Retry behavior`](./agent.md#retry-behavior), [agent.md `retry` event](./agent.md#retry).

---

## Internal helpers

The following symbols live in `src/openrouter/` but are **not** re-exported from the package root (`@sftinc/openrouter-agent`). They are part of the folder's surface for internal use and may change without a major version bump.

| Symbol                               | Where                                           | Status                                                                               | Notes                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `getOpenRouterClient`                | `src/openrouter/default.ts`                     | Folder-exported, **not** package-exported                                            | Internal accessor `Agent` calls when a run starts without its own client, to read the project-singleton client (returns `undefined` if none registered). External consumers should not rely on it.                                                                                                                                               |
| `parseSseStream`                     | `src/openrouter/sse.ts`                         | Folder-exported, **not** package-exported                                            | Low-level SSE parser used by `client.chat.createStream`. Yields the JSON-parsed payload of each non-empty `data:` frame; terminates on the `[DONE]` sentinel. Exported from the folder so callers that want to consume an OpenRouter SSE stream directly can do so without going through the client.                                             |
| `assembleCompletionsResponse`        | `src/openrouter/assembleCompletionsResponse.ts` | Folder-exported, **not** package-exported                                            | `assembleCompletionsResponse(chunks: CompletionChunk[]): CompletionsResponse`. Pure: folds one stream's chunks into a `CompletionsResponse`, the way `client.chat.create` does (see its Returns for what is assembled).                                                                                                                          |
| `completionsResponseError`           | `src/openrouter/completionsResponseError.ts`    | Folder-exported, **not** package-exported                                            | `completionsResponseError(res: CompletionsResponse): OpenRouterError \| undefined`. Pure: builds the `OpenRouterError` for a response that ended on a provider error (a bare `finish_reason: "error"` gets code 502), with the partial response on `err.body`; `undefined` otherwise. `client.chat.create` and the agent loop both use it.       |
| `withRetry`                          | `src/openrouter/retry.ts`                       | Folder-exported, **not** package-exported                                            | `withRetry<T>(fn: (attempt: number) => Promise<T>, options: WithRetryOptions): Promise<T>`. Runs `fn` under a shared retry budget and `RetryConfig` with exponential-jittered backoff. The agent loop uses it to retry a stream until its first content delta.                                                                                   |
| `createRetryBudget`                  | `src/openrouter/retry.ts`                       | Folder-exported, **not** package-exported                                            | `createRetryBudget(cfg: Required<RetryConfig>): RetryBudget`. Builds the per-turn budget (`remaining: maxAttempts - 1`, `total: maxAttempts`) that the transport and the loop draw from. The `RetryBudget` type it returns is a root export.                                                                                                     |
| `resolveRetryConfig`                 | `src/openrouter/retry.ts`                       | Folder-exported, **not** package-exported                                            | `resolveRetryConfig(cfg: RetryConfig \| undefined): Required<RetryConfig>`. Pure: fills every unset field from the defaults and returns a fresh object.                                                                                                                                                                                          |
| `toRequestOptions`                   | `src/openrouter/transport.ts`                   | Exported from `transport.ts` only, **not** from the folder index or the package root | `toRequestOptions(signalOrOptions?: AbortSignal \| RequestOptions): RequestOptions`. Normalises the second argument of `chat.createStream`, `embeddings.create`, `audio.transcriptions.create` and `decisions.create`: a bare `AbortSignal` gives `{ signal }`, an options object is returned as given (same reference), `undefined` gives `{}`. |
| `BASE_URL`                           | `src/openrouter/transport.ts`                   | **Not exported**                                                                     | The API root, `"https://openrouter.ai/api"`. `Transport.fetchWithRetry` prefixes every request path with it; each namespace passes a versioned (`/v1/…`) or alpha (`/alpha/…`) path.                                                                                                                                                             |
| `projectClient`                      | `src/openrouter/default.ts`                     | **Not exported**                                                                     | Module-scope singleton holder. Mutated by `setOpenRouterClient`, read by `getOpenRouterClient`.                                                                                                                                                                                                                                                  |
| `findFrameSeparator` / `extractData` | `src/openrouter/sse.ts`                         | **Not exported**                                                                     | Helpers used by `parseSseStream`.                                                                                                                                                                                                                                                                                                                |

> **Note on type re-exports:** the wire-shape types `CompletionChunk`, `StreamingChoice`, `ToolCallDelta`, `NonStreamingChoice`, `ErrorResponse`, `FunctionTool` and `RetryBudget` are root exports. The three `Annotation` variants (`UrlCitationAnnotation`, `FileAnnotation`, `WebSearchCitationAnnotation`) stay folder-internal: the package's `exports` map blocks deep imports, so narrow `Annotation` on `type` instead.
