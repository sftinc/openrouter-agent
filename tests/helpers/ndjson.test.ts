import { describe, test, expect, vi } from "vitest";
import type { AgentEvent } from "../../src/agent/events.js";
import {
  serializeEvent,
  serializeEventsAsNDJSON,
  readEventStream,
} from "../../src/helpers/ndjson.js";

async function* iter(events: AgentEvent[]): AsyncIterable<AgentEvent> {
  for (const e of events) yield e;
}

async function* throwingIter(
  events: AgentEvent[],
  err: unknown,
): AsyncIterable<AgentEvent> {
  for (const e of events) yield e;
  throw err;
}

async function collect(source: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const line of source) out.push(line);
  return out;
}

describe("serializeEvent", () => {
  test("returns a single JSON line with no embedded newlines", () => {
    const ev: AgentEvent = {
      type: "message:delta",
      runId: "r1",
      content: "hi",
    };
    const line = serializeEvent(ev);
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual(ev);
  });
});

describe("serializeEventsAsNDJSON", () => {
  test("a source throw sends \"internal error\" and logs the real error", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = new Error("connect ECONNREFUSED 10.0.0.5");
    async function* source(): AsyncIterable<AgentEvent> { throw boom; }
    const lines: string[] = [];
    for await (const l of serializeEventsAsNDJSON(source())) lines.push(l);
    expect(JSON.parse(lines.at(-1)!).error.message).toBe("internal error");
    expect(err.mock.calls.flat()).toContain(boom);
    err.mockRestore();
  });

  test("yields each event encoded with a trailing newline", async () => {
    const events: AgentEvent[] = [
      { type: "message:delta", runId: "r1", content: "a" },
      { type: "message:delta", runId: "r1", content: "b" },
    ];
    const lines = await collect(serializeEventsAsNDJSON(iter(events)));
    expect(lines.length).toBe(2);
    expect(lines[0]!.endsWith("\n")).toBe(true);
    expect(JSON.parse(lines[0]!)).toEqual(events[0]);
    expect(JSON.parse(lines[1]!)).toEqual(events[1]);
  });

  test("yields a synthetic error line if the source throws", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const events: AgentEvent[] = [
      { type: "message:delta", runId: "r1", content: "a" },
    ];
    const lines = await collect(
      serializeEventsAsNDJSON(throwingIter(events, new Error("boom"))),
    );
    expect(lines.length).toBe(2);
    const last = JSON.parse(lines[1]!);
    expect(last).toEqual({
      type: "error",
      runId: "server",
      error: { message: "internal error" },
    });
    err.mockRestore();
  });

  test("sends \"internal error\" when the thrown value is not an Error", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const lines = await collect(
      serializeEventsAsNDJSON(throwingIter([], "non-error")),
    );
    expect(lines.length).toBe(1);
    expect(JSON.parse(lines[0]!)).toEqual({
      type: "error",
      runId: "server",
      error: { message: "internal error" },
    });
    expect(err.mock.calls.flat()).toContain("non-error");
    err.mockRestore();
  });
});

function streamFromString(s: string): ReadableStream<Uint8Array> {
  const encoded = new TextEncoder().encode(s);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded);
      controller.close();
    },
  });
}

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(enc.encode(chunks[i++]));
    },
  });
}

async function collectEvents(
  source: AsyncIterable<AgentEvent>,
): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of source) out.push(e);
  return out;
}

describe("readEventStream", () => {
  test("parses NDJSON bytes back into events", async () => {
    const events: AgentEvent[] = [
      { type: "message:delta", runId: "r1", content: "a" },
      { type: "message:delta", runId: "r1", content: "b" },
    ];
    const body = streamFromString(events.map((e) => JSON.stringify(e)).join("\n") + "\n");
    expect(await collectEvents(readEventStream(body))).toEqual(events);
  });

  test("skips empty and whitespace-only lines", async () => {
    const events: AgentEvent[] = [
      { type: "message:delta", runId: "r1", content: "a" },
    ];
    const body = streamFromString(
      "\n   \n" + JSON.stringify(events[0]) + "\n\n",
    );
    expect(await collectEvents(readEventStream(body))).toEqual(events);
  });

  test("yields a synthetic error event for malformed lines and continues", async () => {
    const ok: AgentEvent = { type: "message:delta", runId: "r1", content: "ok" };
    const body = streamFromString(`not-json\n${JSON.stringify(ok)}\n`);
    const events = await collectEvents(readEventStream(body));
    expect(events.length).toBe(2);
    expect(events[0]).toMatchObject({
      type: "error",
      runId: "client",
    });
    expect((events[0] as { error: { message: string } }).error.message).toMatch(/JSON|parse/i);
    expect(events[1]).toEqual(ok);
  });

  test("handles events split across chunk boundaries", async () => {
    const ev: AgentEvent = { type: "message:delta", runId: "r1", content: "abc" };
    const line = JSON.stringify(ev) + "\n";
    const mid = Math.floor(line.length / 2);
    const body = streamFromChunks([line.slice(0, mid), line.slice(mid)]);
    expect(await collectEvents(readEventStream(body))).toEqual([ev]);
  });

  test("reads lines that end in \\r\\n", async () => {
    const events: AgentEvent[] = [
      { type: "message:delta", runId: "r1", content: "a" },
      { type: "message:delta", runId: "r1", content: "b" },
    ];
    const body = streamFromString(events.map((e) => serializeEvent(e) + "\r\n").join(""));
    expect(await collectEvents(readEventStream(body))).toEqual(events);
  });

  test("joins a UTF-8 character split across two chunks", async () => {
    const ev: AgentEvent = { type: "message:delta", runId: "r1", content: "é" };
    const all = new TextEncoder().encode(serializeEvent(ev) + "\n");
    const cut = all.indexOf(0xc3) + 1; // between the two bytes of "é"
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(all.slice(0, cut)); c.enqueue(all.slice(cut)); c.close(); },
    });
    expect(await collectEvents(readEventStream(body))).toEqual([ev]);
  });

  test("readEventStream cancels and releases the body when the consumer stops early", async () => {
    const cancel = vi.fn();
    const line = serializeEvent({ type: "error", runId: "r1", error: { message: "x" } }) + "\n";
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(line + line));
      },
      cancel,
    });
    for await (const _ of readEventStream(body)) break;
    expect(cancel).toHaveBeenCalled();
    expect(body.locked).toBe(false);
  });
});
