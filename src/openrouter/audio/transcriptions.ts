/**
 * @file Transcriptions namespace. Wraps OpenRouter's
 * `/audio/transcriptions` endpoint.
 *
 * Field-level resolution for `model`, lowest → highest:
 *   1. The default transcription model ({@link DEFAULT_TRANSCRIPTION_MODEL}).
 *   2. {@link TranscriptionsDefaults.model} on the namespace.
 *   3. {@link TranscriptionRequest.model} per call.
 */

import { debugOn } from "../../lib/index.js";
import { toRequestOptions, type Transport, type RequestOptions } from "../transport.js";
import { OpenRouterError } from "../errors.js";
import { DEFAULT_TRANSCRIPTION_MODEL } from "../models.js";
import type {
  TranscriptionRequest,
  TranscriptionResponse,
  TranscriptionsDefaults,
} from "./transcriptions.types.js";

/**
 * Transcriptions namespace. Expose as `client.audio.transcriptions` on
 * {@link OpenRouterClient}.
 *
 * @example
 * ```ts
 * import fs from "node:fs/promises";
 * import { OpenRouterClient } from "./openrouter";
 *
 * const client = new OpenRouterClient({
 *   apiKey: process.env.OPENROUTER_API_KEY,
 *   audio: { transcriptions: { language: "en" } },
 * });
 * const audio = await fs.readFile("voice.wav");
 * const res = await client.audio.transcriptions.create({
 *   input_audio: { data: audio.toString("base64"), format: "wav" },
 * });
 * console.log(res.text);
 * ```
 */
export class TranscriptionsNamespace {
  private readonly transport: Transport;
  private readonly transcriptionsDefaults: TranscriptionsDefaults;

  /**
   * @param transport Shared transport.
   * @param defaults Optional per-namespace defaults.
   */
  constructor(transport: Transport, defaults?: TranscriptionsDefaults) {
    this.transport = transport;
    this.transcriptionsDefaults = defaults ?? {};
  }

  /** Read-only snapshot of the configured transcription defaults. */
  get defaults(): TranscriptionsDefaults {
    return { ...this.transcriptionsDefaults };
  }

  /**
   * POST a transcription request and return the parsed response. Every
   * request field is sent; `model`, `language`, `temperature` and `provider`
   * fall back to the namespace defaults when the request leaves them unset.
   *
   * Side effect: with `OPENROUTER_DEBUG` set, logs a non-2xx error body, or
   * on success the request's model, format, language, temperature and
   * provider, then the response. The audio is never logged.
   *
   * @param request Transcription request. `input_audio` is required (base64 `data` or a `url`).
   * @param signalOrOptions Optional. Bare `AbortSignal` or {@link RequestOptions}.
   * @returns The parsed response: the transcribed `text`, `usage` when the
   *   provider reports it, and the `verbose_json` extras (`language`,
   *   `duration`, …) when requested.
   * @throws {OpenRouterError} On a non-2xx response after retries, or on a
   *   200 response whose body carries an `error` object (its `code`,
   *   `message` and `metadata` are copied onto the error; `body` is the
   *   parsed response).
   * @throws An `AbortError` when `signal` aborts. A signal aborted with its
   *   own `reason` rejects with that reason. An abort during
   *   a retry backoff wait rejects with a plain `AbortError` instead.
   */
  async create(
    request: TranscriptionRequest,
    signalOrOptions?: AbortSignal | RequestOptions,
  ): Promise<TranscriptionResponse> {
    const opts = toRequestOptions(signalOrOptions);

    const model = request.model ?? this.transcriptionsDefaults.model ?? DEFAULT_TRANSCRIPTION_MODEL;
    const language = request.language ?? this.transcriptionsDefaults.language;
    const temperature = request.temperature ?? this.transcriptionsDefaults.temperature;
    const provider = request.provider ?? this.transcriptionsDefaults.provider;

    const body = { ...request, model, language, temperature, provider };

    const response = await this.transport.fetchWithRetry(
      "/v1/audio/transcriptions",
      { method: "POST", body: JSON.stringify(body) },
      opts,
      "[openrouter:transcribe]",
    );

    const json = (await response.json()) as TranscriptionResponse;
    if (json.error) {
      throw new OpenRouterError({
        code: json.error.code,
        message: json.error.message,
        metadata: json.error.metadata,
        body: json,
      });
    }
    if (debugOn()) {
      // Request side: log only metadata, never the base64 audio data.
      const requestMeta = {
        model,
        format: request.input_audio.format,
        language,
        temperature,
        provider,
      };
      // eslint-disable-next-line no-console
      console.log("[openrouter:transcribe] request:", JSON.stringify(requestMeta));
      // eslint-disable-next-line no-console
      console.log("[openrouter:transcribe] response:", JSON.stringify(json));
    }
    return json;
  }
}
