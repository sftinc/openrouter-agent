import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { getEventListeners } from "node:events";
import { z } from "zod";
import { runLoop, type RunLoopConfig, type RunLoopOptions } from "../../src/agent/loop.js";
import type { AgentEvent } from "../../src/agent/events.js";
import { Agent } from "../../src/agent/Agent.js";
import { Tool, type ToolConfig } from "../../src/tool/Tool.js";
import type { ToolDeps } from "../../src/tool/index.js";
import { InMemorySessionStore, type SessionStore } from "../../src/session/index.js";
import {
  OpenRouterError,
  type CompletionChunk,
  type OpenRouterTool,
} from "../../src/openrouter/index.js";
import type { Message, ToolCall, Usage } from "../../src/types/index.js";
import { flattenUsageLog } from "../../src/index.js";
import { mockOkSse } from "../fixtures/completions.js";

/**
 * Build a series of CompletionChunks that emit `content` as a single text
 * delta, optional tool_calls on the last chunk, and usage on a trailing
 * empty-choices chunk.
 */
function mockChunks(partial: {
  id?: string;
  content?: string | null;
  tool_calls?: ToolCall[];
  finish_reason?: string;
  usage?: Usage;
}): CompletionChunk[] {
  const id = partial.id ?? "gen-1";
  const model = "anthropic/claude-haiku-4.5";
  const chunks: CompletionChunk[] = [];
  if (partial.content != null && partial.content.length > 0) {
    chunks.push({
      id,
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [
        {
          finish_reason: null,
          native_finish_reason: null,
          delta: { content: partial.content },
        },
      ],
    });
  }
  chunks.push({
    id,
    object: "chat.completion.chunk",
    created: 1,
    model,
    choices: [
      {
        finish_reason: partial.finish_reason ?? "stop",
        native_finish_reason: partial.finish_reason ?? "stop",
        delta: {
          content: null,
          tool_calls: partial.tool_calls?.map((tc, i) => ({
            index: i,
            id: tc.id,
            type: tc.type,
            function: { name: tc.function.name, arguments: tc.function.arguments },
          })),
        },
      },
    ],
  });
  chunks.push({
    id,
    object: "chat.completion.chunk",
    created: 1,
    model,
    choices: [],
    usage: partial.usage ?? {
      prompt_tokens: 10,
      completion_tokens: 5,
      total_tokens: 15,
    },
  });
  return chunks;
}

function mockStream(chunks: CompletionChunk[]): AsyncIterable<CompletionChunk> {
  return (async function* () {
    for (const c of chunks) yield c;
  })();
}

function mkConfig(overrides: Partial<RunLoopConfig> = {}): RunLoopConfig {
  const openrouter = {
    createStream: vi.fn((_req: unknown, _signal?: AbortSignal) =>
      mockStream(mockChunks({ content: "hello" })),
    ),
    embed: vi.fn().mockResolvedValue({
      id: "embed-stub",
      object: "list",
      model: "stub",
      data: [],
      usage: { prompt_tokens: 0, total_tokens: 0 },
    }),
    transcribe: vi.fn().mockResolvedValue({
      text: "",
      usage: { seconds: 0, total_tokens: 0, input_tokens: 0, output_tokens: 0 },
    }),
    decide: vi.fn().mockResolvedValue({
      id: "dec-stub",
      model: "stub",
      answers: {},
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  };
  return {
    agentName: "test-agent",
    systemPrompt: "you are helpful",
    client: { model: "anthropic/claude-haiku-4.5" },
    tools: [],
    maxTurns: 10,
    openrouter: openrouter as any,
    ...overrides,
  };
}

function collect(events: AgentEvent[]): (ev: AgentEvent) => void {
  return (ev) => {
    events.push(ev);
  };
}

/** The `agent:end` event's result; `runLoop` resolves to void, so tests read it here. */
function endOf(events: AgentEvent[]) {
  const end = events.find((e) => e.type === "agent:end");
  if (end?.type !== "agent:end") throw new Error("missing agent:end");
  return end.result;
}

function echoTool(execute = vi.fn(async () => "ran")) {
  return new Tool({ name: "echo", description: "e", inputSchema: z.object({}), execute });
}

const echoCall = {
  id: "c1",
  type: "function" as const,
  function: { name: "echo", arguments: "{}" },
};

/** A client stub whose first stream calls tool `name` with `args` (id `c1`) and whose second streams `text`. */
function toolCallThenText(name: string, args: string, text = "done") {
  type Client = RunLoopConfig["openrouter"];
  return {
    createStream: vi
      .fn<Client["createStream"]>()
      .mockImplementationOnce(() =>
        mockStream(
          mockChunks({
            content: null,
            finish_reason: "tool_calls",
            tool_calls: [{ id: "c1", type: "function", function: { name, arguments: args } }],
          }),
        ),
      )
      .mockImplementationOnce(() => mockStream(mockChunks({ content: text }))),
    embed: vi.fn<Client["embed"]>(),
    transcribe: vi.fn<Client["transcribe"]>(),
    decide: vi.fn<Client["decide"]>(),
  };
}

const namedTool = (name: string, execute: (args: any, deps: ToolDeps) => Promise<unknown>) =>
  new Tool({ name, description: name, inputSchema: z.object({}), execute });

const callTo = (id: string, name: string) => ({
  id,
  type: "function" as const,
  function: { name, arguments: "{}" },
});

/** A stream whose turn calls `first` (id `c1`) and `second` (id `c2`) in one batch. */
const twoCalls = (first: string, second: string) =>
  mockStream(
    mockChunks({
      content: null,
      finish_reason: "tool_calls",
      tool_calls: [callTo("c1", first), callTo("c2", second)],
    }),
  );

/** The contents of the tool messages in the run's `Result`. */
const toolContents = (events: AgentEvent[]) =>
  endOf(events)
    .messages.filter((m) => m.role === "tool")
    .map((m) => m.content);

describe("runLoop", () => {
  test("single-turn no-tool run returns done", async () => {
    const events: AgentEvent[] = [];
    const cfg = mkConfig();

    await runLoop(cfg, "hi", {}, collect(events));

    const result = endOf(events);
    expect(result.stopReason).toBe("done");
    expect(result.content).toBe("hello");
    expect(result.usage.total_tokens).toBe(15);
    expect(result.generationIds).toEqual(["gen-1"]);
  });

  test("a tool's deps carry its toolUseId and startedAt, matching tool:start", async () => {
    let seen: ToolDeps | undefined;
    const execute = vi.fn(async (_a: unknown, deps: ToolDeps) => {
      seen = deps;
      deps.emit!({
        type: "tool:progress",
        runId: deps.runId!,
        toolUseId: deps.toolUseId,
        startedAt: deps.startedAt,
        elapsedMs: Date.now() - deps.startedAt,
      });
      return "ran";
    });
    // Built directly: `echoTool`'s parameter type comes from its zero-argument default.
    const tool = new Tool({ name: "echo", description: "e", inputSchema: z.object({}), execute });
    const cfg = mkConfig({ tools: [tool], openrouter: toolCallThenText("echo", "{}") });
    const events: AgentEvent[] = [];
    await runLoop(cfg, "go", {}, collect(events));
    const start = events.find((e) => e.type === "tool:start")!;
    const progress = events.find((e) => e.type === "tool:progress")!;
    if (start.type !== "tool:start" || progress.type !== "tool:progress")
      throw new Error("missing");
    expect(seen!.toolUseId).toBe("c1");
    expect(progress.toolUseId).toBe(start.toolUseId);
    expect(progress.startedAt).toBe(start.startedAt);
    expect(seen!.startedAt).toBe(start.startedAt);
  });

  test("a top-level cache_control in the client config reaches the request body", async () => {
    const cfg = mkConfig({
      client: {
        model: "anthropic/claude-haiku-4.5",
        cache_control: { type: "ephemeral", ttl: "1h" },
      },
    });
    await runLoop(cfg, "hi", {}, collect([]));
    expect((cfg.openrouter.createStream as any).mock.calls[0][0].cache_control).toEqual({
      type: "ephemeral",
      ttl: "1h",
    });
  });

  test.each([
    ["empty string", "", true],
    ["no arguments delta", undefined, true],
    ["empty object", "{}", true],
    ["whitespace only", "   ", false],
    ["truncated", '{"q": "weather in Par', false],
  ])("tool arguments: %s", async (_label, args, runs) => {
    const events: AgentEvent[] = [];
    const execute = vi.fn(async () => "ok");
    const tool = new Tool({
      name: "search",
      description: "s",
      inputSchema: z.object({ q: z.string().optional() }),
      execute,
    });
    const client = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              content: null,
              finish_reason: "tool_calls",
              tool_calls: [
                {
                  id: "c1",
                  type: "function",
                  function: { name: "search", arguments: args as any },
                },
              ],
            }),
          ),
        )
        .mockImplementationOnce(() => mockStream(mockChunks({ content: "done" }))),
    };
    const cfg = mkConfig({ tools: [tool], openrouter: client as any });

    await runLoop(cfg, "go", {}, collect(events));

    if (runs) {
      expect(execute).toHaveBeenCalledWith({}, expect.anything());
    } else {
      expect(execute).not.toHaveBeenCalled();
      expect((events.find((e) => e.type === "tool:end") as any).error).toMatch(
        /^arguments were not valid JSON: /,
      );
      const sent = client.createStream.mock.calls[1]?.[0].messages;
      expect(sent.find((m: any) => m.role === "tool").content).toMatch(
        /^Error: arguments were not valid JSON: /,
      );
    }
  });

  describe("tool display hooks and validated args", () => {
    async function runWith(tool: Tool<any>, args: string) {
      const events: AgentEvent[] = [];
      const client = {
        createStream: vi
          .fn()
          .mockImplementationOnce(() =>
            mockStream(
              mockChunks({
                content: null,
                finish_reason: "tool_calls",
                tool_calls: [
                  { id: "c1", type: "function", function: { name: "t", arguments: args } },
                ],
              }),
            ),
          )
          .mockImplementationOnce(() => mockStream(mockChunks({ content: "done" }))),
      };
      await runLoop(
        mkConfig({ tools: [tool], openrouter: client as any }),
        "go",
        {},
        collect(events),
      );
      return events;
    }

    test("tool display hooks receive validated args", async () => {
      const start = vi.fn(() => ({ title: "s" }));
      const success = vi.fn(() => ({ title: "ok" }));
      const tool = new Tool({
        name: "t",
        description: "t",
        inputSchema: z.object({ n: z.coerce.number(), unit: z.string().default("c") }),
        display: { start, success },
        execute: async () => "ok",
      });
      await runWith(tool, '{"n":"42"}');
      expect(start).toHaveBeenCalledWith({ n: 42, unit: "c" });
      expect((success.mock.calls[0] as any[])[0]).toEqual({ n: 42, unit: "c" });
    });

    test("no display hook runs for invalid args", async () => {
      const error = vi.fn(() => ({ title: "e" }));
      const tool = new Tool({
        name: "t",
        description: "t",
        inputSchema: z.object({ n: z.number() }),
        display: { title: "t", error },
        execute: async () => "ok",
      });
      const events = await runWith(tool, '{"n":"x"}');
      expect(error).not.toHaveBeenCalled();
      expect((events.find((e) => e.type === "tool:start") as any).display).toBeUndefined();
      expect((events.find((e) => e.type === "tool:end") as any).display).toBeUndefined();
      expect((events.find((e) => e.type === "tool:end") as any).error).toBeTruthy();
    });

    test("a schema transform that throws is a tool error", async () => {
      const tool = new Tool<unknown>({
        name: "t",
        description: "t",
        inputSchema: z.object({}).transform(() => {
          throw new Error("bad transform");
        }),
        execute: async () => "ok",
      });
      const events = await runWith(tool, "{}");
      expect((events.find((e) => e.type === "tool:end") as any).error).toBe("bad transform");
      expect(endOf(events).stopReason).toBe("done");
    });
  });

  test("tool_calls are dispatched and results fed back", async () => {
    const events: AgentEvent[] = [];
    const tool = new Tool({
      name: "echo",
      description: "echo",
      inputSchema: z.object({ text: z.string() }),
      execute: async (args) => `ECHO:${args.text}`,
    });
    const client = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-1",
              finish_reason: "tool_calls",
              content: null,
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "echo", arguments: JSON.stringify({ text: "hi" }) },
                },
              ],
            }),
          ),
        )
        .mockImplementationOnce(() => mockStream(mockChunks({ id: "gen-2", content: "final" }))),
    };
    const cfg = mkConfig({ tools: [tool], openrouter: client as any });

    await runLoop(cfg, "please echo", {}, collect(events));

    expect(client.createStream).toHaveBeenCalledTimes(2);
    const second = client.createStream.mock.calls[1]?.[0];
    const toolMsg = (second.messages as any[]).find((m) => m.role === "tool");
    expect(toolMsg.tool_call_id).toBe("call-1");
    expect(toolMsg.content).toBe("ECHO:hi");

    const toolStart = events.find((e) => e.type === "tool:start");
    const toolEnd = events.find((e) => e.type === "tool:end");
    expect(toolStart).toBeDefined();
    expect(toolEnd).toBeDefined();
    expect(toolEnd).toMatchObject({ type: "tool:end", content: "ECHO:hi" });
    expect(toolEnd).not.toHaveProperty("error");
  });

  test("tool receives a snapshot of loop messages via deps.getMessages", async () => {
    const seen: any[] = [];
    const tool = new Tool({
      name: "peek",
      description: "peek at messages",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        seen.push(deps.getMessages?.());
        return "ok";
      },
    });
    const client = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              finish_reason: "tool_calls",
              content: null,
              tool_calls: [
                { id: "c1", type: "function", function: { name: "peek", arguments: "{}" } },
              ],
            }),
          ),
        )
        .mockImplementationOnce(() => mockStream(mockChunks({ content: "done" }))),
    };
    const cfg = mkConfig({ tools: [tool], openrouter: client as any });

    await runLoop(cfg, "hello there", {}, () => {});

    expect(seen).toHaveLength(1);
    const snap = seen[0] as any[];
    // The in-flight assistant tool_use that invoked this tool must be stripped
    // so the snapshot is always a valid conversation forwardable to any provider.
    expect(snap.map((m) => m.role)).toEqual(["user"]);
    expect(snap.some((m) => m.role === "system")).toBe(false);
    expect(snap[0].content).toBe("hello there");

    // Mutating the snapshot must not affect the loop.
    snap.push({ role: "user", content: "MUTATION" });
    const second = client.createStream.mock.calls[1]?.[0];
    expect((second.messages as any[]).some((m) => m.content === "MUTATION")).toBe(false);
  });

  test("deps.getMessages preserves prior completed tool turns and strips only the in-flight one", async () => {
    const seen: any[] = [];
    const tool = new Tool({
      name: "peek",
      description: "peek at messages",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        seen.push(deps.getMessages?.());
        return "ok";
      },
    });
    const client = {
      createStream: vi
        .fn()
        // Turn 1: assistant calls peek
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-1",
              finish_reason: "tool_calls",
              content: null,
              tool_calls: [
                { id: "c1", type: "function", function: { name: "peek", arguments: "{}" } },
              ],
            }),
          ),
        )
        // Turn 2: assistant calls peek again
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-2",
              finish_reason: "tool_calls",
              content: null,
              tool_calls: [
                { id: "c2", type: "function", function: { name: "peek", arguments: "{}" } },
              ],
            }),
          ),
        )
        // Turn 3: assistant emits final text
        .mockImplementationOnce(() => mockStream(mockChunks({ id: "gen-3", content: "done" }))),
    };
    const cfg = mkConfig({ tools: [tool], openrouter: client as any });

    await runLoop(cfg, "hi", {}, () => {});

    expect(seen).toHaveLength(2);

    // First call: only the user message survives the strip.
    const snap1 = seen[0] as any[];
    expect(snap1.map((m) => m.role)).toEqual(["user"]);

    // Second call: the prior completed turn (assistant tool_use + tool result)
    // is preserved; only the in-flight assistant tool_use for THIS call is stripped.
    const snap2 = seen[1] as any[];
    expect(snap2.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    expect(snap2[1].tool_calls?.[0].id).toBe("c1");
    expect(snap2[2].tool_call_id).toBe("c1");
    expect(snap2[2].content).toBe("ok");
  });

  test("parallel tool calls in one assistant message: each tool's snapshot strips the same shared invoking message", async () => {
    const seen: any[] = [];
    const tool = new Tool({
      name: "peek",
      description: "peek at messages",
      inputSchema: z.object({ which: z.string() }),
      execute: async (_args, deps) => {
        seen.push(deps.getMessages?.());
        return "ok";
      },
    });
    const client = {
      createStream: vi
        .fn()
        // One assistant turn with two parallel tool_calls
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-1",
              finish_reason: "tool_calls",
              content: null,
              tool_calls: [
                {
                  id: "p1",
                  type: "function",
                  function: { name: "peek", arguments: '{"which":"a"}' },
                },
                {
                  id: "p2",
                  type: "function",
                  function: { name: "peek", arguments: '{"which":"b"}' },
                },
              ],
            }),
          ),
        )
        // Final assistant text turn
        .mockImplementationOnce(() => mockStream(mockChunks({ id: "gen-2", content: "done" }))),
    };
    const cfg = mkConfig({ tools: [tool], openrouter: client as any });

    await runLoop(cfg, "hi", {}, () => {});

    // Both parallel calls observe the snapshot. Each should see the same
    // strip applied — the shared assistant invoking message removed.
    expect(seen).toHaveLength(2);
    expect(seen[0].map((m: any) => m.role)).toEqual(["user"]);
    expect(seen[1].map((m: any) => m.role)).toEqual(["user"]);
  });

  test("tool handler throws surface as error on tool:end and loop continues", async () => {
    const events: AgentEvent[] = [];
    const tool = new Tool({
      name: "crash",
      description: "always fails",
      inputSchema: z.object({}),
      execute: async () => {
        throw new Error("boom");
      },
    });
    const client = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              finish_reason: "tool_calls",
              content: null,
              tool_calls: [
                { id: "c", type: "function", function: { name: "crash", arguments: "{}" } },
              ],
            }),
          ),
        )
        .mockImplementationOnce(() => mockStream(mockChunks({ content: "recovered" }))),
    };
    const cfg = mkConfig({ tools: [tool], openrouter: client as any });

    await runLoop(cfg, "go", {}, collect(events));

    const toolEnd = events.find((e) => e.type === "tool:end");
    if (toolEnd?.type === "tool:end" && "error" in toolEnd) {
      expect(toolEnd.error).toContain("boom");
    } else {
      throw new Error("expected tool:end with error");
    }
    const secondCall = client.createStream.mock.calls[1]?.[0];
    const toolMsg = (secondCall.messages as any[]).find((m) => m.role === "tool");
    expect(toolMsg.content).toContain("boom");
    expect(endOf(events).stopReason).toBe("done");
  });

  test("maxTurns bailout sets stopReason to max_turns", async () => {
    const events: AgentEvent[] = [];
    const tool = new Tool({
      name: "loop",
      description: "loop",
      inputSchema: z.object({}),
      execute: async () => "ok",
    });
    const client = {
      createStream: vi.fn().mockImplementation(() =>
        mockStream(
          mockChunks({
            finish_reason: "tool_calls",
            content: null,
            tool_calls: [
              { id: "c", type: "function", function: { name: "loop", arguments: "{}" } },
            ],
          }),
        ),
      ),
    };
    const cfg = mkConfig({ tools: [tool], maxTurns: 2, openrouter: client as any });

    await runLoop(cfg, "go", {}, collect(events));

    expect(endOf(events).stopReason).toBe("max_turns");
    expect(client.createStream).toHaveBeenCalledTimes(2);
  });

  test("AbortSignal triggers aborted stopReason between turns", async () => {
    const events: AgentEvent[] = [];
    const ac = new AbortController();
    const tool = new Tool({
      name: "loop",
      description: "loop",
      inputSchema: z.object({}),
      execute: async () => {
        ac.abort();
        return "ok";
      },
    });
    const client = {
      createStream: vi.fn().mockImplementation(() =>
        mockStream(
          mockChunks({
            finish_reason: "tool_calls",
            content: null,
            tool_calls: [
              { id: "c", type: "function", function: { name: "loop", arguments: "{}" } },
            ],
          }),
        ),
      ),
    };
    const cfg = mkConfig({ tools: [tool], openrouter: client as any });

    await runLoop(cfg, "go", { signal: ac.signal }, collect(events));

    expect(endOf(events).stopReason).toBe("aborted");
    expect(client.createStream).toHaveBeenCalledTimes(1);
  });

  test("sessionId seeds history and persists updated history on exit (no system in store)", async () => {
    const store = new InMemorySessionStore();
    await store.set("s1", [
      { role: "user", content: "earlier" },
      { role: "assistant", content: "earlier reply" },
    ]);
    const events: AgentEvent[] = [];
    const cfg = mkConfig({ sessionStore: store });

    await runLoop(cfg, "followup", { sessionId: "s1" }, collect(events));

    const persisted = await store.get("s1");
    expect(persisted).not.toBeNull();
    const roles = persisted!.messages.map((m) => m.role);
    expect(roles).toEqual(["user", "assistant", "user", "assistant"]);
  });

  test("stored system messages are stripped on load (defensive)", async () => {
    const store = new InMemorySessionStore();
    await store.set("s1", [
      { role: "system", content: "stale" },
      { role: "user", content: "earlier" },
      { role: "assistant", content: "earlier reply" },
    ]);
    const client = {
      createStream: vi.fn().mockImplementation(() => mockStream(mockChunks({ content: "ok" }))),
    };
    const cfg = mkConfig({ sessionStore: store, openrouter: client as any });

    await runLoop(cfg, "followup", { sessionId: "s1" }, collect([]));

    const req = client.createStream.mock.calls[0]?.[0];
    const systems = (req.messages as any[]).filter((m) => m.role === "system");
    expect(systems).toHaveLength(1);
    expect(systems[0].content).toBe("you are helpful");
  });

  test("run-time system is sent on the wire but NOT persisted", async () => {
    const store = new InMemorySessionStore();
    await store.set("s1", [
      { role: "user", content: "prev" },
      { role: "assistant", content: "prev reply" },
    ]);
    const client = {
      createStream: vi.fn().mockImplementation(() => mockStream(mockChunks({ content: "ok" }))),
    };
    const cfg = mkConfig({ sessionStore: store, openrouter: client as any });

    await runLoop(cfg, "hi", { sessionId: "s1", system: "new prompt" }, collect([]));

    const req = client.createStream.mock.calls[0]?.[0];
    const sys = (req.messages as any[]).find((m) => m.role === "system");
    expect(sys.content).toBe("new prompt");

    const persisted = await store.get("s1");
    const sysStored = persisted!.messages.find((m) => m.role === "system");
    expect(sysStored).toBeUndefined();
  });

  test("infrastructure error from client aborts with stopReason=error", async () => {
    const events: AgentEvent[] = [];
    const client = {
      createStream: vi.fn().mockImplementation(() => {
        return (async function* () {
          throw Object.assign(new Error("rate limited"), { code: 429 });
          // eslint-disable-next-line no-unreachable
          yield undefined as any;
        })();
      }),
    };
    const cfg = mkConfig({ openrouter: client as any, retry: { maxAttempts: 1 } });

    await runLoop(cfg, "hi", {}, collect(events));

    const result = endOf(events);
    expect(result.stopReason).toBe("error");
    expect(result.error?.message).toBe("rate limited");
    expect(client.createStream).toHaveBeenCalledTimes(1);
  });

  test("Result.content is empty when this run produced no text", async () => {
    const events: AgentEvent[] = [];
    const store = new InMemorySessionStore();
    await store.set("s1", [
      { role: "user", content: "earlier" },
      { role: "assistant", content: "earlier reply" },
    ]);
    const client = {
      createStream: vi.fn().mockImplementation(() => {
        return (async function* () {
          throw Object.assign(new Error("rate limited"), { code: 429 });
          // eslint-disable-next-line no-unreachable
          yield undefined as any;
        })();
      }),
    };
    const cfg = mkConfig({
      sessionStore: store,
      openrouter: client as any,
      retry: { maxAttempts: 1 },
    });

    await runLoop(cfg, "again", { sessionId: "s1" }, collect(events));

    expect(endOf(events)).toMatchObject({ stopReason: "error", content: "" });
    expect(client.createStream).toHaveBeenCalledTimes(1);
  });

  test("emits agent:start, message, and agent:end in order", async () => {
    const events: AgentEvent[] = [];
    await runLoop(mkConfig(), "hi", {}, collect(events));
    const types = events.map((e) => e.type);
    expect(types[0]).toBe("agent:start");
    expect(types).toContain("message");
    expect(types[types.length - 1]).toBe("agent:end");
  });

  test("session is NOT persisted when the run errors", async () => {
    const store = new InMemorySessionStore();
    const before = [
      { role: "user", content: "earlier" } as const,
      { role: "assistant", content: "earlier reply" } as const,
    ];
    await store.set("s1", [...before]);
    const client = {
      createStream: vi.fn().mockImplementation(() => {
        return (async function* () {
          throw Object.assign(new Error("boom"), { code: 500 });
          // eslint-disable-next-line no-unreachable
          yield undefined as any;
        })();
      }),
    };
    const cfg = mkConfig({
      sessionStore: store,
      openrouter: client as any,
      retry: { maxAttempts: 1 },
    });

    await runLoop(cfg, "followup", { sessionId: "s1" }, collect([]));

    const persisted = await store.get("s1");
    expect(persisted?.messages).toEqual(before);
    expect(client.createStream).toHaveBeenCalledTimes(1);
  });

  describe("tool display merging", () => {
    async function runOnce(
      tool: Tool<{ text: string }>,
      args: { text: string } = { text: "hi" },
    ): Promise<AgentEvent[]> {
      const events: AgentEvent[] = [];
      const client = {
        createStream: vi
          .fn()
          .mockImplementationOnce(() =>
            mockStream(
              mockChunks({
                finish_reason: "tool_calls",
                content: null,
                tool_calls: [
                  {
                    id: "c1",
                    type: "function",
                    function: { name: tool.name, arguments: JSON.stringify(args) },
                  },
                ],
              }),
            ),
          )
          .mockImplementationOnce(() => mockStream(mockChunks({ id: "gen-2", content: "final" }))),
      };
      const cfg = mkConfig({ tools: [tool], openrouter: client as any });
      await runLoop(cfg, "go", {}, collect(events));
      return events;
    }

    test("default title (string) is used when phase hook omits title", async () => {
      const tool = new Tool({
        name: "echo",
        description: "",
        inputSchema: z.object({ text: z.string() }),
        execute: async (a) => `ECHO:${a.text}`,
        display: {
          title: "Echoing",
          success: (_a, output) => ({ content: output }),
        },
      });
      const events = await runOnce(tool);
      const start = events.find((e) => e.type === "tool:start");
      const end = events.find((e) => e.type === "tool:end");
      expect(start?.display).toEqual({ title: "Echoing", content: undefined });
      expect(end?.display).toEqual({ title: "Echoing", content: "ECHO:hi" });
    });

    test("default title (function) receives args", async () => {
      const tool = new Tool({
        name: "echo",
        description: "",
        inputSchema: z.object({ text: z.string() }),
        execute: async (a) => `ECHO:${a.text}`,
        display: {
          title: (a) => `Echoing ${a.text}`,
        },
      });
      const events = await runOnce(tool, { text: "abc" });
      const start = events.find((e) => e.type === "tool:start");
      const end = events.find((e) => e.type === "tool:end");
      expect(start?.display?.title).toBe("Echoing abc");
      expect(end?.display?.title).toBe("Echoing abc");
    });

    test("phase hook title overrides the default", async () => {
      const tool = new Tool({
        name: "echo",
        description: "",
        inputSchema: z.object({ text: z.string() }),
        execute: async (a) => `ECHO:${a.text}`,
        display: {
          title: "Running",
          success: (_a, output) => ({ title: "Done", content: output }),
        },
      });
      const events = await runOnce(tool);
      const end = events.find((e) => e.type === "tool:end");
      expect(end?.display).toEqual({ title: "Done", content: "ECHO:hi" });
    });

    test("no title anywhere emits no display", async () => {
      const tool = new Tool({
        name: "echo",
        description: "",
        inputSchema: z.object({ text: z.string() }),
        execute: async (a) => `ECHO:${a.text}`,
        display: {
          success: (_a, output) => ({ content: output }),
        },
      });
      const events = await runOnce(tool);
      const start = events.find((e) => e.type === "tool:start");
      const end = events.find((e) => e.type === "tool:end");
      expect(start?.display).toBeUndefined();
      expect(end?.display).toBeUndefined();
    });

    test("error hook inherits default title when it returns only content", async () => {
      const tool = new Tool({
        name: "crash",
        description: "",
        inputSchema: z.object({ text: z.string() }),
        execute: async () => {
          throw new Error("boom");
        },
        display: {
          title: "Crashing",
          error: (_a, err) => ({ content: String(err) }),
        },
      });
      const events = await runOnce(tool);
      const end = events.find((e) => e.type === "tool:end");
      expect(end?.display?.title).toBe("Crashing");
      if (end?.type === "tool:end" && "error" in end) {
        expect(end.display?.content).toContain("boom");
      } else {
        throw new Error("expected tool:end with error");
      }
    });
  });

  test("session is NOT persisted when the run is aborted mid-flight", async () => {
    const store = new InMemorySessionStore();
    const before = [
      { role: "user", content: "earlier" } as const,
      { role: "assistant", content: "earlier reply" } as const,
    ];
    await store.set("s1", [...before]);
    const ctrl = new AbortController();
    const client = {
      createStream: vi.fn().mockImplementation(() => {
        return (async function* () {
          ctrl.abort();
          throw Object.assign(new Error("aborted"), { name: "AbortError" });
          // eslint-disable-next-line no-unreachable
          yield undefined as any;
        })();
      }),
    };
    const cfg = mkConfig({ sessionStore: store, openrouter: client as any });

    const events: AgentEvent[] = [];
    await runLoop(cfg, "followup", { sessionId: "s1", signal: ctrl.signal }, collect(events));

    const persisted = await store.get("s1");
    expect(persisted?.messages).toEqual(before);
    expect(endOf(events).stopReason).toBe("aborted");
  });

  test("emits message:delta events as text chunks arrive and assembles final message", async () => {
    const events: AgentEvent[] = [];
    const openrouter = {
      createStream: vi.fn(() =>
        mockStream([
          {
            id: "gen-1",
            object: "chat.completion.chunk",
            created: 1,
            model: "m",
            choices: [
              {
                finish_reason: null,
                native_finish_reason: null,
                delta: { content: "Hel" },
              },
            ],
          },
          {
            id: "gen-1",
            object: "chat.completion.chunk",
            created: 1,
            model: "m",
            choices: [
              {
                finish_reason: null,
                native_finish_reason: null,
                delta: { content: "lo " },
              },
            ],
          },
          {
            id: "gen-1",
            object: "chat.completion.chunk",
            created: 1,
            model: "m",
            choices: [
              {
                finish_reason: "stop",
                native_finish_reason: "stop",
                delta: { content: "world" },
              },
            ],
          },
          {
            id: "gen-1",
            object: "chat.completion.chunk",
            created: 1,
            model: "m",
            choices: [],
            usage: { prompt_tokens: 1, completion_tokens: 3, total_tokens: 4 },
          },
        ]),
      ),
    };
    const cfg = mkConfig({ openrouter: openrouter as any });

    await runLoop(cfg, "hi", {}, collect(events));

    const deltas = events.filter((e) => e.type === "message:delta");
    expect(deltas.map((e: any) => e.content)).toEqual(["Hel", "lo ", "world"]);

    const msg = events.find((e) => e.type === "message");
    if (msg?.type !== "message") throw new Error("missing message");
    expect(msg.message.role).toBe("assistant");
    expect(msg.message.content).toBe("Hello world");

    const result = endOf(events);
    expect(result.content).toBe("Hello world");
    expect(result.stopReason).toBe("done");
    expect(result.usage.total_tokens).toBe(4);
  });

  test("assembles tool_calls from streaming deltas across chunks", async () => {
    const firstTurnChunks: CompletionChunk[] = [
      {
        id: "gen-1",
        object: "chat.completion.chunk",
        created: 1,
        model: "m",
        choices: [
          {
            finish_reason: null,
            native_finish_reason: null,
            delta: {
              content: null,
              tool_calls: [
                {
                  index: 0,
                  id: "call-1",
                  type: "function",
                  function: { name: "echo", arguments: '{"t' },
                },
              ],
            },
          },
        ],
      },
      {
        id: "gen-1",
        object: "chat.completion.chunk",
        created: 1,
        model: "m",
        choices: [
          {
            finish_reason: "tool_calls",
            native_finish_reason: "tool_calls",
            delta: {
              content: null,
              tool_calls: [{ index: 0, function: { arguments: 'ext":"hi"}' } }],
            },
          },
        ],
      },
      {
        id: "gen-1",
        object: "chat.completion.chunk",
        created: 1,
        model: "m",
        choices: [],
        usage: { prompt_tokens: 1, completion_tokens: 3, total_tokens: 4 },
      },
    ];
    const openrouter = {
      createStream: vi
        .fn<(req: any, signal?: AbortSignal) => AsyncIterable<CompletionChunk>>()
        .mockImplementationOnce(() => mockStream(firstTurnChunks))
        .mockImplementationOnce(() => mockStream(mockChunks({ id: "gen-2", content: "done" }))),
    };

    const events: AgentEvent[] = [];
    const tool = new Tool({
      name: "echo",
      description: "echo",
      inputSchema: z.object({ text: z.string() }),
      execute: async (args) => `ECHO:${args.text}`,
    });

    const cfg = mkConfig({ openrouter: openrouter as any, tools: [tool] });
    await runLoop(cfg, "hi", {}, collect(events));

    const toolEnd = events.find((e) => e.type === "tool:end");
    expect(toolEnd).toMatchObject({ type: "tool:end", content: "ECHO:hi" });
  });

  test("transport error during stream yields stopReason error", async () => {
    const openrouter = {
      createStream: vi.fn(() => {
        return (async function* () {
          throw new Error("boom");
          // eslint-disable-next-line no-unreachable
          yield undefined as any;
        })();
      }),
    };
    const events: AgentEvent[] = [];
    const cfg = mkConfig({ openrouter: openrouter as any, retry: { maxAttempts: 1 } });
    await runLoop(cfg, "hi", {}, collect(events));
    const result = endOf(events);
    expect(result.stopReason).toBe("error");
    expect(result.error?.message).toBe("boom");
    expect(openrouter.createStream).toHaveBeenCalledTimes(1);
  });

  test("agent:start and agent:end carry timing fields", async () => {
    const events: AgentEvent[] = [];
    const cfg = mkConfig();
    const before = Date.now();
    await runLoop(cfg, "hi", {}, collect(events));
    const after = Date.now();

    const start = events.find((e) => e.type === "agent:start");
    const end = events.find((e) => e.type === "agent:end");
    if (start?.type !== "agent:start") throw new Error("missing agent:start");
    if (end?.type !== "agent:end") throw new Error("missing agent:end");
    expect(start.startedAt).toBeGreaterThanOrEqual(before);
    expect(start.startedAt).toBeLessThanOrEqual(after);
    expect(end.endedAt).toBeGreaterThanOrEqual(end.startedAt);
    expect(end.elapsedMs).toBe(end.endedAt - end.startedAt);
    expect(end.endedAt).toBeLessThanOrEqual(after);
    expect(start.startedAt).toBe(end.startedAt);
  });

  test("tool:start and tool:end carry timing fields", async () => {
    const events: AgentEvent[] = [];
    const tool = new Tool({
      name: "echo",
      description: "echo",
      inputSchema: z.object({ text: z.string() }),
      execute: async (args) => `ECHO:${args.text}`,
    });
    const client = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-1",
              finish_reason: "tool_calls",
              content: null,
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "echo", arguments: JSON.stringify({ text: "hi" }) },
                },
              ],
            }),
          ),
        )
        .mockImplementationOnce(() => mockStream(mockChunks({ id: "gen-2", content: "final" }))),
    };
    const cfg = mkConfig({ tools: [tool], openrouter: client as any });

    await runLoop(cfg, "please echo", {}, collect(events));

    const toolStart = events.find((e) => e.type === "tool:start");
    const toolEnd = events.find((e) => e.type === "tool:end");
    if (toolStart?.type !== "tool:start") throw new Error("missing tool:start");
    if (toolEnd?.type !== "tool:end") throw new Error("missing tool:end");
    expect(toolEnd.startedAt).toBe(toolStart.startedAt);
    expect(toolEnd.endedAt).toBeGreaterThanOrEqual(toolEnd.startedAt);
    expect(toolEnd.elapsedMs).toBe(toolEnd.endedAt - toolEnd.startedAt);
  });

  test("runLoop forwards options.context to ToolDeps.context", async () => {
    let seenContext: unknown;
    const spyTool = new Tool({
      name: "spy",
      description: "captures deps.context",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        seenContext = deps.context;
        return "ok";
      },
    });

    const client = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              finish_reason: "tool_calls",
              content: null,
              tool_calls: [
                { id: "tu_1", type: "function", function: { name: "spy", arguments: "{}" } },
              ],
            }),
          ),
        )
        .mockImplementationOnce(() => mockStream(mockChunks({ content: "done" }))),
    };

    const config = mkConfig({ tools: [spyTool], openrouter: client as any });

    await runLoop(
      config,
      "hi",
      { context: { timezone: "America/Los_Angeles", userId: "u_42" } },
      () => {},
    );

    expect(seenContext).toEqual({ timezone: "America/Los_Angeles", userId: "u_42" });
  });

  test("tool:end on error carries timing fields", async () => {
    const events: AgentEvent[] = [];
    const tool = new Tool({
      name: "boom",
      description: "fails",
      inputSchema: z.object({}),
      execute: async () => {
        throw new Error("nope");
      },
    });
    const client = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-1",
              finish_reason: "tool_calls",
              content: null,
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "boom", arguments: "{}" },
                },
              ],
            }),
          ),
        )
        .mockImplementationOnce(() => mockStream(mockChunks({ id: "gen-2", content: "ok" }))),
    };
    const cfg = mkConfig({ tools: [tool], openrouter: client as any });

    await runLoop(cfg, "go", {}, collect(events));

    const toolStart = events.find((e) => e.type === "tool:start");
    const toolEnd = events.find((e) => e.type === "tool:end");
    if (toolStart?.type !== "tool:start") throw new Error("missing tool:start");
    if (toolEnd?.type !== "tool:end") throw new Error("missing tool:end");
    expect("error" in toolEnd).toBe(true);
    expect(toolEnd.startedAt).toBe(toolStart.startedAt);
    expect(toolEnd.endedAt).toBeGreaterThanOrEqual(toolEnd.startedAt);
    expect(toolEnd.elapsedMs).toBe(toolEnd.endedAt - toolEnd.startedAt);
  });

  test("emits message (not message:preamble) for a final-answer turn", async () => {
    const events: AgentEvent[] = [];
    const cfg = mkConfig();

    await runLoop(cfg, "hi", {}, collect(events));

    const messageEvents = events.filter((e) => e.type === "message");
    const preambleEvents = events.filter((e) => e.type === "message:preamble");
    expect(messageEvents).toHaveLength(1);
    expect(preambleEvents).toHaveLength(0);
  });

  test("emits message:preamble (not message) for a tool-call turn", async () => {
    const events: AgentEvent[] = [];

    const echo = new Tool({
      name: "echo",
      description: "echo back the input",
      inputSchema: z.object({ text: z.string() }),
      execute: async ({ text }) => text,
    });

    const openrouter = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-1",
              content: "I'll echo this.",
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "echo", arguments: '{"text":"hi"}' },
                },
              ],
              finish_reason: "tool_calls",
            }),
          ),
        )
        .mockImplementationOnce(() =>
          mockStream(mockChunks({ id: "gen-2", content: "done", finish_reason: "stop" })),
        ),
    };

    const cfg = mkConfig({ openrouter: openrouter as any, tools: [echo] });
    await runLoop(cfg, "go", {}, collect(events));

    const messageEvents = events.filter((e) => e.type === "message");
    const preambleEvents = events.filter((e) => e.type === "message:preamble");

    // Turn 1 (tool call) → message:preamble; turn 2 (final answer) → message.
    expect(preambleEvents).toHaveLength(1);
    expect(messageEvents).toHaveLength(1);

    expect(preambleEvents[0]).toMatchObject({
      type: "message:preamble",
      message: {
        role: "assistant",
        content: "I'll echo this.",
        tool_calls: [{ function: { name: "echo" } }],
      },
    });
    const final = messageEvents[0];
    if (final?.type !== "message" || final.message.role !== "assistant")
      throw new Error("expected an assistant message");
    expect(final.message.content).toBe("done");
    expect(final.message.tool_calls).toBeUndefined();
  });

  test("preamble assistant message still appears in Result.messages and is sequenced before tool result", async () => {
    const events: AgentEvent[] = [];

    const echo = new Tool({
      name: "echo",
      description: "echo back the input",
      inputSchema: z.object({ text: z.string() }),
      execute: async ({ text }) => text,
    });

    const openrouter = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-1",
              content: "preamble",
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "echo", arguments: '{"text":"hi"}' },
                },
              ],
              finish_reason: "tool_calls",
            }),
          ),
        )
        .mockImplementationOnce(() =>
          mockStream(mockChunks({ id: "gen-2", content: "final", finish_reason: "stop" })),
        ),
    };

    const cfg = mkConfig({ openrouter: openrouter as any, tools: [echo] });
    await runLoop(cfg, "go", {}, collect(events));

    const end = events.find((e) => e.type === "agent:end");
    if (end?.type !== "agent:end") throw new Error("missing agent:end");

    const roles = end.result.messages.map((m) => m.role);
    // user → assistant(preamble+tool_calls) → tool → assistant(final)
    expect(roles).toEqual(["user", "assistant", "tool", "assistant"]);

    const preambleAssistant = end.result.messages[1];
    expect(preambleAssistant).toMatchObject({
      role: "assistant",
      content: "preamble",
      tool_calls: [{ function: { name: "echo" } }],
    });
  });

  test("cache config rewrites the outgoing request body", async () => {
    const events: AgentEvent[] = [];
    const createStream = vi.fn(
      (_req: { messages: Message[]; tools: OpenRouterTool[] }, _signal?: AbortSignal) =>
        mockStream(mockChunks({ content: "ok" })),
    );
    const cfg = mkConfig({
      systemPrompt: "static system prompt",
      tools: [
        new Tool({
          name: "t1",
          description: "",
          inputSchema: z.object({}),
          execute: async () => "",
        }),
        new Tool({
          name: "t2",
          description: "",
          inputSchema: z.object({}),
          execute: async () => "",
        }),
      ],
      cache: { systemPrompt: true, tools: true },
      openrouter: {
        createStream,
        embed: vi.fn(),
        transcribe: vi.fn(),
      } as any,
    });

    await runLoop(cfg, "hi", {}, collect(events));

    const req = createStream.mock.calls[0]?.[0];
    expect(req?.messages[0]).toEqual({
      role: "system",
      content: [
        {
          type: "text",
          text: "static system prompt",
          cache_control: { type: "ephemeral" },
        },
      ],
    });
    expect(req?.tools).toHaveLength(2);
    expect(req?.tools[0]).not.toHaveProperty("cache_control");
    expect(req?.tools[1]).toMatchObject({
      cache_control: { type: "ephemeral" },
    });
  });

  test("no cache config leaves the request body unchanged (regression guard)", async () => {
    const events: AgentEvent[] = [];
    const createStream = vi.fn(
      (_req: { messages: Message[]; tools: OpenRouterTool[] }, _signal?: AbortSignal) =>
        mockStream(mockChunks({ content: "ok" })),
    );
    const cfg = mkConfig({
      systemPrompt: "static system prompt",
      tools: [
        new Tool({
          name: "t1",
          description: "",
          inputSchema: z.object({}),
          execute: async () => "",
        }),
      ],
      openrouter: {
        createStream,
        embed: vi.fn(),
        transcribe: vi.fn(),
      } as any,
    });

    await runLoop(cfg, "hi", {}, collect(events));

    const req = createStream.mock.calls[0]?.[0];
    expect(req?.messages[0]).toEqual({
      role: "system",
      content: "static system prompt",
    });
    expect(req?.tools[0]).not.toHaveProperty("cache_control");
  });

  test("a call to an unknown tool is a tool error and the run continues", async () => {
    const events: AgentEvent[] = [];
    const client = toolCallThenText("nope", "{}");
    await runLoop(mkConfig({ tools: [echoTool()], openrouter: client }), "go", {}, collect(events));
    expect(events.find((e) => e.type === "tool:end")).toMatchObject({
      error: expect.stringContaining("nope"),
    });
    expect(endOf(events).stopReason).toBe("done");
    expect(client.createStream).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["options.system", { system: "from options" }, true, "from options"],
    ["the input's system message", {}, true, "from input"],
    ["config.systemPrompt", {}, false, "you are helpful"],
  ] as const)(
    "Message[] input: %s is sent and no system message is saved",
    async (_label, options, withSystem, expected) => {
      const store = new InMemorySessionStore();
      const cfg = mkConfig({ sessionStore: store });
      const input: Message[] = [
        ...(withSystem ? [{ role: "system" as const, content: "from input" }] : []),
        { role: "user", content: "hi" },
      ];
      await runLoop(cfg, input, { ...options, sessionId: "s1" }, collect([]));
      const sent: Message[] = vi.mocked(cfg.openrouter.createStream).mock.calls[0]![0].messages;
      expect(sent.filter((m) => m.role === "system")).toEqual([
        { role: "system", content: expected },
      ]);
      expect((await store.get("s1"))!.messages.some((m) => m.role === "system")).toBe(false);
    },
  );

  test("per-run maxTurns overrides the config's", async () => {
    const events: AgentEvent[] = [];
    const client = {
      ...toolCallThenText("echo", "{}"),
      createStream: vi.fn(() =>
        mockStream(
          mockChunks({ finish_reason: "tool_calls", content: null, tool_calls: [echoCall] }),
        ),
      ),
    };
    await runLoop(
      mkConfig({ tools: [echoTool()], maxTurns: 10, openrouter: client }),
      "go",
      { maxTurns: 1 },
      collect(events),
    );
    expect(endOf(events).stopReason).toBe("max_turns");
    expect(client.createStream).toHaveBeenCalledTimes(1);
  });

  test("deps.transcribe adds a transcribe usage-log entry that flattenUsageLog keeps", async () => {
    const events: AgentEvent[] = [];
    const listen = new Tool({
      name: "listen",
      description: "l",
      inputSchema: z.object({}),
      execute: async (_args, deps) =>
        (await deps.transcribe({ input_audio: { data: "AAAA", format: "wav" } })).text,
    });
    const client = {
      ...toolCallThenText("listen", "{}"),
      transcribe: vi.fn<RunLoopConfig["openrouter"]["transcribe"]>().mockResolvedValue({
        text: "hi",
        usage: { seconds: 1, total_tokens: 7, input_tokens: 5, output_tokens: 2 },
      }),
    };
    await runLoop(mkConfig({ tools: [listen], openrouter: client }), "go", {}, collect(events));
    const result = endOf(events);
    expect(result.usageLog.filter((e) => e.source === "transcribe")).toHaveLength(1);
    expect(flattenUsageLog(result).map((e) => e.source)).toContain("transcribe");
  });

  test("deps.decide passes the run's signal to the client", async () => {
    const ac = new AbortController();
    const judge = new Tool({
      name: "judge",
      description: "j",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        await deps.decide({ state: "x", questions: {} });
        return "ok";
      },
    });
    const client = {
      ...toolCallThenText("judge", "{}"),
      decide: vi.fn<RunLoopConfig["openrouter"]["decide"]>().mockResolvedValue({
        model: "m",
        answers: {},
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    };
    await runLoop(
      mkConfig({ tools: [judge], openrouter: client }),
      "go",
      { signal: ac.signal },
      collect([]),
    );
    expect(client.decide.mock.calls[0]![1]).toBe(ac.signal);
  });

  test.each([
    [
      "arguments that fail the schema",
      () =>
        new Tool({
          name: "t",
          description: "t",
          inputSchema: z.object({ n: z.number() }),
          execute: async () => "ran",
        }),
      '{"n":"x"}',
    ],
    [
      "execute returning { error }",
      () =>
        new Tool({
          name: "t",
          description: "t",
          inputSchema: z.object({}),
          execute: async () => ({ error: "x" }),
        }),
      "{}",
    ],
  ] as const)(
    "%s: tool:end carries the error, the tool message starts with Error:, the run continues",
    async (_label, makeTool, args) => {
      const events: AgentEvent[] = [];
      const client = toolCallThenText("t", args);
      await runLoop(
        mkConfig({ tools: [makeTool()], openrouter: client }),
        "go",
        {},
        collect(events),
      );
      expect(events.find((e) => e.type === "tool:end")).toHaveProperty("error");
      const sent: Message[] = client.createStream.mock.calls[1]![0].messages;
      expect(sent.find((m) => m.role === "tool")?.content).toMatch(/^Error:/);
      expect(endOf(events).stopReason).toBe("done");
    },
  );
});

describe("Usage accumulation — multimodal & cost", () => {
  test("sums audio_tokens and video_tokens across turns", async () => {
    const openrouter = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-a",
              content: null,
              tool_calls: [
                { id: "c1", type: "function", function: { name: "noop", arguments: "{}" } },
              ],
              finish_reason: "tool_calls",
              usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
                prompt_tokens_details: { audio_tokens: 2, video_tokens: 1 },
                completion_tokens_details: { audio_tokens: 3, image_tokens: 4 },
                cost_details: {
                  upstream_inference_prompt_cost: 0.01,
                  upstream_inference_completions_cost: 0.02,
                },
                is_byok: false,
              } as any,
            }),
          ),
        )
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-b",
              content: "done",
              usage: {
                prompt_tokens: 8,
                completion_tokens: 4,
                total_tokens: 12,
                prompt_tokens_details: { audio_tokens: 5 },
                cost_details: {
                  upstream_inference_prompt_cost: 0.03,
                  upstream_inference_completions_cost: 0.01,
                },
                is_byok: true,
              } as any,
            }),
          ),
        ),
    };
    const noop = new Tool({
      name: "noop",
      description: "no-op",
      inputSchema: z.object({}),
      execute: async () => "ok",
    });
    const events: AgentEvent[] = [];
    await runLoop(
      mkConfig({ tools: [noop], openrouter: openrouter as any }),
      "hi",
      {},
      collect(events),
    );

    const end = events.find((e) => e.type === "agent:end");
    expect(end?.type).toBe("agent:end");
    if (end?.type !== "agent:end") throw new Error("unreachable");
    expect(end.result.usage.prompt_tokens_details?.audio_tokens).toBe(7);
    expect(end.result.usage.prompt_tokens_details?.video_tokens).toBe(1);
    expect(end.result.usage.completion_tokens_details?.audio_tokens).toBe(3);
    expect(end.result.usage.completion_tokens_details?.image_tokens).toBe(4);
    expect((end.result.usage as any).cost_details?.upstream_inference_prompt_cost).toBeCloseTo(
      0.04,
    );
    expect((end.result.usage as any).cost_details?.upstream_inference_completions_cost).toBeCloseTo(
      0.03,
    );
    // is_byok is not aggregated into result.usage (it is a per-call boolean);
    // per-entry values are available in usageLog once populated
    expect((end.result.usage as any).is_byok).toBeUndefined();
  });

  describe("agent display merging", () => {
    async function runWithDisplay(
      display: NonNullable<RunLoopConfig["display"]>,
      chunkOpts: Parameters<typeof mockChunks>[0] = { content: "hi" },
    ): Promise<AgentEvent[]> {
      const events: AgentEvent[] = [];
      const client = {
        createStream: vi.fn(() => mockStream(mockChunks(chunkOpts))),
      };
      const cfg = mkConfig({ display, openrouter: client as any });
      await runLoop(cfg, "ask", {}, collect(events));
      return events;
    }

    test("default title (string) is used when phase hooks omit title", async () => {
      const events = await runWithDisplay({
        title: "Researcher",
        success: (r) => ({ content: r.content }),
      });
      const start = events.find((e) => e.type === "agent:start");
      const end = events.find((e) => e.type === "agent:end");
      expect(start?.display).toEqual({ title: "Researcher", content: undefined });
      expect(end?.display).toEqual({ title: "Researcher", content: "hi" });
    });

    test("default title (function) receives the input", async () => {
      const events = await runWithDisplay({
        title: (input) => `Working on: ${typeof input === "string" ? input : "(history)"}`,
      });
      const start = events.find((e) => e.type === "agent:start");
      const end = events.find((e) => e.type === "agent:end");
      expect(start?.display?.title).toBe("Working on: ask");
      expect(end?.display?.title).toBe("Working on: ask");
    });

    test("success hook fires only on stopReason === done", async () => {
      const events = await runWithDisplay({
        title: "Run",
        success: (r) => ({ title: "Done", content: r.content }),
        error: () => ({ title: "Failed" }),
        end: () => ({ title: "Ended" }),
      });
      const end = events.find((e) => e.type === "agent:end");
      expect(end?.display).toEqual({ title: "Done", content: "hi" });
    });

    test("end hook fires for non-done, non-error terminals (e.g. length)", async () => {
      const events = await runWithDisplay(
        {
          title: "Run",
          success: () => ({ title: "Done" }),
          end: (r) => ({ title: `Ended: ${r.stopReason}` }),
        },
        { content: "hi", finish_reason: "length" },
      );
      const end = events.find((e) => e.type === "agent:end");
      expect(end?.display?.title).toBe("Ended: length");
    });

    test("end hook is fallback when outcome-specific hook is absent", async () => {
      const events = await runWithDisplay({
        title: "Run",
        end: (r) => ({ title: `Done: ${r.stopReason}` }),
      });
      const end = events.find((e) => e.type === "agent:end");
      expect(end?.display?.title).toBe("Done: done");
    });

    test("a throwing hook does not crash the run; display is omitted", async () => {
      const events = await runWithDisplay({
        title: "Run",
        success: () => {
          throw new Error("nope");
        },
      });
      const end = events.find((e) => e.type === "agent:end");
      expect(end?.display).toBeUndefined();
      expect(endOf(events).stopReason).toBe("done");
    });

    test("no title anywhere emits no display", async () => {
      const events = await runWithDisplay({
        success: (r) => ({ content: r.content }),
      });
      const start = events.find((e) => e.type === "agent:start");
      const end = events.find((e) => e.type === "agent:end");
      expect(start?.display).toBeUndefined();
      expect(end?.display).toBeUndefined();
    });
  });
});

describe("runLoop — retry behavior", () => {
  /** A client stub that streams from `createStream`; `embed`, `transcribe` and `decide` are unused `vi.fn()`s. */
  function stubClient(
    createStream: () => AsyncIterable<CompletionChunk>,
  ): RunLoopConfig["openrouter"] {
    return { createStream, embed: vi.fn(), transcribe: vi.fn(), decide: vi.fn() };
  }

  function buildBaseConfig(overrides: Partial<RunLoopConfig> = {}): RunLoopConfig {
    return {
      agentName: "test-agent",
      client: {},
      tools: [],
      maxTurns: 3,
      openrouter: stubClient(() => mockStream(mockChunks({ content: "hi" }))),
      ...overrides,
    };
  }

  test("passes the caller's partial retry config to createStream", async () => {
    const cfg = mkConfig({ retry: { idleTimeoutMs: 50 } });
    await runLoop(cfg, "hi", {}, () => {});
    expect((cfg.openrouter.createStream as any).mock.calls[0][1].retryConfig).toEqual({
      idleTimeoutMs: 50,
    });
  });

  test("retries on transient failure before any content delta and succeeds", async () => {
    let calls = 0;
    const config = buildBaseConfig({
      openrouter: stubClient(() => {
        calls++;
        if (calls < 3) {
          return (async function* () {
            throw new Error("ECONNRESET");
          })();
        }
        return mockStream(mockChunks({ content: "hi" }));
      }),
    });
    const events: AgentEvent[] = [];
    await runLoop(
      config,
      "x",
      { retry: { maxAttempts: 5, initialDelayMs: 0, maxDelayMs: 0 } },
      (e) => events.push(e),
    );
    const retryEvents = events.filter((e) => e.type === "retry");
    const errorEvents = events.filter((e) => e.type === "error");
    const endEvents = events.filter((e) => e.type === "agent:end");
    expect(retryEvents).toHaveLength(2);
    expect(errorEvents).toHaveLength(0);
    expect(endEvents[0]?.type === "agent:end" && endEvents[0].result.stopReason).toBe("done");
    expect(calls).toBe(3);
  });

  test.each([
    [true, "retrying"],
    [false, undefined],
  ])("retry event display (hook set: %s)", async (withHook, title) => {
    let calls = 0;
    const config = buildBaseConfig({
      display: withHook ? { retry: () => ({ title: "retrying" }) } : undefined,
      openrouter: stubClient(() => {
        calls++;
        if (calls < 2) {
          return (async function* () {
            throw new Error("ECONNRESET");
          })();
        }
        return mockStream(mockChunks({ content: "hi" }));
      }),
    });
    const events: AgentEvent[] = [];
    await runLoop(
      config,
      "x",
      { retry: { maxAttempts: 5, initialDelayMs: 0, maxDelayMs: 0 } },
      (e) => events.push(e),
    );
    const retry = events.find((e) => e.type === "retry") as any;
    expect(retry.display?.title).toBe(title);
    if (!withHook) expect("display" in retry).toBe(false);
  });

  test("does not retry after a message:delta has been emitted", async () => {
    let calls = 0;
    const config = buildBaseConfig({
      openrouter: stubClient(() => {
        calls++;
        return (async function* () {
          yield {
            id: "gen-1",
            object: "chat.completion.chunk",
            created: 1,
            model: "m",
            choices: [
              {
                finish_reason: null,
                native_finish_reason: null,
                delta: { content: "partial" },
              },
            ],
          } as CompletionChunk;
          throw new Error("ECONNRESET");
        })();
      }),
    });
    const events: AgentEvent[] = [];
    await runLoop(
      config,
      "x",
      { retry: { maxAttempts: 5, initialDelayMs: 0, maxDelayMs: 0 } },
      (e) => events.push(e),
    );
    const retryEvents = events.filter((e) => e.type === "retry");
    const errorEvents = events.filter((e) => e.type === "error");
    expect(retryEvents).toHaveLength(0);
    expect(errorEvents).toHaveLength(1);
    expect(calls).toBe(1);
  });

  test("translates chunk.error before any delta into a retryable error", async () => {
    let calls = 0;
    const config = buildBaseConfig({
      openrouter: stubClient(() => {
        calls++;
        if (calls === 1) {
          return (async function* () {
            yield {
              id: "gen-1",
              object: "chat.completion.chunk",
              created: 1,
              model: "m",
              choices: [
                {
                  finish_reason: null,
                  native_finish_reason: null,
                  delta: {},
                  error: { code: 503, message: "transient" },
                },
              ],
            } as unknown as CompletionChunk;
          })();
        }
        return mockStream(mockChunks({ content: "hi" }));
      }),
    });
    const events: AgentEvent[] = [];
    await runLoop(
      config,
      "x",
      { retry: { maxAttempts: 3, initialDelayMs: 0, maxDelayMs: 0 } },
      (e) => events.push(e),
    );
    const retryEvents = events.filter((e) => e.type === "retry");
    expect(retryEvents).toHaveLength(1);
    expect(calls).toBe(2);
  });

  // documented shape: top-level error plus a choice finishing "error"; code undefined -> bare finish_reason "error"
  const errorChunk = (code?: number) =>
    ({
      id: "gen-e",
      object: "chat.completion.chunk",
      created: 1,
      model: "m",
      choices: [{ finish_reason: "error", native_finish_reason: "error", delta: {} }],
      ...(code === undefined ? {} : { error: { code, message: `provider said ${code}` } }),
    }) as unknown as CompletionChunk;

  test.each([
    [400, 1, false],
    [503, 2, true],
    [undefined, 2, true],
  ])("mid-stream error code %s: %s call(s)", async (code, calls, retried) => {
    let n = 0;
    const config = buildBaseConfig({
      openrouter: {
        createStream: () =>
          ++n === 1 ? mockStream([errorChunk(code)]) : mockStream(mockChunks({ content: "hi" })),
      } as any,
    });
    const events: AgentEvent[] = [];
    await runLoop(
      config,
      "x",
      { retry: { maxAttempts: 3, initialDelayMs: 0, maxDelayMs: 0 } },
      (e) => events.push(e),
    );
    expect(n).toBe(calls);
    expect(events.some((e) => e.type === "retry")).toBe(retried);
    if (code === 400)
      expect(endOf(events).error).toMatchObject({ code: 400, message: "provider said 400" });
  });

  test.each([
    [400, 400, "provider said 400"],
    [undefined, 502, "Unknown error from provider"],
  ])(
    "deps.chat rejects on a mid-stream error (code %s)",
    async (code, expectedCode, expectedMessage) => {
      let caught: unknown;
      const ask = new Tool({
        name: "ask",
        description: "a",
        inputSchema: z.object({}),
        execute: async (_a, deps) => {
          try {
            await deps.chat([{ role: "user", content: "q" }]);
          } catch (e) {
            caught = e;
          }
          return "ok";
        },
      });
      const askCall = {
        id: "c1",
        type: "function" as const,
        function: { name: "ask", arguments: "{}" },
      };
      let n = 0;
      const createStream = () => {
        n++;
        if (n === 1) return mockStream(mockChunks({ tool_calls: [askCall] }));
        if (n === 2) return mockStream([errorChunk(code)]);
        return mockStream(mockChunks({ content: "done" }));
      };
      await runLoop(
        mkConfig({ tools: [ask], openrouter: { createStream } as any }),
        "go",
        {},
        () => {},
      );
      expect(caught).toBeInstanceOf(OpenRouterError);
      expect(caught).toMatchObject({ code: expectedCode, message: expectedMessage });
    },
  );

  test("emits exactly one error event when budget is exhausted (no retry event for give-up)", async () => {
    const config = buildBaseConfig({
      openrouter: stubClient(() =>
        (async function* () {
          throw new Error("ECONNRESET");
        })(),
      ),
    });
    const events: AgentEvent[] = [];
    await runLoop(
      config,
      "x",
      { retry: { maxAttempts: 2, initialDelayMs: 0, maxDelayMs: 0 } },
      (e) => events.push(e),
    );
    const retryEvents = events.filter((e) => e.type === "retry");
    const errorEvents = events.filter((e) => e.type === "error");
    expect(retryEvents).toHaveLength(1);
    expect(errorEvents).toHaveLength(1);
  });

  test("a retried attempt's usage is recorded", async () => {
    const cfg = mkConfig();
    (cfg.openrouter.createStream as any)
      .mockImplementationOnce(() =>
        mockStream([
          {
            id: "gen-a",
            object: "chat.completion.chunk",
            created: 1,
            model: "m",
            choices: [{ finish_reason: "error", native_finish_reason: "error", delta: {} }],
            error: { code: 503, message: "busy" },
            usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
          } as any,
        ]),
      )
      .mockImplementationOnce(() => mockStream(mockChunks({ id: "gen-b", content: "ok" })));
    const events: AgentEvent[] = [];
    await runLoop(
      cfg,
      "hi",
      { retry: { maxAttempts: 2, initialDelayMs: 0, maxDelayMs: 0 } },
      collect(events),
    );
    const r = endOf(events);
    expect(r.usage.total_tokens).toBe(7 + 15);
    const turns = r.usageLog.filter((e) => e.source === "turn");
    expect(turns.map((e) => e.generationId)).toEqual(["gen-a", "gen-b"]);
    expect(r.generationIds).toEqual(["gen-a", "gen-b"]);
  });

  test("respects maxAttempts: 1 (no retries)", async () => {
    let calls = 0;
    const config = buildBaseConfig({
      openrouter: stubClient(() => {
        calls++;
        return (async function* () {
          throw new Error("ECONNRESET");
        })();
      }),
    });
    const events: AgentEvent[] = [];
    await runLoop(
      config,
      "x",
      { retry: { maxAttempts: 1, initialDelayMs: 0, maxDelayMs: 0 } },
      (e) => events.push(e),
    );
    expect(calls).toBe(1);
    expect(events.filter((e) => e.type === "retry")).toHaveLength(0);
    expect(events.filter((e) => e.type === "error")).toHaveLength(1);
  });
});

describe("runLoop — function-form systemPrompt", () => {
  test("runLoop calls function-form systemPrompt with options.context per request", async () => {
    let callCount = 0;
    const calls: Array<Record<string, unknown> | undefined> = [];

    const tool = new Tool({
      name: "echo",
      description: "echo",
      inputSchema: z.object({ text: z.string() }),
      execute: async (args) => `ECHO:${args.text}`,
    });

    const client = {
      createStream: vi
        .fn()
        .mockImplementationOnce(() =>
          mockStream(
            mockChunks({
              id: "gen-1",
              finish_reason: "tool_calls",
              content: null,
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "echo", arguments: JSON.stringify({ text: "hi" }) },
                },
              ],
            }),
          ),
        )
        .mockImplementationOnce(() => mockStream(mockChunks({ id: "gen-2", content: "final" }))),
    };

    const cfg = mkConfig({
      tools: [tool],
      openrouter: client as any,
      systemPrompt: (ctx) => {
        callCount++;
        calls.push(ctx);
        return `tz=${(ctx?.timezone as string) ?? "?"} call=${callCount}`;
      },
    });

    await runLoop(cfg, "hi", { context: { timezone: "UTC" } }, () => {});

    expect(callCount).toBe(2);
    expect(calls[0]).toEqual({ timezone: "UTC" });
    expect(calls[1]).toEqual({ timezone: "UTC" });

    const firstReqMessages = client.createStream.mock.calls[0]?.[0].messages as any[];
    const sysMsg = firstReqMessages.find((m: any) => m.role === "system");
    expect(sysMsg?.content).toBe("tz=UTC call=1");
  });

  test("runLoop's options.system function form wins over config.systemPrompt", async () => {
    const client = {
      createStream: vi.fn().mockImplementation(() => mockStream(mockChunks({ content: "ok" }))),
    };

    const cfg = mkConfig({
      openrouter: client as any,
      systemPrompt: () => "from config",
    });

    await runLoop(
      cfg,
      "hi",
      {
        context: { user: "alice" },
        system: (ctx) => `override for ${(ctx?.user as string | undefined) ?? "?"}`,
      },
      () => {},
    );

    const reqMessages = client.createStream.mock.calls[0]?.[0].messages as any[];
    const sysMsg = reqMessages.find((m: any) => m.role === "system");
    expect(sysMsg?.content).toBe("override for alice");
  });

  test("string-form systemPrompt is unchanged even with context supplied", async () => {
    const client = {
      createStream: vi.fn().mockImplementation(() => mockStream(mockChunks({ content: "ok" }))),
    };

    const cfg = mkConfig({
      openrouter: client as any,
      systemPrompt: "literal prompt — should not be modified",
    });

    await runLoop(cfg, "hi", { context: { ignored: true } }, () => {});

    const reqMessages = client.createStream.mock.calls[0]?.[0].messages as any[];
    const sysMsg = reqMessages.find((m: any) => m.role === "system");
    expect(sysMsg?.content).toBe("literal prompt — should not be modified");
  });
});

describe("Result.messages trim", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("Result.messages contains only this run's contribution, not prior session history", async () => {
    fetchSpy
      .mockResolvedValueOnce(mockOkSse("first answer", "gen-1"))
      .mockResolvedValueOnce(mockOkSse("second answer", "gen-2"));

    const sessionStore = new InMemorySessionStore();
    const agent = new Agent({ name: "a", description: "d", sessionStore });

    const first = await agent.run("first question", { sessionId: "s1" });
    expect(first.messages.length).toBe(2);
    expect(first.messages[0]).toMatchObject({ role: "user", content: "first question" });
    expect(first.messages[1]).toMatchObject({ role: "assistant", content: "first answer" });

    const second = await agent.run("second question", { sessionId: "s1" });
    expect(second.messages.length).toBe(2);
    expect(second.messages[0]).toMatchObject({ role: "user", content: "second question" });
    expect(second.messages[1]).toMatchObject({ role: "assistant", content: "second answer" });

    const stored = await sessionStore.get("s1");
    expect(stored?.messages.length).toBe(4);
  });

  test("agent:end.result.messages matches the awaited result.messages (no divergence)", async () => {
    fetchSpy
      .mockResolvedValueOnce(mockOkSse("answer-1", "gen-1"))
      .mockResolvedValueOnce(mockOkSse("answer-2", "gen-2"));

    const sessionStore = new InMemorySessionStore();
    const agent = new Agent({ name: "a", description: "d", sessionStore });

    await agent.run("q1", { sessionId: "s2" });

    const run = agent.run("q2", { sessionId: "s2" });
    let endEvent: { type: "agent:end"; result: { messages: unknown[] } } | undefined;
    for await (const ev of run) {
      if (ev.type === "agent:end") endEvent = ev as never;
    }
    const awaited = await run.result;

    expect(endEvent?.result.messages.length).toBe(2);
    expect(awaited.messages.length).toBe(2);
    expect(endEvent?.result.messages).toEqual(awaited.messages);
  });

  test("non-session-backed run: Result.messages carries the new user input + new assistant reply", async () => {
    fetchSpy.mockResolvedValueOnce(mockOkSse("hi back", "gen-1"));
    const agent = new Agent({ name: "a", description: "d" });
    const result = await agent.run("hello");
    expect(result.messages.length).toBe(2);
    expect(result.messages[0]).toMatchObject({ role: "user", content: "hello" });
    expect(result.messages[1]).toMatchObject({ role: "assistant", content: "hi back" });
  });
});

test("a tool call without an id gets one id everywhere", async () => {
  const cfg = mkConfig({ tools: [echoTool()] });
  (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
    mockStream(
      mockChunks({
        content: null,
        finish_reason: "tool_calls",
        tool_calls: [
          { id: undefined as any, type: "function", function: { name: "echo", arguments: "{}" } },
        ],
      }),
    ),
  );
  const events: AgentEvent[] = [];
  await runLoop(cfg, "hi", {}, collect(events));
  const msgs = endOf(events).messages;
  const assistant = msgs.find((m) => m.role === "assistant" && m.tool_calls);
  if (assistant?.role !== "assistant") throw new Error("expected assistant");
  const id = assistant.tool_calls?.[0]?.id;
  expect(id).toMatch(/^call_/);
  const tool = msgs.find((m) => m.role === "tool");
  if (tool?.role !== "tool") throw new Error("expected tool");
  expect(tool.tool_call_id).toBe(id);
  expect((events.find((e) => e.type === "tool:start") as any).toolUseId).toBe(id);
});

describe("cut-off turns", () => {
  async function runCutOff(content: string | null, finish_reason: string) {
    const store = new InMemorySessionStore();
    const cfg = mkConfig({ tools: [echoTool()], sessionStore: store });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(mockChunks({ content, finish_reason, tool_calls: [echoCall] })),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", { sessionId: "s1" }, collect(events));
    return { store, events };
  }

  test.each(["length", "content_filter"])(
    "(a) a %s turn with tool calls is saved without them",
    async (finish_reason) => {
      const { store, events } = await runCutOff("partial", finish_reason);
      expect(endOf(events).stopReason).toBe(finish_reason);
      expect(events.some((e) => e.type === "tool:start")).toBe(false);
      expect(events.some((e) => e.type === "message")).toBe(true);
      expect((await store.get("s1"))!.messages.at(-1)).toEqual({
        role: "assistant",
        content: "partial",
      });
    },
  );

  test("(b) an empty cut-off turn is saved as content: null", async () => {
    const { store } = await runCutOff(null, "length");
    expect((await store.get("s1"))!.messages.at(-1)).toEqual({ role: "assistant", content: null });
  });

  test("(c) a stop turn with tool calls runs the tools", async () => {
    const execute = vi.fn(async () => "ran");
    const cfg = mkConfig({ tools: [echoTool(execute)] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(mockChunks({ content: null, finish_reason: "stop", tool_calls: [echoCall] })),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", {}, collect(events));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(endOf(events).stopReason).toBe("done");
  });
});

describe("runLoop — session store failure", () => {
  const brokenStore = (over: Partial<SessionStore>): SessionStore => ({
    get: async () => null,
    set: async () => {},
    delete: async () => {},
    ...over,
  });

  test("a session store whose get rejects ends the run with error", async () => {
    const store = brokenStore({ get: () => Promise.reject(new Error("db down")) });
    const set = vi.spyOn(store, "set");
    const cfg = mkConfig({ sessionStore: store });
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", { sessionId: "s1" }, collect(events));
    expect(events.map((e) => e.type).slice(-2)).toEqual(["error", "agent:end"]);
    expect(endOf(events)).toMatchObject({ stopReason: "error", error: { message: "db down" } });
    expect(cfg.openrouter.createStream).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  test("a session store whose set rejects ends the run with error and keeps the answer", async () => {
    const store = brokenStore({ set: () => Promise.reject(new Error("disk full")) });
    const cfg = mkConfig({ sessionStore: store });
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", { sessionId: "s1" }, collect(events));
    expect(events.map((e) => e.type).slice(-2)).toEqual(["error", "agent:end"]);
    expect(endOf(events)).toMatchObject({
      stopReason: "error",
      content: "hello",
      error: { message: "disk full" },
    });
  });

  test("a session store whose get throws synchronously ends the run with error", async () => {
    const store = brokenStore({
      get: () => {
        throw new Error("sync boom");
      },
    });
    const cfg = mkConfig({ sessionStore: store });
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", { sessionId: "s1" }, collect(events));
    expect(events.map((e) => e.type).slice(-2)).toEqual(["error", "agent:end"]);
    expect(endOf(events)).toMatchObject({ stopReason: "error", error: { message: "sync boom" } });
  });

  test("a session store whose get and set return plain values still saves the session", async () => {
    const saved = new Map<string, any>();
    const store = {
      get: (id: string) => saved.get(id) ?? null,
      set: (id: string, messages: any[]) => {
        saved.set(id, { messages });
      },
      delete: () => {},
    } as unknown as SessionStore;
    const cfg = mkConfig({ sessionStore: store });
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", { sessionId: "s1" }, collect(events));
    expect(endOf(events).stopReason).toBe("done");
    expect(saved.get("s1").messages.at(-1)).toMatchObject({ role: "assistant", content: "hello" });
  });
});

describe("runLoop — server tools", () => {
  test("sends server tools beside function tools in order, marks only the function tool, and still runs it", async () => {
    const execute = vi.fn(async () => "ran");
    const search = { type: "openrouter:web_search" as const, parameters: { max_results: 3 } };
    const cfg = mkConfig({ tools: [echoTool(execute), search], cache: { tools: true } });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(
        mockChunks({ content: null, finish_reason: "tool_calls", tool_calls: [echoCall] }),
      ),
    );
    await runLoop(cfg, "hi", {}, () => {});
    const tools = (cfg.openrouter.createStream as any).mock.calls[0][0].tools;
    expect(tools).toHaveLength(2);
    expect(tools[0]).toMatchObject({
      type: "function",
      function: { name: "echo" },
      cache_control: { type: "ephemeral" },
    });
    expect(tools[1]).toEqual(search);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("runLoop — unserializable tool results", () => {
  const toolReturning = (value: unknown) =>
    new Tool({
      name: "big",
      description: "b",
      inputSchema: z.object({}),
      execute: async () => value as any,
    });
  const bigCall = {
    id: "c1",
    type: "function" as const,
    function: { name: "big", arguments: "{}" },
  };
  const run = async (value: unknown) => {
    const cfg = mkConfig({ tools: [toolReturning(value)] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(mockChunks({ content: null, finish_reason: "tool_calls", tool_calls: [bigCall] })),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", {}, collect(events));
    return events;
  };

  test("a tool result that can't be serialized becomes a tool error", async () => {
    const events = await run({ n: 1n });
    const end = events.find((e) => e.type === "tool:end") as any;
    expect(end.error).toMatch(/BigInt/);
    expect(endOf(events).stopReason).toBe("done");
  });

  test("the OPENROUTER_DEBUG tool log never rejects the run", async () => {
    process.env.OPENROUTER_DEBUG = "1";
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const events = await run({ content: "ok", metadata: { n: 1n } });
      expect(events.at(-1)?.type).toBe("agent:end");
    } finally {
      delete process.env.OPENROUTER_DEBUG;
      log.mockRestore();
    }
  });
});

describe("abort during a tool batch", () => {
  test("(a) abort mid-batch frees the run, cancels every call and drops late updates", async () => {
    const ac = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered = false;
    const slow = vi.fn(async (_a: unknown, deps: ToolDeps) => {
      await deps.chat([{ role: "user", content: "x" }]);
      await deps.decide({ state: "x", questions: {} });
      deps.emit!({
        type: "tool:progress",
        runId: deps.runId!,
        toolUseId: "c1",
        elapsedMs: 1,
        startedAt: 0,
      });
      return "late";
    });
    const second = vi.fn(async () => "never");
    const cfg = mkConfig({
      tools: [namedTool("slow", slow), namedTool("second", second)],
      parallelTools: false,
    });
    (cfg.openrouter.createStream as any)
      .mockImplementationOnce(() => twoCalls("slow", "second"))
      .mockImplementationOnce(() =>
        (async function* () {
          entered = true;
          await gate;
          yield* mockChunks({ content: "late" });
        })(),
      );
    const events: AgentEvent[] = [];
    const run = runLoop(cfg, "go", { signal: ac.signal }, collect(events));
    await vi.waitFor(() => expect(entered).toBe(true));
    ac.abort();
    await run;
    const result = endOf(events);
    expect(result.stopReason).toBe("aborted");
    expect(second).not.toHaveBeenCalled();
    expect(toolContents(events)).toEqual(["Error: cancelled", "Error: cancelled"]);
    const usage = structuredClone(result.usage),
      logLength = result.usageLog.length,
      eventCount = events.length;
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(cfg.openrouter.decide).toHaveBeenCalledTimes(1);
    expect(slow).toHaveBeenCalledTimes(1);
    await expect(slow.mock.results[0]!.value).resolves.toBe("late");
    expect(result.usage).toEqual(usage);
    expect(result.usageLog).toHaveLength(logLength);
    expect(events).toHaveLength(eventCount);
  });

  test("(b) abort from a tool:start handler cancels before execute", async () => {
    const ac = new AbortController();
    const firstExecute = vi.fn(async () => "one");
    const secondExecute = vi.fn(async () => "two");
    const cfg = mkConfig({
      tools: [namedTool("first", firstExecute), namedTool("second", secondExecute)],
    });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() => twoCalls("first", "second"));
    const events: AgentEvent[] = [];
    await runLoop(cfg, "go", { signal: ac.signal }, (e) => {
      events.push(e);
      if (e.type === "tool:start") ac.abort();
    });
    expect(firstExecute).not.toHaveBeenCalled();
    expect(secondExecute).not.toHaveBeenCalled();
    expect(toolContents(events)).toEqual(["Error: cancelled", "Error: cancelled"]);
    expect(endOf(events).stopReason).toBe("aborted");
  });

  test("(c) abort on the last allowed turn ends aborted and leaves the session alone", async () => {
    const store = new InMemorySessionStore();
    await store.set("s1", [
      { role: "user", content: "earlier" },
      { role: "assistant", content: "earlier reply" },
    ]);
    const ac = new AbortController();
    const execute = vi.fn(async () => {
      ac.abort();
      return "ok";
    });
    const cfg = mkConfig({ maxTurns: 1, sessionStore: store, tools: [echoTool(execute)] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(
        mockChunks({ content: null, finish_reason: "tool_calls", tool_calls: [echoCall] }),
      ),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "go", { sessionId: "s1", signal: ac.signal }, collect(events));
    expect(endOf(events).stopReason).toBe("aborted");
    expect((await store.get("s1"))!.messages).toHaveLength(2);
  });

  test("(d) a tool that rejects after the run ended raises no unhandled rejection", async () => {
    const ac = new AbortController();
    let fail!: () => void;
    // Not a vi.fn: the mock would handle the rejection itself.
    const execute = async () => {
      ac.abort();
      await new Promise<void>((r) => (fail = r));
      throw new Error("late failure");
    };
    const cfg = mkConfig({ tools: [echoTool(execute as any)] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(
        mockChunks({ content: null, finish_reason: "tool_calls", tool_calls: [echoCall] }),
      ),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "go", { signal: ac.signal }, collect(events));
    expect(endOf(events).stopReason).toBe("aborted");
    // Vitest fails the run on an unhandled rejection.
    fail();
    await new Promise((r) => setTimeout(r, 0));
  });

  test("(e) a tool that finishes leaves no abort listener on the run's signal", async () => {
    const ac = new AbortController();
    const cfg = mkConfig({ tools: [echoTool()] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(
        mockChunks({ content: null, finish_reason: "tool_calls", tool_calls: [echoCall] }),
      ),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "go", { signal: ac.signal }, collect(events));
    expect(endOf(events).stopReason).toBe("done");
    expect(getEventListeners(ac.signal, "abort")).toHaveLength(0);
  });

  test("(f) a subagent is awaited on abort, so its usage and agent:end are kept", async () => {
    process.env.OPENROUTER_API_KEY ??= "sk-test";
    const ac = new AbortController();
    let started!: () => void;
    const waiting = new Promise<void>((r) => (started = r));
    const wait = namedTool("wait", async (_a, deps) => {
      started();
      await new Promise((_r, rej) =>
        deps.signal!.addEventListener("abort", () => rej(new Error("aborted"))),
      );
      return "never";
    });
    const inner = new Agent({
      name: "inner",
      description: "inner",
      tools: [wait],
      openrouter: {
        chat: {
          createStream: () =>
            mockStream(
              mockChunks({
                content: null,
                finish_reason: "tool_calls",
                tool_calls: [callTo("in1", "wait")],
                usage: { prompt_tokens: 11, completion_tokens: 22, total_tokens: 33 },
              }),
            ),
        },
        embeddings: {},
        audio: {},
      } as any,
    });
    const cfg = mkConfig({ tools: [inner] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(
        mockChunks({
          content: null,
          finish_reason: "tool_calls",
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: { name: "inner", arguments: '{"input":"hi"}' },
            },
          ],
        }),
      ),
    );
    const events: AgentEvent[] = [];
    const run = runLoop(cfg, "go", { signal: ac.signal }, collect(events));
    await waiting;
    ac.abort();
    await run;
    // The inner run emits an agent:end too; the outer one is last.
    const result = (events.at(-1) as Extract<AgentEvent, { type: "agent:end" }>).result;
    expect(result.stopReason).toBe("aborted");
    expect(result.usageLog.map((e) => e.source)).toEqual(["turn", "agent"]);
    expect(result.usage.total_tokens).toBe(15 + 33);
    const innerEnd = events.findIndex((e) => e.type === "agent:end" && e.runId !== result.runId);
    const outerToolEnd = events.findIndex((e) => e.type === "tool:end" && e.toolName === "inner");
    expect(innerEnd).toBeGreaterThanOrEqual(0);
    expect(innerEnd).toBeLessThan(outerToolEnd);
  });

  test("(b) a run-level client field set to undefined keeps the agent's value", async () => {
    const cfg = mkConfig();
    await runLoop(cfg, "hi", { client: { model: undefined } }, () => {});
    expect((cfg.openrouter.createStream as any).mock.calls[0][0].model).toBe(
      "anthropic/claude-haiku-4.5",
    );
  });
});

describe("runLoop — parallel tool calls", () => {
  const toolEvents = (events: AgentEvent[]) =>
    events.flatMap((e) =>
      e.type === "tool:start" || e.type === "tool:end" ? [`${e.type} ${e.toolUseId}`] : [],
    );

  test("a turn's calls start together and their results keep the model's order", async () => {
    let release!: () => void;
    const secondRan = new Promise<void>((r) => (release = r));
    const first = namedTool("first", async () => {
      await secondRan;
      return "one";
    });
    const second = namedTool("second", async () => {
      release();
      return "two";
    });
    const cfg = mkConfig({ tools: [first, second] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() => twoCalls("first", "second"));
    const events: AgentEvent[] = [];
    await runLoop(cfg, "go", {}, collect(events));
    expect(toolEvents(events)).toEqual([
      "tool:start c1",
      "tool:start c2",
      "tool:end c2",
      "tool:end c1",
    ]);
    const toolMessages = endOf(events).messages.filter((m) => m.role === "tool");
    expect(toolMessages.map((m) => m.tool_call_id)).toEqual(["c1", "c2"]);
    expect(toolContents(events)).toEqual(["one", "two"]);
    expect(endOf(events).stopReason).toBe("done");
  });

  test("parallelTools: false runs the calls one at a time", async () => {
    const first = namedTool("first", async () => "one");
    const second = namedTool("second", async () => "two");
    const cfg = mkConfig({ tools: [first, second], parallelTools: false });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() => twoCalls("first", "second"));
    const events: AgentEvent[] = [];
    await runLoop(cfg, "go", {}, collect(events));
    expect(toolEvents(events)).toEqual([
      "tool:start c1",
      "tool:end c1",
      "tool:start c2",
      "tool:end c2",
    ]);
  });

  test("abort during a parallel batch cancels every running call with a tool:end", async () => {
    const ac = new AbortController();
    const forever = () => new Promise<never>(() => {});
    const cfg = mkConfig({ tools: [namedTool("first", forever), namedTool("second", forever)] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() => twoCalls("first", "second"));
    const events: AgentEvent[] = [];
    const run = runLoop(cfg, "go", { signal: ac.signal }, collect(events));
    await vi.waitFor(() => expect(events.filter((e) => e.type === "tool:start")).toHaveLength(2));
    ac.abort();
    await run;
    expect(endOf(events).stopReason).toBe("aborted");
    const ends = events.flatMap((e) => (e.type === "tool:end" && "error" in e ? [e.error] : []));
    expect(ends).toEqual(["cancelled", "cancelled"]);
    expect(toolContents(events)).toEqual(["Error: cancelled", "Error: cancelled"]);
  });

  test("a sub-agent's usage is logged as its call finishes, not after the batch", async () => {
    process.env.OPENROUTER_API_KEY ??= "sk-test";
    const inner = new Agent({
      name: "inner",
      description: "inner",
      openrouter: {
        chat: {
          createStream: () =>
            mockStream(
              mockChunks({
                content: "inner reply",
                usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
              }),
            ),
        },
        embeddings: {},
        audio: {},
      } as any,
    });
    let innerEnded!: () => void;
    const innerDone = new Promise<void>((r) => (innerEnded = r));
    const slow = namedTool("slow", async (_a, deps) => {
      await innerDone;
      await new Promise((r) => setTimeout(r, 0));
      await deps.chat([{ role: "user", content: "x" }]);
      return "slow done";
    });
    const cfg = mkConfig({ tools: [inner, slow] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(
        mockChunks({
          content: null,
          finish_reason: "tool_calls",
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: { name: "inner", arguments: '{"input":"hi"}' },
            },
            callTo("c2", "slow"),
          ],
        }),
      ),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "go", {}, (e) => {
      events.push(e);
      if (e.type === "tool:end" && e.toolUseId === "c1") innerEnded();
    });
    // The inner run emits an agent:end too; the outer one is last.
    const result = (events.at(-1) as Extract<AgentEvent, { type: "agent:end" }>).result;
    expect(result.stopReason).toBe("done");
    expect(result.usageLog.map((e) => e.source)).toEqual(["turn", "agent", "tool", "turn"]);
  });
});

describe("runLoop — usage sums", () => {
  const usageChunks = (usage: any, tool = false) =>
    mockChunks(
      tool
        ? { content: null, finish_reason: "tool_calls", tool_calls: [echoCall], usage }
        : { content: "done", usage },
    );

  test("sums server_tool_use_details and deferred_tools_details across turns", async () => {
    const u = {
      prompt_tokens: 1,
      completion_tokens: 1,
      total_tokens: 2,
      server_tool_use_details: { web_search_requests: 1, tool_calls_requested: 2 },
      deferred_tools_details: { turns: 1, prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
    };
    const cfg = mkConfig({ tools: [echoTool()] });
    (cfg.openrouter.createStream as any)
      .mockImplementationOnce(() => mockStream(usageChunks(u, true)))
      .mockImplementationOnce(() => mockStream(usageChunks(u)));
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", {}, collect(events));
    expect(endOf(events).usage).toMatchObject({
      server_tool_use_details: { web_search_requests: 2, tool_calls_requested: 4 },
      deferred_tools_details: {
        turns: 2,
        prompt_tokens: 6,
        completion_tokens: 8,
        total_tokens: 14,
      },
    });
  });

  test("an embed usage without total_tokens leaves no NaN", async () => {
    const embedTool = new Tool({
      name: "echo",
      description: "e",
      inputSchema: z.object({}),
      execute: async (_a, deps) => {
        await deps.embed({ input: "x" } as any);
        return "ok";
      },
    });
    const cfg = mkConfig({ tools: [embedTool] });
    (cfg.openrouter.embed as any).mockResolvedValueOnce({
      id: "e",
      object: "list",
      model: "m",
      data: [],
      usage: { prompt_tokens: 4 },
    });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(usageChunks(undefined, true)),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", {}, collect(events));
    expect(endOf(events).usage.total_tokens).toBe(30);
    expect(endOf(events).usage.prompt_tokens).toBe(24);
  });

  test("a decide usage without output_tokens or id leaves no NaN and no generationId", async () => {
    const decideTool = new Tool({
      name: "echo",
      description: "e",
      inputSchema: z.object({}),
      execute: async (_a, deps) => {
        await deps.decide({ state: "x", questions: {} });
        return "ok";
      },
    });
    const cfg = mkConfig({ tools: [decideTool] });
    (cfg.openrouter.decide as any).mockResolvedValueOnce({
      model: "m",
      answers: {},
      usage: { input_tokens: 4 },
    });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(usageChunks(undefined, true)),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", {}, collect(events));
    const entry = endOf(events).usageLog.find((e) => e.source === "decide");
    expect(entry?.usage).toMatchObject({ prompt_tokens: 4, completion_tokens: 0, total_tokens: 4 });
    expect(entry?.generationId).toBeUndefined();
    expect(Number.isFinite(endOf(events).usage.total_tokens)).toBe(true);
  });

  test("two calls costing 0 give cost: 0", async () => {
    const u = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0 };
    const cfg = mkConfig({ tools: [echoTool()] });
    (cfg.openrouter.createStream as any)
      .mockImplementationOnce(() => mockStream(usageChunks(u, true)))
      .mockImplementationOnce(() => mockStream(usageChunks(u)));
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", {}, collect(events));
    expect(endOf(events).usage.cost).toBe(0);
  });

  test("null detail objects and is_byok never break the sum", async () => {
    const u = {
      prompt_tokens: 1,
      completion_tokens: 1,
      total_tokens: 2,
      cost_details: null,
      prompt_tokens_details: null,
      is_byok: true,
    };
    const cfg = mkConfig({ tools: [echoTool()] });
    (cfg.openrouter.createStream as any)
      .mockImplementationOnce(() => mockStream(usageChunks(u, true)))
      .mockImplementationOnce(() => mockStream(usageChunks(u)));
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", {}, collect(events));
    const usage = endOf(events).usage as any;
    expect(endOf(events).stopReason).toBe("done");
    expect(usage.total_tokens).toBe(4);
    expect(usage.is_byok).toBeUndefined();
    expect(usage.cost_details).toBeUndefined();
  });
});

describe("runLoop — assistant message fields", () => {
  const deltaChunk = (delta: object, finish_reason: string | null = null, extra: object = {}) =>
    ({
      id: "gen-1",
      object: "chat.completion.chunk",
      created: 1,
      model: "m",
      choices: [{ finish_reason, native_finish_reason: finish_reason, delta }],
      ...extra,
    }) as unknown as CompletionChunk;

  test("replays merged reasoning on the next request and saves it", async () => {
    const store = new InMemorySessionStore();
    const cfg = mkConfig({ tools: [echoTool()], sessionStore: store });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream([
        deltaChunk({
          reasoning: "think",
          reasoning_details: [{ type: "reasoning.text", index: 0, text: "think" }],
        }),
        deltaChunk({ reasoning_details: [{ type: "reasoning.text", index: 0, signature: "sig" }] }),
        deltaChunk({ content: null, tool_calls: [{ index: 0, ...echoCall }] }, "tool_calls"),
      ]),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", { sessionId: "s1" }, collect(events));
    const expected = {
      reasoning: "think",
      reasoning_details: [{ type: "reasoning.text", index: 0, text: "think", signature: "sig" }],
    };
    const sent = (cfg.openrouter.createStream as any).mock.calls[1][0].messages.find(
      (m: any) => m.role === "assistant",
    );
    expect(sent).toMatchObject(expected);
    expect(endOf(events).messages.find((m: any) => m.role === "assistant")).toMatchObject(expected);
    expect(
      (await store.get("s1"))!.messages.find((m: any) => m.role === "assistant"),
    ).toMatchObject(expected);
  });

  test("drops reasoning from earlier runs but replays this run's", async () => {
    const store = new InMemorySessionStore();
    await store.set("s1", [
      { role: "user", content: "earlier" },
      {
        role: "assistant",
        content: "earlier reply",
        reasoning: "old",
        reasoning_details: [{ type: "reasoning.text", index: 0, text: "old", signature: "s0" }],
      },
    ]);
    const cfg = mkConfig({ tools: [echoTool()], sessionStore: store });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream([
        deltaChunk({
          reasoning: "new",
          reasoning_details: [{ type: "reasoning.text", index: 0, text: "new", signature: "s1" }],
        }),
        deltaChunk({ content: null, tool_calls: [{ index: 0, ...echoCall }] }, "tool_calls"),
      ]),
    );
    await runLoop(cfg, "hi", { sessionId: "s1" }, collect([]));
    const [earlier, current] = (
      cfg.openrouter.createStream as any
    ).mock.calls[1][0].messages.filter((m: any) => m.role === "assistant");
    expect(earlier).toEqual({ role: "assistant", content: "earlier reply" });
    expect(current).toMatchObject({ reasoning: "new", reasoning_details: [{ signature: "s1" }] });
  });

  test("keeps a refusal on the last message of a content_filter turn", async () => {
    const cfg = mkConfig();
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream([
        deltaChunk({ refusal: "I can't " }),
        deltaChunk({ refusal: "help." }, "content_filter"),
      ]),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", {}, collect(events));
    expect(endOf(events).stopReason).toBe("content_filter");
    expect(endOf(events).messages.at(-1)).toMatchObject({
      role: "assistant",
      refusal: "I can't help.",
    });
  });

  test("puts annotations on the last assistant message and its message event", async () => {
    const a = {
      type: "url_citation",
      url_citation: { url: "https://a.example", title: "A", start_index: 0, end_index: 0 },
    };
    const cfg = mkConfig();
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream([
        deltaChunk({ content: "see A", annotations: [a] }),
        deltaChunk({ annotations: [a] }, "stop"),
      ]),
    );
    const events: AgentEvent[] = [];
    await runLoop(cfg, "hi", {}, collect(events));
    expect(endOf(events).messages.at(-1)).toMatchObject({ annotations: [a, a] });
    expect((events.find((e) => e.type === "message") as any).message.annotations).toEqual([a, a]);
  });

  test("deps.chat returns the stream's annotations and fills a missing tool-call id", async () => {
    const a = {
      type: "url_citation",
      url_citation: { url: "https://b.example", title: "B", start_index: 0, end_index: 0 },
    };
    let got: any;
    const ask = new Tool({
      name: "echo",
      description: "e",
      inputSchema: z.object({}),
      execute: async (_x, deps) => {
        got = await deps.chat([{ role: "user", content: "q" }]);
        return "ok";
      },
    });
    const cfg = mkConfig({ tools: [ask] });
    (cfg.openrouter.createStream as any)
      .mockImplementationOnce(() =>
        mockStream(
          mockChunks({ content: null, finish_reason: "tool_calls", tool_calls: [echoCall] }),
        ),
      )
      .mockImplementationOnce(() =>
        mockStream([
          deltaChunk({ content: "r", annotations: [a] }),
          deltaChunk(
            {
              content: null,
              tool_calls: [
                { index: 0, type: "function", function: { name: "x", arguments: "{}" } },
              ],
            },
            "tool_calls",
          ),
        ]),
      );
    await runLoop(cfg, "go", {}, () => {});
    expect(got.annotations).toEqual([a]);
    expect(got.tool_calls[0].id).toMatch(/^call_/);
  });

  test("a retried attempt keeps only the successful attempt's reasoning", async () => {
    const cfg = mkConfig();
    (cfg.openrouter.createStream as any)
      .mockImplementationOnce(() =>
        mockStream([
          deltaChunk({ reasoning_details: [{ type: "reasoning.text", index: 0, text: "old" }] }),
          deltaChunk({}, "error", { error: { code: 503, message: "busy" } }),
        ]),
      )
      .mockImplementationOnce(() =>
        mockStream([
          deltaChunk({ reasoning_details: [{ type: "reasoning.text", index: 0, text: "new" }] }),
          deltaChunk({ content: "ok" }, "stop"),
        ]),
      );
    const events: AgentEvent[] = [];
    await runLoop(
      cfg,
      "hi",
      { retry: { maxAttempts: 2, initialDelayMs: 0, maxDelayMs: 0 } },
      collect(events),
    );
    expect(endOf(events).messages.at(-1)!).toMatchObject({
      content: "ok",
      reasoning_details: [{ type: "reasoning.text", index: 0, text: "new" }],
    });
  });
});

describe("runLoop — tool approval", () => {
  const gated = (
    needsApproval: ToolConfig<any>["needsApproval"],
    execute = vi.fn(async (_a: unknown, _d: ToolDeps) => "ran"),
    inputSchema: z.ZodType<any> = z.object({}),
  ) =>
    new Tool({
      name: "gated",
      description: "g",
      inputSchema,
      execute,
      needsApproval,
      display: { title: "Gated", error: (_a, err) => ({ content: err }) },
    });

  const toolTypes = (events: AgentEvent[]) =>
    events.map((e) => e.type).filter((t) => t.startsWith("tool:"));
  const toolEnds = (events: AgentEvent[]) =>
    events.filter((e): e is Extract<AgentEvent, { type: "tool:end" }> => e.type === "tool:end");
  const errorOf = (events: AgentEvent[], toolName = "gated") => {
    const end = toolEnds(events).find((e) => e.toolName === toolName);
    return end && "error" in end ? end.error : undefined;
  };
  const toolCallIds = (events: AgentEvent[]) =>
    endOf(events)
      .messages.filter((m) => m.role === "tool")
      .map((m) => m.tool_call_id);

  /** Runs one call to `tool` with `args` (id `c1`), then a text turn. */
  const runGated = async (tool: Tool<any>, options: RunLoopOptions = {}, args = "{}") => {
    const cfg = mkConfig({ tools: [tool], openrouter: toolCallThenText("gated", args) });
    const events: AgentEvent[] = [];
    const result = await runLoop(cfg, "go", options, collect(events));
    return { events, result };
  };

  /** A stream whose turn calls `name` once with id `id`. */
  const callStream = (id: string, name: string, args = "{}") =>
    mockStream(
      mockChunks({
        content: null,
        finish_reason: "tool_calls",
        tool_calls: [{ id, type: "function", function: { name, arguments: args } }],
      }),
    );

  test("asks the approver and runs the tool when it says yes", async () => {
    const execute = vi.fn(async (_a: unknown, _d: ToolDeps) => "ran");
    const approve = vi.fn(async () => true);
    const { events, result } = await runGated(gated(true, execute), { approve });
    expect(toolTypes(events)).toEqual(["tool:approval", "tool:start", "tool:end"]);
    const request = {
      runId: result.runId,
      toolUseId: "c1",
      toolName: "gated",
      input: {},
      display: { title: "Gated" },
    };
    expect(approve).toHaveBeenCalledTimes(1);
    expect(approve).toHaveBeenCalledWith(request, undefined);
    expect(events.find((e) => e.type === "tool:approval")).toEqual({
      type: "tool:approval",
      ...request,
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.stopReason).toBe("done");
  });

  test("a declined call gets tool:start and an error tool:end with elapsedMs 0, and the run goes on", async () => {
    const execute = vi.fn(async (_a: unknown, _d: ToolDeps) => "ran");
    const { events, result } = await runGated(gated(true, execute), {
      approve: async () => false,
    });
    expect(toolTypes(events)).toEqual(["tool:approval", "tool:start", "tool:end"]);
    expect(execute).not.toHaveBeenCalled();
    const [end] = toolEnds(events);
    expect(end).toMatchObject({
      error: "the user declined this tool call",
      elapsedMs: 0,
      display: { title: "Gated", content: "the user declined this tool call" },
    });
    expect(end!.startedAt).toBe(end!.endedAt);
    expect(toolContents(events)).toEqual(["Error: the user declined this tool call"]);
    expect(result.stopReason).toBe("done");
  });

  test("with no approver the call is declined without a tool:approval event", async () => {
    const execute = vi.fn(async (_a: unknown, _d: ToolDeps) => "ran");
    const { events } = await runGated(gated(true, execute));
    expect(toolTypes(events)).toEqual(["tool:start", "tool:end"]);
    expect(errorOf(events)).toBe("this tool needs approval and no approver is configured");
    expect(execute).not.toHaveBeenCalled();
  });

  test("an approver that throws declines the call with its message", async () => {
    const { events } = await runGated(gated(true), {
      approve: async () => {
        throw new Error("ui gone");
      },
    });
    expect(errorOf(events)).toBe("approval failed: ui gone");
  });

  test("an approver that throws synchronously declines the call and the run goes on", async () => {
    const approve = (() => {
      throw new Error("boom");
    }) as any;
    const { events, result } = await runGated(gated(true), { approve });
    expect(errorOf(events)).toBe("approval failed: boom");
    expect(result.stopReason).toBe("done");
  });

  test.each(["yes", 1, undefined])(
    "an approver that resolves a non-boolean declines the call (%s)",
    async (value) => {
      const execute = vi.fn(async (_a: unknown, _d: ToolDeps) => "ran");
      const { events } = await runGated(gated(true, execute), {
        approve: (async () => value) as any,
      });
      expect(errorOf(events)).toBe("the user declined this tool call");
      expect(execute).not.toHaveBeenCalled();
    },
  );

  test("a predicate decides per call, gets the validated arguments, and the approved arguments are the ones that run", async () => {
    const schema = z.object({ n: z.number().default(3) });
    const execute = vi.fn(async (_a: unknown, _d: ToolDeps) => "ran");
    const needsApproval = vi.fn(({ n }: { n: number }) => n > 2);
    const approve = vi.fn(async () => true);
    await runGated(gated(needsApproval, execute, schema), { approve });
    expect(needsApproval).toHaveBeenCalledWith({ n: 3 });
    expect((approve.mock.calls[0] as unknown[])[0]).toMatchObject({ input: { n: 3 } });
    expect(execute.mock.calls[0]![0]).toEqual({ n: 3 });

    const execute2 = vi.fn(async (_a: unknown, _d: ToolDeps) => "ran");
    const approve2 = vi.fn(async () => true);
    await runGated(
      gated(() => false, execute2, schema),
      { approve: approve2 },
    );
    expect(approve2).not.toHaveBeenCalled();
    expect(execute2).toHaveBeenCalledTimes(1);
  });

  test("a predicate that returns a truthy non-boolean asks for approval", async () => {
    const approve = vi.fn(async () => true);
    await runGated(gated((() => "yes") as any), { approve });
    expect(approve).toHaveBeenCalledTimes(1);
  });

  test("a predicate that throws fails the call without asking", async () => {
    const execute = vi.fn(async (_a: unknown, _d: ToolDeps) => "ran");
    const approve = vi.fn(async () => true);
    const needsApproval = () => {
      throw new Error("bad");
    };
    const { events } = await runGated(gated(needsApproval, execute), { approve });
    expect(toolTypes(events)).not.toContain("tool:approval");
    expect(approve).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(errorOf(events)).toBe("needsApproval failed: bad");
  });

  test("invalid arguments fail as before, without the predicate or the approver", async () => {
    const needsApproval = vi.fn(() => true);
    const approve = vi.fn(async () => true);
    const { events } = await runGated(
      gated(needsApproval, undefined, z.object({ n: z.number() })),
      { approve },
      '{"n":"x"}',
    );
    expect(needsApproval).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
    expect(errorOf(events)).toBeDefined();
  });

  test("abort while the approver never answers cancels the call and ends the run", async () => {
    const ac = new AbortController();
    const execute = vi.fn(async (_a: unknown, _d: ToolDeps) => "ran");
    const approve = vi.fn((_r: unknown, _s?: AbortSignal) => new Promise<boolean>(() => {}));
    const cfg = mkConfig({
      tools: [gated(true, execute)],
      openrouter: toolCallThenText("gated", "{}"),
    });
    const events: AgentEvent[] = [];
    const run = runLoop(cfg, "go", { signal: ac.signal, approve }, collect(events));
    await vi.waitFor(() => expect(approve).toHaveBeenCalled());
    expect(approve.mock.calls[0]![1]).toBe(ac.signal);
    ac.abort();
    const result = await run;
    expect(toolTypes(events)).toEqual(["tool:approval", "tool:start", "tool:end"]);
    expect(errorOf(events)).toBe("cancelled");
    expect(execute).not.toHaveBeenCalled();
    expect(result.stopReason).toBe("aborted");
  });

  test("abort while the predicate never settles cancels the call", async () => {
    const ac = new AbortController();
    const approve = vi.fn(async () => true);
    const needsApproval = () => new Promise<boolean>(() => {});
    const cfg = mkConfig({
      tools: [gated(needsApproval)],
      openrouter: toolCallThenText("gated", "{}"),
    });
    const events: AgentEvent[] = [];
    const run = runLoop(cfg, "go", { signal: ac.signal, approve }, collect(events));
    await new Promise((r) => setTimeout(r, 0));
    expect(toolTypes(events)).toEqual([]);
    ac.abort();
    const result = await run;
    expect(errorOf(events)).toBe("cancelled");
    expect(approve).not.toHaveBeenCalled();
    expect(result.stopReason).toBe("aborted");
  });

  test("an approval that arrives with an abort does not run the tool", async () => {
    const ac = new AbortController();
    const execute = vi.fn(async (_a: unknown, _d: ToolDeps) => "ran");
    const { events } = await runGated(gated(true, execute), {
      signal: ac.signal,
      approve: async () => {
        ac.abort();
        return true;
      },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(errorOf(events)).toBe("cancelled");
  });

  test("several approvals can be pending at once and resolve independently", async () => {
    const answers = new Map<string, (ok: boolean) => void>();
    const approve = vi.fn(
      (req: { toolUseId: string }) => new Promise<boolean>((r) => answers.set(req.toolUseId, r)),
    );
    const cfg = mkConfig({ tools: [gated(true)] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() => twoCalls("gated", "gated"));
    const events: AgentEvent[] = [];
    const run = runLoop(cfg, "go", { approve }, collect(events));
    await vi.waitFor(() => expect(answers.size).toBe(2));
    expect(toolTypes(events)).toEqual(["tool:approval", "tool:approval"]);
    answers.get("c2")!(true);
    await vi.waitFor(() => expect(toolEnds(events)).toHaveLength(1));
    answers.get("c1")!(true);
    await run;
    const starts = events.flatMap((e) => (e.type === "tool:start" ? [e.toolUseId] : []));
    expect(starts).toEqual(["c2", "c1"]);
    expect(toolCallIds(events)).toEqual(["c1", "c2"]);
  });

  test("a call waiting for approval does not hold back a sibling that needs none", async () => {
    let answer!: (ok: boolean) => void;
    const approve = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
    const free = vi.fn(async () => "free");
    const cfg = mkConfig({ tools: [gated(true), namedTool("free", free)] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() => twoCalls("gated", "free"));
    const events: AgentEvent[] = [];
    const run = runLoop(cfg, "go", { approve }, collect(events));
    await vi.waitFor(() => expect(toolEnds(events).map((e) => e.toolName)).toEqual(["free"]));
    expect(free).toHaveBeenCalledTimes(1);
    expect(approve).toHaveBeenCalledTimes(1);
    answer(true);
    await run;
    expect(toolCallIds(events)).toEqual(["c1", "c2"]);
    expect(toolContents(events)).toEqual(["ran", "free"]);
  });

  /** A parent config whose first turn calls `inner`, an `Agent` whose first turn calls `gated`. */
  const subagentSetup = (innerExecute: (a: unknown, d: ToolDeps) => Promise<string>) => {
    process.env.OPENROUTER_API_KEY ??= "sk-test";
    const innerStream = vi
      .fn()
      .mockImplementationOnce(() => callStream("in1", "gated"))
      .mockImplementation(() => mockStream(mockChunks({ content: "inner done" })));
    const inner = new Agent({
      name: "inner",
      description: "inner",
      tools: [gated(true, vi.fn(innerExecute))],
      openrouter: { chat: { createStream: innerStream }, embeddings: {}, audio: {} } as any,
    });
    const cfg = mkConfig({ tools: [inner] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      callStream("c1", "inner", '{"input":"hi"}'),
    );
    return cfg;
  };

  test("a sub-agent's tools are asked through the parent run's approver", async () => {
    const innerExecute = vi.fn(async () => "ran");
    const cfg = subagentSetup(innerExecute);
    const approve = vi.fn(async (_r: { toolName: string; runId: string }) => false);
    const events: AgentEvent[] = [];
    await runLoop(cfg, "go", { approve }, collect(events));
    const innerStart = events.find((e) => e.type === "agent:start" && e.parentRunId);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(approve.mock.calls[0]![0]).toMatchObject({
      toolName: "gated",
      runId: innerStart!.runId,
    });
    expect(errorOf(events)).toBe("the user declined this tool call");
    expect(innerExecute).not.toHaveBeenCalled();
  });

  test("abort while a sub-agent's approval is pending ends both runs", async () => {
    const ac = new AbortController();
    const cfg = subagentSetup(async () => "ran");
    const approve = vi.fn(() => new Promise<boolean>(() => {}));
    const events: AgentEvent[] = [];
    const run = runLoop(cfg, "go", { signal: ac.signal, approve }, collect(events));
    await vi.waitFor(() => expect(approve).toHaveBeenCalled());
    ac.abort();
    const result = await run;
    expect(errorOf(events)).toBe("cancelled");
    expect(result.stopReason).toBe("aborted");
  });
});

describe("runLoop — maxCost", () => {
  const costed = (cost?: number): Usage => ({
    prompt_tokens: 1,
    completion_tokens: 1,
    total_tokens: 2,
    ...(cost === undefined ? {} : { cost }),
  });
  const echoTurn = (cost?: number) =>
    mockStream(
      mockChunks({
        content: null,
        finish_reason: "tool_calls",
        tool_calls: [echoCall],
        usage: costed(cost),
      }),
    );

  test("stops with max_cost before the next model call once the cap is passed, and saves the session", async () => {
    const execute = vi.fn(async () => "ran");
    const store = new InMemorySessionStore();
    const cfg = mkConfig({ maxCost: 0.5, tools: [echoTool(execute)], sessionStore: store });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() => echoTurn(0.6));
    const result = await runLoop(cfg, "go", { sessionId: "s1" }, () => {});
    expect(cfg.openrouter.createStream).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.stopReason).toBe("max_cost");
    expect((await store.get("s1"))!.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
    ]);
  });

  test("maxCost: 0 stops before the first model call", async () => {
    const cfg = mkConfig({ maxCost: 0 });
    const result = await runLoop(cfg, "go", {}, () => {});
    expect(cfg.openrouter.createStream).not.toHaveBeenCalled();
    expect(result.stopReason).toBe("max_cost");
    expect(result.messages).toEqual([{ role: "user", content: "go" }]);
  });

  test.each([
    ["stop", "done"],
    ["length", "length"],
  ])("a turn that ends the run reports its own reason over max_cost (%s)", async (finish, want) => {
    const cfg = mkConfig({ maxCost: 0.5 });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(mockChunks({ content: "hi", finish_reason: finish, usage: costed(1) })),
    );
    const result = await runLoop(cfg, "go", {}, () => {});
    expect(result.stopReason).toBe(want);
  });

  test("the last allowed turn ends max_turns, not max_cost", async () => {
    const cfg = mkConfig({ maxCost: 0.5, maxTurns: 1, tools: [echoTool()] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() => echoTurn(1));
    const result = await runLoop(cfg, "go", {}, () => {});
    expect(result.stopReason).toBe("max_turns");
  });

  test("usage without a cost counts as 0", async () => {
    const cfg = mkConfig({
      maxCost: 0.01,
      tools: [echoTool()],
      openrouter: toolCallThenText("echo", "{}"),
    });
    const result = await runLoop(cfg, "go", {}, () => {});
    expect(result.stopReason).toBe("done");
    expect(cfg.openrouter.createStream).toHaveBeenCalledTimes(2);
  });

  test("deps.chat cost counts toward the cap", async () => {
    const ask = namedTool("ask", async (_a, deps) => {
      await deps.chat([{ role: "user", content: "q" }]);
      return "ok";
    });
    const cfg = mkConfig({ maxCost: 0.5, tools: [ask] });
    (cfg.openrouter.createStream as any)
      .mockImplementationOnce(() =>
        mockStream(
          mockChunks({
            content: null,
            finish_reason: "tool_calls",
            tool_calls: [callTo("c1", "ask")],
          }),
        ),
      )
      .mockImplementationOnce(() => mockStream(mockChunks({ content: "a", usage: costed(1) })));
    const result = await runLoop(cfg, "go", {}, () => {});
    expect(result.stopReason).toBe("max_cost");
    expect(cfg.openrouter.createStream).toHaveBeenCalledTimes(2);
  });

  test("the run's maxCost wins over the agent's", async () => {
    const cfg = mkConfig({ maxCost: 0 });
    const result = await runLoop(cfg, "go", { maxCost: 10 }, () => {});
    expect(result.stopReason).toBe("done");
  });

  test("a sub-agent stopped by its own cap returns a normal tool result", async () => {
    const inner = new Agent({
      name: "inner",
      description: "inner",
      maxCost: 0,
      openrouter: { chat: { createStream: vi.fn() }, embeddings: {}, audio: {} } as any,
    });
    const cfg = mkConfig({ tools: [inner] });
    (cfg.openrouter.createStream as any).mockImplementationOnce(() =>
      mockStream(
        mockChunks({
          content: null,
          finish_reason: "tool_calls",
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: { name: "inner", arguments: '{"input":"hi"}' },
            },
          ],
        }),
      ),
    );
    const events: AgentEvent[] = [];
    const result = await runLoop(cfg, "go", {}, collect(events));
    const innerEnd = events.find((e) => e.type === "agent:end" && e.runId !== result.runId);
    expect((innerEnd as Extract<AgentEvent, { type: "agent:end" }>).result.stopReason).toBe(
      "max_cost",
    );
    const toolEnd = events.find((e) => e.type === "tool:end" && e.toolName === "inner");
    expect(toolEnd).not.toHaveProperty("error");
    expect(result.stopReason).toBe("done");
  });
});
