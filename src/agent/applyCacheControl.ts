/**
 * @file Wire-level transform that attaches Anthropic-style `cache_control`
 * markers to the agent's outgoing request based on the resolved
 * {@link CacheConfig}. Pure functions only — no side effects, no IO.
 *
 * The run loop calls {@link applyCacheControl} once per LLM request,
 * immediately before {@link RunLoopConfig.openrouter.completeStream}.
 * Public `Message` and `OpenRouterTool` types stay narrow; this module's
 * output is a widened wire-only shape produced by a local cast at the
 * transform boundary.
 */
import type { Message } from "../types/index.js";
import type { CacheControl, OpenRouterTool } from "../openrouter/index.js";

/**
 * Per-sub-field value accepted by {@link CacheConfig}. `true` is sugar for
 * `{ type: "ephemeral" }`; `false` and `undefined` mean off; the object
 * form is forwarded verbatim.
 */
export type CacheControlInput = boolean | CacheControl;

/**
 * Agent-level cache configuration. Both fields default to off when unset.
 *
 * - `systemPrompt`: when enabled, the outgoing system message is rewritten
 *   from string form to content-parts form with a single cache breakpoint
 *   on the text part. No effect if no system message is present.
 * - `tools`: when enabled, a single breakpoint is attached to the LAST
 *   `function` tool of the outgoing tools array; server tools never get one.
 *   Anthropic's semantic: one breakpoint caches everything up to and
 *   including its position, so this covers every tool up to that one. No
 *   effect if tools is undefined, empty or holds only server tools.
 *
 * Block markers work on Anthropic, Google and Alibaba models and are
 * converted for OpenAI GPT-5.6 and later, which drops `ttl`.
 *
 * @example
 * ```ts
 * import { Agent } from "@sftinc/openrouter-agent";
 *
 * new Agent({
 *   name: "writer",
 *   description: "drafts prose",
 *   systemPrompt: "long stable prompt...",
 *   cache: { systemPrompt: true, tools: true },
 * });
 * ```
 */
export interface CacheConfig {
  /** Cache breakpoint on the system prompt. Off when unset. */
  systemPrompt?: CacheControlInput;
  /** Cache breakpoint on the last `function` tool. Off when unset. */
  tools?: CacheControlInput;
}

/**
 * Normalize a {@link CacheControlInput} value to either a wire-shape
 * {@link CacheControl} or `undefined` (off).
 *
 * @param value The per-sub-field value as supplied on {@link CacheConfig}.
 * @returns `{ type: "ephemeral" }` when caching is requested; `undefined`
 *   when off.
 */
export function resolveCacheControl(
  value: CacheControlInput | undefined
): CacheControl | undefined {
  if (value === true) return { type: "ephemeral" };
  if (value === false || value === undefined) return undefined;
  return value;
}

/**
 * Apply cache_control markers to the outgoing request based on the
 * resolved {@link CacheConfig}. Returns new arrays when the transform
 * fires; returns the original arrays by reference when the transform is
 * a no-op (so callers can fast-path identity checks).
 *
 * Pure: never mutates the inputs.
 *
 * @param messages The outgoing messages array. If `cache.systemPrompt` is
 *   on and the array contains a system message, the system message is
 *   rewritten to the content-parts form.
 * @param tools The outgoing tools array, or `undefined` if no tools are
 *   registered. If `cache.tools` is on, the last `function` tool is
 *   annotated with `cache_control`; server tools are never marked.
 * @param config The resolved cache configuration. `undefined` is a no-op.
 * @returns An object with possibly-rewritten `messages` and `tools`. Both
 *   fields are wire-shape (potentially widened beyond the public
 *   `Message` / `OpenRouterTool` types).
 */
export function applyCacheControl(
  messages: Message[],
  tools: OpenRouterTool[] | undefined,
  config: CacheConfig | undefined
): { messages: Message[]; tools: OpenRouterTool[] | undefined } {
  if (!config) return { messages, tools };

  const sysControl = resolveCacheControl(config.systemPrompt);
  const toolsControl = resolveCacheControl(config.tools);

  let outMessages = messages;
  if (sysControl) {
    const sysIdx = messages.findIndex((m) => m.role === "system");
    if (sysIdx >= 0) {
      const sys = messages[sysIdx]!;
      if (sys.role === "system" && typeof sys.content === "string") {
        const rewritten = {
          ...sys,
          content: [
            { type: "text", text: sys.content, cache_control: sysControl },
          ],
        } as unknown as Message;
        outMessages = [...messages];
        outMessages[sysIdx] = rewritten;
      }
    }
  }

  let outTools = tools;
  if (toolsControl && tools) {
    let last = -1;
    for (let i = 0; i < tools.length; i++) if (tools[i]!.type === "function") last = i;
    if (last >= 0) {
      outTools = [...tools];
      outTools[last] = { ...tools[last]!, cache_control: toolsControl } as unknown as OpenRouterTool;
    }
  }

  return { messages: outMessages, tools: outTools };
}
