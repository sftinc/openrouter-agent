// The run trace: one run at a time, as a tree of agents and tool calls.
// Nothing here touches the DOM until a function is called, so the pure helpers load in Node.
// All text goes in through textContent.
import { el } from "./chat-view.js";

const CHILD_MODEL_NOTE =
  "Runs on its own settings; the model picker applies to the main assistant.";
const EMPTY_HINT = "Open a call to see exactly what was sent and what came back.";

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const tokens = (n) => (n ?? 0).toLocaleString();

/** "$0.04"; a cost under a cent keeps four decimals so it does not read as free. */
export function formatCost(n) {
  const cost = n ?? 0;
  return `$${cost !== 0 && Math.abs(cost) < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}`;
}

/** "0.8 s", "12.4 s". */
export const formatMs = (ms) => `${(ms / 1000).toFixed(1)} s`;

/** The amber line under a run that retried. `count` is how many retries this run has had. */
export function retryNote(event, count) {
  if (event.display?.title) return event.display.title;
  const { code, message } = event.error;
  return `Retried ${count === 1 ? "once" : `${count} times`}: ${code ?? message}, waited ${event.delayMs} ms`;
}

/** What the SDK puts in a `tool:end` error when the user said no. */
export const DECLINED = "the user declined this tool call";
const NOT_WAITING = "This request is no longer waiting.";

const NO_CALLS_HINT = "This chat made no tool calls.";

const pretty = (value) =>
  typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "");

/** A JSON string, pretty-printed; anything else (or malformed JSON) as it is. */
function parsed(text) {
  try {
    return pretty(JSON.parse(text));
  } catch {
    return String(text ?? "");
  }
}

/**
 * One run's trace. `el` is the whole panel (header, calls, footer); mount it in `#trace`.
 * A top-level `agentStart` clears it for the new run.
 */
export function createTrace() {
  const timeEl = el("span", "trace-time");
  const bodyEl = el("div", "trace-body");
  const callsEl = el("details", "calls");
  const costEl = el("div", "total", "—");
  const tokensEl = el("div", "total", "—");
  const cachedEl = el("div", "total", "—");
  const stat = (valueEl, label) => {
    const cell = el("div");
    cell.append(valueEl, el("div", "total-label", label));
    return cell;
  };
  const totalsEl = el("div", "totals");
  totalsEl.append(stat(costEl, "cost"), stat(tokensEl, "tokens"), stat(cachedEl, "cached"));
  callsEl.hidden = true;
  const footEl = el("div", "trace-foot");
  footEl.append(callsEl, totalsEl);
  const head = el("div", "trace-head");
  const titleEl = el("h2", undefined, "This run");
  head.append(titleEl, timeEl);
  const root = el("div", "trace");
  root.append(head, bodyEl, footEl);
  bodyEl.append(el("p", "trace-hint", EMPTY_HINT));

  let runs = new Map(); // runId -> run
  let nodes = new Map(); // toolUseId -> node
  let topStart = 0;
  let timer = 0;
  let cap = null;

  const stopTimer = () => {
    clearInterval(timer);
    timer = 0;
  };
  const tick = () => {
    const now = performance.now();
    timeEl.textContent = `${formatMs(now - topStart)} so far`;
    for (const node of nodes.values())
      if (node.state === "running") node.timeEl.textContent = formatMs(now - node.startMs);
  };

  function refreshRun(run) {
    if (run.settled) return;
    run.stateEl.textContent = run.waiting
      ? "Waiting for you"
      : run.running
        ? `Running ${plural(run.running, "tool")}`
        : run.writing
          ? "Writing the answer"
          : "Thinking";
  }

  const setNodeState = (node, state, label) => {
    node.state = state;
    node.el.dataset.state = state;
    node.timeEl.textContent = (label ? `${label} · ` : "") + formatMs(node.elapsedMs);
    node.statusEl?.remove();
    node.statusEl = null;
  };

  /** Adds a call's node to its run: name, time and the arguments. */
  function addCall(run, event, state) {
    const timeEl = el("span", "call-time", formatMs(0));
    const summary = el("summary");
    summary.append(el("b", undefined, event.toolName), timeEl);
    const call = el("details", "call");
    call.dataset.state = state;
    call.append(
      summary,
      el("div", "call-label", "Arguments"),
      el("pre", undefined, pretty(event.input)),
    );
    run.rail.append(call);
    const node = {
      el: call,
      timeEl,
      run,
      name: event.toolName,
      state,
      claimed: false,
      startMs: performance.now(),
      elapsedMs: 0,
    };
    run.nodes.push(node);
    nodes.set(event.toolUseId, node);
    return node;
  }

  function makeRun(name, isChild) {
    const stateEl = el("div", "run-state", "Thinking");
    const textEl = el("div");
    textEl.append(el("div", "run-name", name), stateEl);
    const row = el("div", "run");
    row.append(el("span", "run-dot"), textEl);
    const rail = el("div", "rail");
    const block = el("div", "run-block");
    block.append(row, rail);
    return { block, rail, textEl, stateEl, isChild, nodes: [], running: 0, waiting: 0, retries: 0 };
  }

  return {
    el: root,

    agentStart(event) {
      const isChild = Boolean(event.parentRunId);
      const run = makeRun(
        isChild ? event.agentName : (event.display?.title ?? event.agentName),
        isChild,
      );
      runs.set(event.runId, run);
      if (!isChild) {
        stopTimer();
        titleEl.textContent = "This run";
        runs = new Map([[event.runId, run]]);
        nodes = new Map();
        topStart = performance.now();
        timer = setInterval(tick, 100);
        bodyEl.replaceChildren(run.block, el("p", "trace-hint", EMPTY_HINT));
        for (const valueEl of [costEl, tokensEl, cachedEl]) valueEl.textContent = "—";
        callsEl.hidden = true;
        tick();
        return;
      }
      const parent = runs.get(event.parentRunId);
      if (!parent) return;
      // The start event carries no toolUseId, so match the first running, unclaimed call of that name.
      const call = parent.nodes.find(
        (node) => node.state === "running" && !node.claimed && node.name === event.agentName,
      );
      if (call) {
        call.claimed = true;
        call.el.open = true;
      }
      (call?.el ?? parent.rail).append(run.block);
    },

    /** The run's spending cap in dollars; the footer's cost reads "$0.04 of $1.00". */
    setCap(maxCost) {
      cap = maxCost;
    },

    /** The model is streaming text in this run. */
    writing(runId) {
      const run = runs.get(runId);
      if (!run) return;
      run.writing = true;
      refreshRun(run);
    },

    /** A running call reports in: its title and elapsed seconds sit under the summary until it ends. */
    toolProgress(event) {
      const node = nodes.get(event.toolUseId);
      if (!node || node.state !== "running") return;
      if (!node.statusEl) {
        node.statusEl = el("span", "call-status");
        node.el.firstElementChild.append(node.statusEl);
      }
      const title = event.display?.title ?? "Still running";
      node.statusEl.textContent = `${title} · ${Math.round(event.elapsedMs / 1000)} s`;
    },

    /** The model's note before its tool calls. */
    note(runId, text) {
      runs.get(runId)?.rail.append(el("p", "note", text));
    },

    /**
     * A call waits for the user. `onAnswer(allow)` sends the answer and resolves "ok", or "gone"
     * when nothing waits for it any more. The call's `tool:start` moves the node on.
     */
    approval(event, onAnswer) {
      const run = runs.get(event.runId);
      if (!run) return;
      const node = addCall(run, event, "waiting");
      node.timeEl.textContent = "Waiting for you";
      node.el.open = true;
      const note = typeof event.input?.note === "string" ? event.input.note : pretty(event.input);
      const statusEl = el("p", "ask-status");
      statusEl.setAttribute("role", "status");
      const approve = el("button", "ask-button primary", "Approve");
      const deny = el("button", "ask-button", "Deny");
      approve.type = deny.type = "button";
      const actions = el("div", "ask-actions");
      actions.append(approve, deny);
      const ask = el("div", "ask");
      ask.setAttribute("role", "group");
      ask.setAttribute("aria-label", `Approval needed to run ${event.toolName}`);
      ask.append(el("div", "call-label", "Approval needed"), el("p", "ask-note", note));
      ask.append(actions, statusEl);
      node.el.append(ask);
      node.ask = { actions, statusEl };
      run.waiting += 1;
      refreshRun(run);
      const answer = async (allow) => {
        node.answering = true;
        approve.disabled = deny.disabled = true;
        try {
          const result = await onAnswer(allow);
          actions.remove();
          statusEl.textContent =
            result === "ok" ? (allow ? "You approved this." : "You denied this.") : NOT_WAITING;
        } catch {
          node.answering = false;
          approve.disabled = deny.disabled = false;
          statusEl.textContent = "Couldn't send your answer. Try again.";
        }
      };
      approve.addEventListener("click", () => answer(true));
      deny.addEventListener("click", () => answer(false));
    },

    toolStart(event) {
      const run = runs.get(event.runId);
      if (!run) return;
      const waiting = nodes.get(event.toolUseId);
      if (waiting?.state === "waiting") {
        // Answered here, in another tab, or by the server: the buttons are done either way.
        run.waiting -= 1;
        if (!waiting.answering) {
          waiting.ask.actions.remove();
          waiting.ask.statusEl.textContent = NOT_WAITING;
        }
        waiting.state = "running";
        waiting.el.dataset.state = "running";
        waiting.startMs = performance.now();
        waiting.timeEl.textContent = formatMs(0);
      } else {
        addCall(run, event, "running");
      }
      run.running += 1;
      run.writing = false;
      refreshRun(run);
    },

    toolEnd(event) {
      const node = nodes.get(event.toolUseId);
      if (!node || node.state !== "running") return;
      const failed = "error" in event;
      const declined = failed && event.error === DECLINED;
      node.elapsedMs = event.elapsedMs;
      setNodeState(
        node,
        declined ? "declined" : failed ? "failed" : "done",
        declined ? "Declined" : failed ? "Failed" : "",
      );
      const result = el("pre", undefined, failed ? event.error : pretty(event.content));
      result.tabIndex = 0;
      node.el.append(el("div", "call-label", failed ? "Error" : "Result"), result);
      node.run.running -= 1;
      refreshRun(node.run);
    },

    retry(event) {
      const run = runs.get(event.runId);
      if (!run) return;
      run.retries += 1;
      run.textEl.append(el("p", "retry-note", retryNote(event, run.retries)));
    },

    agentEnd(event) {
      const run = runs.get(event.runId);
      if (!run) return;
      const { result } = event;
      run.settled = true;
      run.stateEl.textContent =
        result.stopReason === "done"
          ? "Done"
          : result.stopReason === "error"
            ? "Failed"
            : "Stopped";
      if (run.isChild) {
        const { cost, total_tokens } = result.usage;
        run.block.append(
          el("p", "run-usage", `${formatCost(cost)} · ${tokens(total_tokens)} tokens`),
          el("p", "run-usage", CHILD_MODEL_NOTE),
        );
        return;
      }
      stopTimer();
      timeEl.textContent =
        result.stopReason === "done"
          ? `Done in ${formatMs(event.elapsedMs)}`
          : `${run.stateEl.textContent} after ${formatMs(event.elapsedMs)}`;
      costEl.textContent =
        cap === null
          ? formatCost(result.usage.cost)
          : `${formatCost(result.usage.cost)} of ${formatCost(cap)}`;
      tokensEl.textContent = tokens(result.usage.total_tokens);
      cachedEl.textContent = (
        result.usage.prompt_tokens_details?.cached_tokens ?? 0
      ).toLocaleString();
      const list = el("ul");
      for (const entry of result.usageLog ?? []) {
        const name =
          entry.toolName ??
          entry.embeddingModel ??
          entry.transcriptionModel ??
          entry.decisionModel ??
          "selected model";
        const row = el("li");
        row.append(
          el("span", "call-source", entry.source),
          el("span", undefined, entry.source === "agent" ? `${name} (sub-agent total)` : name),
          el("span", "call-time", `${tokens(entry.usage.total_tokens)} tokens`),
          el("span", "call-time", formatCost(entry.usage.cost)),
        );
        list.append(row);
      }
      callsEl.replaceChildren(el("summary", undefined, `Calls (${list.children.length})`), list);
      callsEl.hidden = !list.children.length;
    },

    /**
     * Shows a stored transcript: each assistant note, then its calls with the arguments it sent and
     * the result that came back. No timings, cost, sources or triage: the transcript holds none.
     */
    renderHistory(messages) {
      stopTimer();
      runs = new Map();
      nodes = new Map();
      titleEl.textContent = "From history";
      timeEl.textContent = "";
      for (const valueEl of [costEl, tokensEl, cachedEl]) valueEl.textContent = "—";
      callsEl.hidden = true;
      const results = new Map(
        messages.filter((m) => m.role === "tool").map((m) => [m.tool_call_id, m.content]),
      );
      const rail = el("div", "rail");
      for (const message of messages) {
        if (message.role !== "assistant" || !message.tool_calls?.length) continue;
        if (message.content?.trim()) rail.append(el("p", "note", message.content.trim()));
        for (const { id, function: fn } of message.tool_calls) {
          const call = el("details", "call");
          call.dataset.state = "done";
          const summary = el("summary");
          summary.append(el("b", undefined, fn.name));
          call.append(
            summary,
            el("div", "call-label", "Arguments"),
            el("pre", undefined, parsed(fn.arguments)),
          );
          if (results.has(id)) {
            call.append(
              el("div", "call-label", "Result"),
              el("pre", undefined, parsed(results.get(id))),
            );
          }
          rail.append(call);
        }
      }
      bodyEl.replaceChildren(rail.childElementCount ? rail : el("p", "trace-hint", NO_CALLS_HINT));
    },

    /** Every running call and run becomes `label` ("Stopped" or "Failed"); the clocks stop. */
    settleRunning(label) {
      const now = performance.now();
      for (const node of nodes.values()) {
        if (node.state !== "running" && node.state !== "waiting") continue;
        node.elapsedMs = now - node.startMs;
        if (node.state === "waiting") {
          node.run.waiting -= 1;
          if (!node.answering) {
            node.ask.actions.remove();
            node.ask.statusEl.textContent = NOT_WAITING;
          }
        } else node.run.running -= 1;
        setNodeState(node, label === "Failed" ? "failed" : "stopped", label);
      }
      for (const run of runs.values()) {
        if (run.settled) continue;
        run.settled = true;
        run.stateEl.textContent = label;
      }
      if (timer) timeEl.textContent = `${label} after ${formatMs(now - topStart)}`;
      stopTimer();
    },
  };
}
