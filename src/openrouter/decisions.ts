/**
 * @file Decisions namespace. Wraps OpenRouter's alpha `/alpha/decisions`
 * endpoint: typed questions (`noul`, `choice`, `score`, `box`) about the
 * content in `state`, one typed answer per question. See
 * https://openrouter.ai/docs/guides/community/multimodal-decisions.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * Every request field is sent; `provider` and `user` fall back to the
 * defaults per field. Resolution for `model`, lowest → highest priority:
 *   1. The default decisions model ({@link DEFAULT_DECISIONS_MODEL}).
 *   2. {@link DecisionsDefaults.model} on the namespace.
 *   3. {@link DecisionsRequest.model} per call.
 */

import { debugOn } from "../lib/index.js";
import { toRequestOptions, type Transport, type RequestOptions } from "./transport.js";
import { OpenRouterError } from "./errors.js";
import { DEFAULT_DECISIONS_MODEL } from "./models.js";
import type { ErrorResponse } from "./types.js";
import type { Usage } from "../types/index.js";

/**
 * Free-form guidance or content: a plain string, or a JSON object or array of
 * structured guidance. Used for `state`, `instructions`, `criteria` and a
 * score answer's `legend`.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsGuidance } from "@sftinc/openrouter-agent";
 *
 * const state: DecisionsGuidance = { ticket: "Checkout shows a blank page.", plan: "pro" };
 * ```
 */
export type DecisionsGuidance = string | Record<string, unknown> | unknown[];

/**
 * Body of a request to `client.decisions.create`. Asks a Decisions model typed
 * questions about the content in `state`.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsRequest } from "@sftinc/openrouter-agent";
 *
 * const request: DecisionsRequest = {
 *   state: "Checkout shows a blank page.",
 *   questions: { bug: { type: "noul", instructions: "Is this a bug report?" } },
 * };
 * ```
 */
export interface DecisionsRequest {
  /** Any other request field is sent unchanged. */
  [key: string]: unknown;
  /**
   * Decisions model id. OpenRouter requires one; when omitted it falls
   * through to the client default, then to the default decisions model.
   */
  model?: string;
  /**
   * The content to evaluate: a plain string, or a JSON object or array of
   * related context. Images, audio and video go in as `image_url`,
   * `input_audio` and `video_url` parts; PNG and JPEG images can instead go
   * once in `assets` and be referenced by key.
   */
  state: DecisionsGuidance;
  /** The questions to answer, keyed by a name you choose. Answers come back under the same keys. */
  questions: Record<string, DecisionsQuestion>;
  /**
   * Images keyed by reference string. Write a reference wherever the image
   * belongs in `state`, `instructions` or `criteria`; every asset must be
   * referenced at least once, or the request fails with `400` naming the
   * unused key. TypeSafe Jev endpoints read a reference as a whole string
   * value or inside longer text. Every other provider has each whole-string
   * reference resolved to an `image_url` part, so it is accepted only where
   * that provider reads `image_url` parts (top-level `state` items), and a
   * reference inside longer text fails with `400`. `image_url` parts and
   * `assets` can be mixed in one request.
   */
  assets?: Record<string, DecisionsImageAsset>;
  /** Provider routing preferences (`order`, `only`, `ignore`, `allow_fallbacks`, …). Sent unchanged. */
  provider?: Record<string, unknown>;
  /** Tracing metadata. Sent unchanged. */
  trace?: Record<string, unknown>;
  /**
   * Groups related requests for observability; never sent to the provider.
   * At most 256 characters.
   */
  session_id?: string;
  /** End-user identifier. At most 256 characters. */
  user?: string;
}

/**
 * An image sent once in {@link DecisionsRequest.assets} and referenced by its
 * key.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsImageAsset } from "@sftinc/openrouter-agent";
 *
 * const asset: DecisionsImageAsset = { format: "png", data_base64: "iVBORw0KGgo=" };
 * ```
 */
export interface DecisionsImageAsset {
  /** Always `"image"` when set. */
  type?: "image";
  /** Image file format. */
  format: "png" | "jpg" | "jpeg" | (string & {});
  /** The PNG or JPEG file in standard base64, with no `data:` prefix. */
  data_base64: string;
}

/**
 * One question in {@link DecisionsRequest.questions}, discriminated on
 * `type`: a boolean (`noul`), a choice, an ordered score, or an image
 * bounding box.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsQuestion } from "@sftinc/openrouter-agent";
 *
 * const q: DecisionsQuestion = { type: "score", criteria: ["low", "medium", "high"] };
 * ```
 */
export type DecisionsQuestion =
  DecisionsNoulQuestion | DecisionsChoiceQuestion | DecisionsScoreQuestion | DecisionsBoxQuestion;

/**
 * A yes-or-no question. The answer is a {@link DecisionsNoulAnswer}.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsNoulQuestion } from "@sftinc/openrouter-agent";
 *
 * const q: DecisionsNoulQuestion = { type: "noul", instructions: "Is this a bug report?" };
 * ```
 */
export interface DecisionsNoulQuestion {
  type: "noul";
  /** What to decide. */
  instructions?: DecisionsGuidance | null;
  /** What counts as true and what counts as false. */
  criteria?: { true?: DecisionsGuidance | null; false?: DecisionsGuidance | null };
}

/**
 * Pick one of several named options. The answer is a
 * {@link DecisionsChoiceAnswer}.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsChoiceQuestion } from "@sftinc/openrouter-agent";
 *
 * const q: DecisionsChoiceQuestion = {
 *   type: "choice",
 *   criteria: { frontend: "UI bugs", payments: "Billing bugs" },
 * };
 * ```
 */
export interface DecisionsChoiceQuestion {
  type: "choice";
  /** What to decide. */
  instructions?: DecisionsGuidance | null;
  /** The options, keyed by the name the answer returns, each with optional guidance. */
  criteria: Record<string, DecisionsGuidance | null>;
}

/**
 * Place the content on an ordered scale. The answer is a
 * {@link DecisionsScoreAnswer}.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsScoreQuestion } from "@sftinc/openrouter-agent";
 *
 * const q: DecisionsScoreQuestion = {
 *   type: "score",
 *   instructions: "How urgent is this?",
 *   criteria: ["low", "medium", "high"],
 * };
 * ```
 */
export interface DecisionsScoreQuestion {
  type: "score";
  /** What to score. */
  instructions?: DecisionsGuidance | null;
  /** The scale levels, in order. At least one. */
  criteria: DecisionsGuidance[];
}

/**
 * Find one target in an image in `state` and answer with one bounding box.
 * The answer is a {@link DecisionsBoxAnswer}. Served by TypeSafe Jev
 * endpoints only; every other provider rejects a box question with `400`
 * before anything is sent upstream.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsBoxQuestion } from "@sftinc/openrouter-agent";
 *
 * const q: DecisionsBoxQuestion = { type: "box", instructions: "The error dialog in the screenshot" };
 * ```
 */
export interface DecisionsBoxQuestion {
  type: "box";
  /**
   * A description of the target to find, naming the image in `state` it is
   * in; not a command. A box question takes no `criteria`.
   */
  instructions: DecisionsGuidance;
}

/**
 * One answer in {@link DecisionsResponse.answers}, discriminated on `type`.
 * A `refusal` means the provider declined that question.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsAnswer } from "@sftinc/openrouter-agent";
 *
 * function show(a: DecisionsAnswer): string {
 *   return a.type === "refusal" ? "declined" : a.type;
 * }
 * ```
 */
export type DecisionsAnswer =
  | DecisionsNoulAnswer
  | DecisionsChoiceAnswer
  | DecisionsScoreAnswer
  | DecisionsBoxAnswer
  | DecisionsRefusalAnswer;

/**
 * Answer to a {@link DecisionsNoulQuestion}.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsNoulAnswer } from "@sftinc/openrouter-agent";
 *
 * const a: DecisionsNoulAnswer = { type: "noul", noul: 0.92 };
 * ```
 */
export interface DecisionsNoulAnswer {
  type: "noul";
  /** The answer, from 0 (false) to 1 (true). */
  noul: number;
  /** The model's confidence in the answer. */
  confidence?: number;
}

/**
 * Answer to a {@link DecisionsChoiceQuestion}.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsChoiceAnswer } from "@sftinc/openrouter-agent";
 *
 * const a: DecisionsChoiceAnswer = { type: "choice", choice: "frontend" };
 * ```
 */
export interface DecisionsChoiceAnswer {
  type: "choice";
  /** The chosen option's key from the question's `criteria`. */
  choice: string;
  /** The model's confidence in the answer. */
  confidence?: number;
  /** Probability per option key. */
  probabilities?: Record<string, number>;
}

/**
 * Answer to a {@link DecisionsScoreQuestion}.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsScoreAnswer } from "@sftinc/openrouter-agent";
 *
 * const a: DecisionsScoreAnswer = { type: "score", score: 2 };
 * ```
 */
export interface DecisionsScoreAnswer {
  type: "score";
  /**
   * The score on the question's scale, where the level at index `i` of
   * `criteria` scores `i`. It can fall between levels.
   */
  score: number;
  /** The model's confidence in the answer. */
  confidence?: number;
  /** Probability per scale level, keyed by the level's index. */
  probabilities?: Record<string, number>;
  /** The guidance for each scale level, keyed by the level's index. */
  legend?: Record<string, DecisionsGuidance>;
}

/**
 * Answer to a {@link DecisionsBoxQuestion}.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsBoxAnswer } from "@sftinc/openrouter-agent";
 *
 * const a: DecisionsBoxAnswer = {
 *   type: "box",
 *   box: { top: 0.1, bottom: 0.4, left: 0.2, right: 0.6 },
 * };
 * ```
 */
export interface DecisionsBoxAnswer {
  type: "box";
  /** The bounding box, each edge as a fraction of the image (0 to 1). */
  box: { top: number; bottom: number; left: number; right: number };
  /** The model's confidence in the answer. */
  confidence?: number;
}

/**
 * The provider declined to answer this question; no value or probabilities
 * are returned. Other questions in the same request can still have answers.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsRefusalAnswer } from "@sftinc/openrouter-agent";
 *
 * const a: DecisionsRefusalAnswer = { type: "refusal" };
 * ```
 */
export interface DecisionsRefusalAnswer {
  type: "refusal";
}

/**
 * A web source the provider used for the request. Applies to the whole
 * request, not to a specific answer. Unlike the chat `url_citation`
 * annotation, it has no `start_index` or `end_index`.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import type { DecisionsUrlCitationAnnotation } from "@sftinc/openrouter-agent";
 *
 * const a: DecisionsUrlCitationAnnotation = {
 *   type: "url_citation",
 *   url_citation: { url: "https://example.com/status" },
 * };
 * ```
 */
export interface DecisionsUrlCitationAnnotation {
  type: "url_citation";
  url_citation: { url: string; title?: string; content?: string };
}

/**
 * Parsed response from `client.decisions.create`: one answer per question,
 * under the question's key.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * const res = await client.decisions.create({
 *   state: "Checkout shows a blank page.",
 *   questions: { bug: { type: "noul" } },
 * });
 * const bug = res.answers.bug;
 * if (bug?.type === "noul") console.log(bug.noul);
 * ```
 */
export interface DecisionsResponse {
  /** Generation id. */
  id?: string;
  /** The model that served the request. */
  model: string;
  /** The provider that served the request. */
  provider?: string;
  /** One answer per question, keyed as in the request's `questions`. */
  answers: Record<string, DecisionsAnswer>;
  /**
   * Sources for the request as a whole, when the provider returns them. Not
   * attributed to individual answers.
   */
  annotations?: DecisionsUrlCitationAnnotation[];
  /** Token usage and cost. */
  usage: {
    input_tokens: number;
    output_tokens: number;
    /**
     * What OpenRouter charges for the request, in credits. On a BYOK request
     * this is the OpenRouter fee only.
     */
    cost?: number;
    /** Breakdown of upstream inference costs. */
    cost_details?: Usage["cost_details"];
    /** Of `input_tokens`, those the provider served from its prompt cache. */
    input_tokens_details?: { cached_tokens: number };
    /** Whether the request used a Bring Your Own Key configuration. */
    is_byok?: boolean;
  };
  /**
   * Not in OpenRouter's schema. Set when a 200 body carries an error;
   * `create` throws an `OpenRouterError` built from it instead of resolving.
   */
  error?: ErrorResponse;
}

/**
 * Default values applied to every `client.decisions.create` request unless
 * the request sets the same field. Field-level resolution: request > these
 * defaults > the default decisions model (for `model`).
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import { OpenRouterClient } from "@sftinc/openrouter-agent";
 *
 * const client = new OpenRouterClient({
 *   decisions: { provider: { allow_fallbacks: false }, user: "user-42" },
 * });
 * ```
 */
export interface DecisionsDefaults {
  /** Default Decisions model. Falls back to the default decisions model. */
  model?: string;
  /** Default provider routing preferences. */
  provider?: Record<string, unknown>;
  /** Default end-user identifier. */
  user?: string;
}

/**
 * Decisions namespace. Construct with a {@link Transport} and an optional
 * defaults object; exposed as `client.decisions` on `OpenRouterClient`.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @example
 * ```ts
 * import { OpenRouterClient } from "@sftinc/openrouter-agent";
 *
 * const client = new OpenRouterClient();
 * const res = await client.decisions.create({
 *   state: "Checkout shows a blank page.",
 *   questions: { bug: { type: "noul", instructions: "Is this a bug report?" } },
 * });
 * ```
 */
export class DecisionsNamespace {
  private readonly transport: Transport;
  private readonly decisionsDefaults: DecisionsDefaults;

  /**
   * @param transport Shared transport.
   * @param defaults Optional per-namespace defaults. Default `{}`.
   */
  constructor(transport: Transport, defaults?: DecisionsDefaults) {
    this.transport = transport;
    this.decisionsDefaults = defaults ?? {};
  }

  /** Read-only snapshot of the configured decisions defaults. */
  get defaults(): DecisionsDefaults {
    return { ...this.decisionsDefaults };
  }

  /**
   * POST a Decisions request to `/api/alpha/decisions` and return the parsed
   * {@link DecisionsResponse}.
   *
   * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
   *
   * Side effect: with `OPENROUTER_DEBUG` set, logs the parsed response (and
   * the transport logs a non-2xx error body). The request is never logged,
   * so `state` and `assets` stay out of the logs.
   *
   * @param request The Decisions request. `state` and `questions` are
   *   required. Every field of the request is sent, including ones this
   *   library does not know about. `model` falls through to
   *   {@link DecisionsDefaults.model}, then to the default decisions model;
   *   `provider` and `user` each fall through to the same field of the
   *   defaults. A field set to `undefined` is not sent.
   * @param signalOrOptions Optional. Bare `AbortSignal` or
   *   {@link RequestOptions}. `sessionId` is ignored; set `session_id` on the
   *   request instead.
   * @returns The parsed response: one answer per question under the
   *   question's key, the `model` that served it, and `usage`. A `refusal`
   *   answer means the provider declined that question; it is returned as
   *   data, not thrown, and the other answers stand.
   * @throws {OpenRouterError} On a non-2xx response after retries. A `400`
   *   for a question type, media part or asset reference the endpoint cannot
   *   serve is not retried by the default `isRetryable`. Also on a 200 response whose body carries an
   *   `error` object (its `code`, `message` and `metadata` are copied onto
   *   the error; `body` is the parsed response).
   * @throws An `AbortError` when `signal` aborts. A signal aborted with its
   *   own `reason` rejects with that reason. An abort during a retry backoff
   *   wait rejects with a plain `AbortError` instead.
   * @experimental
   */
  async create(
    request: DecisionsRequest,
    signalOrOptions?: AbortSignal | RequestOptions,
  ): Promise<DecisionsResponse> {
    const opts = toRequestOptions(signalOrOptions);

    const d = this.decisionsDefaults;
    const body = {
      ...request,
      model: request.model ?? d.model ?? DEFAULT_DECISIONS_MODEL,
      provider: request.provider ?? d.provider,
      user: request.user ?? d.user,
    };

    const response = await this.transport.fetchWithRetry(
      "/alpha/decisions",
      { method: "POST", body: JSON.stringify(body) },
      opts,
      "[openrouter:decide]",
    );

    const json = (await response.json()) as DecisionsResponse;
    if (json.error) {
      throw new OpenRouterError({
        code: json.error.code,
        message: json.error.message,
        metadata: json.error.metadata,
        body: json,
      });
    }
    if (debugOn()) {
      // eslint-disable-next-line no-console
      console.log("[openrouter:decide] response:", JSON.stringify(json));
    }
    return json;
  }
}
