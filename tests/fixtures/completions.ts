import type { CompletionChunk, ToolCallDelta } from "../../src/openrouter/index.js";
import type { ToolCall, Usage } from "../../src/types/index.js";

const DEFAULT_USAGE: Usage = {
  prompt_tokens: 10,
  completion_tokens: 5,
  total_tokens: 15,
};

/**
 * Build a minimal list of `CompletionChunk`s for tests. Override any field
 * via `partial`. Defaults: id=`"gen-1"`, model=`"anthropic/claude-haiku-4.5"`,
 * `finish_reason: "stop"`, usage = 10/5/15.
 */
export function mockCompletionChunks(
  partial: {
    id?: string;
    model?: string;
    content?: string | null;
    tool_calls?: ToolCall[];
    finish_reason?: string;
    usage?: Usage;
  } = {}
): CompletionChunk[] {
  const id = partial.id ?? "gen-1";
  const model = partial.model ?? "anthropic/claude-haiku-4.5";
  const usage = partial.usage ?? DEFAULT_USAGE;
  const chunks: CompletionChunk[] = [];
  if (typeof partial.content === "string" && partial.content.length > 0) {
    chunks.push({
      id,
      object: "chat.completion.chunk",
      created: 1704067200,
      model,
      choices: [
        {
          finish_reason: null,
          native_finish_reason: null,
          delta: { content: partial.content },
        },
      ],
    });
  }
  const toolDeltas: ToolCallDelta[] | undefined = partial.tool_calls?.map(
    (tc, i) => ({
      index: i,
      id: tc.id,
      type: tc.type,
      function: { name: tc.function.name, arguments: tc.function.arguments },
    })
  );
  chunks.push({
    id,
    object: "chat.completion.chunk",
    created: 1704067200,
    model,
    choices: [
      {
        finish_reason: partial.finish_reason ?? "stop",
        native_finish_reason: partial.finish_reason ?? "stop",
        delta: { content: null, tool_calls: toolDeltas },
      },
    ],
  });
  chunks.push({
    id,
    object: "chat.completion.chunk",
    created: 1704067200,
    model,
    choices: [],
    usage,
  });
  return chunks;
}

/** Async generator wrapper around a pre-built chunk array. */
export function mockChunkStream(
  chunks: CompletionChunk[]
): AsyncGenerator<CompletionChunk, void, void> {
  return (async function* () {
    for (const c of chunks) yield c;
  })();
}

/**
 * Encode a `CompletionChunk[]` as an SSE `Response`, the wire shape
 * `OpenRouterClient.completeStream` parses.
 *
 * @param chunks - the chunks to serialise, in order
 * @param opts.done - append `data: [DONE]` after the chunks; defaults to `true`
 * @returns a `Response` with `Content-Type: text/event-stream` and status 200
 * @example
 * fetchSpy.mockResolvedValue(sseOfChunks(mockCompletionChunks({ content: "hi" })));
 */
export function sseOfChunks(
  chunks: CompletionChunk[],
  { done = true }: { done?: boolean } = {}
): Response {
  return sseOfLines(
    ...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`),
    ...(done ? [`data: [DONE]\n\n`] : [])
  );
}

/**
 * Build an SSE `Response` from hand-written frames, for malformed or
 * partial streams. Each string is enqueued as one chunk, exactly as written.
 *
 * @param lines - the raw frames, e.g. `"data: [DONE]\n\n"`
 * @returns a `Response` with `Content-Type: text/event-stream` and status 200
 * @example
 * fetchSpy.mockResolvedValue(sseOfLines(`data: {"id":"g"}\n\n`, "data: [DONE]\n\n"));
 */
export function sseOfLines(...lines: string[]): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (const l of lines) ctrl.enqueue(enc.encode(l));
      ctrl.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

/**
 * Sugar for a successful SSE response carrying a single text completion with
 * a small fixed usage block (5/3/8). Use when a test only cares that the
 * agent received some assistant text.
 *
 * @param content - the assistant text content to emit
 * @param id - optional generation id, defaults to `"gen-x"`
 * @returns a `Response` ready to hand back from a mocked `fetch`
 * @example
 * fetchSpy.mockResolvedValue(mockOkSse("hi there"));
 */
export function mockOkSse(content: string, id = "gen-x"): Response {
  return sseOfChunks(
    mockCompletionChunks({
      id,
      content,
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    })
  );
}
