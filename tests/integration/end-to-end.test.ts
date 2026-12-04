import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { Agent, OpenRouterClient, Tool } from "../../src/index.js";
import type { AgentEvent } from "../../src/index.js";
import { mockCompletionChunks, sseOfChunks } from "../fixtures/completions.js";

function completionWithToolCall(id: string, name: string, args: Record<string, unknown>): Response {
  return sseOfChunks(
    mockCompletionChunks({
      id,
      finish_reason: "tool_calls",
      tool_calls: [
        {
          id: "tc-" + id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    }),
  );
}

function completionText(id: string, text: string): Response {
  return sseOfChunks(
    mockCompletionChunks({
      id,
      content: text,
      usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
    }),
  );
}

describe("end-to-end", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.OPENROUTER_API_KEY = "sk-e2e";
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("Agent invokes a custom Tool, feeds result back, and returns synthesis", async () => {
    fetchSpy
      .mockResolvedValueOnce(completionWithToolCall("gen-1", "lookup", { key: "X" }))
      .mockResolvedValueOnce(completionText("gen-2", "value for X is 42"));

    const lookup = new Tool({
      name: "lookup",
      description: "Returns the value for a key",
      inputSchema: z.object({ key: z.string() }),
      execute: async (args) => ({ content: `${args.key}=42`, metadata: { source: "mock" } }),
    });

    const agent = new Agent({
      name: "researcher",
      description: "Looks things up",
      systemPrompt: "Answer questions using the lookup tool.",
      tools: [lookup],
    });

    const events: AgentEvent[] = [];
    for await (const ev of agent.run("what is X?")) {
      events.push(ev);
    }

    const end = events.find((e) => e.type === "agent:end");
    if (end?.type !== "agent:end") throw new Error("no agent:end event");

    expect(end.result.content).toBe("value for X is 42");
    expect(end.result.stopReason).toBe("done");
    expect(end.result.generationIds).toEqual(["gen-1", "gen-2"]);
    expect(end.result.usage.total_tokens).toBe(33);

    const toolStart = events.find((e) => e.type === "tool:start");
    const toolEnd = events.find((e) => e.type === "tool:end");
    expect(toolStart).toBeDefined();
    if (toolEnd?.type !== "tool:end") throw new Error("missing tool:end");
    expect("error" in toolEnd).toBe(false);

    // Second HTTP call should include the tool result fed back to the model.
    const secondBody = JSON.parse(fetchSpy.mock.calls[1]![1]!.body as string);
    const toolMsg = (secondBody.messages as { role: string; content: string }[]).find(
      (m) => m.role === "tool",
    );
    expect(toolMsg?.content).toBe("X=42");
  });
});

describe("session_id", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.OPENROUTER_API_KEY = "sk-e2e";
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  const bodies = (): { session_id?: string }[] =>
    fetchSpy.mock.calls.map(([, init]: any) => JSON.parse(init.body));

  test("sends the run's sessionId on every request, including deps.complete", async () => {
    const ask = new Tool({
      name: "ask",
      description: "a",
      inputSchema: z.object({}),
      execute: async (_a, deps) =>
        (await deps.complete([{ role: "user", content: "q" }])).content ?? "",
    });
    fetchSpy
      .mockResolvedValueOnce(completionWithToolCall("gen-1", "ask", {}))
      .mockResolvedValueOnce(completionText("gen-2", "inner"))
      .mockResolvedValueOnce(completionText("gen-3", "done"));
    await new Agent({ name: "a", description: "d", tools: [ask] }).run("hi", { sessionId: "abc" });
    expect(bodies().map((b) => b.session_id)).toEqual(["abc", "abc", "abc"]);
  });

  test("the client's chat default, the agent's client and the run's client override it, in that order", async () => {
    fetchSpy.mockImplementation(() => Promise.resolve(completionText("g", "ok")));
    const openrouter = new OpenRouterClient({ chat: { session_id: "x" } });
    await new Agent({ name: "a", description: "d", openrouter }).run("hi", { sessionId: "abc" });
    await new Agent({ name: "a", description: "d", openrouter, client: { session_id: "y" } }).run(
      "hi",
      { sessionId: "abc" },
    );
    await new Agent({ name: "a", description: "d" }).run("hi", {
      sessionId: "abc",
      client: { session_id: "z" },
    });
    expect(bodies().map((b) => b.session_id)).toEqual(["x", "y", "z"]);
  });

  test("deps.complete's client session_id wins for that call", async () => {
    const ask = new Tool({
      name: "ask",
      description: "a",
      inputSchema: z.object({}),
      execute: async (_a, deps) =>
        (await deps.complete([{ role: "user", content: "q" }], { client: { session_id: "w" } }))
          .content ?? "",
    });
    fetchSpy
      .mockResolvedValueOnce(completionWithToolCall("gen-1", "ask", {}))
      .mockResolvedValueOnce(completionText("gen-2", "inner"))
      .mockResolvedValueOnce(completionText("gen-3", "done"));
    await new Agent({ name: "a", description: "d", tools: [ask] }).run("hi", { sessionId: "abc" });
    expect(bodies().map((b) => b.session_id)).toEqual(["abc", "w", "abc"]);
  });

  test("no sessionId sends the runId", async () => {
    fetchSpy.mockResolvedValueOnce(completionText("g", "ok"));
    const r = await new Agent({ name: "a", description: "d" }).run("hi");
    expect(bodies()[0]?.session_id).toBe(r.runId);
  });

  test("a 256-character sessionId is sent; 257 or 300 characters send the runId and never the id", async () => {
    fetchSpy.mockImplementation(() => Promise.resolve(completionText("g", "ok")));
    const agent = new Agent({ name: "a", description: "d" });
    const s256 = "a".repeat(256),
      s257 = "b".repeat(257),
      s300 = "c".repeat(300);
    await agent.run("hi", { sessionId: s256 });
    const r257 = await agent.run("hi", { sessionId: s257 });
    const r300 = await agent.run("hi", { sessionId: s300 });
    expect(bodies().map((b) => b.session_id)).toEqual([s256, r257.runId, r300.runId]);
    const raw = fetchSpy.mock.calls.map(([, init]: any) => init.body as string).join("");
    expect(raw.includes(s257)).toBe(false);
    expect(raw.includes(s300)).toBe(false);
  });
});
