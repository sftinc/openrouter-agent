/**
 * @file Module-level singleton holder for the project's OpenRouter client.
 *
 * Apps register one {@link OpenRouterClient} via {@link setOpenRouterClient},
 * and every {@link Agent} run that has no client of its own (no `openrouter`
 * on the run or the agent) reads it via {@link getOpenRouterClient} when the
 * run starts. If no project client is registered, an agent lazily builds one
 * from `OPENROUTER_API_KEY` at its first run, so trivial scripts work without
 * explicit setup.
 */

import { OpenRouterClient, type OpenRouterClientOptions } from "./client.js";

/**
 * The single, project-wide OpenRouter client. Set with
 * {@link setOpenRouterClient}; every {@link Agent} run without its own
 * client picks it up when the run starts. If never set, agents build one
 * lazily from `OPENROUTER_API_KEY`.
 *
 * Held in module scope, so any consumer importing this module sees the
 * same instance. Multi-tenant servers pass `openrouter` per run (or per
 * agent) instead of swapping this one.
 */
let projectClient: OpenRouterClient | undefined;

/**
 * Register the project's {@link OpenRouterClient}. Accepts either a
 * pre-built client or the same options object its constructor takes (one
 * is built for you, so callers don't need to import {@link OpenRouterClient}
 * directly).
 *
 * Calling this multiple times overwrites the previously registered client.
 * The new client takes effect on the next run of every {@link Agent},
 * including agents built before this call; runs already started keep the
 * client they resolved. A run or agent with its own `openrouter` client
 * ignores the registry.
 *
 * @param clientOrOptions Either an {@link OpenRouterClient} (used as-is) or
 *   an {@link OpenRouterClientOptions} (used to construct a new client).
 * @returns The resulting client (the one passed in, or the one built).
 * @throws {Error} When it builds a client from options, no `apiKey` is
 *   passed and `OPENROUTER_API_KEY` is unset. The registered client is left
 *   as it was.
 *
 * @example
 * ```ts
 * import { setOpenRouterClient } from "@sftinc/openrouter-agent";
 *
 * setOpenRouterClient({
 *   title: "my-app",
 *   chat: {
 *     model: "anthropic/claude-haiku-4.5",
 *     max_completion_tokens: 2000,
 *     temperature: 0.3,
 *   },
 * });
 * ```
 */
export function setOpenRouterClient(
  clientOrOptions: OpenRouterClient | OpenRouterClientOptions
): OpenRouterClient {
  projectClient =
    clientOrOptions instanceof OpenRouterClient
      ? clientOrOptions
      : new OpenRouterClient(clientOrOptions);
  return projectClient;
}

/**
 * Internal accessor: returns the client registered via
 * {@link setOpenRouterClient}, or `undefined` if none has been set.
 *
 * {@link Agent} calls this each time a run starts without its own client,
 * and falls back to building one from `OPENROUTER_API_KEY` (once per agent)
 * when this returns `undefined`.
 *
 * @returns The configured client, or `undefined` if none is set.
 */
export function getOpenRouterClient(): OpenRouterClient | undefined {
  return projectClient;
}
