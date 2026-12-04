/**
 * Public surface for the `agent` module.
 *
 * Re-exports the {@link Agent} class (the primary entry point), the
 * {@link AgentRun} handle returned from `Agent.run()`, the lower-level
 * {@link runLoop} driver and its config/options shapes, and the event
 * vocabulary ({@link AgentEvent}, {@link AgentDisplayHooks},
 * {@link EventDisplay}, {@link EventEmit}).
 *
 * Consumer-facing helpers (`displayOf`, `consumeAgentEvents`) live in
 * `src/helpers/`. `defaultDisplay` is defined in `src/agent/events.ts` and
 * re-exported from `src/helpers/`. All three are re-exported through the
 * package root.
 *
 * Consumers should import from this folder (e.g. `from "./agent"`) rather
 * than from individual files inside it.
 */
export { Agent, INNER_RESULT_KEY } from "./Agent.js";
export type { AgentConfig, AgentRunOptions } from "./Agent.js";
export { AgentRun } from "./AgentRun.js";
export { runLoop } from "./loop.js";
export type { RunLoopConfig, RunLoopOptions } from "./loop.js";
export type { AgentDisplayHooks, AgentEvent, EventDisplay, EventEmit } from "./events.js";
export type { CacheConfig, CacheControlInput } from "./applyCacheControl.js";
