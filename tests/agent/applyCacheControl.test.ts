import { describe, test, expect } from "vitest";
import { applyCacheControl, resolveCacheControl } from "../../src/agent/applyCacheControl.js";
import type { Message } from "../../src/types/index.js";
import type { OpenRouterTool } from "../../src/openrouter/index.js";

const sampleTools: OpenRouterTool[] = [
  { type: "function", function: { name: "a", description: "", parameters: {} } },
  { type: "function", function: { name: "b", description: "", parameters: {} } },
  { type: "function", function: { name: "c", description: "", parameters: {} } },
];

describe("resolveCacheControl", () => {
  test("true → { type: 'ephemeral' }", () => {
    expect(resolveCacheControl(true)).toEqual({ type: "ephemeral" });
  });

  test("false → undefined", () => {
    expect(resolveCacheControl(false)).toBeUndefined();
  });

  test("undefined → undefined", () => {
    expect(resolveCacheControl(undefined)).toBeUndefined();
  });

  test("explicit object → passed through", () => {
    expect(resolveCacheControl({ type: "ephemeral" })).toEqual({ type: "ephemeral" });
  });
});

describe("applyCacheControl", () => {
  test("undefined config is a no-op", () => {
    const messages: Message[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ];
    const result = applyCacheControl(messages, sampleTools, undefined);
    expect(result.messages).toBe(messages);
    expect(result.tools).toBe(sampleTools);
  });

  test("empty config is a no-op", () => {
    const messages: Message[] = [{ role: "user", content: "hi" }];
    const result = applyCacheControl(messages, undefined, {});
    expect(result.messages).toBe(messages);
    expect(result.tools).toBeUndefined();
  });

  test("systemPrompt: true rewrites the system message to content parts with cache_control", () => {
    const messages: Message[] = [
      { role: "system", content: "you are helpful" },
      { role: "user", content: "hi" },
    ];
    const result = applyCacheControl(messages, undefined, { systemPrompt: true });
    expect(result.messages[0]).toEqual({
      role: "system",
      content: [
        { type: "text", text: "you are helpful", cache_control: { type: "ephemeral" } },
      ],
    });
    expect(result.messages[1]).toEqual({ role: "user", content: "hi" });
  });

  test("systemPrompt: true is a no-op when no system message is present", () => {
    const messages: Message[] = [{ role: "user", content: "hi" }];
    const result = applyCacheControl(messages, undefined, { systemPrompt: true });
    expect(result.messages).toBe(messages);
  });

  test("systemPrompt: false leaves the system message unchanged", () => {
    const messages: Message[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ];
    const result = applyCacheControl(messages, undefined, { systemPrompt: false });
    expect(result.messages).toBe(messages);
  });

  test("systemPrompt: { type: 'ephemeral' } object form produces the same wire shape as `true`", () => {
    const messages: Message[] = [{ role: "system", content: "sys" }];
    const byTrue = applyCacheControl(messages, undefined, { systemPrompt: true });
    const byObject = applyCacheControl(
      messages,
      undefined,
      { systemPrompt: { type: "ephemeral" } }
    );
    expect(byObject.messages).toEqual(byTrue.messages);
  });

  test("tools: true attaches cache_control to the last tool only", () => {
    const result = applyCacheControl([], sampleTools, { tools: true });
    expect(result.tools).toHaveLength(3);
    expect((result.tools as any[])[0]).toEqual(sampleTools[0]);
    expect((result.tools as any[])[1]).toEqual(sampleTools[1]);
    expect((result.tools as any[])[2]).toEqual({
      ...sampleTools[2],
      cache_control: { type: "ephemeral" },
    });
  });

  test("tools: { type, ttl } puts the ttl on the last tool's marker", () => {
    const result = applyCacheControl([], sampleTools, { tools: { type: "ephemeral", ttl: "1h" } });
    expect((result.tools as any[])[2].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
  });

  test("tools: true is a no-op when tools is undefined", () => {
    const result = applyCacheControl([], undefined, { tools: true });
    expect(result.tools).toBeUndefined();
  });

  test("tools: true marks the last function tool when a server tool comes after it", () => {
    const tools = [...sampleTools, { type: "openrouter:web_search" }] as OpenRouterTool[];
    const result = applyCacheControl([], tools, { tools: true });
    expect((result.tools as any[])[2].cache_control).toEqual({ type: "ephemeral" });
    expect((result.tools as any[])[3]).toEqual({ type: "openrouter:web_search" });
  });

  test("tools: true is a no-op when every tool is a server tool", () => {
    const tools = [{ type: "openrouter:datetime" }] as OpenRouterTool[];
    expect(applyCacheControl([], tools, { tools: true }).tools).toBe(tools);
  });

  test("tools: true is a no-op when tools is an empty array", () => {
    const empty: OpenRouterTool[] = [];
    const result = applyCacheControl([], empty, { tools: true });
    expect(result.tools).toBe(empty);
  });

  test("tools: false leaves the tools array unchanged", () => {
    const result = applyCacheControl([], sampleTools, { tools: false });
    expect(result.tools).toBe(sampleTools);
  });

  test("both flags on produces two independent breakpoints", () => {
    const messages: Message[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ];
    const result = applyCacheControl(messages, sampleTools, {
      systemPrompt: true,
      tools: true,
    });
    expect(result.messages[0]).toEqual({
      role: "system",
      content: [
        { type: "text", text: "sys", cache_control: { type: "ephemeral" } },
      ],
    });
    expect((result.tools as any[])[2]).toEqual({
      ...sampleTools[2],
      cache_control: { type: "ephemeral" },
    });
  });

  test("transform does not mutate the input messages array", () => {
    const messages: Message[] = [{ role: "system", content: "sys" }];
    const snapshot = JSON.parse(JSON.stringify(messages));
    applyCacheControl(messages, undefined, { systemPrompt: true });
    expect(messages).toEqual(snapshot);
  });

  test("transform does not mutate the input tools array", () => {
    const snapshot = JSON.parse(JSON.stringify(sampleTools));
    applyCacheControl([], sampleTools, { tools: true });
    expect(sampleTools).toEqual(snapshot);
  });
});
