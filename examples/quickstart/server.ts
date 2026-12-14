/**
 * Quickstart — minimal Agent with one custom Tool (a calculator).
 *
 * From this repo:
 *   npm run demo:quickstart
 *
 * From a project that has installed `@sftinc/openrouter-agent`:
 *   1. Copy this file into your project.
 *   2. Run: `OPENROUTER_API_KEY=sk-... node server.ts`
 *      (Node 22.18 or later runs TypeScript directly.)
 *
 * Env vars:
 *   OPENROUTER_API_KEY (required) — OpenRouter API key.
 */
import { z } from "zod";
import { setOpenRouterClient, Tool, Agent } from "@sftinc/openrouter-agent";

setOpenRouterClient({
  referer: "https://github.com/sftinc/openrouter-agent",
  title: "openrouter-agent: quickstart",
  chat: {
    max_completion_tokens: 1000,
    temperature: 0.3,
    reasoning: { effort: "none" },
  },
});

const calculator = new Tool<{ expression: string }>({
  name: "calculator",
  description: "Evaluate a basic arithmetic expression.",
  // Only digits, operators, parentheses and spaces reach the evaluator below.
  inputSchema: z.object({ expression: z.string().regex(/^[0-9+\-*/().\s]+$/) }),
  execute: async ({ expression }) =>
    // oxlint-disable-next-line typescript/no-implied-eval -- input is arithmetic only (schema above)
    String(Function(`"use strict"; return (${expression});`)()),
});

const agent = new Agent({
  name: "demo-assistant",
  description: "A helpful assistant with a calculator.",
  systemPrompt: "You are concise and helpful.",
  tools: [calculator],
});

const result = await agent.run("What is 347 * 29?");

console.log("[content]", result.content); // assistant's final content
console.log("\n[stopReason]", result.stopReason); // "done" | "max_turns" | "max_cost" | "length" | "content_filter" | "error" | "aborted"
console.log("\n[Usage]", result.usage); // token + cost totals across the whole run
