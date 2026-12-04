/**
 * @file Stream-level error classes raised from the SSE consumer.
 *
 * `StreamTruncatedError` and `IdleTimeoutError` are part of the retry surface
 * (see `src/openrouter/retry.ts`). The response body is cancelled when
 * iteration ends, which frees the socket.
 */

/**
 * Thrown by the SSE consumer when the upstream response body ends without the
 * `[DONE]` sentinel. Within the agent loop's pre-first-content-delta window
 * this error is retryable; past that window it surfaces as
 * `stopReason: "error"` and the session is not persisted.
 *
 * @example
 * ```ts
 * import { StreamTruncatedError } from "./openrouter";
 *
 * try {
 *   for await (const chunk of client.chat.completeStream({ messages })) { ... }
 * } catch (err) {
 *   if (err instanceof StreamTruncatedError) {
 *     console.warn(`upstream truncated after ${err.partialContentLength} chars`);
 *   }
 * }
 * ```
 */
export class StreamTruncatedError extends Error {
  /** Discriminator (`Error.name`). */
  readonly name = "StreamTruncatedError" as const;
  /** OpenRouter generation id observed before truncation, if one was assigned. */
  readonly generationId?: string;
  /** Total `delta.content` length accumulated before the stream was cut. */
  readonly partialContentLength: number;

  /**
   * @param params Constructor params.
   * @param params.message Human-readable message (becomes `Error.message`).
   * @param params.generationId Optional OpenRouter generation id observed before truncation.
   * @param params.partialContentLength Total `delta.content` characters emitted before the cut.
   */
  constructor(params: { message: string; generationId?: string; partialContentLength: number }) {
    super(params.message);
    this.generationId = params.generationId;
    this.partialContentLength = params.partialContentLength;
  }
}

/**
 * Thrown by the SSE consumer when no chunk arrives within the configured
 * `idleTimeoutMs` window. Within the agent loop's pre-first-content-delta
 * window this error is retryable.
 *
 * @example
 * ```ts
 * import { IdleTimeoutError } from "./openrouter";
 *
 * try {
 *   for await (const chunk of client.chat.completeStream({ messages })) { ... }
 * } catch (err) {
 *   if (err instanceof IdleTimeoutError) {
 *     console.warn(`upstream wedged: no chunk in ${err.idleMs}ms`);
 *   }
 * }
 * ```
 */
export class IdleTimeoutError extends Error {
  /** Discriminator (`Error.name`). */
  readonly name = "IdleTimeoutError" as const;
  /** Configured idle window that elapsed without a chunk, in ms. */
  readonly idleMs: number;

  /**
   * @param params Constructor params.
   * @param params.message Human-readable message (becomes `Error.message`).
   * @param params.idleMs The idle window that elapsed without a chunk.
   */
  constructor(params: { message: string; idleMs: number }) {
    super(params.message);
    this.idleMs = params.idleMs;
  }
}

/**
 * Error thrown by {@link OpenRouterClient} when OpenRouter returns a non-2xx
 * response, when an embeddings or transcription response is a 200 with an
 * error body, or when `chat.complete` sees a provider error mid-stream. The
 * status (or the provider's code) is on {@link OpenRouterError.code}; the
 * parsed body (if any) is on {@link OpenRouterError.body}; provider-specific
 * extras (moderation reasons, the upstream provider's code, …) on
 * {@link OpenRouterError.metadata}.
 *
 * Common codes, from OpenRouter's errors page:
 *   - `400`: bad request (invalid or missing parameters).
 *   - `401`: invalid or disabled API key, or an expired OAuth session.
 *   - `402`: out of credits on the account or the key.
 *   - `403`: blocked by moderation or a guardrail, the key's own limit is
 *     spent, or the key lacks permission.
 *   - `408`: the request timed out.
 *   - `429`: rate limited. Wait `retryAfterMs` (read from `Retry-After`)
 *     when it is set.
 *   - `502`: the model is down, or its provider sent an invalid response.
 *   - `503`: no provider meets the routing rules, or the provider is
 *     overloaded.
 *
 * For chat completions, a provider error that interrupts generation
 * carries a typed `metadata.error_type` (such as `"rate_limit_exceeded"`).
 * OpenRouter advises relying on it over the status alone.
 *
 * @example
 * ```ts
 * import { OpenRouterClient, OpenRouterError } from "@sftinc/openrouter-agent";
 *
 * const client = new OpenRouterClient();
 * const messages = [{ role: "user" as const, content: "hi" }];
 * try {
 *   await client.chat.complete({ messages });
 * } catch (err) {
 *   if (err instanceof OpenRouterError && err.code === 429) {
 *     console.warn("rate limited; retry after", err.retryAfterMs, "ms");
 *   } else {
 *     throw err;
 *   }
 * }
 * ```
 */
export class OpenRouterError extends Error {
  /** HTTP status, or the provider's code when the error came in a 200 body or mid-stream. */
  readonly code: number;
  /**
   * Parsed JSON body of the error response, or `undefined` if the body was
   * not JSON. For an error in a 200 body it is the whole response; for a
   * mid-stream chat error, the partial response assembled so far.
   */
  readonly body?: unknown;
  /** Provider-specific extra detail, read from the error's `metadata`. */
  readonly metadata?: Record<string, unknown>;
  /**
   * Milliseconds to wait before retrying, parsed from the `Retry-After`
   * response header. Used by the retry helper as a lower bound on the next
   * backoff delay (re-capped at the configured `maxDelayMs`). `undefined`
   * when the header was absent or unparseable.
   */
  readonly retryAfterMs?: number;

  /**
   * @param params Constructor params.
   * @param params.code HTTP status code.
   * @param params.message Human-readable message (becomes `Error.message`).
   * @param params.body Optional parsed response body.
   * @param params.metadata Optional provider metadata.
   * @param params.retryAfterMs Optional parsed `Retry-After` header in milliseconds.
   */
  constructor(params: {
    code: number;
    message: string;
    body?: unknown;
    metadata?: Record<string, unknown>;
    retryAfterMs?: number;
  }) {
    super(params.message);
    this.name = "OpenRouterError";
    this.code = params.code;
    this.body = params.body;
    this.metadata = params.metadata;
    this.retryAfterMs = params.retryAfterMs;
  }
}
