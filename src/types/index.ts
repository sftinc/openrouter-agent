/**
 * Public surface for the `types` module.
 *
 * Re-exports the core conversation type definitions used across the
 * `@sftinc/openrouter-agent` codebase: the {@link Message} discriminated union and its
 * supporting shapes ({@link ContentPart}, {@link ToolCall},
 * {@link ReasoningDetail}, {@link Annotation}), the cumulative
 * {@link Usage} accounting record, and the agent-run {@link Result}.
 *
 * Consumers should import from this folder (e.g. `from "./types"`) rather
 * than reaching into `./types/Message.js` directly. See the project
 * `CLAUDE.md` for the codebase organization rules.
 *
 * @module types
 */

/**
 * Re-exports the core message and result type aliases. See
 * {@link Message}, {@link ContentPart}, {@link ToolCall}, {@link Usage}, and
 * {@link Result} in `./Message.ts` for the full definitions.
 */
export type {
  Message,
  ContentPart,
  ToolCall,
  ReasoningDetail,
  Annotation,
  UrlCitationAnnotation,
  FileAnnotation,
  WebSearchCitationAnnotation,
  Usage,
  Result,
  UsageLogSource,
  UsageLogEntry,
} from "./Message.js";

/** Re-exports the {@link INNER_RESULT_KEY} symbol. */
export { INNER_RESULT_KEY } from "./Message.js";
