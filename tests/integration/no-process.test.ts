import { describe, test, expect, vi, afterEach } from "vitest";
import { z } from "zod";
import { Agent, OpenRouterClient, OpenRouterError, Tool } from "../../src/index.js";
import { mockCompletionChunks, sseOfChunks } from "../fixtures/completions.js";

// Cloudflare Workers without `nodejs_compat` have no global `process`.
describe("without a global process", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("an agent run with a tool call does not throw", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        sseOfChunks(
          mockCompletionChunks({
            id: "gen-1",
            finish_reason: "tool_calls",
            tool_calls: [
              { id: "tc-1", type: "function", function: { name: "echo", arguments: "{}" } },
            ],
          }),
        ),
      )
      .mockResolvedValueOnce(sseOfChunks(mockCompletionChunks({ id: "gen-2", content: "ok" })));
    const openrouter = new OpenRouterClient({ apiKey: "sk-test" });
    const echo = new Tool({
      name: "echo",
      description: "Echo",
      inputSchema: z.object({}),
      execute: async () => "echoed",
    });
    const agent = new Agent({ name: "a", description: "a", tools: [echo], openrouter });

    vi.stubGlobal("process", undefined);
    const result = await agent.run("hi");

    expect(result.stopReason).toBe("done");
    expect(result.content).toBe("ok");
  });

  test("an error response surfaces as OpenRouterError", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 400, message: "bad" } }), { status: 400 }),
    );
    const client = new OpenRouterClient({ apiKey: "sk-test", retry: { maxAttempts: 1 } });

    vi.stubGlobal("process", undefined);
    await expect(
      client.chat.create({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toBeInstanceOf(OpenRouterError);
  });
});
