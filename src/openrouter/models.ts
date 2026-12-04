/**
 * @file The default model ids, one constant per model family. Outside tests,
 * this file and the `## Default models` table in `docs/api/openrouter.md` are
 * the only places that write a default id; a model update edits both, then
 * the test fixtures that name the old id.
 */

/**
 * The model `chat.create` and `chat.createStream` send when neither the
 * request nor the client's chat defaults name one.
 *
 * This is the default now. It may change in a minor release, so pin a model
 * with `chat: { model }` when you need a stable one.
 *
 * @see The `## Default models` table in `docs/api/openrouter.md`.
 *
 * @example
 * ```ts
 * import { DEFAULT_CHAT_MODEL } from "@sftinc/openrouter-agent";
 *
 * console.log(DEFAULT_CHAT_MODEL);
 * ```
 */
export const DEFAULT_CHAT_MODEL: string = "openai/gpt-6.1-terra";

/**
 * The model `embeddings.create` sends when neither the request nor the
 * client's embeddings defaults name one.
 *
 * This is the default now. It may change in a minor release, so pin a model
 * with `embeddings: { model }` when you need a stable one.
 *
 * @see The `## Default models` table in `docs/api/openrouter.md`.
 *
 * @example
 * ```ts
 * import { DEFAULT_EMBEDDINGS_MODEL } from "@sftinc/openrouter-agent";
 *
 * console.log(DEFAULT_EMBEDDINGS_MODEL);
 * ```
 */
export const DEFAULT_EMBEDDINGS_MODEL: string = "openai/text-embedding-3-small";

/**
 * The model `audio.transcriptions.create` sends when neither the request nor
 * the client's transcription defaults name one.
 *
 * This is the default now. It may change in a minor release, so pin a model
 * with `audio: { transcriptions: { model } }` when you need a stable one.
 *
 * @see The `## Default models` table in `docs/api/openrouter.md`.
 *
 * @example
 * ```ts
 * import { DEFAULT_TRANSCRIPTION_MODEL } from "@sftinc/openrouter-agent";
 *
 * console.log(DEFAULT_TRANSCRIPTION_MODEL);
 * ```
 */
export const DEFAULT_TRANSCRIPTION_MODEL: string = "openai/gpt-transcribe";

/**
 * The model `decisions.create` sends when neither the request nor the
 * client's decisions defaults name one.
 *
 * This is the default now. It may change in a minor release, so pin a model
 * with `decisions: { model }` when you need a stable one.
 *
 * OpenRouter marks this endpoint alpha; its shape may change, and this API may change in a minor release.
 *
 * @experimental
 * @see The `## Default models` table in `docs/api/openrouter.md`.
 *
 * @example
 * ```ts
 * import { DEFAULT_DECISIONS_MODEL } from "@sftinc/openrouter-agent";
 *
 * console.log(DEFAULT_DECISIONS_MODEL);
 * ```
 */
export const DEFAULT_DECISIONS_MODEL: string = "typesafe/jev-1.14";
