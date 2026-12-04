import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { handleAgentRun, DEFAULT_CHAT_MODEL } from "@sftinc/openrouter-agent";
import type { ContentPart, Message } from "@sftinc/openrouter-agent";
import { agent, client, sessionStore } from "./agent.js";
import { notes } from "./notes.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const PUBLIC_DIR = resolve(__dirname, "public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const MB = 1024 * 1024;
/** Largest request body `/api/chat` and `/api/transcribe` read. Bigger gets a 413. */
const MAX_BODY_BYTES = 14 * MB;
const MAX_ATTACHMENT_BYTES = 5 * MB;
const MAX_ATTACHMENTS_BYTES = 10 * MB;
const MAX_AUDIO_BYTES = 10 * MB;
/** Spending cap per run, in US dollars. Sent to the browser as `X-Max-Cost`. */
const MAX_COST = 1;

/** Models the browser's picker offers, in order. */
export const MODELS: { id: string; label: string; isDefault: boolean }[] = [
  { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5" },
  { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5" },
  { id: "anthropic/claude-opus-5.5", label: "Claude Opus 5.5" },
  { id: "openai/gpt-6-luna", label: "GPT-6 Luna" },
  { id: DEFAULT_CHAT_MODEL, label: "GPT-6.1 Terra" },
  { id: "openai/gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { id: "google/gemini-4-neon", label: "Gemini 4 Neon" },
].map((m) => ({ ...m, isDefault: m.id === DEFAULT_CHAT_MODEL }));

const EFFORTS = ["low", "medium", "high"] as const;
const ATTACHMENT_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf"];
/** What `MediaRecorder` produces in Chrome, Firefox and Safari, plus two common files. */
const AUDIO_FORMATS = ["webm", "ogg", "m4a", "mp3", "wav"];
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Tool calls waiting for the user's answer, by `<sessionId>:<toolUseId>`. */
const pendingApprovals = new Map<string, (allow: boolean) => void>();

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

/**
 * Reads and parses a JSON request body, counting bytes as they arrive. Past
 * `maxBytes` it stops reading and resolves `{ status: 413 }`; the caller answers
 * and closes the connection.
 */
function readJson(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ body: unknown } | { status: 400 | 413; error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.removeAllListeners("data");
        req.pause();
        resolve({ status: 413, error: "That request is too large." });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve({ body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      } catch {
        resolve({ status: 400, error: "The request body is not valid JSON." });
      }
    });
    req.on("error", () => resolve({ status: 400, error: "The request could not be read." }));
  });
}

/** Reads the body, or sends the 400/413 and returns null. */
async function readBody(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Record<string, unknown> | null> {
  const read = await readJson(req, MAX_BODY_BYTES);
  if ("error" in read) {
    res.setHeader("Connection", "close");
    sendJson(res, read.status, { error: read.error });
    return null;
  }
  if (typeof read.body !== "object" || read.body === null || Array.isArray(read.body)) {
    sendJson(res, 400, { error: "Send a JSON object." });
    return null;
  }
  return read.body as Record<string, unknown>;
}

function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length >= 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Checks `attachments` and returns the content parts, or an error sentence. */
function attachmentParts(value: unknown): ContentPart[] | string {
  if (!Array.isArray(value)) return "Attachments must be a list.";
  const parts: ContentPart[] = [];
  let total = 0;
  for (const item of value) {
    const { name, type, data } = (item ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || name.length > 200) {
      return "Each attachment needs a name of 200 characters or fewer.";
    }
    if (typeof type !== "string" || !ATTACHMENT_TYPES.includes(type)) {
      return "Attach only PNG, JPEG, WebP or GIF images, or PDF files.";
    }
    if (typeof data !== "string" || !BASE64.test(data)) {
      return "Each attachment must be base64 data.";
    }
    const size = Buffer.byteLength(data, "base64");
    if (size > MAX_ATTACHMENT_BYTES) return "Each attachment must be 5 MB or smaller.";
    total += size;
    if (total > MAX_ATTACHMENTS_BYTES) return "Attachments must total 10 MB or less.";
    const url = `data:${type};base64,${data}`;
    parts.push(
      type === "application/pdf"
        ? { type: "file", file: { filename: name, file_data: url } }
        : { type: "image_url", image_url: { url } },
    );
  }
  return parts;
}

/**
 * `POST /api/chat`: validates the body, then streams the run as NDJSON. The
 * body is `{ message, sessionId?, model?, effort?, timezone?, attachments? }`.
 */
export async function handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req, res);
  if (!body) return;
  const { model, effort = "low", timezone = "UTC", attachments } = body;

  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) return sendJson(res, 400, { error: "Write a message first." });
  if (model !== undefined && !MODELS.some((m) => m.id === model)) {
    return sendJson(res, 400, { error: "Pick a model from the list." });
  }
  if (!EFFORTS.includes(effort as (typeof EFFORTS)[number])) {
    return sendJson(res, 400, { error: "Effort must be low, medium or high." });
  }
  if (!isTimeZone(timezone)) return sendJson(res, 400, { error: "Unknown time zone." });
  const parts = attachments === undefined ? [] : attachmentParts(attachments);
  if (typeof parts === "string") return sendJson(res, 400, { error: parts });

  // Session ids are owned by the server. The client only echoes back whatever
  // we gave it last. If the client sent nothing, or sent an id we don't
  // recognize, mint a fresh one and return it via the X-Session-Id response
  // header. This prevents a client from dictating or guessing session ids.
  const claimed = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  const isKnown = claimed ? (await sessionStore.get(claimed)) !== null : false;
  const sessionId = isKnown ? claimed : crypto.randomUUID();

  const input: string | Message[] = parts.length
    ? [{ role: "user", content: [{ type: "text", text: message }, ...parts] }]
    : message;
  await handleAgentRun(agent, input, res, {
    sessionId,
    headers: { "X-Max-Cost": String(MAX_COST) },
    runOptions: {
      maxCost: MAX_COST,
      client: {
        ...(typeof model === "string" && { model }),
        reasoning: { effort: effort as (typeof EFFORTS)[number] },
      },
      context: { timezone, sessionId },
      // Waits for `POST /api/chats/<id>/approvals/<toolUseId>`; Stop or a closed tab denies.
      approve: (request, signal) =>
        new Promise<boolean>((resolve) => {
          const key = `${sessionId}:${request.toolUseId}`;
          const settle = (allow: boolean) => {
            pendingApprovals.delete(key);
            resolve(allow);
          };
          if (signal?.aborted) return settle(false);
          pendingApprovals.set(key, settle);
          signal?.addEventListener("abort", () => settle(false), { once: true });
        }),
    },
  });
}

/** `GET /api/models`: the picker's list. */
export function handleModels(res: ServerResponse): void {
  sendJson(res, 200, MODELS);
}

/** `GET /api/chats/<id>`: the stored messages of a chat, or 404. */
export async function handleGetChat(id: string, res: ServerResponse): Promise<void> {
  const record = await sessionStore.get(id);
  if (record === null) return sendJson(res, 404, { error: "No such chat." });
  sendJson(res, 200, { messages: record.messages });
}

/** `DELETE /api/chats/<id>`: drops the chat's history and its notes. Always 204. */
export async function handleDeleteChat(id: string, res: ServerResponse): Promise<void> {
  await sessionStore.delete(id);
  notes.delete(id);
  res.writeHead(204).end();
}

/**
 * `POST /api/chats/<id>/approvals/<toolUseId>`: `{ allow }` answers a call the run is waiting on.
 * 204 once answered; 404 when nothing waits (already answered, stopped or never asked).
 */
export async function handleApproval(
  id: string,
  toolUseId: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readBody(req, res);
  if (!body) return;
  if (typeof body.allow !== "boolean")
    return sendJson(res, 400, { error: "Send allow as true or false." });
  const settle = pendingApprovals.get(`${id}:${toolUseId}`);
  if (!settle) return sendJson(res, 404, { error: "Nothing is waiting for that answer." });
  settle(body.allow);
  res.writeHead(204).end();
}

/** `POST /api/transcribe`: `{ data, format }` in, `{ text }` out. */
export async function handleTranscribe(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req, res);
  if (!body) return;
  const { data, format } = body;

  if (typeof format !== "string" || !AUDIO_FORMATS.includes(format)) {
    return sendJson(res, 400, { error: `Audio format must be ${AUDIO_FORMATS.join(", ")}.` });
  }
  if (typeof data !== "string" || !data || !BASE64.test(data)) {
    return sendJson(res, 400, { error: "The audio must be base64 data." });
  }
  if (Buffer.byteLength(data, "base64") > MAX_AUDIO_BYTES) {
    return sendJson(res, 400, { error: "The audio must be 10 MB or smaller." });
  }
  try {
    const { text } = await client.audio.transcriptions.create({ input_audio: { data, format } });
    sendJson(res, 200, { text });
  } catch (err) {
    sendJson(res, 502, { error: `Couldn't transcribe: ${(err as Error).message}` });
  }
}

export async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
  const relative = pathname === "/" ? "/index.html" : pathname;
  const filePath = join(PUBLIC_DIR, relative);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  try {
    const data = await readFile(filePath);
    const mime = MIME[extname(filePath)] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": mime });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
}
