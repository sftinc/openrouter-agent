/**
 * @file `OpenRouterClient` — thin shell around `Transport` plus four
 * namespace classes (chat, embeddings, audio.transcriptions, decisions). Each
 * endpoint owns its own defaults and request/response types; transport-level
 * concerns (auth, headers, retry) live on the shared {@link Transport}.
 */

import { Transport, isLocalhostUrl } from "./transport.js";
import { ChatNamespace } from "./chat.js";
import { EmbeddingsNamespace, type EmbeddingsDefaults } from "./embeddings.js";
import { AudioNamespace } from "./audio/index.js";
import { DecisionsNamespace, type DecisionsDefaults } from "./decisions.js";
import type { LLMConfig } from "./types.js";
import type { TranscriptionsDefaults } from "./audio/index.js";
import type { RetryConfig } from "./retry.js";

/**
 * Options for {@link OpenRouterClient}. Top-level fields are
 * transport-shared (`apiKey`, `referer`, `title`, `retry`); per-modality
 * defaults live under `chat`, `embeddings`, `audio.transcriptions` and
 * `decisions`.
 *
 * @example
 * ```ts
 * import { OpenRouterClient } from "./openrouter";
 *
 * const client = new OpenRouterClient({
 *   apiKey: process.env.OPENROUTER_API_KEY,
 *   referer: "https://myapp.com",
 *   title: "my-app",
 *   chat: { model: "vendor/model", temperature: 0.2 },
 *   embeddings: { model: "vendor/model" },
 *   audio: { transcriptions: { model: "vendor/model" } },
 * });
 * ```
 */
export interface OpenRouterClientOptions {
  /** OpenRouter API key. Falls back to `OPENROUTER_API_KEY` env var. */
  apiKey?: string;
  /** Optional `HTTP-Referer` value for OpenRouter app attribution. */
  referer?: string;
  /** Optional `X-OpenRouter-Title` value (only used when `referer` is set). */
  title?: string;
  /** Retry policy shared across all namespaces. */
  retry?: RetryConfig;
  /** Defaults applied to every chat completion request. */
  chat?: LLMConfig;
  /** Defaults applied to every embeddings request. */
  embeddings?: EmbeddingsDefaults;
  /** Defaults applied to audio sub-namespaces. */
  audio?: { transcriptions?: TranscriptionsDefaults };
  /**
   * Defaults applied to every Decisions request.
   *
   * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
   *
   * @experimental
   */
  decisions?: DecisionsDefaults;
}

/**
 * Root OpenRouter client. Exposes one namespace per endpoint family:
 *
 * - `client.chat` — chat completions ({@link ChatNamespace})
 * - `client.embeddings` — embeddings ({@link EmbeddingsNamespace})
 * - `client.audio.transcriptions` — speech-to-text ({@link AudioNamespace})
 * - `client.decisions` — typed answers to typed questions, alpha
 *   ({@link DecisionsNamespace})
 *
 * Holds the {@link Transport} privately; it is shared across all four
 * namespaces. There is no top-level `model` / `embedModel` /
 * `transcriptionModel` — every model lives under its namespace.
 *
 * @example
 * ```ts
 * import { OpenRouterClient } from "@sftinc/openrouter-agent";
 *
 * const client = new OpenRouterClient({
 *   apiKey: process.env.OPENROUTER_API_KEY,
 * });
 * const res = await client.chat.create({
 *   messages: [{ role: "user", content: "hi" }],
 * });
 * ```
 */
export class OpenRouterClient {
  /** Chat completions namespace. */
  readonly chat: ChatNamespace;
  /** Embeddings namespace. */
  readonly embeddings: EmbeddingsNamespace;
  /** Audio sub-namespaces. */
  readonly audio: AudioNamespace;
  /**
   * Decisions namespace.
   *
   * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
   *
   * @experimental
   */
  readonly decisions: DecisionsNamespace;
  /**
   * The resolved retry policy: `options.retry` filled in with the defaults
   * (`maxAttempts: 3`, `initialDelayMs: 500`, `maxDelayMs: 8000`,
   * `idleTimeoutMs: 60_000`, `isRetryable: defaultIsRetryable`). The
   * transport retries connections with it, and an {@link Agent} run on this
   * client starts from it: the agent's `retry` and the run's `retry` are
   * merged on top, field by field. Read-only; it never changes after
   * construction.
   *
   * @example
   * ```ts
   * import { OpenRouterClient } from "./openrouter";
   *
   * const client = new OpenRouterClient({ retry: { maxAttempts: 1 } });
   * client.retry.maxAttempts; // 1
   * client.retry.maxDelayMs;  // 8000
   * ```
   */
  readonly retry: Required<RetryConfig>;

  /**
   * Build a client. It makes no request.
   *
   * Side effect: `console.warn` when `title` is set without `referer`
   * (OpenRouter ignores the title then), or when `referer` is a localhost
   * URL and `title` is unset (OpenRouter needs the title then).
   *
   * @param options Optional. Transport options and per-namespace defaults;
   *   every field is optional. `apiKey` falls back to `OPENROUTER_API_KEY`.
   * @throws {Error} When no `apiKey` is passed and `OPENROUTER_API_KEY` is unset.
   */
  constructor(options: OpenRouterClientOptions = {}) {
    if (options.title && !options.referer) {
      // eslint-disable-next-line no-console
      console.warn(
        "[OpenRouterClient] `title` was provided without `referer`. OpenRouter ignores `X-OpenRouter-Title` unless `HTTP-Referer` is also set, so the title will not appear in OpenRouter logs or rankings. See https://openrouter.ai/docs/app-attribution",
      );
    }
    if (options.referer && !options.title && isLocalhostUrl(options.referer)) {
      // eslint-disable-next-line no-console
      console.warn(
        `[OpenRouterClient] \`referer\` is a localhost URL (${options.referer}) but \`title\` was not provided. OpenRouter requires \`X-OpenRouter-Title\` alongside a localhost \`HTTP-Referer\` for the app to be tracked. See https://openrouter.ai/docs/app-attribution`,
      );
    }

    const transport = new Transport({
      apiKey: options.apiKey,
      referer: options.referer,
      title: options.title,
      retry: options.retry,
    });
    this.retry = transport.retry;
    this.chat = new ChatNamespace(transport, options.chat);
    this.embeddings = new EmbeddingsNamespace(transport, options.embeddings);
    this.audio = new AudioNamespace(transport, options.audio);
    this.decisions = new DecisionsNamespace(transport, options.decisions);
  }
}
