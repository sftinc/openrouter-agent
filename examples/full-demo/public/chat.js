import {
  addUserMessage,
  createMessageList,
  createTurn,
  showBanner,
  triageChips,
} from "./chat-view.js";
import { initComposer } from "./composer.js";
import { createTrace } from "./trace.js";

const SESSION_KEY = "openrouter-agent-demo-session";
const messagesEl = document.getElementById("messages");
const traceEl = document.getElementById("trace");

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
const errorBanner = (message) =>
  `Something went wrong: ${message.replace(/[.\s]+$/, "")}. This turn isn't saved; try again.`;

const state = {
  id: localStorage.getItem(SESSION_KEY),
  title: "New chat",
  listEl: createMessageList(),
  trace: createTrace(),
  controller: null,
  topRunId: null,
  turn: null,
};
messagesEl.append(state.listEl);
traceEl.append(state.trace.el);

const composer = initComposer({
  onSend: (input) => send(state, input),
  onStop: () => stop(state),
});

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
    case "tool:start":
      return trace.toolStart(event);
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
    case "tool:start":
      turn.addToolChip(event.toolUseId, displayOf(event).title);
      break;
    case "tool:end":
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
      if (BANNERS[stopReason]) showBanner(listEl, "info", BANNERS[stopReason]);
      break;
    }
  }
}

export async function send(state, { message }) {
  const controller = new AbortController();
  state.controller = controller;
  state.topRunId = null;
  state.turn = null;
  const run = { errorShown: false, ended: false };
  composer.setRunning(true);
  addUserMessage(state.listEl, message, []);
  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message,
        sessionId: state.id,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      signal: controller.signal,
    });
    if (response.status === 409) {
      showBanner(state.listEl, "info", BANNERS.busy);
      composer.setText(message);
      return;
    }
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => ({}));
      showBanner(state.listEl, "error", errorBanner(body.error ?? `HTTP ${response.status}`));
      composer.setText(message);
      return;
    }
    const sessionId = response.headers.get("X-Session-Id");
    if (sessionId) {
      state.id = sessionId;
      localStorage.setItem(SESSION_KEY, sessionId);
    }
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
    composer.setRunning(false);
    composer.focus();
  }
}

export function stop(state) {
  if (!state.controller) return;
  state.controller.abort();
  state.turn?.interrupt();
  state.trace.settleRunning("Stopped");
  showBanner(state.listEl, "info", BANNERS.stopped);
}

document.getElementById("new-chat").addEventListener("click", () => {
  stop(state);
  localStorage.removeItem(SESSION_KEY);
  state.id = null;
  state.topRunId = null;
  state.turn = null;
  const listEl = createMessageList();
  state.listEl.replaceWith(listEl);
  state.listEl = listEl;
  state.trace = createTrace();
  traceEl.replaceChildren(state.trace.el);
  composer.setText("");
});

composer.focus();
