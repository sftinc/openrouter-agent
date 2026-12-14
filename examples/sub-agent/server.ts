/**
 * Sub-agent — an Agent passed into another Agent's `tools` array. The parent
 * invokes the child like any tool; the child runs its own loop and returns
 * its final text back to the parent.
 *
 * From this repo:
 *   npm run demo:sub-agent
 *
 * From a project that has installed `@sftinc/openrouter-agent`:
 *   1. Copy this file into your project.
 *   2. Run: `OPENROUTER_API_KEY=sk-... node server.ts`
 *      (Node 22.18 or later runs TypeScript directly.)
 *
 * Env vars:
 *   OPENROUTER_API_KEY (required) — OpenRouter API key.
 */
import { setOpenRouterClient, Agent } from "@sftinc/openrouter-agent";

setOpenRouterClient({
  referer: "https://github.com/sftinc/openrouter-agent",
  title: "openrouter-agent: sub-agent",
  chat: {
    max_completion_tokens: 1000,
    temperature: 0.3,
    reasoning: { effort: "none" },
  },
});

// A subagent is just an Agent passed into another Agent's `tools` array.
// The parent invokes it like any tool; the child runs its own loop and
// returns its final text back to the parent.
const haikuWriter = new Agent({
  name: "haiku-writer",
  description:
    "Writes a single haiku on the given topic. Input: { input: string } describing the topic.",
  systemPrompt: "You write a single 5-7-5 haiku. Output only the haiku.",
});

const orchestrator = new Agent({
  name: "orchestrator",
  description: "Delegates creative writing tasks to specialist subagents.",
  systemPrompt:
    "When asked for a poem, call the haiku-writer tool. Then return the haiku to the user.",
  tools: [haikuWriter],
});

const result1 = await orchestrator.run("Write me a haiku about the ocean.");

console.log("[1 content]", result1.content);
console.log("\n[1 result]");
console.dir(result1, { depth: null });
