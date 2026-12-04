/**
 * @file Turns the provider error in an assembled response into a thrown
 * {@link OpenRouterError}. Used by `ChatNamespace.complete` and, through the
 * folder index, by the agent loop, so every drained stream reports errors the same way.
 */

import { OpenRouterError } from "./errors.js";
import type { CompletionsResponse } from "./types.js";

/**
 * Returns the {@link OpenRouterError} for a response that carries a provider
 * error, or `undefined` when it does not.
 *
 * The top-level `error` wins over the first `choices[i].error`. The result's
 * `code`, `message` and `metadata` are the provider's (a choice that ended with
 * a bare `finish_reason: "error"` already carries code `502`), and `body` is the
 * whole response, so the partial output stays readable on `err.body`. Pure: it
 * only builds the error; the caller throws it.
 *
 * @example
 * ```ts
 * import { assembleCompletionsResponse, completionsResponseError } from "./openrouter";
 *
 * const res = assembleCompletionsResponse(chunks);
 * const err = completionsResponseError(res);
 * if (err) throw err;
 * ```
 *
 * @param res Required. A response from `assembleCompletionsResponse`.
 * @returns An `OpenRouterError` with `body` set to `res`, or `undefined` when neither `res.error` nor any choice's `error` is set.
 * @throws Never.
 * @see {@link assembleCompletionsResponse}
 */
export function completionsResponseError(res: CompletionsResponse): OpenRouterError | undefined {
  const err = res.error ?? res.choices.find((c) => c.error)?.error;
  return (
    err &&
    new OpenRouterError({ code: err.code, message: err.message, metadata: err.metadata, body: res })
  );
}
