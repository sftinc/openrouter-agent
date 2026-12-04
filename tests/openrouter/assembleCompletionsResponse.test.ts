import { describe, test, expect } from "vitest";
import { assembleCompletionsResponse, type CompletionChunk } from "../../src/openrouter/index.js";

const chunk = (delta: object, extra: object = {}): CompletionChunk =>
  ({
    id: "g",
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    choices: [{ index: 0, delta, finish_reason: null, native_finish_reason: null }],
    ...extra,
  }) as any;
const message = (chunks: CompletionChunk[]) =>
  assembleCompletionsResponse(chunks).choices[0]!.message as any;

describe("assembleCompletionsResponse", () => {
  test("joins a reasoning.text entry split over chunks and keeps the last signature", () => {
    const m = message([
      chunk({
        reasoning_details: [{ type: "reasoning.text", index: 0, text: "a", format: "unknown" }],
      }),
      chunk({ reasoning_details: [{ type: "reasoning.text", index: 0, text: "b" }] }),
      chunk({
        reasoning_details: [{ type: "reasoning.text", index: 0, text: "c", signature: "sig" }],
      }),
    ]);
    expect(m.reasoning_details).toEqual([
      { type: "reasoning.text", index: 0, text: "abc", format: "unknown", signature: "sig" },
    ]);
  });

  test("keeps an entry that has only a signature, with no text key", () => {
    const m = message([
      chunk({
        reasoning_details: [{ type: "reasoning.text", index: 0, signature: "sig", text: null }],
      }),
    ]);
    expect(m.reasoning_details).toEqual([{ type: "reasoning.text", index: 0, signature: "sig" }]);
    expect("text" in m.reasoning_details[0]).toBe(false);
  });

  test("keeps reasoning.encrypted entries at index 0 and 1 apart, in order", () => {
    const m = message([
      chunk({ reasoning_details: [{ type: "reasoning.encrypted", index: 0, data: "x", id: "a" }] }),
      chunk({ content: "hi" }),
      chunk({ reasoning_details: [{ type: "reasoning.encrypted", index: 1, data: "y", id: "b" }] }),
    ]);
    expect(m.reasoning_details.map((d: any) => d.id)).toEqual(["a", "b"]);
  });

  test("passes reasoning.server_tool_call entries through whole", () => {
    const e = {
      type: "reasoning.server_tool_call",
      index: 0,
      tool_name: "openrouter:web_search",
      arguments: '{"q":"x"}',
      result: "{}",
      tool_call_id: "call_1",
    };
    expect(
      message([chunk({ reasoning_details: [e] }), chunk({ reasoning_details: [e] })])
        .reasoning_details,
    ).toEqual([e, e]);
  });

  test("keeps entries of different types at one index apart, and appends entries with no index", () => {
    const m = message([
      chunk({ reasoning_details: [{ type: "reasoning.text", index: 0, text: "t" }] }),
      chunk({ reasoning_details: [{ type: "reasoning.summary", index: 0, summary: "s" }] }),
      chunk({ reasoning_details: [{ type: "reasoning.text", text: "u" }] }),
      chunk({ reasoning_details: [{ type: "reasoning.text", text: "v" }] }),
    ]);
    expect(m.reasoning_details.map((d: any) => d.text ?? d.summary)).toEqual(["t", "s", "u", "v"]);
  });

  test("appends an entry with no index whole, null keys included", () => {
    const e = { type: "reasoning.text", text: "u", signature: null };
    expect(message([chunk({ reasoning_details: [e] })]).reasoning_details).toEqual([e]);
  });

  test("concatenates reasoning and refusal deltas", () => {
    const m = message([
      chunk({ reasoning: "th" }),
      chunk({ reasoning: "ink", refusal: "I can" }),
      chunk({ refusal: "not" }),
    ]);
    expect(m.reasoning).toBe("think");
    expect(m.refusal).toBe("I cannot");
  });

  test("collects annotations from several chunks, in order", () => {
    const a = (url: string) => ({
      type: "url_citation",
      url_citation: { url, title: url, start_index: 0, end_index: 0 },
    });
    const m = message([chunk({ annotations: [a("1")] }), chunk({ annotations: [a("2"), a("3")] })]);
    expect(m.annotations.map((x: any) => x.url_citation.url)).toEqual(["1", "2", "3"]);
  });

  test("reads usage from a chunk whose choices is not empty", () => {
    const res = assembleCompletionsResponse([
      chunk(
        { content: "x" },
        { usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } },
      ),
    ]);
    expect(res.usage).toEqual({ prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 });
  });

  test("leaves reasoning, refusal and reasoning_details out when none arrived", () => {
    const m = message([chunk({ content: "x" })]);
    expect(Object.keys(m).sort()).toEqual(["content", "role"]);
  });
});
