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

import type { Transport, RequestOptions } from "./transport.js";
import { OpenRouterError } from "./errors.js";
import type { EmbedRequest, EmbedResponse, EmbeddingsDefaults } from "./client.js";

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
		const opts: RequestOptions =
			signalOrOptions instanceof AbortSignal
				? { signal: signalOrOptions }
				: (signalOrOptions ?? {});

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
			"/embeddings",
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
