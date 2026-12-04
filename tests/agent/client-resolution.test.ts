import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { mockCompletionChunks, mockChunkStream } from "../fixtures/completions.js";

const load = async () => {
  vi.resetModules();
  return import("../../src/index.js");
};
const fake = (mod: any, text = "ok") => {
  const c = new mod.OpenRouterClient({ apiKey: "k", retry: { initialDelayMs: 0, maxDelayMs: 0 } });
  vi.spyOn(c.chat, "completeStream").mockImplementation(() =>
    mockChunkStream(mockCompletionChunks({ content: text })),
  );
  return c;
};

describe("client resolution", () => {
  let prev: string | undefined;
  beforeEach(() => {
    prev = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
  });
  afterEach(() => {
    if (prev !== undefined) process.env.OPENROUTER_API_KEY = prev;
    vi.restoreAllMocks();
  });

  test("new Agent needs no key; run() throws synchronously and leaves the session free", async () => {
    const m = await load();
    const agent = new m.Agent({ name: "a", description: "d" });
    expect(() => agent.run("hi", { sessionId: "s" })).toThrow(/OPENROUTER_API_KEY/);
    const res = await agent.run("hi", { sessionId: "s", openrouter: fake(m) });
    expect(res.stopReason).toBe("done");
  });

  test("an agent built before setOpenRouterClient uses the registered client", async () => {
    const m = await load();
    const agent = new m.Agent({ name: "a", description: "d" });
    const reg = fake(m, "from registry");
    m.setOpenRouterClient(reg);
    expect((await agent.run("hi")).content).toBe("from registry");
  });

  test("the run's client beats the agent's, which beats the registry", async () => {
    const m = await load();
    m.setOpenRouterClient(fake(m, "registry"));
    const agent = new m.Agent({ name: "a", description: "d", openrouter: fake(m, "agent") });
    expect((await agent.run("hi")).content).toBe("agent");
    expect((await agent.run("hi", { openrouter: fake(m, "run") })).content).toBe("run");
  });

  test("the client's retry policy reaches the run", async () => {
    const m = await load();
    const c = new m.OpenRouterClient({ apiKey: "k", retry: { maxAttempts: 1 } });
    const spy = vi.spyOn(c.chat, "completeStream").mockImplementation(() =>
      mockChunkStream([
        {
          id: "g",
          object: "chat.completion.chunk",
          created: 1,
          model: "m",
          choices: [],
          error: { code: 503, message: "busy" },
        } as any,
      ]),
    );
    const res = await new m.Agent({ name: "a", description: "d", openrouter: c }).run("hi");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.stopReason).toBe("error");
  });

  test("a run retry field set to undefined keeps the client's value", async () => {
    const m = await load();
    const c = new m.OpenRouterClient({ apiKey: "k", retry: { maxAttempts: 1 } });
    const spy = vi.spyOn(c.chat, "completeStream").mockImplementation(() =>
      mockChunkStream([
        {
          id: "g",
          object: "chat.completion.chunk",
          created: 1,
          model: "m",
          choices: [],
          error: { code: 503, message: "busy" },
        } as any,
      ]),
    );
    await new m.Agent({ name: "a", description: "d", openrouter: c }).run("hi", {
      retry: { maxAttempts: undefined },
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("a subagent uses the calling run's client", async () => {
    const m = await load();
    m.setOpenRouterClient(fake(m, "registry"));
    const tenant = new m.OpenRouterClient({ apiKey: "k" });
    let n = 0;
    const spy = vi.spyOn(tenant.chat, "completeStream").mockImplementation(() =>
      mockChunkStream(
        ++n === 1
          ? mockCompletionChunks({
              finish_reason: "tool_calls",
              tool_calls: [
                {
                  id: "c1",
                  type: "function",
                  function: { name: "inner", arguments: '{"input":"q"}' },
                },
              ],
            })
          : mockCompletionChunks({ content: n === 2 ? "inner answer" : "done" }),
      ),
    );
    const inner = new m.Agent({ name: "inner", description: "i" });
    const outer = new m.Agent({ name: "outer", description: "o", tools: [inner] });
    const res = await outer.run("go", { openrouter: tenant });
    expect(res.content).toBe("done");
    expect(spy).toHaveBeenCalledTimes(3);
  });

  test("a subagent built with its own client uses it", async () => {
    const m = await load();
    const own = fake(m, "own answer");
    const tenant = new m.OpenRouterClient({ apiKey: "k" });
    let n = 0;
    vi.spyOn(tenant.chat, "completeStream").mockImplementation(() =>
      mockChunkStream(
        ++n === 1
          ? mockCompletionChunks({
              finish_reason: "tool_calls",
              tool_calls: [
                {
                  id: "c1",
                  type: "function",
                  function: { name: "inner", arguments: '{"input":"q"}' },
                },
              ],
            })
          : mockCompletionChunks({ content: "done" }),
      ),
    );
    const inner = new m.Agent({ name: "inner", description: "i", openrouter: own });
    await new m.Agent({ name: "outer", description: "o", tools: [inner] }).run("go", {
      openrouter: tenant,
    });
    expect(own.chat.completeStream).toHaveBeenCalledTimes(1);
    expect(n).toBe(2);
  });
});
