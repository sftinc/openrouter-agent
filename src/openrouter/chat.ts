/**
 * @file Chat completions namespace. Wraps OpenRouter's
 * `/chat/completions` endpoint and exposes two methods:
 *
 * - {@link ChatNamespace.completeStream} — POSTs `stream: true` and yields
 *   parsed SSE chunks. The only method that hits the network.
 * - {@link ChatNamespace.complete} — drains `completeStream` and folds the
 *   chunks into one {@link CompletionsResponse} with
 *   {@link assembleCompletionsResponse}. There is no separate non-streaming
 *   HTTP path; both methods drive the same SSE flow upstream.
 *
 * Field-level resolution per request, lowest → highest priority:
 *   1. The default chat model ({@link DEFAULT_CHAT_MODEL}).
 *   2. Defaults configured on the namespace (constructor arg).
 *   3. Fields supplied on the per-call request.
 *   4. `stream` is forced (`true`) and never overridable.
 *
 * See https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion.
 */

import { toRequestOptions, type Transport, type RequestOptions } from "./transport.js";
import { withoutUndefined } from "../lib/index.js";
import { DEFAULT_CHAT_MODEL } from "./models.js";
import { parseSseStream } from "./sse.js";
import { StreamTruncatedError } from "./errors.js";
import { assembleCompletionsResponse } from "./assembleCompletionsResponse.js";
import { completionsResponseError } from "./completionsResponseError.js";
import type {
  CompletionChunk,
  CompletionsRequest,
  CompletionsResponse,
  LLMConfig,
} from "./types.js";

/**
 * Chat completions namespace. Construct with a {@link Transport} and an
 * optional defaults object; expose as `client.chat` on
 * {@link OpenRouterClient}.
 *
 * @example
 * ```ts
 * import { OpenRouterClient } from "./openrouter";
 *
 * const client = new OpenRouterClient({
 *   apiKey: process.env.OPENROUTER_API_KEY,
 *   chat: { temperature: 0.2 },
 * });
 * const res = await client.chat.complete({
 *   messages: [{ role: "user", content: "hi" }],
 * });
 * for await (const chunk of client.chat.completeStream({
 *   messages: [{ role: "user", content: "hi" }],
 * })) {
 *   process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
 * }
 * ```
 */
export class ChatNamespace {
  /** Shared transport (auth, retry, fetch). */
  private readonly transport: Transport;
  /** Per-namespace defaults. May be empty. */
  private readonly chatDefaults: LLMConfig;

  /**
   * @param transport Shared transport instance.
   * @param defaults Optional defaults applied to every request unless
   *   overridden per call. All fields optional.
   */
  constructor(transport: Transport, defaults?: LLMConfig) {
    this.transport = transport;
    this.chatDefaults = defaults ?? {};
  }

  /**
   * Read-only snapshot of the configured chat defaults. Returns a fresh
   * object on each call.
   */
  get defaults(): LLMConfig {
    return { ...this.chatDefaults };
  }

  /**
   * POSTs a chat completion with `stream: true` and yields parsed SSE
   * chunks ({@link CompletionChunk}) as they arrive. One chunk near the end
   * carries `usage`; its `choices` may be non-empty, so read `usage` from
   * whichever chunk has it.
   *
   * Side effect: with `OPENROUTER_DEBUG` set, a non-2xx error body is
   * logged, and the chunks are kept, folded with
   * {@link assembleCompletionsResponse} and logged once the stream ends. That
   * includes a stream that ends without `[DONE]` after a terminal
   * `finish_reason` or error chunk; a stream that throws mid-way is not logged.
   *
   * @example
   * ```ts
   * import { OpenRouterClient } from "@sftinc/openrouter-agent";
   *
   * const client = new OpenRouterClient({ apiKey: process.env.OPENROUTER_API_KEY });
   * for await (const chunk of client.chat.completeStream({ messages: [{ role: "user", content: "hi" }] })) {
   *   process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
   * }
   * ```
   *
   * @param request Required. Completion request; `messages` is required, any
   *   other field overrides the namespace defaults.
   * @param signalOrOptions Optional. Bare `AbortSignal` or {@link RequestOptions}.
   * @returns An async generator of parsed chunks in arrival order. Nothing is
   *   sent until the first `next()`. It returns at `[DONE]`, or when the body
   *   ends after a terminal `finish_reason` or a top-level `error`; a provider
   *   error arrives as a chunk, not a throw. However iteration ends (done,
   *   `break` or a throw), the response body is cancelled.
   * @throws {OpenRouterError} On a non-2xx response, after retries.
   * @throws {StreamTruncatedError} When the response has no body, or the
   *   stream ends without `[DONE]`, a terminal `finish_reason` or a top-level
   *   `error` chunk. Not retried here.
   * @throws {IdleTimeoutError} When no chunk arrives within `idleTimeoutMs`.
   *   Not retried here.
   * @throws {SyntaxError} When an SSE frame's data is not valid JSON.
   * @throws An `AbortError` when `signal` aborts. A signal aborted with its
   *   own `reason` rejects the request or the stream with that reason. An abort during
   *   a retry backoff wait rejects with a plain `AbortError` instead.
   */
  async *completeStream(
    request: CompletionsRequest,
    signalOrOptions?: AbortSignal | RequestOptions,
  ): AsyncGenerator<CompletionChunk, void, void> {
    const opts = toRequestOptions(signalOrOptions);

    const body = JSON.stringify({
      model: DEFAULT_CHAT_MODEL,
      session_id: opts.sessionId,
      ...withoutUndefined(this.chatDefaults),
      ...withoutUndefined(request),
      stream: true as const,
    });

    const response = await this.transport.fetchWithRetry(
      "/v1/chat/completions",
      { method: "POST", body },
      opts,
      "[openrouter:stream]",
      { Accept: "text/event-stream" },
    );

    if (!response.body) {
      throw new StreamTruncatedError({
        message: "streaming response had no body",
        partialContentLength: 0,
      });
    }

    const debug = !!process.env.OPENROUTER_DEBUG;
    const debugChunks: CompletionChunk[] = [];
    let sawTerminalFinishReason = false;
    let partialContentLength = 0;
    try {
      try {
        for await (const payload of parseSseStream(response.body, {
          idleTimeoutMs: opts.retryConfig?.idleTimeoutMs ?? this.transport.retry.idleTimeoutMs,
        })) {
          const chunk = payload as CompletionChunk;
          if (debug) debugChunks.push(chunk);
          if (chunk.error) sawTerminalFinishReason = true;
          for (const c of chunk.choices ?? []) {
            if (c.finish_reason != null) sawTerminalFinishReason = true;
            if (typeof c.delta?.content === "string")
              partialContentLength += c.delta.content.length;
          }
          yield chunk;
        }
      } catch (err) {
        if (!(err instanceof StreamTruncatedError)) throw err;
        // A terminal finish_reason or error chunk makes a missing [DONE] harmless.
        if (!sawTerminalFinishReason) {
          throw new StreamTruncatedError({
            message: err.message,
            generationId: err.generationId,
            partialContentLength,
          });
        }
      }
      if (debug) {
        const assembled = assembleCompletionsResponse(debugChunks);
        const hasToolCalls = (assembled.choices ?? []).some(
          (c) => Array.isArray(c.message?.tool_calls) && c.message.tool_calls.length > 0,
        );
        const debugBody = JSON.stringify(assembled);
        // eslint-disable-next-line no-console
        console.log(
          "[openrouter:stream] response:",
          hasToolCalls ? `\x1b[33m${debugBody}\x1b[0m` : debugBody,
        );
      }
    } finally {
      response.body.cancel().catch(() => {});
    }
  }

  /**
   * Drain {@link ChatNamespace.completeStream} and return one
   * {@link CompletionsResponse} folded by {@link assembleCompletionsResponse}.
   * The wire path is always streaming.
   *
   * Assembled: content, tool calls, reasoning, reasoning details, refusal,
   * annotations, usage, provider, system fingerprint, and the top-level and
   * per-choice errors. Not assembled: images, audio, logprobs, the `debug`
   * echo and `openrouter_metadata`; use {@link ChatNamespace.completeStream}
   * to read those from the chunks.
   *
   * A provider error that ends the stream rejects the call with an
   * {@link OpenRouterError} (see {@link completionsResponseError}). The partial
   * response, with whatever output arrived, is on `err.body`. A choice that ends
   * with `finish_reason: "error"` and no error object gets code `502`.
   *
   * Side effect: with `OPENROUTER_DEBUG` set, the assembled response is logged
   * once, by {@link ChatNamespace.completeStream}, also when a provider error
   * then makes `complete` throw.
   *
   * @example
   * ```ts
   * import { OpenRouterClient } from "@sftinc/openrouter-agent";
   *
   * const client = new OpenRouterClient({ apiKey: process.env.OPENROUTER_API_KEY });
   * const res = await client.chat.complete({ messages: [{ role: "user", content: "hi" }] });
   * console.log(res.choices[0]?.message.content);
   * ```
   *
   * @param request Required. Completion request; `messages` is required, any
   *   other field overrides the namespace defaults.
   * @param signalOrOptions Optional. Bare `AbortSignal` or {@link RequestOptions}.
   * @returns The assembled response, once the stream has ended without a provider error.
   * @throws {OpenRouterError} On a non-2xx response, after retries. Also when
   *   the provider reports an error mid-stream (top-level or on a choice):
   *   `code` is the provider's, or `502` for a bare `finish_reason: "error"`,
   *   and the partial response is on `err.body`. A mid-stream error is not
   *   retried.
   * @throws {StreamTruncatedError} When the response has no body, or the
   *   stream ends without `[DONE]`, a terminal `finish_reason` or a provider
   *   error. Not retried here.
   * @throws {IdleTimeoutError} When no chunk arrives within `idleTimeoutMs`.
   *   Not retried here.
   * @throws {SyntaxError} When an SSE frame's data is not valid JSON.
   * @throws An `AbortError` when `signal` aborts. A signal aborted with its
   *   own `reason` rejects the request or the stream with that reason. An abort during
   *   a retry backoff wait rejects with a plain `AbortError` instead.
   * @see {@link assembleCompletionsResponse}
   * @see {@link completionsResponseError}
   */
  async complete(
    request: CompletionsRequest,
    signalOrOptions?: AbortSignal | RequestOptions,
  ): Promise<CompletionsResponse> {
    const chunks: CompletionChunk[] = [];
    for await (const chunk of this.completeStream(request, signalOrOptions)) {
      chunks.push(chunk);
    }
    const assembled = assembleCompletionsResponse(chunks);
    const err = completionsResponseError(assembled);
    if (err) throw err;
    return assembled;
  }
}
