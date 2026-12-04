import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { OpenRouterClient, OpenRouterError } from "../../src/openrouter/client.js";
import { resolveRetryConfig, createRetryBudget } from "../../src/openrouter/retry.js";

function sseResponse(body: string, status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(encoder.encode(body));
      ctrl.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function okSse(): Response {
  const body =
    `data: {"id":"gen-abc","object":"chat.completion.chunk","created":1704067200,"model":"anthropic/claude-haiku-4.5","choices":[{"index":0,"finish_reason":"stop","native_finish_reason":"stop","delta":{"role":"assistant","content":"hello"}}]}\n\n` +
    `data: {"id":"gen-abc","object":"chat.completion.chunk","created":1704067200,"model":"anthropic/claude-haiku-4.5","choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\n\n` +
    `data: [DONE]\n\n`;
  return sseResponse(body);
}

async function collectChunks<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}

describe("OpenRouterClient", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("POSTs to /chat/completions with Bearer auth and JSON body", async () => {
    fetchSpy.mockResolvedValue(okSse());

    const client = new OpenRouterClient({ apiKey: "sk-test" });
    const response = await client.chat.complete({
      model: "anthropic/claude-haiku-4.5",
      messages: [{ role: "user", content: "hi" }],
    });

    expect(response.id).toBe("gen-abc");
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer sk-test");
    expect(headers["Content-Type"]).toBe("application/json");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("anthropic/claude-haiku-4.5");
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  test("includes optional HTTP-Referer and X-OpenRouter-Title headers", async () => {
    fetchSpy.mockResolvedValue(okSse());

    const client = new OpenRouterClient({
      apiKey: "sk-test",
      referer: "https://example.com",
      title: "My App",
    });
    await client.chat.complete({
      model: "anthropic/claude-haiku-4.5",
      messages: [{ role: "user", content: "hi" }],
    });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["HTTP-Referer"]).toBe("https://example.com");
    expect(headers["X-OpenRouter-Title"]).toBe("My App");
  });

  test("completeStream includes the same auth + attribution headers as complete", async () => {
    const body = `data: [DONE]\n\n`;
    fetchSpy.mockResolvedValue(sseResponse(body));

    const client = new OpenRouterClient({
      apiKey: "sk-test",
      referer: "https://example.com",
      title: "My App",
    });
    await collectChunks(
      client.chat.completeStream({
        model: "m",
        messages: [{ role: "user", content: "hi" }],
      }),
    );

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer sk-test");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["HTTP-Referer"]).toBe("https://example.com");
    expect(headers["X-OpenRouter-Title"]).toBe("My App");
    expect(headers["Accept"]).toBe("text/event-stream");
  });

  test("throws OpenRouterError on non-2xx responses", async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "Invalid API key" } }), {
        status: 401,
      })
    );

    const client = new OpenRouterClient({ apiKey: "sk-bad" });
    await expect(
      client.chat.complete({
        model: "anthropic/claude-haiku-4.5",
        messages: [{ role: "user", content: "hi" }],
      })
    ).rejects.toSatisfy((err: unknown) => {
      return err instanceof OpenRouterError && err.code === 401;
    });
  });

  test("uses process.env.OPENROUTER_API_KEY when apiKey is omitted", async () => {
    fetchSpy.mockResolvedValue(okSse());
    const prev = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "sk-from-env";
    try {
      const client = new OpenRouterClient({});
      await client.chat.complete({
        model: "anthropic/claude-haiku-4.5",
        messages: [{ role: "user", content: "hi" }],
      });
      const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      const headers = init.headers as Record<string, string>;
      expect(headers["Authorization"]).toBe("Bearer sk-from-env");
    } finally {
      if (prev === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prev;
    }
  });

  test("throws if no apiKey available", async () => {
    const prev = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    try {
      expect(() => new OpenRouterClient({})).toThrow(
        /OPENROUTER_API_KEY/
      );
    } finally {
      if (prev !== undefined) process.env.OPENROUTER_API_KEY = prev;
    }
  });

  test("completeStream POSTs with stream:true and yields parsed chunks", async () => {
    const body =
      `data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"finish_reason":null,"native_finish_reason":null,"delta":{"content":"Hello"}}]}\n\n` +
      `data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"finish_reason":"stop","native_finish_reason":"stop","delta":{"content":" world"}}]}\n\n` +
      `data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"m","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":2,"total_tokens":3}}\n\n` +
      `data: [DONE]\n\n`;
    fetchSpy.mockResolvedValue(sseResponse(body));

    const client = new OpenRouterClient({ apiKey: "sk-test" });
    const chunks = await collectChunks(
      client.chat.completeStream({
        model: "m",
        messages: [{ role: "user", content: "hi" }],
      })
    );

    expect(chunks.length).toBe(3);
    expect(chunks[0]?.choices[0]?.delta.content).toBe("Hello");
    expect(chunks[2]!.usage?.total_tokens).toBe(3);

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string);
    expect(sent.stream).toBe(true);
  });

  test("completeStream throws OpenRouterError on non-2xx", async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "rate limited" } }), {
        status: 429,
      })
    );
    const client = new OpenRouterClient({ apiKey: "sk-test", retry: { initialDelayMs: 0, maxDelayMs: 0 } });
    await expect(
      collectChunks(
        client.chat.completeStream({
          model: "m",
          messages: [{ role: "user", content: "hi" }],
        })
      )
    ).rejects.toSatisfy((e: unknown) =>
      e instanceof OpenRouterError && e.code === 429
    );
  });

  test("completeStream propagates abort via AbortSignal", async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(
          encoder.encode(
            `data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"finish_reason":null,"native_finish_reason":null,"delta":{"content":"a"}}]}\n\n`
          )
        );
        // keep the stream open so abort has something to interrupt
      },
      cancel() {
        cancelled = true;
      },
    });
    fetchSpy.mockImplementation(async (_url: string | URL | Request, init?: RequestInit) => {
      const signal = (init as RequestInit).signal as AbortSignal | undefined;
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    const ac = new AbortController();
    const client = new OpenRouterClient({ apiKey: "sk-test" });
    const it = client.chat.completeStream(
      { model: "m", messages: [{ role: "user", content: "hi" }] },
      ac.signal
    )[Symbol.asyncIterator]();

    const first = await it.next();
    expect(first.done).toBe(false);

    ac.abort();
    // next() after abort should cancel the underlying reader
    await it.return?.();
    expect(cancelled).toBe(true);
  });

  test("exposes the resolved retry policy", () => {
    const c = new OpenRouterClient({ apiKey: "k", retry: { maxAttempts: 1 } });
    expect(c.retry).toMatchObject({ maxAttempts: 1, initialDelayMs: 500, maxDelayMs: 8000, idleTimeoutMs: 60_000 });
    expect(typeof c.retry.isRetryable).toBe("function");
  });
});

describe("OpenRouterClient.completeStream — connection-level retry", () => {
  let originalFetch: typeof fetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  function sseBody(...lines: string[]): ReadableStream<Uint8Array> {
    const enc = new TextEncoder();
    return new ReadableStream({
      start(ctrl) {
        for (const l of lines) ctrl.enqueue(enc.encode(l));
        ctrl.close();
      },
    });
  }

  function okSseResponse(): Response {
    return new Response(
      sseBody(
        `data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"finish_reason":"stop","native_finish_reason":"stop","delta":{"content":"hi"}}]}\n\n`,
        `data: [DONE]\n\n`,
      ),
      { status: 200, headers: { "content-type": "text/event-stream" } }
    );
  }

  test("retries on 503 and succeeds on second attempt", async () => {
    const calls: number[] = [];
    global.fetch = vi.fn(async () => {
      calls.push(1);
      if (calls.length === 1) {
        return new Response(JSON.stringify({ error: { message: "upstream down" } }), { status: 503 });
      }
      return okSseResponse();
    }) as unknown as typeof fetch;

    const client = new OpenRouterClient({ apiKey: "test" });
    const config = resolveRetryConfig({ initialDelayMs: 0, maxDelayMs: 0 });
    const budget = createRetryBudget(config);
    const chunks: unknown[] = [];
    for await (const c of client.chat.completeStream(
      { messages: [{ role: "user", content: "hi" }] },
      { retryBudget: budget, retryConfig: config },
    )) {
      chunks.push(c);
    }
    expect(calls.length).toBe(2);
    expect(chunks.length).toBeGreaterThan(0);
  });

  test("does not retry on 401", async () => {
    global.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 })
    ) as unknown as typeof fetch;

    const client = new OpenRouterClient({ apiKey: "test" });
    const config = resolveRetryConfig({ initialDelayMs: 0, maxDelayMs: 0 });
    const budget = createRetryBudget(config);
    const iter = client.chat.completeStream(
      { messages: [{ role: "user", content: "hi" }] },
      { retryBudget: budget, retryConfig: config },
    );
    await expect(iter.next()).rejects.toMatchObject({ name: "OpenRouterError", code: 401 });
    expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });

  test("populates retryAfterMs from Retry-After header", async () => {
    global.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: "rate limited" } }), {
        status: 429,
        headers: { "Retry-After": "5" },
      })
    ) as unknown as typeof fetch;

    const client = new OpenRouterClient({ apiKey: "test" });
    const config = resolveRetryConfig({ maxAttempts: 1 });
    const budget = createRetryBudget(config);
    const iter = client.chat.completeStream(
      { messages: [{ role: "user", content: "hi" }] },
      { retryBudget: budget, retryConfig: config },
    );
    await expect(iter.next()).rejects.toMatchObject({
      name: "OpenRouterError",
      code: 429,
      retryAfterMs: 5000,
    });
  });

  test("suppresses StreamTruncatedError when a terminal finish_reason was seen", async () => {
    global.fetch = vi.fn(async () =>
      new Response(
        sseBody(
          `data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"finish_reason":"stop","native_finish_reason":"stop","delta":{"content":"hi"}}]}\n\n`,
        ),
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )
    ) as unknown as typeof fetch;

    const client = new OpenRouterClient({ apiKey: "test" });
    const chunks: unknown[] = [];
    for await (const c of client.chat.completeStream({ messages: [{ role: "user", content: "hi" }] })) {
      chunks.push(c);
    }
    expect(chunks.length).toBe(1);
  });

  test("propagates StreamTruncatedError when no terminal finish_reason was seen", async () => {
    const { StreamTruncatedError } = await import("../../src/openrouter/errors.js");
    global.fetch = vi.fn(async () =>
      new Response(
        sseBody(
          `data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"finish_reason":null,"native_finish_reason":null,"delta":{"content":"par"}}]}\n\n`,
        ),
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )
    ) as unknown as typeof fetch;

    const client = new OpenRouterClient({ apiKey: "test" });
    const config = resolveRetryConfig({ maxAttempts: 1 });
    const budget = createRetryBudget(config);
    const iter = client.chat.completeStream(
      { messages: [{ role: "user", content: "hi" }] },
      { retryBudget: budget, retryConfig: config },
    );
    const first = await iter.next();
    expect(first.done).toBe(false);
    await expect(iter.next()).rejects.toBeInstanceOf(StreamTruncatedError);
  });
});

describe("OpenRouterClient.complete — connection-level retry", () => {
  let originalFetch: typeof fetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  function sseBody(...lines: string[]): ReadableStream<Uint8Array> {
    const enc = new TextEncoder();
    return new ReadableStream({
      start(ctrl) {
        for (const l of lines) ctrl.enqueue(enc.encode(l));
        ctrl.close();
      },
    });
  }

  function okSseResponse(): Response {
    return new Response(
      sseBody(
        `data: {"id":"gen-abc","object":"chat.completion.chunk","created":1704067200,"model":"anthropic/claude-haiku-4.5","choices":[{"index":0,"finish_reason":"stop","native_finish_reason":"stop","delta":{"role":"assistant","content":"hello"}}]}\n\n`,
        `data: [DONE]\n\n`,
      ),
      { status: 200, headers: { "content-type": "text/event-stream" } }
    );
  }

  test("retries 503 once and resolves on the second 200", async () => {
    let calls = 0;
    global.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: "upstream down" } }), {
          status: 503,
        });
      }
      return okSseResponse();
    }) as unknown as typeof fetch;

    const client = new OpenRouterClient({
      apiKey: "sk-test",
      retry: { maxAttempts: 3, initialDelayMs: 1, maxDelayMs: 5 },
    });
    const res = await client.chat.complete({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.id).toBe("gen-abc");
    expect(calls).toBe(2);
  });

  test("throws OpenRouterError after exhausting maxAttempts on 503", async () => {
    let calls = 0;
    global.fetch = vi.fn(async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { message: "down" } }), {
        status: 503,
      });
    }) as unknown as typeof fetch;

    const client = new OpenRouterClient({
      apiKey: "sk-test",
      retry: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 5 },
    });
    await expect(
      client.chat.complete({ model: "m", messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toSatisfy((e: unknown) => e instanceof OpenRouterError && e.code === 503);
    expect(calls).toBe(2);
  });

  test("accepts a bare AbortSignal as the second argument (back-compat)", async () => {
    global.fetch = vi.fn(async () => okSseResponse()) as unknown as typeof fetch;
    const client = new OpenRouterClient({ apiKey: "sk-test" });
    const ac = new AbortController();
    const res = await client.chat.complete(
      { model: "m", messages: [{ role: "user", content: "hi" }] },
      ac.signal,
    );
    expect(res.id).toBe("gen-abc");
  });

  test("accepts a RequestOptions object with retryConfig override", async () => {
    let calls = 0;
    global.fetch = vi.fn(async () => {
      calls += 1;
      if (calls < 4) {
        return new Response(JSON.stringify({ error: { message: "down" } }), { status: 503 });
      }
      return okSseResponse();
    }) as unknown as typeof fetch;

    const client = new OpenRouterClient({
      apiKey: "sk-test",
      retry: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 5 },
    });
    const res = await client.chat.complete(
      { model: "m", messages: [{ role: "user", content: "hi" }] },
      { retryConfig: { maxAttempts: 5, initialDelayMs: 1, maxDelayMs: 5 } },
    );
    expect(res.id).toBe("gen-abc");
    expect(calls).toBe(4);
  });
});
