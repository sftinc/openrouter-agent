/**
 * Public surface of the `lib/` folder — shared utilities used by the agent
 * loop and the openrouter namespaces.
 *
 * Consumers should import from this barrel rather than from individual files,
 * e.g. `import { generateId } from "../lib"`.
 *
 * Re-exports:
 * - {@link generateId} — short prefixed pseudo-random IDs (see `./ids.ts`).
 * - {@link mergeNumericRecords} — recursive additive merge of two
 *   numeric-counter records, used to accumulate token/cost details across LLM calls
 *   (see `./metrics.ts`).
 * - {@link buildToolResultMessage} / {@link buildToolErrorMessage} —
 *   constructors for the `role: "tool"` conversation messages appended after
 *   a tool's `execute()` resolves or rejects (see `./messages.ts`).
 * - {@link flattenUsageLog} — recursively replaces `"agent"` UsageLogEntry
 *   items with their inner subagent's leaf entries (see `./usageLog.ts`).
 * - {@link withoutUndefined} — drops keys set to `undefined` before an
 *   override is spread on top of defaults (see `./withoutUndefined.ts`).
 * - {@link debugOn} — whether `OPENROUTER_DEBUG` is set, safe without a
 *   global `process` (see `./debugOn.ts`).
 *
 * @module lib
 */

/** See {@link ./ids!generateId}. */
export { generateId } from "./ids.js";
/** See {@link ./metrics!mergeNumericRecords}. */
export { mergeNumericRecords } from "./metrics.js";
/** See {@link ./messages!buildToolResultMessage} and {@link ./messages!buildToolErrorMessage}. */
export { buildToolResultMessage, buildToolErrorMessage } from "./messages.js";
/** See {@link ./usageLog!flattenUsageLog}. */
export { flattenUsageLog } from "./usageLog.js";
/** See {@link ./withoutUndefined!withoutUndefined}. */
export { withoutUndefined } from "./withoutUndefined.js";
/** See {@link ./debugOn!debugOn}. */
export { debugOn } from "./debugOn.js";
