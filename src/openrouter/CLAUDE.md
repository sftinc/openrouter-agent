The HTTP layer for OpenRouter: auth and headers, connection-level retry, SSE parsing, wire types, and the project-wide default-client registry. It does not run the agent loop.

Check request and response shapes against OpenRouter's OpenAPI spec (`https://openrouter.ai/openapi.json`) before changing wire types.

## Structure

`OpenRouterClient` builds one `Transport` and hands it to four namespaces: `chat`, `embeddings`, `audio.transcriptions` and `decisions`. Each takes its own defaults from `options.chat`, `options.embeddings`, `options.audio.transcriptions` and `options.decisions`. There is no top-level `model` option.

- **Chat always streams.** `chat.createStream` posts `stream: true` and yields parsed SSE chunks. `chat.create` drains that stream and folds it with `assembleCompletionsResponse` (its own file), which is exported from the folder; the agent loop uses it too. It joins `reasoning` and `refusal` deltas, merges `reasoning_details` fragments by (`type`, `index`) and appends entries with no `index` or another type whole, and collects `annotations`; no chunk is assumed to be usage-only. A provider error that ends the stream makes `create` reject with `OpenRouterError`, built by `completionsResponseError` (its own file, exported from the folder like the assembler); the partial response is on `err.body`, and a bare `finish_reason: "error"` gets code 502.
- **`LLMConfig` is open.** It has an index signature, so any request field compiles (typos too) and is sent unchanged; the library reads nothing from it. Typed fields cannot be widened by it. `CacheControl` (the `cache_control` marker, with `ttl`) is defined here and re-exported by the root.
- **Chat defaults are a shallow spread:** the fallback model `DEFAULT_CHAT_MODEL` and `opts.sessionId` as `session_id`, then the client's chat defaults, then the request. A field set to `undefined` in the defaults or the request is skipped, not sent as unset. Nested objects such as `reasoning` and `provider` are replaced whole, not merged.
- **Embeddings and transcriptions send the request as given and fill gaps from their defaults per field with `??`** (transcriptions: `model`, `language`, `temperature`, `provider`). Fallback models are `DEFAULT_EMBEDDINGS_MODEL` and `DEFAULT_TRANSCRIPTION_MODEL`.
- **Decisions (`decisions.ts`) is alpha.** `decisions.create` posts to `/alpha/decisions`, sends the request as given and fills `model`, `provider` and `user` from its defaults with `??` (fallback `DEFAULT_DECISIONS_MODEL`). Every Decisions symbol is `@experimental`. A `refusal` answer is data, not an error. With `OPENROUTER_DEBUG`, only the response is logged, never the request (`state` and `assets` can hold user content and images).
- **The default ids live in `models.ts` and in the `## Default models` table of `docs/api/openrouter.md`.** Look each family up at `https://openrouter.ai/api/v1/models` (chat), `https://openrouter.ai/api/v1/embeddings/models`, `https://openrouter.ai/api/v1/audio/transcriptions/models` and `https://openrouter.ai/api/v1/models?output_modalities=decisions` (the default `/models` listing hides Decisions models).
- **Registry (`default.ts`):** `setOpenRouterClient` overwrites one module-level client; `getOpenRouterClient` returns `undefined` when none is set. The fallback to a fresh client is built by `Agent` at its first run, not here.
- **`Transport`** owns the base URL, which is the API root (`https://openrouter.ai/api`; the version, or `alpha`, is in each namespace's path), the headers (`Authorization`, `HTTP-Referer` from `referer`, `X-OpenRouter-Title` from `title`) and the only read of `OPENROUTER_API_KEY`. Its constructor throws when there is no key.
- `OPENROUTER_DEBUG` turns on response logging in each namespace (plus a transcription's request settings), and logs non-2xx error responses in `Transport.fetchWithRetry`. Without it, errors surface only through the thrown `OpenRouterError`. Embedding vectors are redacted and transcription audio is never logged.

## Retry

All of it is in `retry.ts`: `withRetry`, `computeBackoffDelay`, `createRetryBudget`, `parseRetryAfter`, `defaultIsRetryable` and `DEFAULT_RETRY_CONFIG` (3 attempts, 500 ms initial delay, 8000 ms cap, 60 s idle timeout).

- **The client's `retry` reaches Agent runs** through `OpenRouterClient.retry` (the transport's resolved policy); precedence is run, agent, client, defaults.
- **This folder retries only the connection stage.** `Transport.fetchWithRetry` wraps the `fetch` call, so it covers non-2xx responses and fetch rejections. `StreamTruncatedError` and `IdleTimeoutError` raised mid-stream leave `chat.create` and `chat.createStream` unretried.
- **Mid-stream retry belongs to `src/agent/loop.ts`**, which wraps the whole stream in its own `withRetry` and passes its `retryBudget` in through `RequestOptions`. Both layers spend the same budget, so attempts don't multiply. Keep accepting a caller's budget.
- Backoff is exponential with full jitter. `Retry-After` is a floor, and the result is capped again at `maxDelayMs`.
- `defaultIsRetryable` returns false for `AbortError` and for an `OpenRouterError` whose status is not 408, 429, 500, 502, 503, 504, 524 or 529. A `RetryableProviderError` follows the same rule on its `code` (retried when it has none). Every other `Error` is retryable, including a `TypeError` from `fetch` and a JSON parse error from a bad SSE frame.

## Hazards

- **A missing `[DONE]` is tolerated** when a chunk already carried a non-null `finish_reason` or a top-level `error`: `chat.ts` swallows the `StreamTruncatedError` in that case. Tests pin this.
- **`parseSseStream` yields a trailing unterminated frame before it throws** the truncation error. Tests pin this too.
- The idle timer is armed for each `reader.read()`, so it measures the gap between chunks, not the whole response.
- `getOpenRouterClient`, `parseSseStream`, `assembleCompletionsResponse`, `completionsResponseError`, `withRetry`, `createRetryBudget` and `resolveRetryConfig` are exported from this folder's index but not from the package root. The chunk and choice types, `ErrorResponse`, `FunctionTool` and `RetryBudget` are root exports; the three `Annotation` variants are not. `Transport` and `DEFAULT_RETRY_CONFIG` are exported from neither.
