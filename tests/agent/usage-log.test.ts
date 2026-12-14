import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { Agent } from "../../src/agent/Agent.js";
import { OpenRouterClient } from "../../src/openrouter/index.js";
import type { DecisionsRequest, DecisionsResponse } from "../../src/openrouter/index.js";
import { Tool } from "../../src/tool/index.js";
import { z } from "zod";
import { flattenUsageLog } from "../../src/lib/index.js";
import { mockChunkStream, mockCompletionChunks } from "../fixtures/completions.js";
import type { Usage } from "../../src/types/index.js";

describe("usageLog — turn entries", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  test("a single-turn run appends one 'turn' entry whose usage equals turnUsage", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    vi.spyOn(client.chat, "createStream").mockImplementation(async function* () {
      yield {
        id: "gen_1",
        choices: [{ delta: { content: "hi" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      } as any;
    });

    const agent = new Agent({
      name: "test",
      description: "t",
      systemPrompt: "s",
      client: { model: "x" },
      openrouter: client,
    });

    const result = await agent.run("hi");
    expect(result.usageLog).toHaveLength(1);
    expect(result.usageLog[0]).toMatchObject({
      source: "turn",
      runId: result.runId,
      generationId: "gen_1",
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    });
    expect(result.usageLog[0]?.toolUseId).toBeUndefined();
    expect(result.usage.total_tokens).toBe(14);
  });
});

describe("usageLog — tool entries", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  test("deps.chat from a tool appends a 'tool' entry attributed to the calling tool", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    let mainTurn = 0;
    vi.spyOn(client.chat, "createStream").mockImplementation(async function* (req: any) {
      mainTurn++;
      if (mainTurn === 1) {
        yield {
          id: `gen_${mainTurn}`,
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "tu_x",
                    type: "function",
                    function: { name: "echo", arguments: "{}" },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        } as any;
        return;
      }
      if (mainTurn === 2) {
        yield {
          id: `gen_${mainTurn}`,
          choices: [{ delta: { content: "side" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
        } as any;
        return;
      }
      yield {
        id: `gen_${mainTurn}`,
        choices: [{ delta: { content: "done" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
      } as any;
    });

    const echo = new Tool({
      name: "echo",
      description: "echo",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        const sub = await deps.chat([{ role: "user", content: "x" }]);
        return sub.content ?? "";
      },
    });

    const agent = new Agent({
      name: "test",
      description: "t",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [echo],
      openrouter: client,
    });

    const result = await agent.run("hi");

    const turns = result.usageLog.filter((e) => e.source === "turn");
    const tools = result.usageLog.filter((e) => e.source === "tool");
    expect(turns).toHaveLength(2); // turn 1 + turn 2 from main loop
    expect(tools).toHaveLength(1); // one deps.chat from inside the tool
    expect(tools[0]).toMatchObject({
      source: "tool",
      runId: result.runId,
      toolUseId: "tu_x",
      toolName: "echo",
      usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
    });
    // 8 (turn 1) + 9 (deps.chat) + 5 (turn 2) = 22
    expect(result.usage.total_tokens).toBe(22);
  });
});

describe("usageLog — agent entries", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  test("subagent invocation appends a single 'agent' entry summarizing inner usage", async () => {
    const innerClient = new OpenRouterClient({ apiKey: "test" });
    vi.spyOn(innerClient.chat, "createStream").mockImplementation(async function* () {
      yield {
        id: "gen_inner",
        choices: [{ delta: { content: "inner" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 11, completion_tokens: 22, total_tokens: 33 },
      } as any;
    });
    const inner = new Agent({
      name: "inner",
      description: "inner",
      systemPrompt: "s",
      client: { model: "x" },
      openrouter: innerClient,
    });

    const outerClient = new OpenRouterClient({ apiKey: "test" });
    let outerTurn = 0;
    vi.spyOn(outerClient.chat, "createStream").mockImplementation(async function* () {
      outerTurn++;
      if (outerTurn === 1) {
        yield {
          id: "gen_outer_1",
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "tu_y",
                    type: "function",
                    function: { name: "inner", arguments: '{"input":"hi"}' },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        } as any;
        return;
      }
      yield {
        id: "gen_outer_2",
        choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      } as any;
    });

    const outer = new Agent({
      name: "outer",
      description: "outer",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [inner],
      openrouter: outerClient,
    });

    const result = await outer.run("go");

    const agentEntries = result.usageLog.filter((e) => e.source === "agent");
    expect(agentEntries).toHaveLength(1);
    expect(agentEntries[0]).toMatchObject({
      source: "agent",
      toolUseId: "tu_y",
      toolName: "inner",
      parentRunId: result.runId,
      usage: { prompt_tokens: 11, completion_tokens: 22, total_tokens: 33 },
    });
    // outer turn 1 (2) + agent rollup (33) + outer turn 2 (2) = 37
    expect(result.usage.total_tokens).toBe(37);
  });
});

describe("usageLog — embed entries", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  test("deps.embed from a tool appends an 'embed' entry attributed to the calling tool", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    let mainTurn = 0;
    vi.spyOn(client.chat, "createStream").mockImplementation(async function* () {
      mainTurn++;
      if (mainTurn === 1) {
        yield {
          id: "gen_e1",
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "tu_e",
                    type: "function",
                    function: { name: "vec", arguments: "{}" },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        } as any;
        return;
      }
      yield {
        id: "gen_e2",
        choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      } as any;
    });
    vi.spyOn(client.embeddings, "create").mockResolvedValue({
      id: "embed_1",
      object: "list",
      model: "openai/text-embedding-3-small",
      data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
      usage: { prompt_tokens: 9, total_tokens: 9, cost: 0.0001 },
    } as any);

    const vec = new Tool({
      name: "vec",
      description: "vec",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        await deps.embed({ input: "hi" });
        return "done";
      },
    });

    const agent = new Agent({
      name: "test",
      description: "t",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [vec],
      openrouter: client,
    });

    const result = await agent.run("go");
    const embeds = result.usageLog.filter((e) => e.source === "embed");
    expect(embeds).toHaveLength(1);
    expect(embeds[0]).toMatchObject({
      source: "embed",
      toolUseId: "tu_e",
      toolName: "vec",
      embeddingModel: "openai/text-embedding-3-small",
      usage: { prompt_tokens: 9, completion_tokens: 0, total_tokens: 9, cost: 0.0001 },
    });
    // 2 (turn 1) + 9 (embed) + 2 (turn 2) = 13
    expect(result.usage.total_tokens).toBe(13);
  });
});

describe("usageLog — decide entries", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  const toolCall = (id: string, name: string, args = "{}") =>
    ({
      id: `gen_${id}`,
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args } }],
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }) as any;
  const text = (id: string) =>
    ({
      id: `gen_${id}`,
      choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }) as any;
  const streamOf = (chunk: any) =>
    async function* () {
      yield chunk;
    };
  const request: DecisionsRequest = {
    state: "Checkout shows a blank page.",
    questions: { ok: { type: "noul", instructions: "Is this a bug report?" } },
  };

  test("deps.decide from a tool appends a 'decide' entry attributed to the calling tool", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    vi.spyOn(client.chat, "createStream")
      .mockImplementationOnce(streamOf(toolCall("tu_d", "judge")))
      .mockImplementationOnce(streamOf(text("d2")));
    const cost_details = {
      upstream_inference_prompt_cost: 0.0001,
      upstream_inference_completions_cost: 0.00005,
    };
    const create = vi.spyOn(client.decisions, "create").mockResolvedValue({
      id: "gen-dec-1",
      model: "typesafe/jev-1.14-20261014",
      provider: "Typesafe",
      answers: { ok: { type: "noul", noul: 0.9 } },
      usage: {
        input_tokens: 40,
        output_tokens: 3,
        cost: 0.0002,
        cost_details,
        input_tokens_details: { cached_tokens: 8 },
        is_byok: true,
      },
    });
    const judge = new Tool({
      name: "judge",
      description: "judge",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        await deps.decide(request);
        return "done";
      },
    });
    const agent = new Agent({
      name: "test",
      description: "t",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [judge],
      openrouter: client,
    });

    const result = await agent.run("go");
    const decides = result.usageLog.filter((e) => e.source === "decide");
    expect(decides).toHaveLength(1);
    expect(decides[0]).toEqual({
      source: "decide",
      runId: result.runId,
      parentRunId: undefined,
      generationId: "gen-dec-1",
      toolUseId: "tu_d",
      toolName: "judge",
      model: "typesafe/jev-1.14-20261014",
      provider: "Typesafe",
      decisionModel: "typesafe/jev-1.14-20261014",
      usage: {
        prompt_tokens: 40,
        completion_tokens: 3,
        total_tokens: 43,
        cost: 0.0002,
        cost_details,
        prompt_tokens_details: { cached_tokens: 8 },
        is_byok: true,
      },
    });
    // 2 (turn 1) + 43 (decide) + 2 (turn 2) = 47
    expect(result.usage.total_tokens).toBe(47);
    expect(result.usage.prompt_tokens_details?.cached_tokens).toBe(8);
    expect(result.usage.is_byok).toBeUndefined();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0]).toBe(request);
  });

  test("deps.decide with no usage in the response leaves no entry and returns the response", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    vi.spyOn(client.chat, "createStream")
      .mockImplementationOnce(streamOf(toolCall("tu_d", "judge")))
      .mockImplementationOnce(streamOf(text("d2")));
    const body = {
      id: "gen-dec-2",
      model: "m",
      answers: { ok: { type: "noul", noul: 1 } },
    } as unknown as DecisionsResponse;
    vi.spyOn(client.decisions, "create").mockResolvedValue(body);
    const judge = new Tool({
      name: "judge",
      description: "judge",
      inputSchema: z.object({}),
      execute: async (_args, deps) => JSON.stringify(await deps.decide(request)),
    });
    const agent = new Agent({
      name: "test",
      description: "t",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [judge],
      openrouter: client,
    });

    const result = await agent.run("go");
    expect(result.usageLog.filter((e) => e.source === "decide")).toHaveLength(0);
    expect(result.messages.find((m) => m.role === "tool")?.content).toBe(JSON.stringify(body));
  });

  test("flattenUsageLog keeps a decide entry", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    vi.spyOn(client.chat, "createStream")
      .mockImplementationOnce(streamOf(toolCall("tu_c", "child", '{"input":"hi"}')))
      .mockImplementationOnce(streamOf(toolCall("tu_j", "judge")))
      .mockImplementationOnce(streamOf(text("c2")))
      .mockImplementationOnce(streamOf(text("p2")));
    vi.spyOn(client.decisions, "create").mockResolvedValue({
      id: "gen-dec-3",
      model: "m",
      answers: { ok: { type: "noul", noul: 0 } },
      usage: { input_tokens: 5, output_tokens: 1 },
    });
    const judge = new Tool({
      name: "judge",
      description: "judge",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        await deps.decide(request);
        return "done";
      },
    });
    const child = new Agent({
      name: "child",
      description: "c",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [judge],
      openrouter: client,
    });
    const parent = new Agent({
      name: "parent",
      description: "p",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [child],
      openrouter: client,
    });

    const result = await parent.run("go");
    const decides = flattenUsageLog(result).filter((e) => e.source === "decide");
    expect(decides).toHaveLength(1);
    expect(decides[0]!.parentRunId).toBe(result.runId);
    expect(result.usageLog.filter((e) => e.source === "decide")).toHaveLength(0);
  });
});

describe("flattenUsageLog", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  test("recurses subagent entries and replaces them with their inner leaves", async () => {
    const innerClient = new OpenRouterClient({ apiKey: "test" });
    vi.spyOn(innerClient.chat, "createStream").mockImplementation(async function* () {
      yield {
        id: "gen_inner",
        choices: [{ delta: { content: "x" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
      } as any;
    });
    const inner = new Agent({
      name: "inner",
      description: "d",
      systemPrompt: "s",
      client: { model: "x" },
      openrouter: innerClient,
    });

    const outerClient = new OpenRouterClient({ apiKey: "test" });
    let n = 0;
    vi.spyOn(outerClient.chat, "createStream").mockImplementation(async function* () {
      n++;
      if (n === 1) {
        yield {
          id: "gen_o1",
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "tu_z",
                    type: "function",
                    function: { name: "inner", arguments: '{"input":"hi"}' },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 },
        } as any;
        return;
      }
      yield {
        id: "gen_o2",
        choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 },
      } as any;
    });
    const outer = new Agent({
      name: "outer",
      description: "d",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [inner],
      openrouter: outerClient,
    });

    const result = await outer.run("go");
    const flat = flattenUsageLog(result);

    // Should be: outer turn 1, inner turn 1, outer turn 2 — no "agent" entry remains.
    expect(flat.map((e) => e.source)).toEqual(["turn", "turn", "turn"]);
    expect(flat[1]).toMatchObject({ source: "turn", usage: { total_tokens: 10 } });
    expect(flat.reduce((s, e) => s + e.usage.total_tokens, 0)).toBe(20);
  });
});

describe("usageLog — invariant", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });
  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  test("Result.usage equals sum of usageLog entry usages, field by field", async () => {
    const innerClient = new OpenRouterClient({ apiKey: "test" });
    vi.spyOn(innerClient.chat, "createStream").mockImplementation(async function* () {
      yield {
        id: "gen_i",
        choices: [{ delta: { content: "x" }, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 5,
          completion_tokens: 5,
          total_tokens: 10,
          cost: 0.001,
          completion_tokens_details: { reasoning_tokens: 1 },
        },
      } as any;
    });
    const inner = new Agent({
      name: "inner",
      description: "d",
      systemPrompt: "s",
      client: { model: "x" },
      openrouter: innerClient,
    });

    const outerClient = new OpenRouterClient({ apiKey: "test" });
    let n = 0;
    vi.spyOn(outerClient.chat, "createStream").mockImplementation(async function* () {
      n++;
      if (n === 1) {
        yield {
          id: "gen_o1",
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "tu_inv",
                    type: "function",
                    function: { name: "inner", arguments: '{"input":"hi"}' },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4, cost: 0.0005 },
        } as any;
        return;
      }
      yield {
        id: "gen_o2",
        choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6, cost: 0.0008 },
      } as any;
    });
    const outer = new Agent({
      name: "outer",
      description: "d",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [inner],
      openrouter: outerClient,
    });

    const result = await outer.run("go");

    const sum = (key: "prompt_tokens" | "completion_tokens" | "total_tokens" | "cost") =>
      result.usageLog.reduce((s, e) => s + ((e.usage as any)[key] ?? 0), 0);

    expect(result.usage.prompt_tokens).toBe(sum("prompt_tokens"));
    expect(result.usage.completion_tokens).toBe(sum("completion_tokens"));
    expect(result.usage.total_tokens).toBe(sum("total_tokens"));
    expect(result.usage.cost ?? 0).toBeCloseTo(sum("cost"));
    expect(result.usage.is_byok).toBeUndefined();
  });
});

describe("usageLog — partial-data preservation on errors", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });
  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  test("turn: usage chunk received before stream throws is recorded on Result.usage and usageLog", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    vi.spyOn(client.chat, "createStream").mockImplementation(async function* () {
      // One chunk carrying both content (crosses B2 — disables retry) and
      // usage. Then the stream errors before finish_reason arrives.
      yield {
        id: "gen_partial",
        choices: [{ delta: { content: "hi" }, finish_reason: null }],
        usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
      } as any;
      throw new Error("network died after usage chunk");
    });

    const agent = new Agent({
      name: "test",
      description: "t",
      systemPrompt: "s",
      client: { model: "x" },
      openrouter: client,
    });

    const result = await agent.run("hi");

    expect(result.stopReason).toBe("error");
    const turns = result.usageLog.filter((e) => e.source === "turn");
    expect(turns).toHaveLength(1);
    expect(turns[0]!.usage).toMatchObject({
      prompt_tokens: 7,
      completion_tokens: 3,
      total_tokens: 10,
    });
    expect(result.usage.total_tokens).toBe(10);
  });

  test("deps.chat: usage chunk received before inner stream throws is recorded as a tool entry", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    let mainTurn = 0;
    vi.spyOn(client.chat, "createStream").mockImplementation(async function* () {
      mainTurn++;
      if (mainTurn === 1) {
        yield {
          id: "gen_outer",
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "tu_p",
                    type: "function",
                    function: { name: "echo", arguments: "{}" },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        } as any;
        return;
      }
      if (mainTurn === 2) {
        // The inner deps.chat call. Yield a usage chunk, then throw.
        yield {
          id: "gen_inner",
          choices: [{ delta: { content: "" }, finish_reason: null }],
          usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
        } as any;
        throw new Error("inner stream died");
      }
      yield {
        id: "gen_final",
        choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      } as any;
    });

    const echo = new Tool({
      name: "echo",
      description: "echo",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        try {
          await deps.chat([{ role: "user", content: "x" }]);
        } catch {
          // swallow — test asserts the partial usage was still recorded
        }
        return "done";
      },
    });

    const agent = new Agent({
      name: "test",
      description: "t",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [echo],
      openrouter: client,
    });

    const result = await agent.run("go");

    const tools = result.usageLog.filter((e) => e.source === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({
      source: "tool",
      toolUseId: "tu_p",
      toolName: "echo",
      usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
    });
    // 2 (turn 1) + 12 (deps.chat partial) + 2 (turn 3) = 16
    expect(result.usage.total_tokens).toBe(16);
  });

  test("deps.embed: response without usage does not crash and pushes no entry", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    let mainTurn = 0;
    vi.spyOn(client.chat, "createStream").mockImplementation(async function* () {
      mainTurn++;
      if (mainTurn === 1) {
        yield {
          id: "gen_e1",
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "tu_g",
                    type: "function",
                    function: { name: "vec", arguments: "{}" },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        } as any;
        return;
      }
      yield {
        id: "gen_e2",
        choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      } as any;
    });
    // Malformed embed response: no `usage` field.
    vi.spyOn(client.embeddings, "create").mockResolvedValue({
      id: "embed_x",
      object: "list",
      model: "openai/text-embedding-3-small",
      data: [{ object: "embedding", index: 0, embedding: [0.1] }],
    } as any);

    const vec = new Tool({
      name: "vec",
      description: "vec",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        await deps.embed({ input: "hi" });
        return "done";
      },
    });

    const agent = new Agent({
      name: "test",
      description: "t",
      systemPrompt: "s",
      client: { model: "x" },
      tools: [vec],
      openrouter: client,
    });

    const result = await agent.run("go");

    expect(result.stopReason).toBe("done");
    const embeds = result.usageLog.filter((e) => e.source === "embed");
    expect(embeds).toHaveLength(0);
    // Only the two turn entries contribute.
    expect(result.usage.total_tokens).toBe(4);

    // The tool must have completed successfully — the missing-usage response
    // is a defective response, not a tool error. The model sees "done", not an
    // "Error: Cannot read properties of undefined" leak.
    const toolMsg = result.messages.find((m) => m.role === "tool");
    expect(toolMsg?.content).toBe("done");
  });
});

describe("usageLog — null cost fields", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });
  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  test("a null cost_details and null cost fields pass through on the entry and are skipped in the total", async () => {
    const first: Usage = {
      prompt_tokens: 1,
      completion_tokens: 1,
      total_tokens: 2,
      cost_details: null,
    };
    const second: Usage = {
      prompt_tokens: 1,
      completion_tokens: 1,
      total_tokens: 2,
      cost_details: {
        upstream_inference_cost: null,
        server_tool_cost: null,
        upstream_inference_prompt_cost: 0,
        upstream_inference_completions_cost: 0.002,
      },
    };
    const client = new OpenRouterClient({ apiKey: "test" });
    vi.spyOn(client.chat, "createStream")
      .mockImplementationOnce(() =>
        mockChunkStream(
          mockCompletionChunks({
            content: null,
            finish_reason: "tool_calls",
            tool_calls: [
              { id: "c1", type: "function", function: { name: "noop", arguments: "{}" } },
            ],
            usage: first,
          }),
        ),
      )
      .mockImplementationOnce(() =>
        mockChunkStream(mockCompletionChunks({ content: "ok", usage: second })),
      );
    const noop = new Tool({
      name: "noop",
      description: "n",
      inputSchema: z.object({}),
      execute: async () => "ok",
    });
    const result = await new Agent({
      name: "a",
      description: "d",
      tools: [noop],
      openrouter: client,
    }).run("go");
    expect(result.usageLog[0]!.usage.cost_details).toBeNull();
    expect(result.usageLog[1]!.usage.cost_details).toEqual(second.cost_details);
    expect(result.usage.cost_details).toEqual({
      upstream_inference_prompt_cost: 0,
      upstream_inference_completions_cost: 0.002,
    });
  });
});

describe("usageLog — served model and provider", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-test";
  });

  afterEach(() => {
    delete process.env.OPENROUTER_API_KEY;
  });

  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };

  test("turn and deps.chat entries log the model and provider from the response", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    const requested: (string | undefined)[] = [];
    let call = 0;
    vi.spyOn(client.chat, "createStream").mockImplementation(async function* (req: any) {
      call++;
      requested.push(req.model);
      if (call === 1) {
        yield {
          id: "gen_1",
          model: "openai/gpt-5.2-20261201",
          provider: "OpenAI",
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "tu_1",
                    type: "function",
                    function: { name: "ask", arguments: "{}" },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage,
        } as any;
        return;
      }
      if (call === 2) {
        yield {
          id: "gen_2",
          model: "anthropic/claude-haiku-4.5",
          provider: "Anthropic",
          choices: [{ delta: { content: "side" }, finish_reason: "stop" }],
          usage,
        } as any;
        return;
      }
      yield {
        id: "gen_3",
        model: "openai/gpt-5.2-20261201",
        provider: "OpenAI",
        choices: [{ delta: { content: "done" }, finish_reason: "stop" }],
        usage,
      } as any;
    });

    const ask = new Tool({
      name: "ask",
      description: "ask",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        const sub = await deps.chat([{ role: "user", content: "x" }], {
          client: { model: "~anthropic/claude-haiku-latest" },
        });
        return sub.content ?? "";
      },
    });

    const agent = new Agent({
      name: "test",
      description: "t",
      systemPrompt: "s",
      client: { model: "~openai/gpt-latest" },
      tools: [ask],
      openrouter: client,
    });

    const result = await agent.run("hi");
    expect(requested[1]).toBe("~anthropic/claude-haiku-latest");
    expect(result.usageLog.map((e) => [e.source, e.model, e.provider])).toEqual([
      ["turn", "openai/gpt-5.2-20261201", "OpenAI"],
      ["tool", "anthropic/claude-haiku-4.5", "Anthropic"],
      ["turn", "openai/gpt-5.2-20261201", "OpenAI"],
    ]);
  });

  test("a response without a model falls back to the requested one", async () => {
    const client = new OpenRouterClient({ apiKey: "test" });
    let call = 0;
    vi.spyOn(client.chat, "createStream").mockImplementation(async function* () {
      call++;
      if (call === 1) {
        yield {
          id: "gen_1",
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "tu_1",
                    type: "function",
                    function: { name: "ask", arguments: "{}" },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage,
        } as any;
        return;
      }
      yield {
        id: `gen_${call}`,
        choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
        usage,
      } as any;
    });

    const ask = new Tool({
      name: "ask",
      description: "ask",
      inputSchema: z.object({}),
      execute: async (_args, deps) => {
        const sub = await deps.chat([{ role: "user", content: "x" }], {
          client: { model: "tool/model" },
        });
        return sub.content ?? "";
      },
    });

    const agent = new Agent({
      name: "test",
      description: "t",
      systemPrompt: "s",
      client: { model: "agent/model" },
      tools: [ask],
      openrouter: client,
    });

    const result = await agent.run("hi");
    expect(result.usageLog.map((e) => [e.source, e.model, e.provider])).toEqual([
      ["turn", "agent/model", undefined],
      ["tool", "tool/model", undefined],
      ["turn", "agent/model", undefined],
    ]);
  });
});
