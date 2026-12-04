import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { Transport } from "../../src/openrouter/transport.js";
import { ChatNamespace } from "../../src/openrouter/chat.js";
import {
  IdleTimeoutError,
  OpenRouterError,
  type CompletionChunk,
} from "../../src/openrouter/index.js";
import { sseOfChunks } from "../fixtures/completions.js";

describe("ChatNamespace.complete (drainer)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("(a) an undefined request field doesn't remove a namespace default", async () => {
    const chunks: CompletionChunk[] = [
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "a/b",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "ok" },
            finish_reason: "stop",
            native_finish_reason: "stop",
          },
        ],
      } as any,
    ];
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks));
    const chat = new ChatNamespace(new Transport({ apiKey: "sk-test" }), {
      model: "a/b",
      temperature: 0.2,
    });
    await chat.complete({ messages: [{ role: "user", content: "hi" }], model: undefined });
    const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
    expect(body).toMatchObject({ model: "a/b", temperature: 0.2 });
  });

  test("sends every request field it is given, unchanged", async () => {
    (globalThis.fetch as any).mockResolvedValueOnce(
      sseOfChunks([
        {
          id: "g1",
          object: "chat.completion.chunk",
          created: 1,
          model: "x",
          choices: [
            {
              index: 0,
              delta: { content: "ok" },
              finish_reason: "stop",
              native_finish_reason: "stop",
            },
          ],
        } as any,
      ]),
    );
    const extra = {
      reasoning: { effort: "max" },
      tool_choice: "required",
      max_completion_tokens: 50,
      prediction: { type: "content", content: [{ type: "text", text: "p" }] },
      stop_server_tools_when: { example: true },
      cache_control: { type: "ephemeral" },
    };
    await new ChatNamespace(new Transport({ apiKey: "sk-test" })).complete({
      messages: [{ role: "user", content: "hi" }],
      ...extra,
    } as any);
    const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
    expect(body).toMatchObject(extra);
  });

  test("honours a per-call idleTimeoutMs", async () => {
    (globalThis.fetch as any).mockResolvedValueOnce(
      new Response(new ReadableStream({ start() {} }), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );
    const chat = new ChatNamespace(new Transport({ apiKey: "sk-test" }));
    await expect(
      chat.complete(
        { messages: [{ role: "user", content: "hi" }] },
        { retryConfig: { idleTimeoutMs: 20 } },
      ),
    ).rejects.toBeInstanceOf(IdleTimeoutError);
  });

  test("concatenates content deltas into a single response", async () => {
    const chunks: CompletionChunk[] = [
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "openai/gpt-6.1-terra",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "Hel" },
            finish_reason: null,
            native_finish_reason: null,
          },
        ],
      } as any,
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "openai/gpt-6.1-terra",
        choices: [
          { index: 0, delta: { content: "lo" }, finish_reason: null, native_finish_reason: null },
        ],
      } as any,
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "openai/gpt-6.1-terra",
        choices: [{ index: 0, delta: {}, finish_reason: "stop", native_finish_reason: "stop" }],
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      } as any,
    ];
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks));

    const transport = new Transport({ apiKey: "sk-test" });
    const chat = new ChatNamespace(transport);
    const res = await chat.complete({ messages: [{ role: "user", content: "hi" }] });

    expect(res.choices[0]!.message.content).toBe("Hello");
    expect(res.choices[0]!.finish_reason).toBe("stop");
    expect(res.usage?.total_tokens).toBe(6);
  });

  test("assembles tool_calls across deltas", async () => {
    const chunks: CompletionChunk[] = [
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "openai/gpt-6.1-terra",
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "tc1",
                  type: "function",
                  function: { name: "lookup", arguments: '{"q":' },
                },
              ],
            },
            finish_reason: null,
            native_finish_reason: null,
          },
        ],
      } as any,
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "openai/gpt-6.1-terra",
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { arguments: '"hi"}' } }] },
            finish_reason: null,
            native_finish_reason: null,
          },
        ],
      } as any,
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "openai/gpt-6.1-terra",
        choices: [
          { index: 0, delta: {}, finish_reason: "tool_calls", native_finish_reason: "tool_calls" },
        ],
      } as any,
    ];
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks));

    const transport = new Transport({ apiKey: "sk-test" });
    const chat = new ChatNamespace(transport);
    const res = await chat.complete({ messages: [{ role: "user", content: "hi" }] });
    const tc = res.choices[0]!.message.tool_calls!;
    expect(tc).toHaveLength(1);
    expect(tc[0]!.id).toBe("tc1");
    expect(tc[0]!.function.name).toBe("lookup");
    expect(tc[0]!.function.arguments).toBe('{"q":"hi"}');
    expect(res.choices[0]!.finish_reason).toBe("tool_calls");
  });

  test("falls back to hardcoded default model when nothing else is set", async () => {
    const chunks: CompletionChunk[] = [
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "ok" },
            finish_reason: "stop",
            native_finish_reason: "stop",
          },
        ],
      } as any,
    ];
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks));

    const transport = new Transport({ apiKey: "sk-test" });
    const chat = new ChatNamespace(transport);
    await chat.complete({ messages: [{ role: "user", content: "hi" }] });

    const [, init] = (globalThis.fetch as any).mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.model).toBe("openai/gpt-6.1-terra");
  });

  test("client defaults override the hardcoded fallback", async () => {
    const chunks: CompletionChunk[] = [
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "ok" },
            finish_reason: "stop",
            native_finish_reason: "stop",
          },
        ],
      } as any,
    ];
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks));

    const transport = new Transport({ apiKey: "sk-test" });
    const chat = new ChatNamespace(transport, {
      model: "anthropic/claude-haiku-4.5",
      temperature: 0.2,
    });
    await chat.complete({ messages: [{ role: "user", content: "hi" }] });

    const [, init] = (globalThis.fetch as any).mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.model).toBe("anthropic/claude-haiku-4.5");
    expect(body.temperature).toBe(0.2);
  });

  test("request fields override client defaults", async () => {
    const chunks: CompletionChunk[] = [
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "ok" },
            finish_reason: "stop",
            native_finish_reason: "stop",
          },
        ],
      } as any,
    ];
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks));

    const transport = new Transport({ apiKey: "sk-test" });
    const chat = new ChatNamespace(transport, {
      model: "anthropic/claude-haiku-4.5",
      temperature: 0.2,
    });
    await chat.complete({
      messages: [{ role: "user", content: "hi" }],
      model: "openai/gpt-4o",
      temperature: 0.9,
    });

    const [, init] = (globalThis.fetch as any).mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.model).toBe("openai/gpt-4o");
    expect(body.temperature).toBe(0.9);
  });

  test("preserves delta.annotations across chunks (e.g. openrouter:web_search citations)", async () => {
    const chunks: CompletionChunk[] = [
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              content: "",
              annotations: [
                {
                  type: "url_citation",
                  url_citation: {
                    url: "https://a.example",
                    title: "A",
                    start_index: 0,
                    end_index: 0,
                  },
                },
              ],
            },
            finish_reason: null,
            native_finish_reason: null,
          },
        ],
      } as any,
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: {
              content: "",
              annotations: [
                {
                  type: "url_citation",
                  url_citation: {
                    url: "https://b.example",
                    title: "B",
                    start_index: 0,
                    end_index: 0,
                  },
                },
              ],
            },
            finish_reason: null,
            native_finish_reason: null,
          },
        ],
      } as any,
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [{ index: 0, delta: {}, finish_reason: "stop", native_finish_reason: "stop" }],
      } as any,
    ];
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks));

    const transport = new Transport({ apiKey: "sk-test" });
    const chat = new ChatNamespace(transport);
    const res = await chat.complete({ messages: [{ role: "user", content: "hi" }] });

    const message = res.choices[0]!.message;
    expect(message.content).toBeNull();
    expect(message.annotations).toHaveLength(2);
    expect(message.annotations).toMatchObject([
      { url_citation: { url: "https://a.example" } },
      { url_citation: { url: "https://b.example" } },
    ]);
  });

  test("rejects with the top-level error and keeps provider, fingerprint and partial content on err.body", async () => {
    const chunks: CompletionChunk[] = [
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        provider: "OpenAI",
        system_fingerprint: "fp_42",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "hi" },
            finish_reason: null,
            native_finish_reason: null,
          },
        ],
      } as any,
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [],
        error: {
          code: 500,
          message: "Server tool request failed",
          metadata: { error_type: "server" },
        },
      } as any,
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: "error",
            native_finish_reason: "error",
            error: { code: 502, message: "upstream gone" },
          },
        ],
      } as any,
    ];
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks));

    const transport = new Transport({ apiKey: "sk-test" });
    const chat = new ChatNamespace(transport);
    const err = await chat
      .complete({ messages: [{ role: "user", content: "hi" }] })
      .catch((e) => e);

    expect(err).toBeInstanceOf(OpenRouterError);
    expect(err).toMatchObject({
      code: 500,
      message: "Server tool request failed",
      metadata: { error_type: "server" },
    });
    expect(err.body.provider).toBe("OpenAI");
    expect(err.body.system_fingerprint).toBe("fp_42");
    expect(err.body.choices[0].message.content).toBe("hi");
    expect(err.body.choices[0].error.code).toBe(502);
  });

  test("complete forces stream:true on the wire", async () => {
    const chunks: CompletionChunk[] = [
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "ok" },
            finish_reason: "stop",
            native_finish_reason: "stop",
          },
        ],
      } as any,
    ];
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks));

    const transport = new Transport({ apiKey: "sk-test" });
    const chat = new ChatNamespace(transport);
    await chat.complete({ messages: [{ role: "user", content: "hi" }] });

    const [, init] = (globalThis.fetch as any).mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.stream).toBe(true);
  });
  test("a user message with a file part reaches the body unchanged", async () => {
    (globalThis.fetch as any).mockResolvedValueOnce(
      sseOfChunks([
        {
          id: "g1",
          object: "chat.completion.chunk",
          created: 1,
          model: "x",
          choices: [
            {
              index: 0,
              delta: { content: "ok" },
              finish_reason: "stop",
              native_finish_reason: "stop",
            },
          ],
        } as any,
      ]),
    );
    const content = [
      { type: "text", text: "summarize" },
      { type: "file", file: { filename: "a.pdf", file_data: "data:application/pdf;base64,QUJD" } },
    ];
    await new ChatNamespace(new Transport({ apiKey: "sk-test" })).complete({
      messages: [{ role: "user", content: content as any }],
    });
    const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
    expect(body.messages[0].content).toEqual(content);
  });
});

describe.each([true, false])("complete() with a mid-stream error ([DONE] sent: %s)", (done) => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const run = async (chunks: CompletionChunk[]) => {
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks, { done }));
    return new ChatNamespace(new Transport({ apiKey: "sk-test" })).complete({
      messages: [{ role: "user", content: "hi" }],
    });
  };

  test("an error-only chunk rejects with its code", async () => {
    const err = await run([
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [],
        error: { code: 500, message: "Server tool request failed" },
      } as any,
    ]).catch((e) => e);
    expect(err).toBeInstanceOf(OpenRouterError);
    expect(err).toMatchObject({ code: 500, message: "Server tool request failed" });
  });

  test("a bare finish_reason error rejects with 502 and keeps the partial content", async () => {
    const err = await run([
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "par" },
            finish_reason: null,
            native_finish_reason: null,
          },
        ],
      } as any,
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [{ index: 0, delta: {}, finish_reason: "error", native_finish_reason: "error" }],
      } as any,
    ]).catch((e) => e);
    expect(err).toMatchObject({ code: 502, message: "Unknown error from provider" });
    expect(err.body.choices[0].message.content).toBe("par");
  });
});

describe("ChatNamespace.completeStream", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("yields chunks from the SSE stream", async () => {
    const chunks: CompletionChunk[] = [
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "a" },
            finish_reason: null,
            native_finish_reason: null,
          },
        ],
      } as any,
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: { content: "b" },
            finish_reason: "stop",
            native_finish_reason: "stop",
          },
        ],
      } as any,
    ];
    (globalThis.fetch as any).mockResolvedValueOnce(sseOfChunks(chunks));

    const transport = new Transport({ apiKey: "sk-test" });
    const chat = new ChatNamespace(transport);
    const out: string[] = [];
    for await (const c of chat.completeStream({ messages: [{ role: "user", content: "hi" }] })) {
      const sc = (c.choices as any[])[0];
      if (typeof sc?.delta?.content === "string") out.push(sc.delta.content);
    }
    expect(out.join("")).toBe("ab");
  });
});

describe("ChatNamespace session_id", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const ok = () =>
    sseOfChunks([
      {
        id: "g1",
        object: "chat.completion.chunk",
        created: 1,
        model: "x",
        choices: [
          {
            index: 0,
            delta: { content: "ok" },
            finish_reason: "stop",
            native_finish_reason: "stop",
          },
        ],
      } as any,
    ]);

  test("sends opts.sessionId as session_id", async () => {
    (globalThis.fetch as any).mockResolvedValueOnce(ok());
    await new ChatNamespace(new Transport({ apiKey: "sk-test" })).complete(
      { messages: [] },
      { sessionId: "abc" },
    );
    expect(JSON.parse((globalThis.fetch as any).mock.calls[0][1].body).session_id).toBe("abc");
  });

  test("a chat default beats opts.sessionId, and the request beats both", async () => {
    (globalThis.fetch as any).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
    const chat = new ChatNamespace(new Transport({ apiKey: "sk-test" }), { session_id: "x" });
    await chat.complete({ messages: [] }, { sessionId: "abc" });
    await chat.complete({ messages: [], session_id: "y" }, { sessionId: "abc" });
    const ids = (globalThis.fetch as any).mock.calls.map(
      (c: any) => JSON.parse(c[1].body).session_id,
    );
    expect(ids).toEqual(["x", "y"]);
  });
});
