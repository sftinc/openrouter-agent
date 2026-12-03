The `Tool` class and the types a tool's `execute` works with (`ToolDeps`, `ToolResult`, `ToolDisplayHooks`). `Agent` extends `Tool`.

- **`Tool` only holds configuration.** It does not validate input or shape results. `src/agent/loop.ts` calls `inputSchema.safeParse`, runs `execute`, and coerces the return value with `normalizeToolResult`.
- **Result coercion order:** a string becomes `{ content }`; an object with a string `error` is an error result; an object with a `content` key is a success; anything else becomes `{ content: raw }`. An object with both `error` and `content` is therefore an error.
- **`toOpenRouterTool()` builds the JSON Schema** with `z.toJSONSchema(schema, { target: "draft-7", io: "input" })` and an `override` that sets `additionalProperties: false` on any object that doesn't set its own. The target and the input side are part of what models see (a `.default()` field is not `required`; a `.transform()` schema converts); don't change them casually. Only Zod 4 schemas are supported. A schema with no JSON Schema form (`z.date()`) throws here; the loop catches it and ends the run with `error`.
- **`ToolDeps`** is built by the loop for each call: `complete`, `embed` and `transcribe` (their usage is logged to the run automatically), plus `emit`, `signal`, `runId`, `parentRunId`, `getMessages` and `context`.
- **`getMessages()` leaves out** the system prompt, the in-flight assistant message and sibling tool results. A provider rejects a `tool_use` with no matching result, so a tool that replays the snapshot must not see one.
- The tool `name` is not validated here.
- This folder imports only types from `src/agent`, `src/openrouter` and `src/types`. Keep it that way: `src/agent` imports this folder at runtime.
