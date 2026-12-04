/**
 * @file Embeddings namespace. Wraps OpenRouter's `/embeddings` endpoint. See
 * https://openrouter.ai/docs/api/api-reference/embeddings/submit-an-embedding-request.
 *
 * Every request field is sent; `dimensions`, `encoding_format`, `input_type`,
 * `user` and `provider` fall back to the defaults per field. Resolution for
 * `model`, lowest → highest priority:
 *   1. Hardcoded fallback `"openai/text-embedding-3-small"`.
 *   2. {@link EmbeddingsDefaults.model} on the namespace.
 *   3. {@link EmbedRequest.model} per call.
 */

import { toRequestOptions, type Transport, type RequestOptions } from "./transport.js";
import { OpenRouterError } from "./errors.js";
import type { ErrorResponse } from "./types.js";

/**
 * Body of a request to {@link EmbeddingsNamespace.create}. Mirrors
 * OpenRouter's OpenAI-compatible embeddings shape.
 *
 * @example
 * ```ts
 * import { OpenRouterClient } from "./openrouter";
 * const client = new OpenRouterClient({ apiKey: process.env.OPENROUTER_API_KEY });
 * const res = await client.embeddings.create({
 *   input: ["hello", "world"],
 *   model: "openai/text-embedding-3-small",
 * });
 * ```
 */
export interface EmbedRequest {
  /** Any other request field is sent unchanged. */
  [key: string]: unknown;
  /** Embedding model id. Falls through to client default → hardcoded fallback `"openai/text-embedding-3-small"`. */
  model?: string;
  /**
   * What to embed. A string or an array of strings; token ids (`number[]`
   * or `number[][]`); `string[][]` (each inner array is the chunks of one
   * document); or multimodal inputs, each `{ content: [...] }` holding
   * `text`, `image_url`, `input_audio`, `input_video` or `input_file` parts.
   * Which shapes work depends on the model.
   */
  input:
    | string
    | string[]
    | string[][]
    | number[]
    | number[][]
    | Array<{
        content: Array<
          | { type: "text"; text: string }
          | { type: "image_url"; image_url: { url: string } }
          | { type: "input_audio"; input_audio: { data: string; format?: string } }
          | { type: "input_video"; input_video: { data: string; format?: string } }
          | { type: "input_file"; input_file: { data: string; format?: string } }
        >;
      }>;
  /** Optional output dimensionality. Rejected by models that don't support it. */
  dimensions?: number;
  /** Output encoding. Default `"float"`. */
  encoding_format?: "float" | "base64" | (string & {});
  /**
   * Provider-specific input classification. Cohere uses
   * `"search_query"` / `"search_document"` / `"classification"` /
   * `"clustering"`; Voyage uses `"query"` / `"document"`.
   */
  input_type?: string;
  /** End-user identifier. OpenRouter uses it; it is never sent to the provider. */
  user?: string;
  /** Provider routing preferences (`order`, `only`, `ignore`, `allow_fallbacks`, …). Sent unchanged. */
  provider?: Record<string, unknown>;
  /** Session identifier for grouping requests. Sent unchanged. */
  session_id?: string;
  /** Tracing metadata. Sent unchanged. */
  trace?: Record<string, unknown>;
}

/**
 * Parsed response from {@link EmbeddingsNamespace.create}. OpenAI-compatible
 * shape; some sub-fields are optional because providers populate them
 * inconsistently.
 */
export interface EmbedResponse {
  /** Server-assigned response id. */
  id: string;
  /**
   * Set when the provider answers HTTP 200 with an error body.
   * `embeddings.create` never resolves with it: it throws an
   * `OpenRouterError` built from it.
   */
  error?: ErrorResponse;
  /** Always `"list"`. Object discriminator. */
  object: "list";
  /** The model that actually served the request. */
  model: string;
  /** One entry per input, index-aligned. */
  data: Array<{
    object: "embedding";
    index: number;
    /** Vector when `encoding_format` is `"float"`; base64 string when `"base64"`. */
    embedding: number[] | string;
  }>;
  /** Token usage and (optionally) cost. */
  usage: {
    prompt_tokens: number;
    total_tokens: number;
    /** Optional credit cost. */
    cost?: number;
    /** Optional per-modality / cache breakdown. */
    prompt_tokens_details?: {
      cached_tokens?: number;
      text_tokens?: number;
      image_tokens?: number;
      audio_tokens?: number;
      video_tokens?: number;
    };
  };
}

/**
 * Default values applied to every {@link EmbeddingsNamespace.create}
 * request unless overridden per call. All fields optional. Field-level
 * resolution: per-call request > these defaults > hardcoded fallback
 * (`"openai/text-embedding-3-small"` for `model`).
 */
export interface EmbeddingsDefaults {
  /** Default embedding model. Falls back to `"openai/text-embedding-3-small"`. */
  model?: string;
  /** Default output dimensionality. */
  dimensions?: number;
  /** Default output encoding. */
  encoding_format?: "float" | "base64" | (string & {});
  /** Default provider-specific input classification. */
  input_type?: string;
  /** Default end-user identifier. OpenRouter uses it; it is never sent to the provider. */
  user?: string;
  /** Default provider routing preferences. */
  provider?: Record<string, unknown>;
}

/**
 * Embeddings namespace. Construct with a {@link Transport} and an optional
 * defaults object; expose as `client.embeddings` on
 * {@link OpenRouterClient}.
 *
 * @example
 * ```ts
 * import { OpenRouterClient } from "./openrouter";
 *
 * const client = new OpenRouterClient({
 *   apiKey: process.env.OPENROUTER_API_KEY,
 *   embeddings: { model: "openai/text-embedding-3-small", dimensions: 1536 },
 * });
 * const res = await client.embeddings.create({ input: ["hello", "world"] });
 * const vecs = res.data.map((d) => d.embedding as number[]);
 * ```
 */
export class EmbeddingsNamespace {
  private readonly transport: Transport;
  private readonly embeddingsDefaults: EmbeddingsDefaults;

  /**
   * @param transport Shared transport.
   * @param defaults Optional per-namespace defaults.
   */
  constructor(transport: Transport, defaults?: EmbeddingsDefaults) {
    this.transport = transport;
    this.embeddingsDefaults = defaults ?? {};
  }

  /** Read-only snapshot of the configured embeddings defaults. */
  get defaults(): EmbeddingsDefaults {
    return { ...this.embeddingsDefaults };
  }

  /**
   * POST a non-streaming embeddings request and return the parsed
   * {@link EmbedResponse}.
   *
   * Side effect: with `OPENROUTER_DEBUG` set, logs a non-2xx error body, or
   * a successful response with each vector replaced by its length.
   *
   * @param request The embed request. `input` is required. Every field of
   *   the request is sent, including ones this library does not know about.
   *   `model` falls through to {@link EmbeddingsDefaults.model}, then to
   *   `"openai/text-embedding-3-small"`; `dimensions`, `encoding_format`,
   *   `input_type`, `user` and `provider` each fall through to the same
   *   field of the defaults. A field set to `undefined` is not sent.
   * @param signalOrOptions Optional. Bare `AbortSignal` or {@link RequestOptions}.
   * @returns The parsed response: one `data` entry per input, index-aligned,
   *   each holding a vector (or a base64 string with
   *   `encoding_format: "base64"`); the `model` that served it; and `usage`
   *   with token counts and, when present, `cost`.
   * @throws {OpenRouterError} On a non-2xx response after retries, or on a
   *   200 response whose body carries an `error` object (its `code`,
   *   `message` and `metadata` are copied onto the error; `body` is the
   *   parsed response).
   * @throws An `AbortError` when `signal` aborts. A signal aborted with its
   *   own `reason` rejects with that reason. An abort during
   *   a retry backoff wait rejects with a plain `AbortError` instead.
   */
  async create(
    request: EmbedRequest,
    signalOrOptions?: AbortSignal | RequestOptions,
  ): Promise<EmbedResponse> {
    const opts = toRequestOptions(signalOrOptions);

    const d = this.embeddingsDefaults;
    const body = {
      ...request,
      model: request.model ?? d.model ?? "openai/text-embedding-3-small",
      dimensions: request.dimensions ?? d.dimensions,
      encoding_format: request.encoding_format ?? d.encoding_format,
      input_type: request.input_type ?? d.input_type,
      user: request.user ?? d.user,
      provider: request.provider ?? d.provider,
    };

    const response = await this.transport.fetchWithRetry(
      "/v1/embeddings",
      { method: "POST", body: JSON.stringify(body) },
      opts,
      "[openrouter:embed]",
    );

    const json = (await response.json()) as EmbedResponse;
    if (json.error) {
      throw new OpenRouterError({
        code: json.error.code,
        message: json.error.message,
        metadata: json.error.metadata,
        body: json,
      });
    }
    if (process.env.OPENROUTER_DEBUG) {
      const redacted = {
        ...json,
        data: json.data?.map((d) => {
          const dim = Array.isArray(d.embedding)
            ? d.embedding.length
            : typeof d.embedding === "string"
              ? d.embedding.length
              : 0;
          return { ...d, embedding: `<${dim} dims omitted>` };
        }),
      };
      // eslint-disable-next-line no-console
      console.log("[openrouter:embed] response:", JSON.stringify(redacted));
    }
    return json;
  }
}
