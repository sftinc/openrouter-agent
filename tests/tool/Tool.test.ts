import { describe, test, expect } from "vitest";
import { z } from "zod";
import { Tool } from "../../src/tool/Tool.js";
import type { ToolDeps } from "../../src/tool/types.js";

const noopDeps: ToolDeps = {
  toolUseId: "c1",
  startedAt: 0,
  chat: async () => ({
    content: null,
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }),
  embed: async () => {
    throw new Error("not implemented");
  },
  transcribe: async () => {
    throw new Error("not implemented");
  },
  decide: async () => {
    throw new Error("not implemented");
  },
};

describe("Tool", () => {
  test("throws at construction when the schema has no JSON Schema form", () => {
    expect(
      () =>
        new Tool({
          name: "when",
          description: "d",
          inputSchema: z.object({ when: z.date() }),
          execute: async () => "x",
        }),
    ).toThrow();
  });

  test("toOpenRouterTool returns the object built at construction", () => {
    const t = new Tool({
      name: "t",
      description: "d",
      inputSchema: z.object({ a: z.string() }),
      execute: async () => "",
    });
    expect(t.toOpenRouterTool()).toBe(t.toOpenRouterTool());
  });

  test("stores name, description, and schema", () => {
    const tool = new Tool({
      name: "echo",
      description: "Echoes the input",
      inputSchema: z.object({ text: z.string() }),
      execute: async (args) => args.text,
    });
    expect(tool.name).toBe("echo");
    expect(tool.description).toBe("Echoes the input");
  });

  test("keeps needsApproval as given", () => {
    const base = {
      name: "rm",
      description: "d",
      inputSchema: z.object({}),
      execute: async () => "",
    };
    expect(new Tool({ ...base, needsApproval: true }).needsApproval).toBe(true);
    expect(new Tool(base).needsApproval).toBeUndefined();
  });

  test("execute returns string or ToolResult from handler", async () => {
    const tool = new Tool({
      name: "echo",
      description: "",
      inputSchema: z.object({ text: z.string() }),
      execute: async (args) => args.text,
    });
    const out = await tool.execute({ text: "hi" }, noopDeps);
    expect(out).toBe("hi");
  });

  test("toOpenRouterTool emits function tool with JSON schema parameters", () => {
    const tool = new Tool({
      name: "get_weather",
      description: "Returns current weather",
      inputSchema: z.object({
        city: z.string().describe("City name"),
        units: z.enum(["celsius", "fahrenheit"]).default("celsius"),
      }),
      execute: async () => "sunny",
    });
    const wire = tool.toOpenRouterTool();
    expect(wire.type).toBe("function");
    expect(wire.function.name).toBe("get_weather");
    expect(wire.function.description).toBe("Returns current weather");
    expect(typeof wire.function.parameters).toBe("object");
    const params = wire.function.parameters as { properties: Record<string, unknown> };
    expect(params.properties).toHaveProperty("city");
    expect(params.properties).toHaveProperty("units");
  });

  describe("toOpenRouterTool schema", () => {
    const params = (inputSchema: z.ZodType) =>
      new Tool({
        name: "t",
        description: "d",
        inputSchema,
        execute: async () => "",
      }).toOpenRouterTool().function.parameters as any;

    test("leaves .default() fields out of required", () => {
      const p = params(z.object({ city: z.string(), units: z.enum(["c", "f"]).default("c") }));
      expect(p.required).toEqual(["city"]);
      expect(p.additionalProperties).toBe(false);
    });

    test("keeps catchall and loose additionalProperties", () => {
      expect(params(z.object({ a: z.string() }).catchall(z.number())).additionalProperties).toEqual(
        { type: "number" },
      );
      expect(params(z.looseObject({ a: z.string() })).additionalProperties).toEqual({});
    });

    test("converts a .transform() schema", () => {
      expect(() => params(z.object({ a: z.string() }).transform((v) => v.a))).not.toThrow();
    });
  });
});
