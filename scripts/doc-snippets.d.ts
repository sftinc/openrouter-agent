import type { Agent, Message, OpenRouterClient, Result, Tool } from "@sftinc/openrouter-agent";
import type { ServerResponse } from "node:http";

// Names the README and docs/api samples use without defining them.
declare global {
  const agent: Agent;
  const result: Result;
  const client: OpenRouterClient;
  const messages: Message[];
  const input: string;
  const sessionId: string;
  const res: ServerResponse;
  const webSearch: Tool<{ query: string }>;
  const currentTime: Tool<Record<string, never>>;
  const telemetry: { record(event: unknown): void };
  class MyTransientError extends Error {}
  const document: { querySelector(selector: string): { textContent: string | null } | null };
  const reply: {
    send(body: unknown): unknown;
    code(status: number): { send(body: unknown): unknown };
  };
}
export {};
