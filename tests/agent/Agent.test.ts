import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { Agent } from "../../src/agent/Agent.js";
import { Tool } from "../../src/tool/Tool.js";
import type { AgentEvent } from "../../src/agent/events.js";
import type { ToolDeps } from "../../src/tool/index.js";
import { SessionBusyError, InMemorySessionStore } from "../../src/session/index.js";
import { OpenRouterClient, OpenRouterError } from "../../src/openrouter/index.js";
import { mockCompletionChunks, sseOfChunks, mockOkSse } from "../fixtures/completions.js";

describe("Agent", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("a tool's deps expose chat and not complete", async () => {
    let seen: ToolDeps | undefined;
    const probe = new Tool({
      name: "probe",
      description: "p",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        seen = deps;
        return "ok";
      },
    });
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            content: null,
            finish_reason: "tool_calls",
            tool_calls: [
              { id: "c1", type: "function", function: { name: "probe", arguments: "{}" } },
            ],
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("done"));
    await new Agent({ name: "a", description: "d", tools: [probe] }).run("go");
    expect(typeof seen?.chat).toBe("function");
    expect("complete" in seen!).toBe(false);
  });

  test("AgentConfig.parallelTools: false reaches the loop", async () => {
    const tool = (name: string) =>
      new Tool({ name, description: name, inputSchema: z.object({}), execute: async () => name });
    const call = (id: string, name: string) => ({
      id,
      type: "function" as const,
      function: { name, arguments: "{}" },
    });
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            content: null,
            finish_reason: "tool_calls",
            tool_calls: [call("c1", "first"), call("c2", "second")],
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("done"));
    const agent = new Agent({
      name: "a",
      description: "d",
      tools: [tool("first"), tool("second")],
      parallelTools: false,
    });
    const seen: string[] = [];
    for await (const e of agent.run("go")) {
      if (e.type === "tool:start" || e.type === "tool:end") seen.push(`${e.type} ${e.toolUseId}`);
    }
    expect(seen.indexOf("tool:end c1")).toBeLessThan(seen.indexOf("tool:start c2"));
  });

  test("new Agent throws when inputSchema has no JSON Schema form", () => {
    expect(
      () =>
        new Agent({
          name: "a",
          description: "d",
          inputSchema: z.object({ when: z.date() }) as any,
        }),
    ).toThrow();
  });

  test("run returns Result with text and usage", async () => {
    fetchSpy.mockResolvedValue(mockOkSse("hi there"));
    const agent = new Agent({ name: "a", description: "d" });
    const result = await agent.run("hello");
    expect(result.content).toBe("hi there");
    expect(result.stopReason).toBe("done");
    expect(result.usage.total_tokens).toBe(8);
  });

  test("run yields events in order when iterated", async () => {
    fetchSpy.mockResolvedValue(mockOkSse("ok"));
    const agent = new Agent({ name: "a", description: "d" });
    const events: string[] = [];
    for await (const ev of agent.run("hello")) {
      events.push(ev.type);
    }
    expect(events[0]).toBe("agent:start");
    expect(events).toContain("message");
    expect(events[events.length - 1]).toBe("agent:end");
  });

  test("default model falls back to chat namespace default when client is omitted", async () => {
    fetchSpy.mockResolvedValue(mockOkSse("ok"));
    const agent = new Agent({ name: "a", description: "d" });
    await agent.run("hi");
    const body = JSON.parse(fetchSpy.mock.calls[0]![1]!.body as string);
    expect(body.model).toBe("openai/gpt-6.1-terra");
  });

  test("per-run client shallow-merges over constructor client", async () => {
    fetchSpy.mockResolvedValue(mockOkSse("ok"));
    const agent = new Agent({
      name: "a",
      description: "d",
      client: { model: "anthropic/claude-haiku-4.5", temperature: 0.7 },
    });
    await agent.run("hi", { client: { temperature: 0 } });
    const body = JSON.parse(fetchSpy.mock.calls[0]![1]!.body as string);
    expect(body.model).toBe("anthropic/claude-haiku-4.5");
    expect(body.temperature).toBe(0);
  });

  test("Agent can be used as a Tool (subagent)", async () => {
    // First call: parent emits tool_calls for 'child'. Second call: child responds 'child-done'. Third: parent's final response.
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "do it" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("child-done", "gen-2"))
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-3"));

    const child = new Agent({ name: "child", description: "a subagent" });
    const parent = new Agent({ name: "parent", description: "the parent", tools: [child] });
    const result = await parent.run("use the child");
    expect(result.content).toBe("parent-final");
    expect(result.stopReason).toBe("done");
  });

  test("subagent events bubble up with parentRunId", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "hi" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("child-done", "gen-2"))
      .mockResolvedValueOnce(mockOkSse("final", "gen-3"));

    const child = new Agent({ name: "child", description: "sub" });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    const starts: { agentName: string; parentRunId?: string }[] = [];
    for await (const ev of parent.run("go")) {
      if (ev.type === "agent:start") {
        starts.push({ agentName: ev.agentName, parentRunId: ev.parentRunId });
      }
    }
    expect(starts).toHaveLength(2);
    expect(starts[0]).toMatchObject({ agentName: "parent" });
    expect(starts[0]!.parentRunId).toBeUndefined();
    expect(starts[1]).toMatchObject({ agentName: "child" });
    expect(typeof starts[1]!.parentRunId).toBe("string");
  });

  test("custom tool with Zod schema is validated before execute", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "weather", arguments: JSON.stringify({ city: 123 }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("recovered", "gen-2"));

    const weather = new Tool({
      name: "weather",
      description: "weather",
      inputSchema: z.object({ city: z.string() }),
      execute: async (args) => `weather in ${args.city}`,
    });
    const agent = new Agent({ name: "a", description: "d", tools: [weather] });
    const result = await agent.run("what's the weather");
    expect(result.stopReason).toBe("done");
    // Tool message should carry the validation error, not crash the loop.
    const toolMsg = result.messages.find((m) => m.role === "tool");
    expect(toolMsg).toBeDefined();
    expect(String((toolMsg as { content: string }).content)).toMatch(/Error/i);
  });

  test("concurrent runs on the same sessionId throw SessionBusyError", async () => {
    // Block the first fetch until we release it, so we can start a second
    // run while the first is still in flight.
    let release: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    fetchSpy.mockImplementation(async () => {
      await gate;
      return mockOkSse("ok");
    });

    const agent = new Agent({ name: "a", description: "d" });
    const first = agent.run("one", { sessionId: "s1" });
    // Give the first run a tick to acquire the lock before we start the second.
    await Promise.resolve();

    // SessionBusyError is thrown synchronously from run(), not wrapped in a promise.
    expect(() => agent.run("two", { sessionId: "s1" })).toThrow(SessionBusyError);

    release!();
    await first;
  });

  test("lock releases after a successful run so the same session can run again", async () => {
    fetchSpy.mockImplementation(async () => mockOkSse("ok"));
    const agent = new Agent({ name: "a", description: "d" });
    await agent.run("one", { sessionId: "s1" });
    // Second run on the same session should succeed, not throw.
    const r = await agent.run("two", { sessionId: "s1" });
    expect(r.stopReason).toBe("done");
  });

  test("lock releases after a failed run", async () => {
    fetchSpy.mockRejectedValueOnce(new Error("network boom"));
    const agent = new Agent({ name: "a", description: "d", retry: { maxAttempts: 1 } });
    const first = await agent.run("one", { sessionId: "s1" });
    expect(first.stopReason).toBe("error");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // After the error, the lock should be free again.
    fetchSpy.mockResolvedValueOnce(mockOkSse("recovered"));
    const second = await agent.run("retry", { sessionId: "s1" });
    expect(second.stopReason).toBe("done");
    expect(second.content).toBe("recovered");
  });

  test("run throws SessionBusyError synchronously when session is already busy", async () => {
    let release: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    fetchSpy.mockImplementation(async () => {
      await gate;
      return mockOkSse("ok");
    });

    const agent = new Agent({ name: "a", description: "d" });
    // Kick off a blocking run; start iterating it in the background.
    const firstRun = agent.run("one", { sessionId: "s1" });
    const firstStreamIter = firstRun[Symbol.asyncIterator]();
    const firstStart = firstStreamIter.next();
    await Promise.resolve();

    // SessionBusyError must be thrown synchronously from run(), not wrapped.
    expect(() => agent.run("two", { sessionId: "s1" })).toThrow(SessionBusyError);

    release!();
    // Drain the first run so the lock releases cleanly.
    await firstStart;
    while (!(await firstStreamIter.next()).done) {
      /* drain */
    }
  });

  test("subagent message events do NOT bubble to parent stream", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "hi" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("child-says-this", "gen-2"))
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-3"));

    const child = new Agent({ name: "child", description: "sub" });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    let childRunId: string | undefined;
    const messageRunIds: string[] = [];

    for await (const ev of parent.run("go")) {
      if (ev.type === "agent:start" && ev.parentRunId) {
        childRunId = ev.runId;
      }
      if (ev.type === "message" || ev.type === "message:delta") {
        messageRunIds.push(ev.runId);
      }
    }

    expect(childRunId).toBeTypeOf("string");
    expect(messageRunIds.includes(childRunId!)).toBe(false);
    expect(messageRunIds.length).toBeGreaterThan(0);
  });

  test("subagent display hooks attach to outer tool:start and tool:end", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "topic" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("child-output", "gen-2"))
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-3"));

    const child = new Agent({
      name: "child",
      description: "sub",
      display: {
        title: "Child Title",
        start: (input) => ({
          title: "Child Starting",
          content: typeof input === "string" ? input : JSON.stringify(input),
        }),
        success: (result) => ({
          title: "Child Done",
          content: `text=${result.content}`,
        }),
      },
    });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    let outerToolStart: { display?: { title: string; content?: unknown } } | undefined;
    let outerToolEnd: { display?: { title: string; content?: unknown } } | undefined;

    for await (const ev of parent.run("go")) {
      if (ev.type === "tool:start" && ev.toolName === "child") {
        outerToolStart = ev as never;
      }
      if (ev.type === "tool:end" && ev.toolName === "child") {
        outerToolEnd = ev as never;
      }
    }

    expect(outerToolStart?.display?.title).toBe("Child Starting");
    expect(outerToolStart?.display?.content).toBe("topic");

    expect(outerToolEnd?.display?.title).toBe("Child Done");
    expect(outerToolEnd?.display?.content).toBe("text=child-output");
  });

  test("subagent display.title as a string passes through to outer tool:start", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "topic" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("child-output", "gen-2"))
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-3"));

    const child = new Agent({
      name: "child",
      description: "sub",
      display: { title: "Static Title" },
    });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    let outerToolStart: { display?: { title: string; content?: unknown } } | undefined;
    for await (const ev of parent.run("go")) {
      if (ev.type === "tool:start" && ev.toolName === "child") {
        outerToolStart = ev as never;
      }
    }

    expect(outerToolStart?.display?.title).toBe("Static Title");
  });

  test("subagent without display config leaves outer tool:start/tool:end display undefined", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "topic" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("child-output", "gen-2"))
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-3"));

    const child = new Agent({ name: "child", description: "sub" });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    let outerToolStart: { display?: { title: string; content?: unknown } } | undefined;
    let outerToolEnd: { display?: { title: string; content?: unknown } } | undefined;
    for await (const ev of parent.run("go")) {
      if (ev.type === "tool:start" && ev.toolName === "child") {
        outerToolStart = ev as never;
      }
      if (ev.type === "tool:end" && ev.toolName === "child") {
        outerToolEnd = ev as never;
      }
    }

    // With no display config, the loop's resolveDisplay returns undefined
    // and consumers fall back to the helpers' `defaultDisplay`.
    expect(outerToolStart?.display).toBeUndefined();
    expect(outerToolEnd?.display).toBeUndefined();
  });

  test('subagent display.error fires on inner stopReason="error"', async () => {
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "boom" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      // Child's first (and only) LLM call fails with HTTP 400 — non-retryable.
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 400, message: "bad" } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
      )
      // Parent's follow-up turn after the child returns an error.
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-3"));

    const child = new Agent({
      name: "child",
      description: "sub",
      retry: { maxAttempts: 1 },
      display: {
        error: (result) => ({
          title: "Child Failed",
          content: `err=${result.error?.message ?? ""}`,
        }),
      },
    });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    let outerToolEnd:
      { display?: { title: string; content?: unknown }; error?: unknown } | undefined;
    for await (const ev of parent.run("go")) {
      if (ev.type === "tool:end" && ev.toolName === "child") {
        outerToolEnd = ev as never;
      }
    }

    expect(outerToolEnd?.display?.title).toBe("Child Failed");
    expect(String(outerToolEnd?.display?.content)).toContain("bad");
  });

  test("subagent display.end is the fallback for both success and error paths", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "topic" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("child-output", "gen-2"))
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-3"));

    const child = new Agent({
      name: "child",
      description: "sub",
      display: {
        end: (result) => ({
          title: result.stopReason === "error" ? "Ended Error" : "Ended OK",
          content: "from-end",
        }),
      },
    });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    let outerToolEnd: { display?: { title: string; content?: unknown } } | undefined;
    for await (const ev of parent.run("go")) {
      if (ev.type === "tool:end" && ev.toolName === "child") {
        outerToolEnd = ev as never;
      }
    }

    expect(outerToolEnd?.display?.title).toBe("Ended OK");
    expect(outerToolEnd?.display?.content).toBe("from-end");
  });

  test("subagent's tools see the parent's run context", async () => {
    // Parent turn 1: call the subagent.
    fetchSpy.mockResolvedValueOnce(
      sseOfChunks(
        mockCompletionChunks({
          id: "gen-1",
          finish_reason: "tool_calls",
          tool_calls: [
            {
              id: "tu_1",
              type: "function",
              function: { name: "child", arguments: '{"input":"go"}' },
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      ),
    );
    // Subagent turn 1: call the spy tool.
    fetchSpy.mockResolvedValueOnce(
      sseOfChunks(
        mockCompletionChunks({
          id: "gen-2",
          finish_reason: "tool_calls",
          tool_calls: [
            { id: "tu_2", type: "function", function: { name: "spy", arguments: "{}" } },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      ),
    );
    // Subagent turn 2: finish.
    fetchSpy.mockResolvedValueOnce(mockOkSse("subagent done"));
    // Parent turn 2: finish.
    fetchSpy.mockResolvedValueOnce(mockOkSse("parent done"));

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

    const child = new Agent({
      name: "child",
      description: "subagent",
      client: { model: "anthropic/claude-haiku-4.5" },
      tools: [spyTool],
    });
    const parent = new Agent({
      name: "parent",
      description: "orchestrator",
      client: { model: "anthropic/claude-haiku-4.5" },
      tools: [child],
    });

    const ctx = { timezone: "America/Los_Angeles", userId: "u_42" };
    await parent.run("plan my day", { context: ctx }).result;

    expect(seenContext).toEqual(ctx);
  });

  test("subagent non-message events still bubble to parent stream", async () => {
    const innerTool = new Tool({
      name: "inner_tool",
      description: "a tool the child uses",
      inputSchema: z.object({ x: z.string() }),
      execute: async ({ x }) => `inner-result-${x}`,
    });

    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "go" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-2",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "t1",
                type: "function",
                function: { name: "inner_tool", arguments: JSON.stringify({ x: "foo" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("child-summary", "gen-3"))
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-4"));

    const child = new Agent({ name: "child", description: "sub", tools: [innerTool] });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    let childRunId: string | undefined;
    const observedTypesByRunId = new Map<string, string[]>();

    for await (const ev of parent.run("go")) {
      if (ev.type === "agent:start" && ev.parentRunId) childRunId = ev.runId;
      const arr = observedTypesByRunId.get(ev.runId) ?? [];
      arr.push(ev.type);
      observedTypesByRunId.set(ev.runId, arr);
    }

    const childEvents = observedTypesByRunId.get(childRunId!) ?? [];
    expect(childEvents).toContain("agent:start");
    expect(childEvents).toContain("agent:end");
    expect(childEvents).toContain("tool:start");
    expect(childEvents).toContain("tool:end");
    expect(childEvents).not.toContain("message");
    expect(childEvents).not.toContain("message:delta");
  });

  test("subagent message:preamble events are not bubbled to the parent stream", async () => {
    fetchSpy
      // Outer turn 1: assistant calls the child subagent.
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "topic" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      // Child turn 1: subagent itself emits a preamble + tool call. We use an
      // echoing inner tool so the child has a tool to call, so its first turn
      // produces a `message:preamble` (assistant text + tool_calls).
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-2",
            content: "thinking inside the child",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c2",
                type: "function",
                function: { name: "inner_echo", arguments: JSON.stringify({ text: "x" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      // Child turn 2: subagent finishes.
      .mockResolvedValueOnce(mockOkSse("child-final", "gen-3"))
      // Outer turn 2: parent finishes.
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-4"));

    const innerEcho = new Tool({
      name: "inner_echo",
      description: "echo",
      inputSchema: z.object({ text: z.string() }),
      execute: async ({ text }) => text,
    });

    const child = new Agent({ name: "child", description: "sub", tools: [innerEcho] });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    let childRunId: string | undefined;
    const childEventTypes: string[] = [];

    for await (const ev of parent.run("go")) {
      if (ev.type === "agent:start" && ev.parentRunId) childRunId = ev.runId;
      if (childRunId && ev.runId === childRunId) childEventTypes.push(ev.type);
    }

    // The child's `message:preamble` must not be bubbled into the parent
    // stream. Bubbled child events keep their own runId, so the absence of
    // `message:preamble` from the events iterated under `childRunId` proves
    // the filter blocks all `message*` from reaching the parent. (The
    // child has no AgentRun of its own, so they are dropped.) The parent's own loop may
    // emit its own `message:preamble` for the turn that calls the child;
    // that's a parent-stream event with the parent's runId and not what
    // this filter governs.
    expect(childEventTypes).not.toContain("message:preamble");
    // Sanity: the child's other lifecycle events DO bubble through.
    expect(childEventTypes).toContain("agent:start");
    expect(childEventTypes).toContain("agent:end");
  });

  test("AgentConfig.cache flows to the chat-call request body", async () => {
    fetchSpy.mockResolvedValue(mockOkSse("ok"));

    const agent = new Agent({
      name: "writer",
      description: "drafts prose",
      systemPrompt: "stable prompt",
      tools: [
        new Tool({
          name: "t",
          description: "",
          inputSchema: z.object({}),
          execute: async () => "",
        }),
      ],
      cache: { systemPrompt: true, tools: true },
    });

    await agent.run("hi");

    expect(fetchSpy.mock.calls).toHaveLength(1);
    const body = JSON.parse(fetchSpy.mock.calls[0]![1]!.body as string);
    expect(body.messages[0]).toEqual({
      role: "system",
      content: [{ type: "text", text: "stable prompt", cache_control: { type: "ephemeral" } }],
    });
    expect(body.tools).toHaveLength(1);
    expect(body.tools[0]).toMatchObject({
      cache_control: { type: "ephemeral" },
    });
  });

  test("lock releases after an aborted run", async () => {
    fetchSpy.mockImplementation(async () => mockOkSse("ok"));
    const agent = new Agent({ name: "a", description: "d" });
    const ac = new AbortController();
    ac.abort();
    expect((await agent.run("one", { sessionId: "s1", signal: ac.signal })).stopReason).toBe(
      "aborted",
    );
    expect((await agent.run("two", { sessionId: "s1" })).stopReason).toBe("done");
  });

  test("a consumer that breaks after the first event does not stop the run or keep the lock", async () => {
    fetchSpy.mockImplementation(async () => mockOkSse("ok"));
    const agent = new Agent({ name: "a", description: "d" });
    const run = agent.run("one", { sessionId: "s1" });
    for await (const _e of run) break;
    expect((await run.result).stopReason).toBe("done");
    expect((await agent.run("two", { sessionId: "s1" })).stopReason).toBe("done");
  });

  test("a sub-agent ends aborted when its parent run is aborted", async () => {
    const ac = new AbortController();
    const stop = new Tool({
      name: "stop",
      description: "s",
      inputSchema: z.object({}),
      execute: async () => {
        ac.abort();
        return "stopped";
      },
    });
    const child = new Agent({ name: "child", description: "c", tools: [stop] });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });
    fetchSpy
      .mockResolvedValueOnce(toolCallSse("child", { input: "go" }))
      .mockResolvedValueOnce(toolCallSse("stop", {}));
    const events: AgentEvent[] = [];
    for await (const e of parent.run("hi", { signal: ac.signal })) events.push(e);
    const ends = events.filter(
      (e): e is Extract<AgentEvent, { type: "agent:end" }> => e.type === "agent:end",
    );
    expect(ends.map((e) => e.result.stopReason)).toEqual(["aborted", "aborted"]);
  });

  test.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    "maxCost must be a finite number, 0 or more (%s)",
    async (v) => {
      fetchSpy.mockImplementation(async () => mockOkSse("ok"));
      expect(() => new Agent({ name: "a", description: "a", maxCost: v })).toThrow(RangeError);
      const agent = new Agent({ name: "a", description: "a" });
      expect(() => agent.run("x", { maxCost: v, sessionId: "s" })).toThrow(RangeError);
      expect((await agent.run("x", { sessionId: "s" })).stopReason).toBe("done");
    },
  );

  test("a run-level maxCost set to undefined keeps the agent's cap", async () => {
    const agent = new Agent({ name: "a", description: "a", maxCost: 0 });
    const result = await agent.run("x", { maxCost: undefined });
    expect(result.stopReason).toBe("max_cost");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

/** An SSE response whose one turn calls tool `name` with `args`. */
function toolCallSse(name: string, args: object): Response {
  return sseOfChunks(
    mockCompletionChunks({
      finish_reason: "tool_calls",
      tool_calls: [
        { id: "c-" + name, type: "function", function: { name, arguments: JSON.stringify(args) } },
      ],
    }),
  );
}

describe("Agent — function-form systemPrompt", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("Agent.systemPrompt function form renders against run context", async () => {
    fetchSpy.mockResolvedValueOnce(mockOkSse("hello", "gen-1"));

    const agent = new Agent({
      name: "a",
      description: "d",
      systemPrompt: (ctx) => `Timezone: ${(ctx?.timezone as string) ?? "?"}`,
    });

    await agent.run("hi", { context: { timezone: "America/Los_Angeles" } });

    const body = JSON.parse(fetchSpy.mock.calls[0]![1]!.body as string);
    const sysMsg = (body.messages as { role: string; content: string }[]).find(
      (m) => m.role === "system",
    );
    expect(sysMsg?.content).toBe("Timezone: America/Los_Angeles");
  });

  test("subagent's function-form systemPrompt receives the parent's context", async () => {
    // Turn 1: parent calls subagent tool
    fetchSpy.mockResolvedValueOnce(
      sseOfChunks(
        mockCompletionChunks({
          id: "gen-1",
          finish_reason: "tool_calls",
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: { name: "child", arguments: JSON.stringify({ input: "do it" }) },
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      ),
    );
    // Turn 2: subagent's first (and only) LLM call
    fetchSpy.mockResolvedValueOnce(mockOkSse("child-done", "gen-2"));
    // Turn 3: parent's final response
    fetchSpy.mockResolvedValueOnce(mockOkSse("parent-final", "gen-3"));

    const child = new Agent({
      name: "child",
      description: "a subagent",
      systemPrompt: (ctx) => `tz=${(ctx?.timezone as string) ?? "?"}`,
    });
    const parent = new Agent({
      name: "parent",
      description: "the parent",
      tools: [child],
    });

    await parent.run("plan", { context: { timezone: "America/Los_Angeles" } });

    // The second fetch call is the subagent's first (and only) LLM request
    const subagentBody = JSON.parse(fetchSpy.mock.calls[1]![1]!.body as string);
    const sysMsg = (subagentBody.messages as { role: string; content: string }[]).find(
      (m) => m.role === "system",
    );
    expect(sysMsg?.content).toBe("tz=America/Los_Angeles");
  });
});

describe("Agent — retry config plumbing", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  test("forwards AgentConfig.retry into the run loop", async () => {
    let observedConfig: unknown;
    const stubClient = {
      chat: {
        createStream: (_req: unknown, opts: unknown) => {
          observedConfig = opts;
          return (async function* () {
            yield {
              id: "gen-1",
              object: "chat.completion.chunk",
              created: 1,
              model: "m",
              choices: [
                { finish_reason: "stop", native_finish_reason: "stop", delta: { content: "ok" } },
              ],
            };
            yield {
              id: "gen-1",
              object: "chat.completion.chunk",
              created: 1,
              model: "m",
              choices: [],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            };
          })();
        },
      },
      embeddings: { create: () => Promise.resolve({}) },
      audio: { transcriptions: { create: () => Promise.resolve({}) } },
    } as unknown as OpenRouterClient;

    const agent = new Agent({
      name: "t",
      description: "t",
      retry: { maxAttempts: 7, initialDelayMs: 99 },
      openrouter: stubClient,
    });
    await agent.run("hi");
    expect(observedConfig).toMatchObject({
      retryConfig: expect.objectContaining({ maxAttempts: 7, initialDelayMs: 99 }),
    });
  });

  test("per-run retry merges over AgentConfig.retry", async () => {
    let observedConfig: any;
    const stubClient = {
      chat: {
        createStream: (_req: unknown, opts: unknown) => {
          observedConfig = opts;
          return (async function* () {
            yield {
              id: "gen-1",
              object: "chat.completion.chunk",
              created: 1,
              model: "m",
              choices: [
                { finish_reason: "stop", native_finish_reason: "stop", delta: { content: "ok" } },
              ],
            };
            yield {
              id: "gen-1",
              object: "chat.completion.chunk",
              created: 1,
              model: "m",
              choices: [],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            };
          })();
        },
      },
      embeddings: { create: () => Promise.resolve({}) },
      audio: { transcriptions: { create: () => Promise.resolve({}) } },
    } as unknown as OpenRouterClient;

    const agent = new Agent({
      name: "t",
      description: "t",
      retry: { maxAttempts: 7, initialDelayMs: 99 },
      openrouter: stubClient,
    });
    await agent.run("hi", { retry: { maxAttempts: 1 } });
    expect(observedConfig.retryConfig).toMatchObject({
      maxAttempts: 1,
      initialDelayMs: 99,
    });
  });
});

describe("Agent — asTool.metadata", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("asTool.metadata is attached to outer tool:end.metadata", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "topic" }) },
              },
            ],
            usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
          }),
        ),
      )
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-2",
            content: "child-output",
            usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
          }),
        ),
      )
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-3"));

    const child = new Agent({
      name: "child",
      description: "sub",
      asTool: {
        metadata: (result, input) => ({
          topic: (input as { input: string }).input,
          tokens: result.usage.total_tokens,
          stopReason: result.stopReason,
        }),
      },
    });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    let toolEnd: { metadata?: Record<string, unknown> } | undefined;
    for await (const ev of parent.run("go")) {
      if (ev.type === "tool:end" && ev.toolName === "child") {
        toolEnd = ev as never;
      }
    }

    expect(toolEnd?.metadata).toBeTypeOf("object");
    expect(toolEnd?.metadata?.topic).toBe("topic");
    expect(toolEnd?.metadata?.tokens).toBe(10);
    expect(toolEnd?.metadata?.stopReason).toBe("done");
  });

  test("asTool.metadata is silently ignored on top-level run", async () => {
    fetchSpy.mockResolvedValueOnce(mockOkSse("hi", "gen-1"));

    const spy = vi.fn(() => ({ should: "not be invoked" }));
    const agent = new Agent({
      name: "a",
      description: "d",
      asTool: { metadata: spy },
    });

    const result = await agent.run("hello");
    expect(result.stopReason).toBe("done");
    expect(spy).not.toHaveBeenCalled();
  });

  test("asTool.metadata receives Result on error stop reason", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "child", arguments: JSON.stringify({ input: "x" }) },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 400, message: "bad request" } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(mockOkSse("parent-final", "gen-3"));

    const child = new Agent({
      name: "child",
      description: "sub",
      asTool: {
        metadata: (result) => ({
          stopReason: result.stopReason,
          sawError: result.error !== undefined,
        }),
      },
      retry: { maxAttempts: 1 },
    });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });

    let toolEnd: { error?: string; metadata?: Record<string, unknown> } | undefined;
    for await (const ev of parent.run("go")) {
      if (ev.type === "tool:end" && ev.toolName === "child") {
        toolEnd = ev as never;
      }
    }

    expect(toolEnd?.error).toBeTypeOf("string");
    expect(toolEnd?.metadata?.stopReason).toBe("error");
    expect(toolEnd?.metadata?.sawError).toBe(true);
  });
});

describe("Agent — subagent display under concurrent parent runs", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("display.success captures the right Result when the same child Agent is shared across concurrent parent runs", async () => {
    // Regression: a single shared `lastResult` closure variable would race
    // here. Run two parent runs concurrently against the SAME child Agent
    // instance; assert each parent's tool:end display.content reflects its
    // own child output, not the sibling's.

    // Two distinct child outputs the parents should see:
    const childOutputs: Record<string, string> = {
      "parent-A": "AAA",
      "parent-B": "BBB",
    };

    // Route fetch by inspecting the request body: the parent first turn
    // emits a tool_call response; the child turn returns the per-parent
    // text; the parent final turn returns a closing message. We
    // discriminate parents via the user prompt embedded in the messages.
    fetchSpy.mockImplementation(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) ?? "{}") as {
        messages: { role: string; content: string | null; tool_calls?: unknown }[];
      };
      const userText = body.messages.find((m) => m.role === "user")?.content ?? "";

      // Discriminate parent A vs B by the per-parent suffix appearing
      // anywhere in the conversation messages. Parent A's prompt is
      // 'parent-A', child input is 'topic-A'.
      const isA = body.messages.some(
        (m) =>
          typeof m.content === "string" &&
          (m.content.includes("parent-A") || m.content.includes("topic-A")),
      );
      const parentKey = isA ? "parent-A" : "parent-B";

      const lastMsg = body.messages[body.messages.length - 1];
      const isToolReply = lastMsg?.role === "tool";
      const hasAssistantWithToolCalls = body.messages.some(
        (m) => m.role === "assistant" && m.tool_calls,
      );

      // Heuristic: if there's no assistant turn yet, this is either the
      // parent's first turn (asking for the tool) or the child's first
      // turn (asking for output). Distinguish by checking for the child's
      // user input "topic-A" / "topic-B".
      if (!hasAssistantWithToolCalls && !isToolReply) {
        const isChildTurn = userText.startsWith("topic-");
        if (isChildTurn) {
          // Child run: return its per-parent text.
          return mockOkSse(childOutputs[parentKey]!, `${parentKey}-child`);
        }
        // Parent first turn: emit tool_call to invoke 'child'.
        return sseOfChunks(
          mockCompletionChunks({
            id: `${parentKey}-parent-1`,
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: `${parentKey}-c1`,
                type: "function",
                function: {
                  name: "child",
                  arguments: JSON.stringify({ input: `topic-${parentKey.slice(-1)}` }),
                },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
      }

      // Parent final turn after the tool reply.
      return mockOkSse(`${parentKey}-final`, `${parentKey}-parent-2`);
    });

    // ONE shared child Agent instance — this is the whole point of the
    // test. Display.success captures the inner Result's text.
    const child = new Agent({
      name: "child",
      description: "sub",
      display: {
        success: (result) => ({ title: "done", content: result.content }),
      },
    });

    // Two parent agents (separate instances), but it doesn't matter —
    // they share the same `child` tool reference. Concurrent runs.
    const parentA = new Agent({ name: "parentA", description: "p", tools: [child] });
    const parentB = new Agent({ name: "parentB", description: "p", tools: [child] });

    const collect = async (
      run: AsyncIterable<{ type: string; toolName?: string; display?: { content?: unknown } }>,
    ) => {
      const out: { type: string; toolName?: string; display?: { content?: unknown } }[] = [];
      for await (const ev of run) out.push(ev);
      return out;
    };

    const [eventsA, eventsB] = await Promise.all([
      collect(parentA.run("parent-A")) as ReturnType<typeof collect>,
      collect(parentB.run("parent-B")) as ReturnType<typeof collect>,
    ]);

    const endA = eventsA.find((e) => e.type === "tool:end" && e.toolName === "child");
    const endB = eventsB.find((e) => e.type === "tool:end" && e.toolName === "child");

    expect(endA?.display?.content).toBe("AAA");
    expect(endB?.display?.content).toBe("BBB");
  });
});

describe("Agent — sub-agent input from structured arguments", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let childRequests: { messages: { role: string; content: unknown }[] }[];

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.OPENROUTER_API_KEY = "sk-test";
    childRequests = [];
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  // Parent calls the child once with `args` (as the raw tool-call arguments),
  // then answers. A request without `tools` is the child's.
  async function runParent(inputSchema: z.ZodType<any>, args: unknown) {
    fetchSpy.mockImplementation(async (_input: unknown, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string);
      if (!body.tools) {
        childRequests.push(body);
        return sseOfChunks(
          mockCompletionChunks({ id: "gen-c", finish_reason: "stop", content: "child done" }),
        );
      }
      if (body.messages.at(-1).role === "tool") {
        return sseOfChunks(
          mockCompletionChunks({ id: "gen-p2", finish_reason: "stop", content: "parent done" }),
        );
      }
      return sseOfChunks(
        mockCompletionChunks({
          id: "gen-p1",
          finish_reason: "tool_calls",
          tool_calls: [
            {
              id: "call-1",
              type: "function",
              function: { name: "child", arguments: JSON.stringify(args) },
            },
          ],
        }),
      );
    });
    const child = new Agent({ name: "child", description: "c", inputSchema });
    const parent = new Agent({ name: "parent", description: "p", tools: [child] });
    const events = [];
    for await (const ev of parent.run("go")) events.push(ev);
    return events;
  }

  test.each([
    [
      "topic+depth",
      z.object({ topic: z.string(), depth: z.number() }),
      { topic: "tides", depth: 2 },
    ],
    [
      "input+lang",
      z.object({ input: z.string(), lang: z.string() }),
      { input: "hola", lang: "es" },
    ],
  ])("a %s sub-agent gets its args as JSON", async (_n, inputSchema, args) => {
    await runParent(inputSchema, args);
    expect(childRequests[0]?.messages.at(-1)).toEqual({
      role: "user",
      content: JSON.stringify(args),
    });
  });

  test("a z.string() sub-agent gets the bare string", async () => {
    await runParent(z.string(), "tides");
    expect(childRequests[0]?.messages.at(-1)?.content).toBe("tides");
  });

  test("sub-agent args that serialize to nothing are a tool error", async () => {
    const events = await runParent(
      z.object({}).transform(() => undefined),
      {},
    );
    expect((events.find((e: any) => e.type === "tool:end") as any).error).toBe(
      "sub-agent input is empty",
    );
    expect(childRequests).toHaveLength(0);
  });
});

describe("Agent — session lock across agents", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });
  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  const okChunks = () => [
    {
      id: "g",
      object: "chat.completion.chunk",
      created: 1,
      model: "m",
      choices: [{ finish_reason: "stop", native_finish_reason: "stop", delta: { content: "ok" } }],
    },
    {
      id: "g",
      object: "chat.completion.chunk",
      created: 1,
      model: "m",
      choices: [],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    },
  ];

  function agentWith(sessionStore: InMemorySessionStore, gate?: Promise<void>, fail = false) {
    const openrouter = {
      chat: {
        createStream: () =>
          (async function* () {
            if (gate) await gate;
            if (fail) throw new OpenRouterError({ code: 400, message: "bad" });
            yield* okChunks();
          })(),
      },
      embeddings: { create: () => Promise.resolve({}) },
      audio: { transcriptions: { create: () => Promise.resolve({}) } },
    } as unknown as OpenRouterClient;
    return new Agent({ name: "a", description: "d", sessionStore, openrouter });
  }

  test("agents sharing a store share the session lock, and it is released when the run fails", async () => {
    const store = new InMemorySessionStore();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const a = agentWith(store, gate, true);
    const b = agentWith(store);
    const runA = a.run("x", { sessionId: "s" });
    expect(() => b.run("y", { sessionId: "s" })).toThrow(SessionBusyError);
    release();
    expect((await runA).stopReason).toBe("error");
    expect((await b.run("y", { sessionId: "s" })).stopReason).toBe("done");
  });

  test("agents on different stores don't share a lock", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const a = agentWith(new InMemorySessionStore(), gate);
    const b = agentWith(new InMemorySessionStore());
    const runA = a.run("x", { sessionId: "s" });
    let runB: ReturnType<Agent["run"]> | undefined;
    expect(() => {
      runB = b.run("y", { sessionId: "s" });
    }).not.toThrow();
    release();
    await Promise.all([runA, runB]);
  });
});
