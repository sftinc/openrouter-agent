/**
 * @file Request, response, and defaults types for OpenRouter's
 * `/audio/transcriptions` endpoint. See
 * https://openrouter.ai/docs/api/api-reference/transcriptions/create-audio-transcriptions.
 *
 * The actual HTTP client class lives in `./transcriptions.ts`; this file is
 * type-only so that callers and other modules can import the shapes without
 * pulling in the runtime class.
 */

import type { ErrorResponse } from "../types.js";

/**
 * Body of a request to {@link TranscriptionsNamespace.create}. Mirrors
 * OpenRouter's `/audio/transcriptions` schema. `input_audio.data` is
 * base64-encoded raw bytes — **not** a data URI. The client does not
 * transform or validate it.
 *
 * @example
 * ```ts
 * import { OpenRouterClient } from "./openrouter";
 * const client = new OpenRouterClient({ apiKey: process.env.OPENROUTER_API_KEY });
 * const audio = await fs.promises.readFile("voice.wav");
 * const res = await client.audio.transcriptions.create({
 *   input_audio: { data: audio.toString("base64"), format: "wav" },
 *   language: "en",
 * });
 * console.log(res.text);
 * ```
 */
export interface TranscriptionRequest {
  /** Any other request field; sent to OpenRouter unchanged. */
  [key: string]: unknown;
  /**
   * Transcription model slug (e.g. `"openai/gpt-4o-mini-transcribe"`).
   * Falls back to {@link TranscriptionsDefaults.model}, then to the
   * package-level default `"openai/gpt-4o-mini-transcribe"`.
   */
  model?: string;
  /**
   * Audio to transcribe: base64 `data` (not a data URI) with its `format`
   * (e.g. `"wav"`, `"mp3"`), or a `url` (its `format` is optional).
   */
  input_audio: { data: string; format: string } | { url: string; format?: string };
  /** ISO-639-1 language hint (e.g. `"en"`). Auto-detected when omitted. */
  language?: string;
  /** Sampling temperature in `[0, 1]`. Provider default applies when omitted. */
  temperature?: number;
  /** Text that biases the transcription (vocabulary, style). */
  prompt?: string;
  /** Terms the audio is likely to contain. */
  keyterms?: string[];
  /** `"json"` or `"verbose_json"` (adds `segments`, `words`, `entities` where the provider has them). */
  response_format?: "json" | "verbose_json" | (string & {});
  /** Timestamp detail to return with `verbose_json`. */
  timestamp_granularities?: Array<"word" | "segment" | (string & {})>;
  /** Label speakers in the output. */
  diarize?: boolean;
  /** Provider routing preferences, sent as given. */
  provider?: Record<string, unknown>;
  /** End-user identifier. Never sent to the provider. */
  user?: string;
  /** Groups related requests under one session. */
  session_id?: string;
  /** Observability trace metadata. */
  trace?: Record<string, unknown>;
}

/**
 * Parsed response from {@link TranscriptionsNamespace.create}. `text` is
 * always populated on success; `usage` is typed as optional to mirror
 * defensive handling of providers that omit it.
 */
export interface TranscriptionResponse {
  /** The transcribed text. */
  text: string;
  /**
   * Set when the provider answers HTTP 200 with an error body. `create`
   * never resolves with it: it throws an `OpenRouterError` built from it.
   */
  error?: ErrorResponse;
  /** Token / duration / cost accounting. May be omitted by some providers. */
  usage?: {
    /** Duration of the input audio in seconds. */
    seconds?: number;
    /** Total tokens billed (input + output). */
    total_tokens: number;
    /** Input tokens billed. */
    input_tokens: number;
    /** Output tokens generated. */
    output_tokens: number;
    /** Optional cost in USD. */
    cost?: number;
  };
  /** Task name (`verbose_json` only). */
  task?: string;
  /** Detected language (`verbose_json` only). */
  language?: string;
  /** Audio duration in seconds (`verbose_json` only). */
  duration?: number;
  /** Overall confidence (`verbose_json` only, provider-dependent). */
  confidence?: number;
  /** Language detection confidence (`verbose_json` only, provider-dependent). */
  language_confidence?: number;
  /** Timed segments (`verbose_json` only). */
  segments?: Array<{
    id: number;
    start: number;
    end: number;
    text: string;
    seek?: number;
    tokens?: number[];
    temperature?: number;
    avg_logprob?: number;
    compression_ratio?: number;
    no_speech_prob?: number;
    channel?: number;
    speaker?: number;
    speaker_label?: string;
  }>;
  /** Timed words (`verbose_json` with word timestamps). */
  words?: Array<{
    word: string;
    start: number;
    end: number;
    type?: "word" | "audio_event" | (string & {});
    confidence?: number;
    channel?: number;
    speaker?: number;
    speaker_label?: string;
  }>;
  /** Named entities (`verbose_json` only, provider-dependent). */
  entities?: Array<{ text: string; type: string; start_char: number; end_char: number }>;
}

/**
 * Default values applied to every {@link TranscriptionsNamespace.create}
 * request unless overridden per call. All fields optional. Field-level
 * resolution: per-call request > these defaults > hardcoded fallback (model
 * only).
 */
export interface TranscriptionsDefaults {
  /** Default transcription model. Falls back to `"openai/gpt-4o-mini-transcribe"`. */
  model?: string;
  /** Default ISO-639-1 language hint. */
  language?: string;
  /** Default sampling temperature. */
  temperature?: number;
  /** Default provider routing preferences. */
  provider?: Record<string, unknown>;
}
