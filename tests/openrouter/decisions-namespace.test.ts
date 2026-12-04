import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { Transport } from "../../src/openrouter/transport.js";
import { DecisionsNamespace } from "../../src/openrouter/decisions.js";
import {
  OpenRouterClient,
  OpenRouterError,
  type DecisionsRequest,
  type DecisionsResponse,
} from "../../src/openrouter/index.js";

const URL = "https://openrouter.ai/api/alpha/decisions";

const REQ: DecisionsRequest = {
  state: "Checkout shows a blank page.",
  questions: { ok: { type: "noul", instructions: "Is this a bug?" } },
};

function decisionsResponse(overrides?: Partial<DecisionsResponse>): DecisionsResponse {
  return {
    id: "gen-dec-1",
    model: "typesafe/jev-1.14-20261014",
    provider: "TypeSafe",
    answers: { ok: { type: "noul", noul: 0.9 } },
    usage: { input_tokens: 40, output_tokens: 3 },
    ...overrides,
  };
}

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function fetchMock(): ReturnType<typeof vi.fn> {
  return globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
}

function sentBody(call = 0): Record<string, unknown> {
  return JSON.parse(fetchMock().mock.calls[call]![1].body as string);
}

function ns(defaults?: ConstructorParameters<typeof DecisionsNamespace>[1]): DecisionsNamespace {
  return new DecisionsNamespace(new Transport({ apiKey: "sk-test" }), defaults);
}

describe("DecisionsNamespace.create", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("POSTs to the alpha path with the request body", async () => {
    fetchMock().mockResolvedValueOnce(ok(decisionsResponse()));
    await ns().create({ ...REQ, model: "m" });

    const [url, init] = fetchMock().mock.calls[0]!;
    expect(url).toBe(URL);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer sk-test");
    expect(JSON.parse(init.body)).toEqual({ ...REQ, model: "m" });
  });

  test("uses the default decisions model when neither the request nor the client sets one", async () => {
    fetchMock().mockResolvedValueOnce(ok(decisionsResponse()));
    await ns().create({ ...REQ, model: undefined });
    expect(sentBody().model).toBe("typesafe/jev-1.14");
  });

  test("client default model, provider and user fill the request; request fields win", async () => {
    fetchMock().mockImplementation(async () => ok(decisionsResponse()));
    const n = ns({ model: "d", provider: { order: ["a"] }, user: "u-d" });

    await n.create(REQ);
    expect(sentBody(0)).toMatchObject({ model: "d", provider: { order: ["a"] }, user: "u-d" });

    await n.create({ ...REQ, model: "r", provider: { order: ["b"] }, user: "u-r" });
    expect(sentBody(1)).toMatchObject({ model: "r", provider: { order: ["b"] }, user: "u-r" });
  });

  test("sends fields it does not know unchanged, and omits a field set to undefined", async () => {
    fetchMock().mockResolvedValueOnce(ok(decisionsResponse()));
    await ns().create(
      {
        ...REQ,
        extra_field: { a: 1 },
        trace: { trace_id: "t" },
        assets: { img: { format: "png", data_base64: "AAAA" } },
        user: undefined,
      },
      { sessionId: "abc" },
    );
    const body = sentBody();
    expect(body.extra_field).toEqual({ a: 1 });
    expect(body.trace).toEqual({ trace_id: "t" });
    expect(body.assets).toEqual({ img: { format: "png", data_base64: "AAAA" } });
    expect("user" in body).toBe(false);
    expect("session_id" in body).toBe(false);
  });

  test("returns the parsed body, including a refusal answer, without throwing", async () => {
    const body = decisionsResponse({
      answers: {
        ok: { type: "refusal" },
        other: {
          type: "choice",
          choice: "frontend",
          probabilities: { frontend: 0.7, payments: 0.3 },
        },
      },
    });
    fetchMock().mockResolvedValueOnce(ok(body));
    const res = await ns().create(REQ);
    expect(res).toEqual(body);
    expect(res.answers.ok?.type).toBe("refusal");
  });

  test("a 400 rejects with an OpenRouterError and is not retried", async () => {
    fetchMock().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({ error: { code: 400, message: "box questions are not supported" } }),
          { status: 400 },
        ),
    );
    const err = await ns()
      .create(REQ)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpenRouterError);
    expect(err).toMatchObject({ code: 400, message: "box questions are not supported" });
    expect(fetchMock()).toHaveBeenCalledTimes(1);
  });

  test("a 200 whose body carries an error object rejects with an OpenRouterError", async () => {
    fetchMock().mockResolvedValueOnce(
      ok({ ...decisionsResponse(), error: { code: 502, message: "upstream failed" } }),
    );
    const err = await ns()
      .create(REQ)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpenRouterError);
    expect(err).toMatchObject({ code: 502, message: "upstream failed" });
  });

  test("accepts a bare AbortSignal and a RequestOptions object", async () => {
    fetchMock().mockImplementation(async (_url: string, init: RequestInit) => {
      if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return ok(decisionsResponse());
    });
    const ac = new AbortController();
    ac.abort();
    const n = ns();
    await expect(n.create(REQ, ac.signal)).rejects.toMatchObject({ name: "AbortError" });
    await expect(n.create(REQ, { signal: ac.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  test("OPENROUTER_DEBUG logs the response under [openrouter:decide]", async () => {
    const prev = process.env.OPENROUTER_DEBUG;
    process.env.OPENROUTER_DEBUG = "1";
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const secret = "U0VDUkVUSU1BR0U=";
    const req: DecisionsRequest = {
      ...REQ,
      assets: { img: { format: "png", data_base64: secret } },
    };
    try {
      fetchMock().mockResolvedValueOnce(ok(decisionsResponse()));
      await ns().create(req);
      expect(
        logSpy.mock.calls.some((c) => String(c[0]).includes("[openrouter:decide] response:")),
      ).toBe(true);

      fetchMock().mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 400, message: "bad" } }), { status: 400 }),
      );
      await expect(ns().create(req)).rejects.toThrow();
      expect(
        errSpy.mock.calls.some((c) => String(c[0]).includes("[openrouter:decide] error response:")),
      ).toBe(true);

      const logged = [...logSpy.mock.calls, ...errSpy.mock.calls].map((c) =>
        c.map(String).join(" "),
      );
      expect(logged.some((line) => line.includes(secret))).toBe(false);
      expect(logged.some((line) => line.includes(REQ.state as string))).toBe(false);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
      if (prev === undefined) delete process.env.OPENROUTER_DEBUG;
      else process.env.OPENROUTER_DEBUG = prev;
    }
  });

  test("OpenRouterClient wires client.decisions and its defaults", async () => {
    fetchMock().mockResolvedValueOnce(ok(decisionsResponse()));
    const client = new OpenRouterClient({ apiKey: "sk-test", decisions: { model: "d" } });
    expect(client.decisions.defaults).toEqual({ model: "d" });
    await client.decisions.create(REQ);
    const [url] = fetchMock().mock.calls[0]!;
    expect(url).toBe(URL);
    expect(sentBody().model).toBe("d");
  });
});
