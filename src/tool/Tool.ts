/**
 * Defines the {@link Tool} class — the abstraction agents use to expose
 * callable functions to the model. A `Tool` couples three things:
 *
 * 1. A Zod input schema, used both to validate model-provided arguments and
 *    to derive the JSON Schema that OpenRouter advertises to the LLM.
 * 2. An `execute` function the agent loop invokes when the model requests
 *    the tool, with dependencies (LLM completion, abort signal, message
 *    snapshot, etc.) injected via {@link ToolDeps}.
 * 3. Optional {@link ToolDisplayHooks} that shape the human-readable
 *    `display` payloads emitted on `tool:start` and `tool:end` (its success
 *    or error variant) agent events.
 *
 * Tool instances are immutable after construction and may be reused across
 * multiple `Agent`s and concurrent runs.
 *
 * @module tool/Tool
 */
import { z } from "zod";
import type { FunctionTool } from "../openrouter/index.js";
import type { ToolDeps } from "./types.js";
import type { EventDisplay } from "../agent/index.js";

/**
 * Optional hooks that produce per-phase {@link EventDisplay} fragments for
 * a tool. The agent loop calls the relevant hook when emitting a
 * `tool:start` or `tool:end` (its success or error variant) event and
 * merges the returned partial onto a base display object. `start` also
 * feeds the `tool:approval` event.
 *
 * A hook's return value is merged with the display-level `title` default. If
 * the hook omits `title`, the default is used. If neither supplies a title,
 * no display is emitted for that phase.
 *
 * Every hook gets the arguments after schema validation (defaults applied,
 * coercions done). When the arguments are invalid no hook runs.
 *
 * All hooks are synchronous and must not throw — runtime errors inside a
 * hook are swallowed by the loop's defensive wrapper rather than aborting
 * the run.
 *
 * @template Args The validated tool argument shape (the `z.infer` of the
 *   tool's `inputSchema`).
 */
export interface ToolDisplayHooks<Args> {
  /**
   * Default title for every phase (start/success/error). Per-phase
   * hooks can override it by returning their own `title`. A string is used as
   * the title verbatim; a function receives the validated tool args and must
   * return a string synchronously.
   */
  title?: string | ((args: Args) => string);
  /**
   * Hook invoked once per call, after validation and before any approval
   * check. Receives the validated arguments. Return a partial
   * {@link EventDisplay} — fields are merged onto the loop's base display
   * object. The same result goes on the `tool:approval` event (and the
   * request the run's `approve` receives) and on `tool:start`.
   *
   * @param args The validated input arguments for the call.
   * @returns A partial display fragment merged into the emitted event.
   */
  start?: (args: Args) => Partial<EventDisplay>;
  /**
   * Hook invoked after `execute()` resolves successfully. Receives the args,
   * the normalized `content` of the result, and any tool-supplied `metadata`.
   *
   * @param args The validated input arguments for the call.
   * @param output The normalized `content` of the tool's result.
   * @param metadata Optional metadata attached to the {@link ToolResult}.
   * @returns A partial display fragment merged into the emitted event.
   */
  success?: (
    args: Args,
    output: unknown,
    metadata?: Record<string, unknown>,
  ) => Partial<EventDisplay>;
  /**
   * Hook invoked when `execute()` throws or returns `{ error: string }`, and
   * when the call ends in an error without running (an approval denial, or a
   * cancel before `execute`). Receives the args, the error string, and any tool-supplied metadata.
   *
   * @param args The validated input arguments for the call.
   * @param error The error string (the thrown error's message, or the
   *   `error` the tool returned).
   * @param metadata Optional metadata attached to a `{ error, metadata }`
   *   {@link ToolResult}.
   * @returns A partial display fragment merged into the emitted event.
   */
  error?: (args: Args, error: unknown, metadata?: Record<string, unknown>) => Partial<EventDisplay>;
}

/**
 * Construction-time configuration for a {@link Tool}. The generic `Args`
 * captures the input shape derived from the Zod schema and is propagated
 * to the `execute` callback and the {@link ToolDisplayHooks}.
 *
 * @template Args The validated input shape (typically `z.infer<typeof schema>`).
 *
 * @example
 * ```ts
 * import { z } from "zod";
 * import { Tool } from "./tool";
 *
 * const schema = z.object({ city: z.string() });
 * const weather = new Tool({
 *   name: "get_weather",
 *   description: "Fetch the current temperature for a city.",
 *   inputSchema: schema,
 *   execute: async ({ city }) => `It is 21°C in ${city}.`,
 * });
 * ```
 */
export interface ToolConfig<Args> {
  /**
   * Stable identifier the model uses to invoke the tool. Must be unique
   * within a given Agent's tool set and use only letters, digits, `_` and
   * `-`, at most 64 characters.
   */
  name: string;
  /**
   * Natural-language description sent to the model. The LLM uses this to
   * decide when to call the tool, so be specific about inputs, side
   * effects, and expected outputs.
   */
  description: string;
  /**
   * Zod schema validating model-supplied arguments before `execute` is
   * called. Doubles as the source for the JSON Schema advertised to
   * OpenRouter (see {@link Tool.toOpenRouterTool}).
   */
  inputSchema: z.ZodType<Args>;
  /**
   * The tool implementation. Receives the validated `args` and a
   * {@link ToolDeps} bundle of injected helpers (LLM completion callback,
   * abort signal, message snapshot, etc.). May return any value; see
   * {@link ToolResult} for normalization rules.
   *
   * @param args The validated input arguments.
   * @param deps Loop-injected dependencies for the call.
   * @returns A promise resolving to the tool result (string, object, or
   *   {@link ToolResult}). Throwing or returning `{ error }` signals failure.
   */
  execute: (args: Args, deps: ToolDeps) => Promise<unknown>;
  /**
   * Optional UI hooks that generate {@link EventDisplay} fragments for the
   * lifecycle events emitted around this tool.
   */
  display?: ToolDisplayHooks<Args>;
  /**
   * Whether a call must be approved before it runs. Default `undefined`:
   * never asks. `true` asks for every call; a function decides per call.
   *
   * The loop checks it after the arguments pass validation, with the
   * validated arguments (defaults applied), so the arguments approved are the
   * ones that run. A function's result is read with `Boolean(...)`, so any
   * truthy value asks. A function that throws or rejects fails the call with
   * `needsApproval failed: <message>` without running it or asking.
   *
   * The call is put to the run's `approve` option. It is fail-closed: with
   * no `approve` on the run, the call is declined without being asked. An
   * `Agent` used as a tool cannot require approval itself; its own tools
   * are asked through the parent run's `approve`.
   *
   * @example
   * ```ts
   * import { z } from "zod";
   * import { Tool } from "@sftinc/openrouter-agent";
   *
   * const deleteFile = new Tool({
   *   name: "delete_file",
   *   description: "Delete a file.",
   *   inputSchema: z.object({ path: z.string() }),
   *   needsApproval: ({ path }) => path.startsWith("/etc"),
   *   execute: async ({ path }) => `deleted ${path}`,
   * });
   * ```
   */
  needsApproval?: boolean | ((args: Args) => boolean | Promise<boolean>);
}

/**
 * A tool the agent can call. Wraps a user `execute` function with a Zod
 * input schema (auto-converted to JSON Schema for OpenRouter) and optional
 * display hooks for UI. Instances are immutable after construction and
 * may be passed to multiple `Agent`s.
 *
 * @template Args The validated input shape (inferred from the Zod schema).
 *
 * @example
 * ```ts
 * import { z } from "zod";
 * import { Tool } from "./tool";
 *
 * const echo = new Tool({
 *   name: "echo",
 *   description: "Echo the input back to the model.",
 *   inputSchema: z.object({ text: z.string() }),
 *   execute: async ({ text }) => text,
 *   display: {
 *     title: ({ text }) => `echo("${text}")`,
 *   },
 * });
 * ```
 */
export class Tool<Args = unknown> {
  /**
   * Stable identifier exposed to the model — see {@link ToolConfig.name}.
   */
  readonly name: string;
  /**
   * Natural-language description exposed to the model — see
   * {@link ToolConfig.description}.
   */
  readonly description: string;
  /**
   * The Zod schema used to validate model-supplied arguments and to
   * generate the JSON Schema sent to OpenRouter.
   */
  readonly inputSchema: z.ZodType<Args>;
  /**
   * Optional display hooks invoked by the agent loop when emitting tool
   * lifecycle events. May be `undefined` when the tool opts out of UI
   * customization.
   */
  readonly display?: ToolDisplayHooks<Args>;
  /**
   * Whether a call must be approved before it runs, as given — see
   * {@link ToolConfig.needsApproval}. `undefined` (the default) never asks.
   * The agent loop reads it; `Tool` itself never does.
   */
  readonly needsApproval?: boolean | ((args: Args) => boolean | Promise<boolean>);
  /**
   * The user-supplied implementation. Held privately and invoked through
   * {@link Tool.execute} so the public surface stays narrow and stable.
   */
  private readonly executeFn: (args: Args, deps: ToolDeps) => Promise<unknown>;
  /**
   * The wire descriptor built once in the constructor and returned by
   * {@link Tool.toOpenRouterTool}.
   */
  private readonly functionTool: FunctionTool;

  /**
   * Build a tool from a {@link ToolConfig}. The JSON Schema sent to
   * OpenRouter is built here, once, with Zod 4's `z.toJSONSchema()` (see
   * {@link Tool.toOpenRouterTool}). No validation of `name` or
   * `description` is performed; OpenRouter rejects the request later if
   * either is malformed. Display hooks are stored verbatim.
   *
   * @example
   * ```ts
   * import { z } from "zod";
   * import { Tool } from "./tool";
   *
   * const echo = new Tool({
   *   name: "echo",
   *   description: "Echo the input back to the model.",
   *   inputSchema: z.object({ text: z.string() }),
   *   execute: async ({ text }) => text,
   * });
   * ```
   *
   * @param config The tool's name, description, schema, executor, and
   *   optional display hooks. All required except `display`.
   * @throws Zod's error when `inputSchema` has no JSON Schema form (for
   *   example `z.date()` or `z.bigint()`).
   * @see {@link Tool.toOpenRouterTool}
   */
  constructor(config: ToolConfig<Args>) {
    this.name = config.name;
    this.description = config.description;
    this.inputSchema = config.inputSchema;
    this.executeFn = config.execute;
    this.display = config.display;
    this.needsApproval = config.needsApproval;
    this.functionTool = {
      type: "function",
      function: {
        name: config.name,
        description: config.description,
        parameters: z.toJSONSchema(config.inputSchema, {
          target: "draft-7",
          io: "input",
          override: ({ jsonSchema }) => {
            if (jsonSchema.type === "object" && jsonSchema.additionalProperties === undefined) {
              jsonSchema.additionalProperties = false;
            }
          },
        }) as object,
      },
    };
  }

  /**
   * Invoke the tool. Called by the agent loop after validating `args`
   * against {@link Tool.inputSchema}. Return a string, a {@link ToolResult}
   * shape, or any value (auto-wrapped as `{ content }`). Throwing or
   * returning `{ error: string }` both signal failure to the loop.
   *
   * Errors thrown inside `execute` propagate to the loop, which converts
   * them into a `tool:end` event (its error variant) and a `role: "tool"`
   * error message appended to the conversation so the model can recover.
   *
   * @param args The validated input arguments for this call.
   * @param deps Loop-injected helpers — see {@link ToolDeps}.
   * @returns A promise resolving to the raw tool output (later normalized
   *   to a {@link ToolResult} by the loop).
   * @throws Whatever the user-supplied `execute` function throws.
   */
  execute(args: Args, deps: ToolDeps): Promise<unknown> {
    return this.executeFn(args, deps);
  }

  /**
   * Return the {@link FunctionTool} shape OpenRouter expects in the `tools`
   * array of a completion request. The Zod schema was converted to JSON
   * Schema in the constructor via Zod 4's built-in `z.toJSONSchema()` with
   * the `draft-7` target.
   *
   * The schema describes the arguments the model sends (`io: "input"`): a
   * `.default()` field is optional and not listed in `required`, and a
   * `.transform()` schema converts. Every object that does not set its own
   * `additionalProperties` (via `.catchall()` or `z.looseObject()`) gets
   * `additionalProperties: false`.
   *
   * Returns the same object on every call; do not mutate it.
   *
   * @example
   * ```ts
   * import { z } from "zod";
   * import { Tool } from "./tool";
   *
   * const echo = new Tool({
   *   name: "echo",
   *   description: "Echo the input back to the model.",
   *   inputSchema: z.object({ text: z.string() }),
   *   execute: async ({ text }) => text,
   * });
   * const wire = echo.toOpenRouterTool(); // { type: "function", function: { name: "echo", ... } }
   * ```
   *
   * @returns The OpenRouter `function`-typed tool descriptor built at
   *   construction.
   * @see {@link Tool} for the constructor, which throws for a schema with no
   *   JSON Schema form.
   */
  toOpenRouterTool(): FunctionTool {
    return this.functionTool;
  }
}
