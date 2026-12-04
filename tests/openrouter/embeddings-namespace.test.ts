import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { Transport } from "../../src/openrouter/transport.js";
import { EmbeddingsNamespace } from "../../src/openrouter/embeddings.js";
import { OpenRouterClient, OpenRouterError } from "../../src/openrouter/index.js";

describe("EmbeddingsNamespace.create", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("POSTs to /embeddings with the model and input", async () => {
    (globalThis.fetch as any).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "e1",
          object: "list",
          model: "openai/text-embedding-3-small",
          data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const transport = new Transport({ apiKey: "sk-test" });
    const ns = new EmbeddingsNamespace(transport);
    const res = await ns.create({ input: "hello" });

    const [url, init] = (globalThis.fetch as any).mock.calls[0];
    expect(url).toContain("/embeddings");
    const body = JSON.parse(init.body);
    expect(body.input).toBe("hello");
    expect(body.model).toBe("openai/text-embedding-3-small");
    expect(res.data[0]!.embedding).toEqual([0.1, 0.2]);
  });

  test("sends every request field and fills defaults per field", async () => {
    (globalThis.fetch as any).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "e1",
          object: "list",
          model: "m",
          data: [],
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }),
        { status: 200 },
      ),
    );
    const ns = new EmbeddingsNamespace(new Transport({ apiKey: "sk-test" }), {
      model: "m-default",
      dimensions: 256,
    });
    await ns.create({
      input: "x",
      provider: { order: ["openai"] },
      session_id: "s",
      dimensions: undefined,
    });
    const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
    expect(body).toMatchObject({
      input: "x",
      provider: { order: ["openai"] },
      session_id: "s",
      model: "m-default",
      dimensions: 256,
    });
  });

  test("client default model is used when request omits model", async () => {
    (globalThis.fetch as any).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "e1",
          object: "list",
          model: "qwen/qwen3-embedding-8b",
          data: [],
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const transport = new Transport({ apiKey: "sk-test" });
    const ns = new EmbeddingsNamespace(transport, { model: "qwen/qwen3-embedding-8b" });
    await ns.create({ input: "hi" });

    const [, init] = (globalThis.fetch as any).mock.calls[0];
    expect(JSON.parse(init.body).model).toBe("qwen/qwen3-embedding-8b");
  });

  test("request.model wins over client default and hardcoded fallback", async () => {
    (globalThis.fetch as any).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "e1",
          object: "list",
          model: "voyage-3",
          data: [],
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const transport = new Transport({ apiKey: "sk-test" });
    const ns = new EmbeddingsNamespace(transport, { model: "qwen/qwen3-embedding-8b" });
    await ns.create({ input: "hi", model: "voyage-3" });

    const [, init] = (globalThis.fetch as any).mock.calls[0];
    expect(JSON.parse(init.body).model).toBe("voyage-3");
  });

  test("non-2xx surfaces OpenRouterError with code/message/body", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "bad model", metadata: { x: 1 } } }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const transport = new Transport({ apiKey: "sk-test" });
    const ns = new EmbeddingsNamespace(transport);
    await expect(ns.create({ input: "hi" })).rejects.toSatisfy((e: unknown) => {
      const err = e as OpenRouterError;
      return (
        err instanceof OpenRouterError &&
        err.code === 400 &&
        err.message === "bad model" &&
        err.metadata?.x === 1
      );
    });
  });

  test("forwards optional fields (dimensions, encoding_format, input_type, user)", async () => {
    (globalThis.fetch as any).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "e1",
          object: "list",
          model: "m",
          data: [],
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const transport = new Transport({ apiKey: "sk-test" });
    const ns = new EmbeddingsNamespace(transport);
    await ns.create({
      input: "hi",
      model: "m",
      dimensions: 1536,
      encoding_format: "base64",
      input_type: "search_document",
      user: "u-1",
    });

    const [, init] = (globalThis.fetch as any).mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.dimensions).toBe(1536);
    expect(body.encoding_format).toBe("base64");
    expect(body.input_type).toBe("search_document");
    expect(body.user).toBe("u-1");
  });
});

const OK_BODY = {
  id: "embd-1",
  object: "list" as const,
  model: "qwen/qwen3-embedding-8b",
  data: [{ object: "embedding" as const, index: 0, embedding: [0.1, 0.2] }],
  usage: { prompt_tokens: 1, total_tokens: 1 },
};

function okResponse(body: unknown = OK_BODY, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("OpenRouterClient.embeddings — body assembly", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });
  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("uses client embeddings.model when request omits model", async () => {
    fetchSpy.mockResolvedValue(okResponse());
    const client = new OpenRouterClient({
      apiKey: "sk-test",
      embeddings: { model: "client-default" },
    });
    await client.embeddings.create({ input: "hi" });
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string).model).toBe("client-default");
  });

  test("array input is index-aligned", async () => {
    fetchSpy.mockResolvedValue(
      okResponse({
        ...OK_BODY,
        data: [
          { object: "embedding", index: 0, embedding: [1] },
          { object: "embedding", index: 1, embedding: [2] },
          { object: "embedding", index: 2, embedding: [3] },
        ],
      }),
    );
    const client = new OpenRouterClient({ apiKey: "sk-test" });
    const res = await client.embeddings.create({ model: "m", input: ["a", "b", "c"] });
    expect(res.data.map((d) => d.index)).toEqual([0, 1, 2]);
  });

  test("only sends optional fields when set", async () => {
    fetchSpy.mockResolvedValue(okResponse());
    const client = new OpenRouterClient({ apiKey: "sk-test" });
    await client.embeddings.create({ model: "m", input: "hi" });
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string);
    expect(sent).toEqual({ model: "m", input: "hi" });
  });
});

describe("OpenRouterClient.embeddings — cancellation", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });
  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("aborted signal → AbortError", async () => {
    fetchSpy.mockImplementation(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return okResponse();
    });
    const ac = new AbortController();
    ac.abort();
    await expect(
      new OpenRouterClient({ apiKey: "sk-test" }).embeddings.create(
        { model: "m", input: "hi" },
        ac.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("OpenRouterClient.embeddings — connection-level retry", () => {
  let originalFetch: typeof fetch;
  beforeEach(() => {
    originalFetch = global.fetch;
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  test("retries 503 once and resolves on the second 200", async () => {
    let calls = 0;
    global.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1)
        return new Response(JSON.stringify({ error: { message: "down" } }), { status: 503 });
      return new Response(JSON.stringify(OK_BODY), { status: 200 });
    }) as unknown as typeof fetch;
    const client = new OpenRouterClient({
      apiKey: "sk-test",
      retry: { maxAttempts: 3, initialDelayMs: 1, maxDelayMs: 5 },
    });
    const res = await client.embeddings.create({ model: "m", input: "hi" });
    expect(res.id).toBe("embd-1");
    expect(calls).toBe(2);
  });

  test("throws after exhausting maxAttempts on repeated 503", async () => {
    let calls = 0;
    global.fetch = vi.fn(async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { message: "down" } }), { status: 503 });
    }) as unknown as typeof fetch;
    const client = new OpenRouterClient({
      apiKey: "sk-test",
      retry: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 5 },
    });
    await expect(client.embeddings.create({ model: "m", input: "hi" })).rejects.toSatisfy(
      (e: unknown) => e instanceof OpenRouterError && e.code === 503,
    );
    expect(calls).toBe(2);
  });
});

describe("OpenRouterClient.embeddings — headers and logging", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });
  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("sends Authorization, Content-Type, HTTP-Referer, X-OpenRouter-Title", async () => {
    fetchSpy.mockResolvedValue(okResponse());
    const client = new OpenRouterClient({
      apiKey: "sk-test",
      referer: "https://example.com",
      title: "My App",
    });
    await client.embeddings.create({ model: "m", input: "hi" });
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/embeddings");
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer sk-test");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["HTTP-Referer"]).toBe("https://example.com");
    expect(headers["X-OpenRouter-Title"]).toBe("My App");
  });

  test("OPENROUTER_DEBUG → stdout contains [openrouter:embed] response:; 4xx → stderr [openrouter:embed] error response:", async () => {
    const prev = process.env.OPENROUTER_DEBUG;
    process.env.OPENROUTER_DEBUG = "1";
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      fetchSpy.mockResolvedValue(okResponse());
      const client = new OpenRouterClient({ apiKey: "sk-test" });
      await client.embeddings.create({ model: "m", input: "hi" });
      expect(
        logSpy.mock.calls.some((c) => String(c[0]).includes("[openrouter:embed] response:")),
      ).toBe(true);

      fetchSpy.mockResolvedValue(
        new Response(JSON.stringify({ error: { message: "bad" } }), { status: 400 }),
      );
      await expect(client.embeddings.create({ model: "m", input: "hi" })).rejects.toThrow();
      expect(
        errSpy.mock.calls.some((c) => String(c[0]).includes("[openrouter:embed] error response:")),
      ).toBe(true);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
      if (prev === undefined) delete process.env.OPENROUTER_DEBUG;
      else process.env.OPENROUTER_DEBUG = prev;
    }
  });
});
