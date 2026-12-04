/**
 * @file The `remember` and `recall` tools: a per-chat memory.
 *
 * Notes live in memory, keyed by session id, and are dropped only when the
 * chat is deleted. Each note is embedded with `deps.embed` when saved, and
 * `recall` ranks a chat's notes against the query by cosine similarity.
 * Copy this file into your own project to reuse it.
 */

import { z } from "zod";
import { Tool } from "@sftinc/openrouter-agent";
import type { ToolDeps } from "@sftinc/openrouter-agent";

/** Notes per session id. `handleDeleteChat` in `backend.ts` deletes a chat's entry with the chat. */
export const notes = new Map<string, { text: string; vector: number[] }[]>();

/** Cosine similarity of two equal-length vectors. */
function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! ** 2;
    normB += b[i]! ** 2;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB) || 1);
}

/** Embeds `text` and returns its vector. */
async function embedText(text: string, deps: ToolDeps): Promise<number[]> {
  const embedding = (await deps.embed({ input: text })).data[0]?.embedding;
  if (!Array.isArray(embedding)) throw new Error("The embedding came back in an unexpected format");
  return embedding;
}

/** The id of the chat this call belongs to. */
function sessionIdOf(deps: ToolDeps): string {
  const id = deps.context?.sessionId;
  if (typeof id !== "string") throw new Error("This chat has no session yet");
  return id;
}

/** Saves a note for the rest of the chat, once the user approves it. */
export const remember = new Tool({
  name: "remember",
  description:
    "Save a short note about the user for the rest of this chat. Use it when the user asks you to remember something.",
  inputSchema: z.object({
    note: z.string().min(1).max(500).describe("The fact to remember, in one sentence."),
  }),
  needsApproval: true,
  execute: async ({ note }, deps) => {
    const sessionId = sessionIdOf(deps);
    const vector = await embedText(note, deps);
    notes.set(sessionId, [...(notes.get(sessionId) ?? []), { text: note, vector }]);
    return "Saved.";
  },
  display: { title: "Remembering a note" },
});

/** Finds the saved notes closest in meaning to a query. */
export const recall = new Tool({
  name: "recall",
  description:
    "Look up notes saved earlier in this chat, best match first. Use it before answering anything that depends on what the user told you earlier.",
  inputSchema: z.object({
    query: z.string().min(1).describe("What to look for, in plain words."),
    limit: z.number().int().min(1).max(10).default(3).describe("How many notes to return."),
  }),
  execute: async ({ query, limit }, deps) => {
    const saved = notes.get(sessionIdOf(deps));
    if (!saved?.length) return "No notes saved in this chat yet.";
    const vector = await embedText(query, deps);
    return saved
      .map((n) => ({ note: n.text, score: Math.round(cosine(vector, n.vector) * 100) / 100 }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  },
  display: { title: (args) => `Recalling: ${args.query}` },
});
