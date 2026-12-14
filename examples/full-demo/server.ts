/**
 * Full demo — HTTP server with a streaming chat UI. Demonstrates streaming
 * agent events to the browser, a multi-tool agent, and session persistence.
 *
 * Entry point: this file. Companion files in the same folder
 * (`agent.ts`, `backend.ts`, `notes.ts`, `triage.ts`, `public/`) are loaded from here.
 *
 * From this repo:
 *   npm run demo:full-demo
 *   # then open http://localhost:3000
 *
 * From a project that has installed `@sftinc/openrouter-agent`:
 *   1. Copy the entire `examples/full-demo/` folder into your project.
 *   2. Run: `OPENROUTER_API_KEY=sk-... node server.ts`
 *      (Node 22.18 or later runs TypeScript directly.)
 *
 * Routes:
 *   POST   /api/chat        stream a run as NDJSON; the session id comes back in `X-Session-Id`
 *   GET    /api/models      the model picker's list
 *   GET    /api/chats/<id>  a chat's stored messages
 *   DELETE /api/chats/<id>  drop a chat's history and notes
 *   POST   /api/chats/<id>/approvals/<toolUseId>  `{ allow }` answers a tool call waiting for approval
 *   POST   /api/transcribe  `{ data, format }` to `{ text }`
 *   GET    anything else    static files from `public/`
 *
 * Known limitation: a note the agent saved in a turn that is then stopped
 * stays saved, though the turn is gone from the history. Notes are dropped
 * only when the chat is deleted.
 *
 * Env vars:
 *   OPENROUTER_API_KEY (required) — OpenRouter API key.
 *   PORT             (optional)   — HTTP port. Defaults to 3000.
 */
import { createServer } from "node:http";
import {
  handleApproval,
  handleChat,
  handleDeleteChat,
  handleGetChat,
  handleModels,
  handleTranscribe,
  serveStatic,
} from "./backend.ts";

const PORT = Number(process.env.PORT ?? 3000);
const CHAT_ROUTE = /^\/api\/chats\/([^/]+)$/;
const APPROVAL_ROUTE = /^\/api\/chats\/([^/]+)\/approvals\/([^/]+)$/;

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const { pathname } = url;
    const chatId = CHAT_ROUTE.exec(pathname)?.[1];
    const id = chatId === undefined ? undefined : decodeURIComponent(chatId);

    const approval = APPROVAL_ROUTE.exec(pathname);
    if (req.method === "POST" && approval) {
      const [, chat, call] = approval;
      return await handleApproval(decodeURIComponent(chat!), decodeURIComponent(call!), req, res);
    }
    if (req.method === "POST" && pathname === "/api/chat") return await handleChat(req, res);
    if (req.method === "POST" && pathname === "/api/transcribe") {
      return await handleTranscribe(req, res);
    }
    if (req.method === "GET" && pathname === "/api/models") return handleModels(res);
    if (id !== undefined && req.method === "GET") return await handleGetChat(id, res);
    if (id !== undefined && req.method === "DELETE") return await handleDeleteChat(id, res);
    if (req.method === "GET") return await serveStatic(pathname, res);

    res.writeHead(405, { "Content-Type": "text/plain" });
    res.end("Method not allowed");
  } catch (err) {
    // Never log a request body; the message alone is enough.
    console.error("request failed:", (err as Error).message);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Something went wrong on the server." }));
    } else {
      res.end();
    }
  }
});

server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`demo server ready: http://localhost:${PORT}`);
  if (!process.env.OPENROUTER_API_KEY) {
    // eslint-disable-next-line no-console
    console.warn("warning: OPENROUTER_API_KEY is not set; chat calls will fail");
  }
});
