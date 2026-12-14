# Conversation Types (`src/types/`)

The `src/types/` folder holds the wire-shape primitives that the agent loop exchanges with OpenRouter — the `Message` discriminated union, its supporting `ContentPart` (text, image, file, audio and video parts), `ToolCall`, `ReasoningDetail` and `Annotation` shapes, the cumulative `Usage` accounting record — together with `Result`, the value returned from `Agent.run()`, and the `INNER_RESULT_KEY` symbol that reaches a subagent's inner `Result`. These mirror the OpenAI-compatible chat completions schema OpenRouter speaks; see [OpenRouter's chat-completion API docs](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion) for the underlying wire contract. Public re-exports flow through `src/types/index.ts` and then through the package entrypoint `src/index.ts` so consumers can import them directly from `@sftinc/openrouter-agent`.

Source files:

- `src/types/Message.ts` — every type defined here, plus the `INNER_RESULT_KEY` symbol.
- `src/types/index.ts` — folder barrel.
- `src/index.ts` — package entrypoint, re-exports `Message`, `ContentPart`, `ToolCall`, `ReasoningDetail`, `Annotation`, `Usage`, `Result`, `UsageLogSource`, `UsageLogEntry`, plus the symbol `INNER_RESULT_KEY` and the helper `flattenUsageLog`.

## Imports

The canonical, type-only import for external consumers (humans and agents) is:

```ts
import type {
  Message,
  ContentPart,
  ToolCall,
  ReasoningDetail,
  Annotation,
  Usage,
  Result,
  UsageLogSource,
  UsageLogEntry,
} from "@sftinc/openrouter-agent";

import { flattenUsageLog, INNER_RESULT_KEY } from "@sftinc/openrouter-agent";
```

All nine types, the `INNER_RESULT_KEY` symbol and the `flattenUsageLog` helper above are re-exported from the package root.

## `Message`

A single chat message exchanged with the LLM. Defined at `src/types/Message.ts` as a discriminated union over `role`. Each variant mirrors one of the four message kinds accepted by OpenRouter's chat completions endpoint.

Allowed `role` values: `"system" | "user" | "assistant" | "tool"`.

The loop strips system messages from history and input, and sends the system prompt only on the wire, so a session never holds one.

### Variant: `role: "system"`

`src/types/Message.ts`

| Field     | Type       | Required | Default | Description                                               |
| --------- | ---------- | -------- | ------- | --------------------------------------------------------- |
| `role`    | `"system"` | required | —       | Discriminator. Always the string `"system"`.              |
| `content` | `string`   | required | —       | The system prompt text. Must be a string (no array form). |
| `name`    | `string`   | optional | —       | Participant name forwarded verbatim to the provider.      |

```ts
const m: Message = { role: "system", content: "You are a helpful assistant." };
```

### Variant: `role: "user"`

`src/types/Message.ts`

| Field     | Type                      | Required | Default | Description                                                                                         |
| --------- | ------------------------- | -------- | ------- | --------------------------------------------------------------------------------------------------- |
| `role`    | `"user"`                  | required | —       | Discriminator. Always the string `"user"`.                                                          |
| `content` | `string \| ContentPart[]` | required | —       | Plain string for text-only input, or an array of `ContentPart` for multimodal (text + image) input. |
| `name`    | `string`                  | optional | —       | Participant name; useful for multi-user transcripts.                                                |

```ts
// Plain text user turn
const m1: Message = { role: "user", content: "Hello!" };

// Multimodal user turn
const m2: Message = {
  role: "user",
  content: [
    { type: "text", text: "What's in this picture?" },
    { type: "image_url", image_url: { url: "https://example.com/cat.png", detail: "high" } },
  ],
};
```

### Variant: `role: "assistant"`

`src/types/Message.ts`

| Field               | Type                | Required | Default | Description                                                                                                                                                    |
| ------------------- | ------------------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `role`              | `"assistant"`       | required | —       | Discriminator. Always the string `"assistant"`.                                                                                                                |
| `content`           | `string \| null`    | required | —       | Natural-language reply, or `null` when the turn produced only `tool_calls` and no visible text.                                                                |
| `tool_calls`        | `ToolCall[]`        | optional | —       | List of tool invocations the model is requesting. When present, the host must respond with one `role: "tool"` message per call before the next assistant turn. |
| `name`              | `string`            | optional | —       | Participant name forwarded to the provider.                                                                                                                    |
| `reasoning`         | `string \| null`    | optional | —       | Plain-text reasoning the model produced before its reply. Comes from the model; send it back as stored.                                                        |
| `reasoning_details` | `ReasoningDetail[]` | optional | —       | Structured reasoning entries. Come from the model; send them back unchanged on later turns. See [`ReasoningDetail`](#reasoningdetail).                         |
| `refusal`           | `string \| null`    | optional | —       | Refusal message when the model declined to answer. Comes from the model; send it back as stored.                                                               |
| `annotations`       | `Annotation[]`      | optional | —       | Citations and file records attached to the reply. Come from the model; send them back as stored. See [`Annotation`](#annotation).                              |

```ts
// Plain assistant text turn
const m1: Message = { role: "assistant", content: "Sure — here you go." };

// Assistant turn that requested a tool
const m2: Message = {
  role: "assistant",
  content: null,
  tool_calls: [
    {
      id: "call_abc",
      type: "function",
      function: { name: "get_weather", arguments: '{"city":"SF"}' },
    },
  ],
};
```

### Variant: `role: "tool"`

`src/types/Message.ts`

| Field          | Type     | Required | Default | Description                                                                                                                |
| -------------- | -------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| `role`         | `"tool"` | required | —       | Discriminator. Always the string `"tool"`.                                                                                 |
| `content`      | `string` | required | —       | Stringified tool output. Conventionally JSON, though any string is permitted by the OpenRouter spec.                       |
| `tool_call_id` | `string` | required | —       | The `id` of the originating `ToolCall`. Must match exactly so the model can correlate the response with its prior request. |
| `name`         | `string` | optional | —       | Tool name; some providers use this to display which tool produced the output.                                              |

```ts
const m: Message = {
  role: "tool",
  tool_call_id: "call_abc",
  content: '{"tempF":68}',
};
```

## `ContentPart`

One element of a multimodal `user` message body. Defined at `src/types/Message.ts` as a discriminated union over `type`. Used as the array form of `Message.content` for `role: "user"` turns.

Allowed `type` values: `"text" | "image_url" | "file" | "input_audio" | "video_url"`.

### Variant: `type: "text"`

`src/types/Message.ts`

| Field  | Type     | Required | Default | Description                                |
| ------ | -------- | -------- | ------- | ------------------------------------------ |
| `type` | `"text"` | required | —       | Discriminator. Always the string `"text"`. |
| `text` | `string` | required | —       | The text content of this chunk.            |

```ts
const part: ContentPart = { type: "text", text: "What is in this image?" };
```

### Variant: `type: "image_url"`

`src/types/Message.ts`

| Field              | Type          | Required | Default | Description                                                                                                                             |
| ------------------ | ------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `type`             | `"image_url"` | required | —       | Discriminator. Always the string `"image_url"`.                                                                                         |
| `image_url`        | `object`      | required | —       | Image source object (see fields below).                                                                                                 |
| `image_url.url`    | `string`      | required | —       | HTTP(S) URL or `data:` URI for the image.                                                                                               |
| `image_url.detail` | `string`      | optional | —       | Resolution hint — typically `"low"`, `"high"`, or `"auto"` per OpenAI vision conventions. Provider-dependent; ignored when unsupported. |

```ts
const part: ContentPart = {
  type: "image_url",
  image_url: { url: "https://example.com/cat.png", detail: "high" },
};
```

### Variant: `type: "file"`

| Field            | Type     | Required | Default | Description                                    |
| ---------------- | -------- | -------- | ------- | ---------------------------------------------- |
| `type`           | `"file"` | required | —       | Discriminator. Always the string `"file"`.     |
| `file`           | `object` | required | —       | File source object (see fields below).         |
| `file.filename`  | `string` | optional | —       | File name; helps the provider pick a parser.   |
| `file.file_data` | `string` | optional | —       | URL or base64 `data:` URI holding the file.    |
| `file.file_id`   | `string` | optional | —       | Provider file id, used instead of `file_data`. |

```ts
const part: ContentPart = {
  type: "file",
  file: { filename: "a.pdf", file_data: "data:application/pdf;base64,QUJD" },
};
```

### Variant: `type: "input_audio"`

| Field                | Type            | Required | Default | Description                                       |
| -------------------- | --------------- | -------- | ------- | ------------------------------------------------- |
| `type`               | `"input_audio"` | required | —       | Discriminator. Always the string `"input_audio"`. |
| `input_audio`        | `object`        | required | —       | Audio source object (see fields below).           |
| `input_audio.data`   | `string`        | required | —       | Base64-encoded audio bytes.                       |
| `input_audio.format` | `string`        | required | —       | Audio format, e.g. `"wav"` or `"mp3"`.            |

```ts
const part: ContentPart = { type: "input_audio", input_audio: { data: "UklGRg==", format: "wav" } };
```

### Variant: `type: "video_url"`

| Field                  | Type                              | Required | Default | Description                                        |
| ---------------------- | --------------------------------- | -------- | ------- | -------------------------------------------------- |
| `type`                 | `"video_url"`                     | required | —       | Discriminator. Always the string `"video_url"`.    |
| `video_url`            | `object`                          | required | —       | Video source object (see fields below).            |
| `video_url.url`        | `string`                          | required | —       | HTTP(S) URL or `data:` URI for the video.          |
| `video_url.processing` | `"agentic" \| "static" \| string` | optional | —       | Processing hint. Other strings are passed through. |

```ts
const part: ContentPart = {
  type: "video_url",
  video_url: { url: "https://example.com/clip.mp4", processing: "static" },
};
```

## `ToolCall`

A single tool invocation requested by the assistant. Defined at `src/types/Message.ts`. Appears inside the `tool_calls` array of an assistant `Message`. The host is expected to execute the named function with the supplied arguments and reply with a `role: "tool"` message whose `tool_call_id` matches `id`.

| Field                | Type         | Required | Default | Description                                                                                                                                                 |
| -------------------- | ------------ | -------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                 | `string`     | required | —       | Unique identifier for this call, generated by the model. Echoed back as `tool_call_id` on the corresponding tool message.                                   |
| `type`               | `"function"` | required | —       | Discriminator. Always the literal `"function"` in the current OpenRouter spec; reserved for future tool kinds.                                              |
| `function`           | `object`     | required | —       | Function call payload (see fields below).                                                                                                                   |
| `function.name`      | `string`     | required | —       | Name of the function to invoke. Must match a tool the host advertised in its `tools` request parameter.                                                     |
| `function.arguments` | `string`     | required | —       | JSON-encoded string of the function's arguments. The host is responsible for parsing — the model is **not** guaranteed to emit valid JSON. Always validate. |

```ts
const call: ToolCall = {
  id: "call_abc123",
  type: "function",
  function: { name: "search", arguments: '{"q":"bun runtime"}' },
};
```

## `ReasoningDetail`

A structured reasoning entry on an assistant `Message` (`reasoning_details`). Defined in `src/types/Message.ts` as a discriminated union over `type`. Entries come from the model and must be sent back unchanged on later turns; providers that need them (for example Anthropic with tool use) can reject the request otherwise.

Every variant also carries these optional fields:

| Field    | Type             | Required | Default | Description                                          |
| -------- | ---------------- | -------- | ------- | ---------------------------------------------------- |
| `id`     | `string \| null` | optional | —       | Id the provider assigned to this entry.              |
| `format` | `string \| null` | optional | —       | Deprecated on the wire; still sent back unchanged.   |
| `index`  | `number`         | optional | —       | Position of this entry within the reply's reasoning. |

| `type`                         | Extra fields                                                                                                                                                      |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"reasoning.text"`             | `text?: string \| null`, `signature?: string \| null` — raw reasoning text with an optional provider signature.                                                   |
| `"reasoning.summary"`          | `summary: string` — a short summary of the reasoning.                                                                                                             |
| `"reasoning.encrypted"`        | `data: string` — encrypted reasoning the provider needs back verbatim.                                                                                            |
| `"reasoning.server_tool_call"` | `tool_name: string`, `arguments: string`, `result: string`, `tool_call_id?: string \| null`, plus any other keys — a server-side tool call made during reasoning. |

```ts
const detail: ReasoningDetail = { type: "reasoning.summary", summary: "Checked the units." };
```

## `Annotation`

Any annotation on an assistant `Message` (`annotations`): a `UrlCitationAnnotation`, `FileAnnotation` or `WebSearchCitationAnnotation`. Discriminate on `type`. `Annotation` is a package-root export; the three variant interfaces are folder exports only (`src/types/index.ts`, and `UrlCitationAnnotation` also from `src/openrouter/index.ts`).

```ts
type Annotation = UrlCitationAnnotation | FileAnnotation | WebSearchCitationAnnotation;
```

### `UrlCitationAnnotation`

URL citation populated by OpenRouter when a server tool (e.g. web search) returns sources.

| Field                      | Type             | Required | Default | Description                                                           |
| -------------------------- | ---------------- | -------- | ------- | --------------------------------------------------------------------- |
| `type`                     | `"url_citation"` | required | —       | Discriminator.                                                        |
| `url_citation.url`         | `string`         | required | —       | Absolute URL of the cited source.                                     |
| `url_citation.title`       | `string`         | required | —       | Page title as found by the search backend.                            |
| `url_citation.start_index` | `number`         | required | —       | Inclusive start index of the cited span within the assistant content. |
| `url_citation.end_index`   | `number`         | required | —       | Exclusive end index of the cited span within the assistant content.   |
| `url_citation.content`     | `string`         | optional | —       | Snippet from the source.                                              |
| `url_citation.uncited`     | `true`           | optional | —       | Set when the source was found but not cited in the reply.             |

### `FileAnnotation`

Parsed-file record. Sending it back on a later turn lets OpenRouter skip re-parsing the file.

| Field          | Type                                                                                         | Required | Default | Description                                         |
| -------------- | -------------------------------------------------------------------------------------------- | -------- | ------- | --------------------------------------------------- |
| `type`         | `"file"`                                                                                     | required | —       | Discriminator.                                      |
| `file.hash`    | `string`                                                                                     | required | —       | Content hash OpenRouter uses to recognize the file. |
| `file.name`    | `string`                                                                                     | optional | —       | Original file name.                                 |
| `file.content` | `Array<{ type: "text"; text: string } \| { type: "image_url"; image_url: { url: string } }>` | required | —       | Parsed content.                                     |

### `WebSearchCitationAnnotation`

Web-search citation from providers that run their own search.

| Field                                 | Type                    | Required | Default | Description                                        |
| ------------------------------------- | ----------------------- | -------- | ------- | -------------------------------------------------- |
| `type`                                | `"web_search_citation"` | required | —       | Discriminator.                                     |
| `web_search_citation.url`             | `string`                | required | —       | Absolute URL of the cited source.                  |
| `web_search_citation.title`           | `string \| null`        | required | —       | Page title, or `null` when the provider gave none. |
| `web_search_citation.cited_text`      | `string`                | optional | —       | Text the provider quoted from the source.          |
| `web_search_citation.encrypted_index` | `string`                | optional | —       | Opaque index the provider needs back verbatim.     |

```ts
for (const ann of message.annotations ?? []) {
  if (ann.type === "url_citation") {
    console.log(ann.url_citation.title, "→", ann.url_citation.url);
  }
}
```

## `Usage`

Cumulative token and cost accounting for a single agent run. Defined at `src/types/Message.ts`. The shape mirrors OpenRouter's `ResponseUsage` field on a chat-completion response.

**Accumulation semantics.** Every LLM call performed during a run contributes to a single `Usage` record. Numeric fields (including `cost`, every `*_tokens` field, and every nested `*_details` field) are **summed across calls**, recursively; `cost` is `0` (not absent) when every call cost `0`. Optional fields are **omitted** (rather than zeroed) when no provider in the run reported them. The agent reports the union of every field any provider returned during the run. **Booleans, strings and `null` are skipped, so `is_byok` is not on the run-level aggregate** — consult `Result.usageLog[i].usage.is_byok` for the per-call value. The merging logic lives in `src/lib/` (internal) and is invoked on each completion before being surfaced as `Result.usage`.

| Field                                                  | Type             | Required | Default | Description                                                                                                                                                                 |
| ------------------------------------------------------ | ---------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt_tokens`                                        | `number`         | required | —       | Total tokens the provider counted as input across all calls in the run.                                                                                                     |
| `completion_tokens`                                    | `number`         | required | —       | Total tokens the provider counted as output across all calls.                                                                                                               |
| `total_tokens`                                         | `number`         | required | —       | `prompt_tokens + completion_tokens`, for convenience.                                                                                                                       |
| `cost`                                                 | `number`         | optional | —       | Provider-reported cost in USD. Summed across calls; `0` when every call cost `0`.                                                                                           |
| `prompt_tokens_details`                                | `object`         | optional | —       | Fine-grained breakdown of prompt tokens. See sub-fields below.                                                                                                              |
| `prompt_tokens_details.cached_tokens`                  | `number`         | optional | —       | Tokens served from the provider's prompt cache.                                                                                                                             |
| `prompt_tokens_details.cache_write_tokens`             | `number`         | optional | —       | Tokens written into the provider's prompt cache on this turn.                                                                                                               |
| `prompt_tokens_details.audio_tokens`                   | `number`         | optional | —       | Audio-modality input tokens (provider-dependent).                                                                                                                           |
| `prompt_tokens_details.video_tokens`                   | `number`         | optional | —       | Video-modality input tokens (provider-dependent).                                                                                                                           |
| `completion_tokens_details`                            | `object`         | optional | —       | Fine-grained breakdown of completion tokens. See sub-fields below.                                                                                                          |
| `completion_tokens_details.reasoning_tokens`           | `number`         | optional | —       | Hidden chain-of-thought / reasoning tokens billed as completions.                                                                                                           |
| `completion_tokens_details.audio_tokens`               | `number`         | optional | —       | Audio-modality output tokens (provider-dependent).                                                                                                                          |
| `completion_tokens_details.image_tokens`               | `number`         | optional | —       | Image-modality output tokens (provider-dependent).                                                                                                                          |
| `completion_tokens_details.accepted_prediction_tokens` | `number`         | optional | —       | Predicted-output tokens that appeared in the completion.                                                                                                                    |
| `completion_tokens_details.rejected_prediction_tokens` | `number`         | optional | —       | Predicted-output tokens that did not appear in the completion.                                                                                                              |
| `server_tool_use_details`                              | `object`         | optional | —       | OpenRouter server-side tool usage — counts tools invoked by OpenRouter's own infrastructure (not host-executed tools).                                                      |
| `server_tool_use_details.tool_calls_requested`         | `number`         | optional | —       | Number of tool calls the model requested.                                                                                                                                   |
| `server_tool_use_details.tool_calls_executed`          | `number`         | optional | —       | Number of tool calls OpenRouter executed.                                                                                                                                   |
| `server_tool_use_details.web_search_requests`          | `number`         | optional | —       | Number of OpenRouter-hosted web search requests issued.                                                                                                                     |
| `deferred_tools_details`                               | `object`         | optional | —       | Usage of deferred tools, reported separately from the main counts.                                                                                                          |
| `deferred_tools_details.turns`                         | `number`         | required | —       | Number of turns that used deferred tools.                                                                                                                                   |
| `deferred_tools_details.prompt_tokens`                 | `number`         | required | —       | Prompt tokens those turns used.                                                                                                                                             |
| `deferred_tools_details.completion_tokens`             | `number`         | required | —       | Completion tokens those turns used.                                                                                                                                         |
| `deferred_tools_details.total_tokens`                  | `number`         | required | —       | Total tokens those turns used.                                                                                                                                              |
| `cost_details`                                         | `object \| null` | optional | —       | Cost broken down by upstream pricing component. Provider-dependent. OpenRouter can send `null` for the whole object; `Result.usage` never holds it.                         |
| `cost_details.upstream_inference_cost`                 | `number \| null` | optional | —       | Total upstream cost in USD before OpenRouter markup. `null` when OpenRouter does not report it.                                                                             |
| `cost_details.upstream_inference_prompt_cost`          | `number`         | optional | —       | Upstream prompt-token cost in USD.                                                                                                                                          |
| `cost_details.upstream_inference_completions_cost`     | `number`         | optional | —       | Upstream completion-token cost in USD.                                                                                                                                      |
| `cost_details.server_tool_cost`                        | `number \| null` | optional | —       | Cost of OpenRouter server-side tools in USD. `null` when OpenRouter does not report it.                                                                                     |
| `is_byok`                                              | `boolean`        | optional | —       | Whether the call was billed to the user's BYOK provider key. **Not on `Result.usage`** (booleans are skipped when summing) — only present on per-entry `usageLog[i].usage`. |

```ts
const usage: Usage = {
  prompt_tokens: 1240,
  completion_tokens: 318,
  total_tokens: 1558,
  cost: 0.00342,
  prompt_tokens_details: { cached_tokens: 800 },
  completion_tokens_details: { reasoning_tokens: 96 },
};
```

## `Result`

The result of an agent run. Defined at `src/types/Message.ts`. Returned by `Agent.run()` and surfaced as the payload of the `agent:end` event. Captures the run's id, the final assistant text, the full message transcript produced during the run, the reason the loop terminated, cumulative `Usage`, the per-call `usageLog` breakdown, every OpenRouter generation id observed, and — only for `stopReason === "error"` — a structured error.

| Field            | Type                                                                                          | Required                        | Default | Description                                                                                                                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------- | ------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runId`          | `string`                                                                                      | required                        | —       | Unique id of this run. Stable for the lifetime of one `Agent.run()` invocation. Matches the `runId` on every event emitted by the run.                                                                        |
| `content`        | `string`                                                                                      | required                        | `""`    | Final assistant text message after all tool calls in the run. Empty string if the run produced no assistant text (e.g. errored before the first turn, or the last turn was all tool calls).                   |
| `messages`       | `Message[]`                                                                                   | required                        | —       | Full conversation including all tool messages from this run. System messages are not stored here.                                                                                                             |
| `stopReason`     | `"done" \| "max_turns" \| "max_cost" \| "aborted" \| "length" \| "content_filter" \| "error"` | required                        | —       | Why the loop stopped. See the **stopReason values** section below for full semantics.                                                                                                                         |
| `usage`          | `Usage`                                                                                       | required                        | —       | Accumulated usage across every LLM call in the run (including `deps.chat`, `deps.embed`, `deps.transcribe`, `deps.decide`, and rolled-up subagent usage). `is_byok` is **not** aggregated. See `Usage` above. |
| `usageLog`       | `UsageLogEntry[]`                                                                             | required                        | —       | Per-call breakdown of `usage`. One entry per LLM call this run made directly; subagent invocations contribute a single rolled-up `"agent"` entry. See **`UsageLogEntry`** below.                              |
| `generationIds`  | `string[]`                                                                                    | required                        | —       | The id of each turn's response, in order, including the ids of retried attempts. Calls made through `deps.chat` are not included.                                                                             |
| `error`          | `{ code?: number; message: string; metadata?: Record<string, unknown> }`                      | optional                        | —       | Populated **iff** `stopReason === "error"`. See sub-fields below.                                                                                                                                             |
| `error.code`     | `number`                                                                                      | optional                        | —       | HTTP-style status or provider error code.                                                                                                                                                                     |
| `error.message`  | `string`                                                                                      | required (when `error` present) | —       | Human-readable error description.                                                                                                                                                                             |
| `error.metadata` | `Record<string, unknown>`                                                                     | optional                        | —       | Provider-supplied diagnostic blob (free-form).                                                                                                                                                                |

```ts
const result: Result = {
  runId: "run_a1b2c3",
  content: "The answer is 42.",
  messages: [
    { role: "user", content: "What is the answer?" },
    { role: "assistant", content: "The answer is 42." },
  ],
  stopReason: "done",
  usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
  usageLog: [
    {
      source: "turn",
      runId: "run_a1b2c3",
      generationId: "gen-abc123",
      model: "anthropic/claude-haiku-4.5",
      provider: "Anthropic",
      usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
    },
  ],
  generationIds: ["gen-abc123"],
};
```

## `UsageLogSource`

Origin tag for a `UsageLogEntry`. Discriminates which kind of LLM call the entry accounts for. Defined at `src/types/Message.ts`.

```ts
type UsageLogSource = "turn" | "tool" | "agent" | "embed" | "transcribe" | "decide";
```

| Value          | Source of the call                                                                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"turn"`       | A streaming turn from the run that owns this log (the agent loop's own LLM call).                                                                                                                                          |
| `"tool"`       | An LLM call a tool made via `deps.chat` from inside `Tool.execute`. Represents a call **made by** a tool, not the tool invocation itself.                                                                                  |
| `"agent"`      | A nested `Agent` invoked as a tool. Carries the subagent's full `Result.usage` as a single summary entry; the subagent's own per-call breakdown lives on its inner `Result` (reachable via the `INNER_RESULT_KEY` Symbol). |
| `"embed"`      | An embeddings call made via `deps.embed`.                                                                                                                                                                                  |
| `"transcribe"` | A transcription call made via `deps.transcribe`.                                                                                                                                                                           |
| `"decide"`     | An alpha Decisions call made via `deps.decide`.                                                                                                                                                                            |

## `UsageLogEntry`

A single LLM call's contribution to a run's accumulated usage. Defined at `src/types/Message.ts`. One entry is appended for every chat, embedding, transcription, or Decisions call the run made, regardless of where in the call tree it originated. Entries are in chronological order of completion.

The run-level invariant: `result.usage ≈ Σ result.usageLog[i].usage`, field-by-field for fields defined on at least one entry. `is_byok` is excluded from the aggregate.

| Field                | Type             | Required | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------- | ---------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`             | `UsageLogSource` | required | Discriminator. One of `"turn" \| "tool" \| "agent" \| "embed" \| "transcribe" \| "decide"`.                                                                                                                                                                                                                                                                                                                                                                                             |
| `runId`              | `string`         | required | Run id of the run that produced this entry. For `"agent"` entries this is the **subagent's** runId.                                                                                                                                                                                                                                                                                                                                                                                     |
| `parentRunId`        | `string`         | optional | Outer run id when this entry was produced inside a subagent (or, for `"agent"` entries, the parent's runId). Undefined for top-level activity.                                                                                                                                                                                                                                                                                                                                          |
| `usage`              | `Usage`          | required | Per-call usage (un-aggregated, with `is_byok` preserved when reported). For `"agent"` entries this is the subagent's aggregated `Result.usage`.                                                                                                                                                                                                                                                                                                                                         |
| `generationId`       | `string`         | optional | OpenRouter generation id, when the provider returned one. Present on `"turn"`; opportunistic on `"tool"`, `"embed"` and `"decide"`.                                                                                                                                                                                                                                                                                                                                                     |
| `toolUseId`          | `string`         | optional | Tool-call id that initiated the LLM call. Present on `"tool"`, `"agent"`, `"embed"`, `"transcribe"`, `"decide"`. Absent on `"turn"`.                                                                                                                                                                                                                                                                                                                                                    |
| `toolName`           | `string`         | optional | Tool name. Present whenever `toolUseId` is.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `embeddingModel`     | `string`         | optional | Embedding model slug. Present only on `"embed"` entries.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `transcriptionModel` | `string`         | optional | Transcription model slug. Present only on `"transcribe"` entries.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `decisionModel`      | `string`         | optional | Model slug that served the Decisions call (the response's `model`). Present only on `"decide"` entries. Same value as `model`; kept for backward compatibility.                                                                                                                                                                                                                                                                                                                         |
| `model`              | `string`         | optional | Model that served the call, from the response's `model` field: the concrete model, not a requested alias such as `"~openai/gpt-latest"`, and after any `models` fallback. When the response names none, the requested model (the request's `model`, else the client's chat default) if known. Set on `"turn"`, `"tool"` (including a per-call `deps.chat(…, { client: { model } })` override) and `"decide"`; unset on `"agent"` (use `flattenUsageLog`), `"embed"` and `"transcribe"`. |
| `provider`           | `string`         | optional | Upstream provider that served the call (e.g. `"OpenAI"`), from the response's `provider` field. Set on `"turn"`, `"tool"` and `"decide"` when OpenRouter returns one.                                                                                                                                                                                                                                                                                                                   |

Subagent invocations attach the subagent's full inner `Result` to their `"agent"` entry via a non-enumerable Symbol key — [`INNER_RESULT_KEY`](#inner_result_key) (re-exported from the package root). Use `flattenUsageLog` (below) to recurse into subagent inner logs and produce a flat list of leaf entries (`"turn"`, `"tool"`, `"embed"`, `"transcribe"`, `"decide"`).

## `INNER_RESULT_KEY`

A non-enumerable Symbol the loop attaches to two places. Defined at `src/types/Message.ts` (`INNER_RESULT_KEY`) and re-exported from the package root:

1. The outer `tool:end.metadata` (and corresponding tool-message metadata) of every subagent invocation — pointing to the subagent's full inner `Result`.
2. Each `"agent"` `UsageLogEntry` on the parent's `Result.usageLog` — also pointing to the subagent's inner `Result`.

Use it to drill from a parent's tool-end or usage-log entry into the subagent's own activity. Pair with [`flattenUsageLog`](#flattenusagelog) for a flat per-call breakdown across the whole call tree.

```ts
import { INNER_RESULT_KEY } from "@sftinc/openrouter-agent";

for (const entry of result.usageLog) {
  if (entry.source === "agent") {
    const inner = (entry as any)[INNER_RESULT_KEY];
    console.log(inner.runId, inner.usageLog.length);
  }
}
```

## `flattenUsageLog`

Helper for working with `Result.usageLog`. Re-exported from the package root.

```ts
import { flattenUsageLog, INNER_RESULT_KEY } from "@sftinc/openrouter-agent";

const flat = flattenUsageLog(result);
// flat: only "turn" | "tool" | "embed" | "transcribe" | "decide" entries — every "agent"
// summary is replaced by its subagent's expanded entries (recursively).
```

| Parameter | Type     | Required | Description                                                                       |
| --------- | -------- | -------- | --------------------------------------------------------------------------------- |
| `result`  | `Result` | required | The run's `Result` (or a subagent's inner `Result`). Its `usageLog` is flattened. |

**Returns:** a new `UsageLogEntry[]` containing only leaf entries. Subagent `"agent"` summaries are removed and replaced by the entries from their inner `Result.usageLog` (reached via the `INNER_RESULT_KEY` Symbol). An `"agent"` entry with no inner `Result` is kept as is. Order is preserved.

## `stopReason` values

`Result.stopReason` is the discriminator over how the agent loop terminated. Defined as a union literal at `src/types/Message.ts`.

| Value              | Required `error` field? | When it occurs                                                                                                                                                                                                 |
| ------------------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"done"`           | no                      | Clean termination — the assistant produced a final text reply with no further pending tool calls. The success path.                                                                                            |
| `"max_turns"`      | no                      | The loop reached the configured maximum turn count (`AgentConfig.maxTurns` or the per-run override) before the model emitted a final reply.                                                                    |
| `"max_cost"`       | no                      | The run's accumulated `usage.cost` reached the spending cap (`AgentConfig.maxCost` or the per-run override) before a model call. A clean stop: the session is saved.                                           |
| `"aborted"`        | no                      | The caller cancelled the run via the `AbortSignal` passed in `AgentRunOptions.signal` (or an equivalent transport-level abort).                                                                                |
| `"length"`         | no                      | The provider truncated output because it hit its own length cap (e.g. `max_tokens` saturated or a context-window ceiling was reached).                                                                         |
| `"content_filter"` | no                      | The provider refused or filtered the response under its content policy.                                                                                                                                        |
| `"error"`          | **yes**                 | A runtime or transport error occurred (network failure, provider 5xx, malformed response, a session store `get` or `set` that throws, etc.). `Result.error` is populated with `{ code?, message, metadata? }`. |
