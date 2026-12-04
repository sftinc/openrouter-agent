import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { Transport } from "../../src/openrouter/transport.js";
import { EmbeddingsNamespace } from "../../src/openrouter/embeddings.js";
import { TranscriptionsNamespace } from "../../src/openrouter/audio/transcriptions.js";
import { OpenRouterError } from "../../src/openrouter/index.js";

describe("a 200 response body that carries error", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test.each([
    ["embeddings", (t: Transport) => new EmbeddingsNamespace(t).create({ input: "hello" })],
    [
      "transcriptions",
      (t: Transport) =>
        new TranscriptionsNamespace(t).create({ input_audio: { data: "AAAA", format: "wav" } }),
    ],
  ])("%s rejects with OpenRouterError", async (_name, call) => {
    const error = { code: 502, message: "upstream failed", metadata: { provider_name: "x" } };
    (globalThis.fetch as any).mockResolvedValueOnce(
      new Response(JSON.stringify({ error }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const p = call(new Transport({ apiKey: "sk-test" }));
    await expect(p).rejects.toBeInstanceOf(OpenRouterError);
    await expect(p).rejects.toMatchObject({
      code: 502,
      message: "upstream failed",
      metadata: { provider_name: "x" },
      body: { error },
    });
  });
});
