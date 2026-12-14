/**
 * Scoped sessions — per-client authorization in userland.
 *
 * Demonstrates the pattern documented in docs/api/session.md
 * ("Scoping sessions to a user"): a client-scoped SessionStore is built
 * per request with the authenticated user's id baked in. The agent
 * interacts only with that scoped store, so reads/writes for a session
 * owned by another client are indistinguishable from "session does not
 * exist."
 *
 * This file uses an in-memory variant of that pattern so the example
 * runs out of the box. Production deployments would back it with SQL,
 * Redis, etc. — see docs/api/session.md for a Postgres sketch.
 *
 * From this repo:
 *   npm run demo:scoped-sessions
 *
 * From a project that has installed `@sftinc/openrouter-agent`:
 *   1. Copy this file into your project.
 *   2. Run: `OPENROUTER_API_KEY=sk-... node server.ts`
 *      (Node 22.18 or later runs TypeScript directly.)
 *
 * Env vars:
 *   OPENROUTER_API_KEY (required) — OpenRouter API key.
 */
import {
  Agent,
  setOpenRouterClient,
  type Message,
  type SessionRecord,
  type SessionStore,
} from "@sftinc/openrouter-agent";

setOpenRouterClient({
  referer: "https://github.com/sftinc/openrouter-agent",
  title: "openrouter-agent: scoped-sessions",
  chat: {
    max_completion_tokens: 200,
    temperature: 0,
    reasoning: { effort: "none" },
  },
});

/**
 * Client-scoped in-memory SessionStore.
 *
 * Backing storage is a single static Map shared across instances (this
 * is the "database" for the demo). Each instance is bound to one
 * clientId at construction time; reads return null for sessions owned by
 * a different client, and writes/deletes silently no-op on mismatch.
 *
 * Construct one per (client, request). The clientId is baked into the
 * instance and never leaves it — the agent never sees it, so no code
 * path could pass the wrong one.
 */
class ClientScopedInMemorySessionStore implements SessionStore {
  private static readonly db = new Map<string, { ownerId: string; record: SessionRecord }>();

  private readonly clientId: string;

  constructor(clientId: string) {
    this.clientId = clientId;
  }

  async get(sessionId: string): Promise<SessionRecord | null> {
    const entry = ClientScopedInMemorySessionStore.db.get(sessionId);
    if (!entry) return null;
    if (entry.ownerId !== this.clientId) return null; // not yours
    return {
      messages: [...entry.record.messages],
      createdAt: entry.record.createdAt,
      updatedAt: entry.record.updatedAt,
    };
  }

  async set(sessionId: string, messages: Message[]): Promise<void> {
    const existing = ClientScopedInMemorySessionStore.db.get(sessionId);
    if (existing && existing.ownerId !== this.clientId) return; // mismatched owner — silent no-op
    const nowIso = new Date().toISOString();
    ClientScopedInMemorySessionStore.db.set(sessionId, {
      ownerId: this.clientId,
      record: {
        messages: [...messages],
        createdAt: existing?.record.createdAt ?? nowIso,
        updatedAt: nowIso,
      },
    });
  }

  async delete(sessionId: string): Promise<void> {
    const existing = ClientScopedInMemorySessionStore.db.get(sessionId);
    if (!existing || existing.ownerId !== this.clientId) return;
    ClientScopedInMemorySessionStore.db.delete(sessionId);
  }
}

// In a real server you'd build the agent once per request, with the
// authenticated user's id baked into the scoped store.
function agentFor(clientId: string): Agent {
  return new Agent({
    name: "demo-assistant",
    description: "Demo assistant for the scoped-sessions example.",
    systemPrompt:
      "You are concise and helpful. Answer in one short sentence. " +
      "If you do not know something from prior turns, say so plainly.",
    sessionStore: new ClientScopedInMemorySessionStore(clientId),
  });
}

// Both clients use the same sessionId. The scoped store is what keeps
// them isolated — Bob can't read Alice's history even though he knows
// (or guesses) the id.
const sessionId = "shared-session-id";

// 1. Alice tells the agent a fact. The scoped store persists it under
//    Alice's clientId.
const aliceTurn = await agentFor("alice").run("Remember: my favorite color is purple.", {
  sessionId,
});
console.log("[alice]", aliceTurn.content);

// 2. Bob hits agent.run with the same sessionId. His scoped store sees
//    that the session belongs to Alice and returns null, so the agent
//    starts a fresh conversation — Bob does not get Alice's memory.
const bobTurn = await agentFor("bob").run(
  "What is my favorite color, based on what I told you earlier?",
  { sessionId },
);
console.log("[bob]  ", bobTurn.content);

// 3. Verify at the store layer that the isolation is real.
const aliceView = await new ClientScopedInMemorySessionStore("alice").get(sessionId);
const bobView = await new ClientScopedInMemorySessionStore("bob").get(sessionId);
console.log("\n[alice sees]", aliceView?.messages.length ?? 0, "messages under", sessionId);
console.log("[bob sees]  ", bobView?.messages.length ?? 0, "messages under", sessionId);
