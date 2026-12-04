/**
 * `Agent` — the primary entry point for the library.
 *
 * Defines an LLM-backed conversational agent with a fixed system prompt,
 * tool set, and OpenRouter client overrides. An Agent is itself a
 * {@link Tool}, which is how subagents work: pass an `Agent` into another
 * agent's `tools` array and it will be invoked as a tool, with its events
 * bubbled up into the parent's event stream.
 *
 * `Agent.run()` returns an {@link AgentRun} handle that is both awaitable
 * (for the final {@link Result}) and async-iterable (for every
 * {@link AgentEvent} in order).
 */
import { z } from "zod";
import { INNER_RESULT_KEY } from "../types/index.js";
import type { Message, Result } from "../types/index.js";
import type { LLMConfig, RetryConfig, ServerTool } from "../openrouter/index.js";
import { OpenRouterClient, getOpenRouterClient } from "../openrouter/index.js";
import { Tool } from "../tool/index.js";
import type { ToolDisplayHooks, ToolDeps, ToolResult } from "../tool/index.js";
import type { SessionStore } from "../session/index.js";
import { InMemorySessionStore, SessionBusyError } from "../session/index.js";
import { withoutUndefined } from "../lib/index.js";
import type { AgentDisplayHooks } from "./events.js";
import { approvers, runLoop, subagents, type RunLoopConfig, type RunLoopOptions } from "./loop.js";
import { AgentRun } from "./AgentRun.js";
import type { CacheConfig } from "./applyCacheControl.js";

/**
 * Configuration shape passed to the {@link Agent} constructor.
 *
 * @template Input The validated argument type for this agent when used as a
 *   tool by a parent agent. Defaults to `{ input: string }` when no
 *   {@link AgentConfig.inputSchema} is provided.
 *
 * @example
 * ```ts
 * import { Agent, type AgentConfig } from "@sftinc/openrouter-agent";
 *
 * const config: AgentConfig<{ input: string }> = {
 *   name: "writer",
 *   description: "Drafts short prose.",
 *   systemPrompt: "You write concise haiku.",
 *   tools: [],
 *   maxTurns: 5,
 *   client: { temperature: 0.7 },
 * };
 * const agent = new Agent(config);
 * ```
 */
export interface AgentConfig<Input> {
  /** Tool name surfaced to parent agents. Must be unique within a tool set. */
  name: string;
  /** Description surfaced to the LLM (and to humans) when this agent is used as a tool. */
  description: string;
  /**
   * Per-agent OpenRouter overrides (model, temperature, provider routing,
   * etc.). Merged on top of the global client defaults at run time.
   */
  client?: LLMConfig;
  /**
   * The {@link OpenRouterClient} this agent's runs use, unless a run passes
   * its own {@link AgentRunOptions.openrouter}. When unset, a run uses the
   * client registered with `setOpenRouterClient` at the time it starts, else
   * one built from `OPENROUTER_API_KEY` at the agent's first run. As a
   * subagent, the agent uses this client, else the calling run's. Optional;
   * no default.
   *
   * @example
   * ```ts
   * import { Agent } from "./agent";
   * import { OpenRouterClient } from "./openrouter";
   *
   * const agent = new Agent({
   *   name: "writer",
   *   description: "Drafts short prose.",
   *   openrouter: new OpenRouterClient({ apiKey: process.env.TEAM_KEY }),
   * });
   * ```
   */
  openrouter?: OpenRouterClient;
  /**
   * System prompt used for every run unless explicitly overridden via
   * {@link AgentRunOptions.system}.
   *
   * Either a string (used verbatim) or a function called with the run's
   * {@link AgentRunOptions.context} that returns the system-prompt string.
   * The function is invoked once per LLM request, so values that depend on
   * "current time" or other turn-fresh inputs are re-evaluated each turn.
   *
   * @example
   * ```ts
   * import { Agent } from "@sftinc/openrouter-agent";
   *
   * const agent = new Agent({
   *   name: "assistant",
   *   description: "General assistant.",
   *   systemPrompt: (ctx) => {
   *     const tz = (ctx?.timezone as string) ?? "UTC";
   *     const today = new Intl.DateTimeFormat("en-US", {
   *       timeZone: tz, dateStyle: "full",
   *     }).format(new Date());
   *     return `You are an assistant. Today is ${today} (${tz}).`;
   *   },
   * });
   * ```
   */
  systemPrompt?: string | ((context: Record<string, unknown> | undefined) => string);
  /**
   * Tools the agent may call. May contain other `Agent` instances to enable
   * subagents, and {@link ServerTool}s such as `{ type: "openrouter:web_search" }`.
   * A server tool is sent to OpenRouter as given and OpenRouter runs it, so the
   * loop dispatches nothing for it. Tools are sent in the order given. Defaults
   * to `[]` (no tools).
   */
  tools?: (Tool<any> | ServerTool)[];
  /**
   * Whether the tool calls the model makes in one turn run at the same time.
   * Defaults to `true`: every call of the turn starts together, so the
   * events of concurrent calls (`tool:approval`, `tool:start`,
   * `tool:progress`, `tool:end`, a sub-agent's events) interleave; match them
   * by `toolUseId`. Set `false` to run them one at a time, in the model's
   * order, for tools that share state. Either way the tool messages are
   * appended in the model's order.
   *
   * This differs from `client: { parallel_tool_calls: false }`, which is
   * sent to the model and stops it batching calls at all. `parallelTools:
   * false` still lets the model batch; only the agent runs the batch in turn.
   */
  parallelTools?: boolean;
  /**
   * Zod schema validating the tool-input shape when this agent is used as a
   * tool. Defaults to `z.object({ input: z.string() })`. With a custom
   * schema, the validated arguments reach the child run (and the `display`
   * hooks) as their JSON string; a bare `z.string()` argument is passed
   * through unchanged.
   */
  inputSchema?: z.ZodType<Input>;
  /**
   * Maximum number of LLM-call/tool-execution cycles per run before the
   * loop terminates with `stopReason: "max_turns"`. Defaults to `10`.
   */
  maxTurns?: number;
  /**
   * Spending cap for each run, in US dollars. Before each turn's model call
   * the loop compares the run's `Result.usage.cost` with it and, at or over it,
   * stops with `stopReason: "max_cost"`. That cost includes `deps.chat`,
   * `embed`, `transcribe`, `decide` and sub-agent costs; usage without a
   * `cost` counts as `0`. `0` stops before the first call. Unset by default:
   * no cap.
   *
   * The check runs only between calls, so a run can pass the cap by one
   * model call plus its tool batch (approvals included). `done`, `aborted`,
   * `error`, `length`, `content_filter` and, on the last allowed turn,
   * `max_turns` win over it. It is a clean stop: the session is saved.
   * `AgentRunOptions.maxCost` overrides it for one run. A sub-agent's cap
   * comes only from its own config; a parent's cap is not passed down.
   *
   * @throws {RangeError} From the constructor, when negative or not finite.
   *
   * @example
   * ```ts
   * import { Agent } from "@sftinc/openrouter-agent";
   *
   * const agent = new Agent({ name: "researcher", description: "research", maxCost: 0.5 });
   * ```
   */
  maxCost?: number;
  /**
   * Optional session backing store. When supplied alongside
   * `options.sessionId` to {@link Agent.run}, conversation state persists
   * across runs. Defaults to a fresh {@link InMemorySessionStore}.
   */
  sessionStore?: SessionStore;
  /**
   * Optional display hooks invoked while running to attach human-readable
   * `display` payloads to lifecycle events. See {@link AgentDisplayHooks}.
   */
  display?: AgentDisplayHooks;
  /**
   * Customizations that apply only when this agent is invoked as a tool by
   * a parent agent (i.e. as a subagent). Each entry inside is independently
   * optional. When the agent runs at top level (`agent.run(...)` without a
   * parent loop dispatching it), every entry here is silently ignored.
   *
   * @example
   * ```ts
   * import { Agent } from "./agent";
   *
   * new Agent({
   *   name: "researcher",
   *   description: "multi-step research",
   *   asTool: {
   *     metadata: (result, input) => ({
   *       topic: input.input,
   *       tokens: result.usage.total_tokens,
   *       stopReason: result.stopReason,
   *     }),
   *   },
   * });
   * ```
   */
  asTool?: {
    /**
     * Compute structured metadata to attach to the outer `tool:end.metadata`
     * field when this agent finishes a subagent invocation. Called once,
     * synchronously, after the inner run resolves but before the wrapper's
     * ToolResult is returned to the parent's loop. Receives the inner
     * {@link Result} (`content`, `usage`, `stopReason`, `messages`) and the
     * validated input args the parent passed.
     *
     * Returning `undefined` is equivalent to not setting the hook — no
     * `metadata` field is attached. The model never sees this value; it's
     * a side-channel for the parent's UI / telemetry / billing only. Despite
     * the name "metadata", this field is not limited to auxiliary info — put
     * primary client-facing structured data here (sources, citations,
     * billing fields, debug traces) if useful.
     *
     * @param result The inner run's {@link Result}, including `stopReason`
     *   (which may be `"error"` if the subagent failed gracefully).
     * @param input The validated input args the parent passed, shaped by
     *   {@link AgentConfig.inputSchema} (defaults to `{ input: string }`).
     * @returns A JSON-serializable record to attach as `tool:end.metadata`,
     *   or `undefined` to attach nothing.
     */
    metadata?: (result: Result, input: Input) => Record<string, unknown> | undefined;
  };
  /**
   * Optional retry policy for transient LLM-call failures. Applied to every
   * run started by this Agent. Precedence, field by field: the run's
   * {@link AgentRunOptions.retry}, then this, then the run's client's
   * `retry` ({@link OpenRouterClient.retry}), then the defaults.
   *
   * Default: `{ maxAttempts: 3, initialDelayMs: 500, maxDelayMs: 8000, idleTimeoutMs: 60_000 }`.
   * Set `maxAttempts: 1` to disable retries.
   */
  retry?: RetryConfig;
  /**
   * Enable prompt caching for the agent's owned static content. Both
   * sub-fields default to off when unset. When enabled, the agent rewrites
   * the outgoing request so OpenRouter (and the upstream Anthropic
   * provider) caches the corresponding block.
   *
   * Each sub-field accepts either `boolean` (sugar) or an explicit
   * `CacheControl` (`{ type: "ephemeral", ttl?: "5m" | "1h" }`); the
   * boolean form covers the common case. Block markers work on Anthropic,
   * Google and Alibaba models and are converted for OpenAI GPT-5.6 and
   * later, which drops `ttl`. For automatic caching of the whole request,
   * set `client: { cache_control: { type: "ephemeral" } }` instead.
   *
   * A function-form `systemPrompt` that returns different text per request
   * (the time to the second, a request id) changes the cached prefix and
   * defeats `cache.systemPrompt`.
   *
   * @example
   * ```ts
   * new Agent({
   *   name: "writer",
   *   description: "drafts prose",
   *   systemPrompt: "long stable prompt...",
   *   cache: { systemPrompt: true },
   * });
   * ```
   *
   * @see {@link CacheConfig}
   */
  cache?: CacheConfig;
}

/**
 * Options accepted by {@link Agent.run}. Mirrors {@link RunLoopOptions}
 * with `parentRunId` exposed (subagent calls set it automatically inside
 * the tool wrapper, but it can also be set explicitly when threading runs
 * together by hand).
 *
 * @example
 * ```ts
 * const controller = new AbortController();
 * const result = await agent.run("Continue the story.", {
 *   sessionId: "user-42",
 *   signal: controller.signal,
 * });
 * ```
 *
 * The `context` field (inherited from {@link RunLoopOptions}) carries
 * caller-supplied data into every tool and subagent of the run. It is
 * never sent to the LLM. The function form of {@link AgentConfig.systemPrompt}
 * (or this object's `system`) receives it as its argument, which lets
 * subagent system prompts render against caller-supplied data such as the
 * user's timezone. See {@link RunLoopOptions.context}.
 *
 * The `approve` field (also from {@link RunLoopOptions}) answers approval
 * requests for calls to tools with `needsApproval`, this agent's and its
 * subagents'. Only resolving `true` runs a call; without it every such call
 * is declined. See {@link RunLoopOptions.approve}.
 */
export type AgentRunOptions = Omit<RunLoopOptions, "parentRunId"> & {
  /**
   * If set, the resulting `agent:start` event reports this run as a child
   * of `parentRunId`. Most callers do not need this — subagent invocations
   * set it automatically.
   */
  parentRunId?: string;
  /**
   * The {@link OpenRouterClient} for this run only, for example one per
   * tenant on a multi-tenant server. Optional. The client is resolved when
   * the run starts, in this order: this option, {@link AgentConfig.openrouter},
   * the client registered with `setOpenRouterClient`, then a client built
   * from `OPENROUTER_API_KEY` at the agent's first run (kept for its later
   * runs). Its `retry` is the base of the run's retry policy. Subagents run
   * on it unless they were built with their own `openrouter`.
   *
   * @example
   * ```ts
   * import { OpenRouterClient } from "./openrouter";
   *
   * const tenant = new OpenRouterClient({ apiKey: tenantKey });
   * const result = await agent.run("Summarize my inbox.", { openrouter: tenant });
   * ```
   */
  openrouter?: OpenRouterClient;
};

/**
 * Default Zod schema applied when the caller does not supply
 * {@link AgentConfig.inputSchema}. Accepts `{ input: string }`.
 */
const DEFAULT_INPUT_SCHEMA = z.object({ input: z.string() });

/**
 * Session ids currently running, per session store instance. Keyed by the
 * store so every `Agent` that shares a store shares the single-flight lock
 * (see {@link SessionBusyError}). The lock is per store instance within one
 * process; separate processes sharing a backend must serialize per session
 * themselves.
 */
const activeSessions = new WeakMap<SessionStore, Set<string>>();

/**
 * Check a spending cap before it is used.
 *
 * @param maxCost The cap in US dollars, or `undefined` for none.
 * @throws {RangeError} When `maxCost` is defined and negative or not finite.
 */
function assertMaxCost(maxCost: number | undefined): void {
  if (maxCost !== undefined && !(Number.isFinite(maxCost) && maxCost >= 0)) {
    throw new RangeError("maxCost must be a finite number of US dollars, 0 or more");
  }
}

/**
 * Turn a sub-agent's validated tool `args` into the string the child run
 * and the synthesized display hooks receive as input.
 *
 * Returns `args.input` when it is a string and the only key (the default
 * `{ input: string }` schema), a bare string unchanged, and otherwise
 * `JSON.stringify(args)`. `undefined` is possible because `JSON.stringify`
 * returns it at runtime for values with no JSON form; the sub-agent's
 * `execute` turns that into a tool error.
 */
function inputArgsToAgentInput(args: unknown): string | undefined {
  if (typeof args === "string") return args;
  if (args && typeof args === "object") {
    const keys = Object.keys(args);
    const v = (args as { input?: unknown }).input;
    if (keys.length === 1 && keys[0] === "input" && typeof v === "string") return v;
  }
  // Typed `string`, but returns undefined for values with no JSON form.
  return JSON.stringify(args) as string | undefined;
}

/**
 * The core agent. Extends `Tool` so an Agent can be passed wherever a tool
 * is expected — this is how subagents work. `run()` returns an `AgentRun`
 * handle which is both awaitable (for the final `Result`) and async-iterable
 * (for every `AgentEvent` in order).
 *
 * @template Input The validated argument shape when this agent is invoked
 *   as a tool by a parent agent. Defaults to `{ input: string }`.
 *
 * @example
 * ```ts
 * const agent = new Agent({ name: "writer", description: "writes things" });
 * const result = await agent.run("Write a haiku.");
 * for await (const ev of agent.run("Another haiku.")) console.log(ev.type);
 * ```
 */
export class Agent<Input = { input: string }> extends Tool<Input> {
  /** Per-agent OpenRouter overrides; merged with run-time `options.client` for each request. */
  private readonly clientOverrides: LLMConfig;
  /** Default system prompt for every run; can be overridden per-run via `options.system`. */
  private readonly systemPrompt?:
    string | ((context: Record<string, unknown> | undefined) => string);
  /** Tool set this agent exposes to the LLM. May include other `Agent` instances (subagents). */
  private readonly agentTools: (Tool<any> | ServerTool)[];
  /** Maximum LLM/tool turns per run before forced termination. Defaults to `10`. */
  private readonly maxTurns: number;
  /** Spending cap in US dollars per run, or `undefined` for none. */
  private readonly maxCost?: number;
  /** Backing session store; defaults to an `InMemorySessionStore` if not provided. */
  private readonly sessionStore: SessionStore;
  /** The client from {@link AgentConfig.openrouter}, if one was given. */
  private readonly openrouterClient?: OpenRouterClient;
  /** Built from `OPENROUTER_API_KEY` at the first run that finds no other client; reused after. */
  private fallbackClient?: OpenRouterClient;
  /** Optional display hooks attached to lifecycle events. */
  private readonly agentDisplay?: AgentConfig<Input>["display"];
  /** Stored retry config; merged per-run with `RunLoopOptions.retry`. */
  private readonly retryConfig?: RetryConfig;
  /** Cache config; forwarded into the run loop via {@link Agent.buildConfig}. */
  private readonly cacheConfig?: CacheConfig;
  /** Whether a turn's tool calls run at the same time; forwarded via {@link Agent.buildConfig}. */
  private readonly parallelTools: boolean;
  /**
   * Construct an agent. Also wires up the underlying `Tool` superclass so
   * that invoking this agent as a tool from a parent runs a nested
   * {@link runLoop}, forwarding child events into the parent's stream via
   * `deps.emit` — except any `message*` event (currently `message`,
   * `message:delta`, and `message:preamble`), which is not forwarded to the
   * parent, so subagent reasoning artifacts don't pollute the parent's
   * chat-bubble path.
   *
   * @param config The agent configuration. See {@link AgentConfig}.
   * @throws Zod's error when `inputSchema` has no JSON Schema form (for
   *   example `z.date()` or `z.bigint()`), even for a top-level agent whose
   *   schema is never sent.
   */
  constructor(config: AgentConfig<Input>) {
    const inputSchema = config.inputSchema ?? (DEFAULT_INPUT_SCHEMA as unknown as z.ZodType<Input>);

    const agentDisplay = config.display;

    // The synthesized success/error hooks need this invocation's inner
    // Result to forward to the user's `agentDisplay.success`/`.error`. We
    // can't use a closure variable here: a single shared `lastResult`
    // would race when the same child Agent is shared across concurrent
    // parent runs, since `execute`'s assignment can be overwritten by a
    // sibling invocation's `execute` resolving in between the loop's
    // microtasks. Instead, `execute` attaches the Result to the
    // per-invocation `metadata` object (via `INNER_RESULT_KEY`, a hidden
    // non-enumerable Symbol property), and the hooks pluck it back off
    // their own `metadata` argument — `loop.ts` forwards `result.metadata`
    // identity-preservingly to the success/error display hooks.
    const readInnerResult = (metadata: Record<string, unknown> | undefined): Result | undefined => {
      if (!metadata) return undefined;
      const v = (metadata as Record<PropertyKey, unknown>)[INNER_RESULT_KEY];
      return v as Result | undefined;
    };

    const synthesizedToolDisplay: ToolDisplayHooks<Input> | undefined = agentDisplay
      ? {
          title:
            agentDisplay.title === undefined
              ? undefined
              : typeof agentDisplay.title === "string"
                ? agentDisplay.title
                : (args) => {
                    const input = inputArgsToAgentInput(args) ?? "";
                    return (agentDisplay.title as (i: string | Message[]) => string)(input);
                  },
          start: agentDisplay.start
            ? (args) => agentDisplay.start!(inputArgsToAgentInput(args) ?? "")
            : undefined,
          success:
            agentDisplay.success || agentDisplay.end
              ? (_args, _output, metadata) => {
                  const result = readInnerResult(metadata);
                  if (!result) return {};
                  const hook = agentDisplay.success ?? agentDisplay.end;
                  return hook!(result);
                }
              : undefined,
          error:
            agentDisplay.error || agentDisplay.end
              ? (_args, _err, metadata) => {
                  const result = readInnerResult(metadata);
                  if (!result) return {};
                  const hook = agentDisplay.error ?? agentDisplay.end;
                  return hook!(result);
                }
              : undefined,
        }
      : undefined;

    super({
      name: config.name,
      description: config.description,
      inputSchema,
      display: synthesizedToolDisplay,
      execute: async (args: Input, deps: ToolDeps): Promise<string | ToolResult> => {
        const inputStr = inputArgsToAgentInput(args);
        if (inputStr === undefined) throw new Error("sub-agent input is empty");
        const client = this.resolveClient(this.openrouterClient ?? deps.openrouter);

        // Subagent: reuse the outer runId as parent, forward events upward.
        try {
          const result = await runLoop(
            this.buildConfig(client),
            inputStr,
            // `approve` is the calling run's, so this agent's tools are asked through it.
            {
              signal: deps.signal,
              parentRunId: deps.runId,
              context: deps.context,
              approve: approvers.get(deps),
            },
            // `message*` events address the parent loop, not the end user, so they are not forwarded.
            (ev) => {
              if (!ev.type.startsWith("message")) deps.emit?.(ev);
            },
          );
          const userMetadata = config.asTool?.metadata?.(result, args);
          // Always allocate a metadata object so the inner Result has a
          // home — the parent loop reads `INNER_RESULT_KEY` off it to fold
          // the subagent's usage into the run aggregate and emit a single
          // `"agent"` UsageLogEntry, regardless of whether display hooks or
          // user-supplied metadata are configured.
          const metadata =
            userMetadata !== undefined ? userMetadata : ({} as Record<string, unknown>);
          // Non-enumerable so JSON.stringify and Object.keys ignore it,
          // keeping the observable `tool:end.metadata` identical to what
          // the user supplied.
          Object.defineProperty(metadata, INNER_RESULT_KEY, {
            value: result,
            enumerable: false,
            writable: false,
            configurable: true,
          });
          if (result.stopReason === "error") {
            return { error: result.error?.message ?? "subagent errored", metadata };
          }
          return { content: result.content, metadata };
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    });
    subagents.add(this);

    this.clientOverrides = config.client ?? {};
    this.systemPrompt = config.systemPrompt;
    this.agentTools = config.tools ?? [];
    this.maxTurns = config.maxTurns ?? 10;
    assertMaxCost(config.maxCost);
    this.maxCost = config.maxCost;
    this.sessionStore = config.sessionStore ?? new InMemorySessionStore();
    this.openrouterClient = config.openrouter;
    this.agentDisplay = config.display;
    this.retryConfig = config.retry;
    this.cacheConfig = config.cache;
    this.parallelTools = config.parallelTools ?? true;
  }

  /**
   * Run the agent. The returned `AgentRun` is both `PromiseLike<Result>`
   * and `AsyncIterable<AgentEvent>`.
   *
   * Throws `SessionBusyError` synchronously if `options.sessionId` is
   * already running on this agent's session store, whichever `Agent`
   * started that run.
   *
   * The OpenRouter client is resolved here, before the session lock is
   * taken: `options.openrouter`, then {@link AgentConfig.openrouter}, then
   * the client registered with `setOpenRouterClient`, then a client built
   * from `OPENROUTER_API_KEY` on the first run that needs it (kept for this
   * agent's later runs).
   *
   * @param input Either a single user prompt string (appended as a `user`
   *   role message), or a full `Message[]` to seed the conversation. When
   *   an array is provided, an embedded `system` role message overrides the
   *   agent's configured `systemPrompt` (unless `options.system` is also
   *   set, in which case `options.system` wins).
   * @param options Per-run overrides; see {@link AgentRunOptions}. Defaults
   *   to `{}`.
   * @returns An {@link AgentRun} handle. Awaiting it yields the final
   *   {@link Result}; iterating it yields every {@link AgentEvent}.
   * @throws {SessionBusyError} Synchronously, if `options.sessionId` is
   *   already running on this agent's session store instance (the lock is
   *   per store instance within one process).
   * @throws {RangeError} Synchronously, when `options.maxCost` is negative
   *   or not finite. It is thrown before the client is resolved and the
   *   session lock is taken.
   * @throws {Error} Synchronously, when no client resolves and neither
   *   `OPENROUTER_API_KEY` nor an `apiKey` is set. It is thrown before the
   *   session lock is taken, so the same `sessionId` can run again once a
   *   client or key is available.
   *
   * @example
   * ```ts
   * // Just the final result.
   * const result = await agent.run(input);
   *
   * // Just the events.
   * for await (const ev of agent.run(input)) {
   *   console.log(ev.type);
   * }
   *
   * // Both — iterate events and await the result on the same handle.
   * const run = agent.run(input);
   * for await (const ev of run) {
   *   console.log(ev.type);
   * }
   * const result = await run.result;
   * ```
   */
  run(input: string | Message[], options: AgentRunOptions = {}): AgentRun {
    assertMaxCost(options.maxCost);
    const client = this.resolveClient(options.openrouter ?? this.openrouterClient);
    const release = this.acquireSession(options.sessionId);
    return new AgentRun(async (emit) => {
      try {
        await runLoop(this.buildConfig(client), input, options, emit);
      } finally {
        release();
      }
    });
  }

  /**
   * Reserve `sessionId` for the duration of a run, ensuring single-flight
   * concurrency per session id.
   *
   * @param sessionId The session id to reserve, or `undefined` for a
   *   stateless run (in which case this is a no-op).
   * @returns A release callback the caller MUST invoke (in a `finally`
   *   block) once the run terminates so subsequent runs may use the same
   *   session id.
   * @throws {SessionBusyError} If `sessionId` is already in use on this
   *   agent's session store instance, by this or any other `Agent`.
   */
  private acquireSession(sessionId: string | undefined): () => void {
    if (!sessionId) return () => {};
    let active = activeSessions.get(this.sessionStore);
    if (!active) activeSessions.set(this.sessionStore, (active = new Set()));
    if (active.has(sessionId)) {
      throw new SessionBusyError(sessionId);
    }
    active.add(sessionId);
    return () => {
      active.delete(sessionId);
    };
  }

  /**
   * Pick the OpenRouter client for a run: `preferred` when given, else the
   * client registered with `setOpenRouterClient` (read now, so a client
   * registered after this agent was built is used), else this agent's
   * fallback, built from `OPENROUTER_API_KEY` the first time it is needed.
   *
   * @param preferred The run's or the agent's client, already chosen by the
   *   caller; `undefined` to fall through to the registry.
   * @returns The client the run will use.
   * @throws {Error} When the fallback has to be built and no API key is set.
   */
  private resolveClient(preferred: OpenRouterClient | undefined): OpenRouterClient {
    return preferred ?? getOpenRouterClient() ?? (this.fallbackClient ??= new OpenRouterClient({}));
  }

  /**
   * Assemble the {@link RunLoopConfig} from this agent's configured fields.
   * Called fresh per run so a future mutation surface can re-read live
   * values without breaking in-flight runs.
   *
   * @param client The OpenRouter client resolved for this run. Every request
   *   goes through it, tools get it as `deps.openrouter`, and its `retry` is
   *   the base the agent's `retry` is merged onto.
   * @returns A complete {@link RunLoopConfig} ready to be handed to
   *   {@link runLoop}.
   */
  private buildConfig(client: OpenRouterClient): RunLoopConfig {
    return {
      agentName: this.name,
      systemPrompt: this.systemPrompt,
      client: this.clientOverrides,
      tools: this.agentTools,
      maxTurns: this.maxTurns,
      maxCost: this.maxCost,
      sessionStore: this.sessionStore,
      openrouter: {
        createStream: (req, opts) => client.chat.createStream(req, opts),
        embed: (req, signal) => client.embeddings.create(req, signal),
        transcribe: (req, signal) => client.audio.transcriptions.create(req, signal),
        decide: (req, signal) => client.decisions.create(req, signal),
      },
      openrouterClient: client,
      display: this.agentDisplay,
      retry: { ...client.retry, ...withoutUndefined(this.retryConfig) },
      cache: this.cacheConfig,
      parallelTools: this.parallelTools,
    };
  }
}
