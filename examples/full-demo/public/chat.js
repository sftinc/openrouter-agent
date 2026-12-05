import { loadChats, removeChat, renameChat, renderChatList, saveChat } from "./chat-list.js";
import {
  addUserMessage,
  createMessageList,
  createTurn,
  pinToTop,
  renderHistory,
  showBanner,
  triageChips,
} from "./chat-view.js";
import { initComposer } from "./composer.js";
import { createTrace, DECLINED, formatCost } from "./trace.js";

const messagesEl = document.getElementById("messages");
const traceEl = document.getElementById("trace");
const titleEl = document.getElementById("chat-title");
const chatListEl = document.getElementById("chat-list");
const newChatButton = document.getElementById("new-chat");

// Vanilla mirror of the SDK's defaultDisplay and displayOf. Inlined so the demo stays
// bundler-free; keep in sync with `src/agent/events.ts` if titles change.
export function defaultDisplay(event) {
  switch (event.type) {
    case "agent:start":
      return { title: `Starting ${event.agentName}` };
    case "agent:end": {
      const seconds = Math.max(1, Math.round((event.elapsedMs ?? 0) / 1000));
      const errored = event.result?.stopReason === "error";
      return {
        title: errored ? `Completed with errors in ${seconds}s` : `Completed in ${seconds}s`,
      };
    }
    case "message:delta":
      return { title: "Message delta" };
    case "message":
      return { title: "Message" };
    case "message:preamble":
      return { title: "Preamble" };
    case "tool:approval":
      return { title: `Waiting for approval to run ${event.toolName}` };
    case "tool:start":
      return { title: `Running ${event.toolName}` };
    case "tool:progress":
      return { title: `Still running (${Math.round((event.elapsedMs ?? 0) / 1000)}s)` };
    case "tool:end": {
      const seconds = Math.max(1, Math.round((event.elapsedMs ?? 0) / 1000));
      return {
        title:
          "error" in event
            ? `${event.toolName} failed after ${seconds}s`
            : `Completed ${event.toolName} in ${seconds}s`,
      };
    }
    case "retry": {
      const seconds = Math.max(1, Math.round((event.delayMs ?? 0) / 1000));
      return { title: `Retrying in ${seconds}s (attempt ${event.attempt + 1})` };
    }
    case "error":
      return { title: "Error", content: event.error?.message };
    default:
      return { title: event.type };
  }
}

export function displayOf(event) {
  return event.display ?? defaultDisplay(event);
}

/** Calls `onEvent` for each NDJSON line of the response body. */
export async function readEvents(body, onEvent) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) onEvent(JSON.parse(line));
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer));
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
// What each tool's chip says once it has finished; other tools show their displayOf title.
const CHIP_LABELS = {
  web_search: (event) =>
    `Searched the web, ${plural(event.metadata?.sources?.length ?? 0, "source")}`,
  triage_ticket: () => "Triaged the ticket",
  remember: () => "Saved a note",
  recall: () => "Checked notes",
  research_assistant: () => "Researched the topic",
  calculator: () => "Calculated",
  current_time: () => "Checked the time",
};

const BANNERS = {
  stopped: "Stopped. This turn isn't saved, so it won't be here after a reload.",
  busy: "This chat is still answering somewhere else. Wait for it, or stop it there.",
  max_turns: "The assistant hit its step limit before finishing. Ask it to continue.",
  length: "The answer hit the length limit. Ask for the rest, or pick a lower reasoning effort.",
  content_filter: "The provider's content filter stopped this answer. Try rephrasing.",
};
const capBanner = (maxCost) =>
  `This run reached its ${formatCost(maxCost)} spending cap and stopped. A run can pass the cap by one model call and its tools. The chat is saved; send another message to go on.`;
const errorBanner = (message) =>
  `Something went wrong: ${message.replace(/[.\s]+$/, "")}. This turn isn't saved; try again.`;

const NEW_TITLE = "New chat";
const GONE = "That chat is gone: it never finished a turn, or it expired.";

// Every chat opened in this page, by its server id; a chat with no id yet is keyed by a local one.
// A chat that is not shown keeps streaming into its own detached DOM.
const states = new Map();
let active = null;
let localKeys = 0;

function makeState(id, title) {
  const key = id ?? `new-${++localKeys}`;
  const state = {
    key,
    id,
    title,
    listEl: createMessageList(),
    trace: createTrace(),
    controller: null,
    topRunId: null,
    turn: null,
    waiting: new Set(),
  };
  states.set(key, state);
  return state;
}

const refreshList = () =>
  renderChatList(chatListEl, {
    activeId: active?.id ?? null,
    onOpen: openChat,
    onDelete: deleteChat,
  });

/** Puts the chat in the message pane and the trace pane. */
function show(state) {
  // A chat that never reached the server has no row to come back to.
  if (active && active !== state && !active.id && !active.controller) states.delete(active.key);
  active = state;
  const previous = messagesEl.querySelector(".list");
  if (previous) previous.replaceWith(state.listEl);
  else messagesEl.append(state.listEl);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  traceEl.replaceChildren(state.trace.el);
  titleEl.textContent = state.title || NEW_TITLE;
  composer.setRunning(Boolean(state.controller));
  composer.note(state.waiting.size ? WAITING_NOTE : "");
  refreshList();
}

const composer = initComposer({
  onSend: (input) => send(active, input),
  onStop: () => stop(active),
});

export function newChat() {
  // An empty chat is already the one to type in.
  const fresh = active && !active.id && !active.controller && !active.listEl.hasChildNodes();
  show(fresh ? active : makeState(null, ""));
  composer.focus();
}

/** Shows a chat from this page, or loads it from the server first. */
export async function openChat(id) {
  const open = states.get(id);
  if (open) return show(open);
  const response = await fetch(`/api/chats/${encodeURIComponent(id)}`).catch(() => null);
  if (!response?.ok) {
    if (response?.status === 404) {
      removeChat(id);
      newChat();
      composer.note(GONE);
    } else {
      composer.note("Couldn't load that chat. Check your connection and try again.");
    }
    return;
  }
  const { messages } = await response.json();
  const state = states.get(id) ?? makeState(id, loadChats().find((c) => c.id === id)?.title ?? "");
  if (!state.listEl.hasChildNodes()) {
    renderHistory(state.listEl, messages);
    state.trace.renderHistory(messages);
  }
  show(state);
}

/** Stops the chat if it is running, deletes it on the server and drops it from the list. */
export async function deleteChat(id) {
  const state = states.get(id);
  state?.controller?.abort();
  state?.trace.settleRunning("Stopped");
  await fetch(`/api/chats/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
  removeChat(id);
  states.delete(id);
  if (state === active) newChat();
  else refreshList();
  newChatButton.focus();
}

const WAITING_NOTE = "Waiting for your answer: Approve or Deny in the run trace.";

/** A call that waited for approval has an answer (or the run ended): drops its "waiting" note. */
function answered(state, toolUseId) {
  if (state.waiting.delete(toolUseId) && !state.waiting.size && state === active) composer.note("");
}

/** Sends the user's answer for a waiting call: "ok" once taken, "gone" when nothing waits for it. */
async function answerApproval(state, toolUseId, allow) {
  const response = await fetch(
    `/api/chats/${encodeURIComponent(state.id)}/approvals/${encodeURIComponent(toolUseId)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allow }),
    },
  );
  if (response.ok) return "ok";
  if (response.status === 404) return "gone";
  throw new Error(`HTTP ${response.status}`);
}

// Every event feeds the trace by runId, child runs included; only the top run paints the chat.
function traceEvent(state, event) {
  const { trace } = state;
  switch (event.type) {
    case "agent:start":
      return trace.agentStart(event);
    case "message:delta":
      return trace.writing(event.runId);
    case "message:preamble": {
      // The model narrating before a tool call is not the answer: it moves from the bubble to the trace.
      const text =
        event.runId === state.topRunId ? state.turn?.takePreamble() : event.message?.content;
      if (typeof text === "string" && text.trim()) trace.note(event.runId, text.trim());
      return;
    }
    case "tool:approval":
      return trace.approval(event, (allow) => answerApproval(state, event.toolUseId, allow));
    case "tool:start":
      return trace.toolStart(event);
    case "tool:progress":
      return trace.toolProgress(event);
    case "tool:end":
      return trace.toolEnd(event);
    case "retry":
      return trace.retry(event);
    case "agent:end":
      return trace.agentEnd(event);
  }
}

function handleEvent(state, event, run) {
  if (event.type === "agent:start" && !event.parentRunId && state.topRunId === null) {
    state.topRunId = event.runId;
    state.turn = createTurn(state.listEl);
    state.trace.agentStart(event);
    return;
  }
  traceEvent(state, event);
  if (event.type === "agent:end" && event.runId === state.topRunId) run.ended = true;
  // Subagent events bubble into the stream; only the top run paints the chat.
  if (event.runId !== state.topRunId || !state.turn) return;
  const { turn, listEl } = state;
  const fail = (message) => {
    turn.interrupt();
    if (run.errorShown) return;
    run.errorShown = true;
    showBanner(listEl, "error", errorBanner(message));
  };
  switch (event.type) {
    case "message:delta":
      turn.appendDelta(event.content);
      break;
    case "message":
      turn.finish(event.message);
      break;
    case "tool:approval":
      turn.addToolChip(event.toolUseId, defaultDisplay(event).title);
      state.waiting.add(event.toolUseId);
      if (state === active) composer.note(WAITING_NOTE);
      break;
    case "tool:start":
      answered(state, event.toolUseId);
      turn.addToolChip(event.toolUseId, displayOf(event).title);
      break;
    case "tool:end":
      answered(state, event.toolUseId);
      if (event.error === DECLINED) {
        turn.settleToolChip(event.toolUseId, `Declined ${event.toolName}`, "declined");
        break;
      }
      if ("error" in event) {
        turn.settleToolChip(event.toolUseId, displayOf(event).title, "error");
        break;
      }
      turn.settleToolChip(
        event.toolUseId,
        CHIP_LABELS[event.toolName]?.(event) ?? displayOf(event).title,
        "done",
      );
      if (event.toolName === "web_search") turn.addSources(event.metadata?.sources ?? []);
      if (event.toolName === "triage_ticket") turn.addTriage(triageChips(event.metadata?.answers));
      break;
    case "error":
      fail(event.error?.message ?? "unknown error");
      break;
    case "agent:end": {
      const { stopReason, error, content } = event.result;
      if (stopReason === "error") fail(error?.message ?? "unknown error");
      // Past a stop other than "done", `content` is a pre-tool preamble the trace already holds.
      else turn.finish(stopReason === "done" ? { content } : undefined);
      if (stopReason === "max_cost") showBanner(listEl, "info", capBanner(run.maxCost));
      else if (BANNERS[stopReason]) showBanner(listEl, "info", BANNERS[stopReason]);
      break;
    }
  }
}

/** Keeps the chat's list entry in step with the id the server answered with. */
function saveSession(state, message, sessionId) {
  if (state.id !== sessionId) {
    // A first turn that was stopped or failed was never saved, so the server issued a new id.
    if (state.id) renameChat(state.id, sessionId);
    states.delete(state.key);
    state.key = state.id = sessionId;
    states.set(sessionId, state);
  }
  if (!state.title) state.title = message.replace(/\s+/g, " ").trim().slice(0, 60);
  saveChat({ id: sessionId, title: state.title, updatedAt: Date.now() });
  if (state === active) titleEl.textContent = state.title;
  refreshList();
}

/** `attachments` are the composer's `{ name, type, data, size, url }`; `model` and `effort` are the pickers' values. */
export async function send(state, { message, attachments = [], model, effort }) {
  const controller = new AbortController();
  state.controller = controller;
  state.topRunId = null;
  state.turn = null;
  state.waiting.clear();
  const run = { errorShown: false, ended: false };
  if (state === active) composer.setRunning(true);
  const bubble = addUserMessage(state.listEl, message, attachments);
  pinToTop(state.listEl, bubble);
  // The server refused the message before any run began: take the bubble back out and give
  // the draft back, so sending again does not show it twice.
  const restore = () => {
    bubble.remove();
    state.listEl.style.minHeight = "";
    composer.setText(message);
    composer.setAttachments(attachments);
  };
  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message,
        sessionId: state.id,
        model: model || undefined,
        effort,
        attachments: attachments.length
          ? attachments.map(({ name, type, data }) => ({ name, type, data }))
          : undefined,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      signal: controller.signal,
    });
    if (response.status === 409) {
      showBanner(state.listEl, "info", BANNERS.busy);
      if (state === active) restore();
      return;
    }
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => ({}));
      const error = body.error ?? `HTTP ${response.status}`;
      if (state === active) {
        restore();
        composer.note(error);
      } else {
        showBanner(state.listEl, "error", errorBanner(error));
      }
      return;
    }
    const sessionId = response.headers.get("X-Session-Id");
    if (sessionId) saveSession(state, message, sessionId);
    run.maxCost = Number(response.headers.get("X-Max-Cost"));
    state.trace.setCap(run.maxCost);
    await readEvents(response.body, (event) => handleEvent(state, event, run));
    if (!run.ended) throw new Error("the connection dropped");
  } catch (err) {
    if (controller.signal.aborted) return;
    // A throw from onEvent (a malformed line, say) leaves the stream open: cancel it, so the server stops too.
    controller.abort();
    state.turn?.interrupt();
    state.trace.settleRunning("Failed");
    if (!run.errorShown) showBanner(state.listEl, "error", errorBanner(err.message ?? String(err)));
  } finally {
    state.controller = null;
    if (state.waiting.size) {
      state.waiting.clear();
      if (state === active) composer.note("");
    }
    // A new chat that is not shown and never got an id has no list row to come back to.
    if (!state.id && state !== active) states.delete(state.key);
    if (state === active) {
      composer.setRunning(false);
      composer.focus();
    }
  }
}

export function stop(state) {
  if (!state.controller) return;
  state.controller.abort();
  state.turn?.interrupt();
  state.trace.settleRunning("Stopped");
  showBanner(state.listEl, "info", BANNERS.stopped);
}

newChatButton.addEventListener("click", newChat);

newChat();
