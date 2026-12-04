import { describe, test, expect } from "vitest";
import { AgentRun } from "../../src/agent/AgentRun.js";
import type { AgentEvent } from "../../src/agent/events.js";
import { agentEnd, agentStart, makeResult } from "../fixtures/events.js";

function runWithEvents(events: AgentEvent[]): AgentRun {
  return new AgentRun(async (emit) => {
    for (const e of events) {
      await Promise.resolve();
      emit(e);
    }
  });
}

describe("AgentRun", () => {
  test("await resolves with the Result from agent:end", async () => {
    const run = runWithEvents([
      agentStart(),
      agentEnd("r1", makeResult({ content: "hi" })),
    ]);
    const result = await run;
    expect(result.content).toBe("hi");
  });

  test("iteration yields every event in order", async () => {
    const events: AgentEvent[] = [
      agentStart(),
      { type: "message:delta", runId: "r1", content: "he" },
      { type: "message:delta", runId: "r1", content: "llo" },
      agentEnd("r1", makeResult({ content: "hello" })),
    ];
    const run = runWithEvents(events);
    const seen: AgentEvent[] = [];
    for await (const ev of run) seen.push(ev);
    expect(seen.map((e) => e.type)).toEqual([
      "agent:start",
      "message:delta",
      "message:delta",
      "agent:end",
    ]);
  });

  test("iterate + await same handle returns the same result", async () => {
    const events: AgentEvent[] = [
      agentStart(),
      agentEnd("r1", makeResult({ content: "x" })),
    ];
    const run = runWithEvents(events);
    const seen: AgentEvent[] = [];
    for await (const ev of run) seen.push(ev);
    const result = await run;
    expect(result.content).toBe("x");
    expect(seen.length).toBe(2);
  });

  test("awaiting .result twice returns the memoized Result", async () => {
    const run = runWithEvents([
      agentStart(),
      agentEnd("r1", makeResult({ content: "y" })),
    ]);
    const a = await run.result;
    const b = await run.result;
    expect(a).toBe(b);
  });

  test("second [Symbol.asyncIterator]() call throws", () => {
    const run = runWithEvents([
      agentStart(),
      agentEnd(),
    ]);
    run[Symbol.asyncIterator]();
    expect(() => run[Symbol.asyncIterator]()).toThrow(/already/i);
  });

  test("events emitted synchronously before iterator attach are buffered", async () => {
    const run = new AgentRun(async (emit) => {
      emit(agentStart());
      emit({ type: "message:delta", runId: "r1", content: "a" });
      emit({ type: "message:delta", runId: "r1", content: "b" });
      emit(agentEnd("r1", makeResult({ content: "ab" })));
    });
    await Promise.resolve();
    const seen: AgentEvent[] = [];
    for await (const ev of run) seen.push(ev);
    expect(seen.length).toBe(4);
  });

  test("loop error rejects result and iteration", async () => {
    const run = new AgentRun(async (emit) => {
      emit(agentStart());
      throw new Error("kaboom");
    });
    await expect(run.result).rejects.toThrow("kaboom");
    const run2 = new AgentRun(async (emit) => {
      emit(agentStart());
      throw new Error("kaboom");
    });
    await expect(async () => {
      for await (const _ of run2) void _;
    }).rejects.toThrow("kaboom");
  });

  test("filters agent:end by outer runId (subagent bubbling)", async () => {
    const run = runWithEvents([
      agentStart("outer"),
      agentStart("inner", { agentName: "sub", parentRunId: "outer" }),
      agentEnd("inner", makeResult({ content: "SUB" })),
      agentEnd("outer", makeResult({ content: "TOP" })),
    ]);
    const result = await run;
    expect(result.content).toBe("TOP");
  });
});
