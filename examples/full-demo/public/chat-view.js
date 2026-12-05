// The message list: user bubbles, one Turn per assistant answer, and banners.
// Nothing here touches the DOM until a function is called, so the pure helpers load in Node.
// All text goes in through textContent; markdown only through DOMPurify.sanitize(marked.parse(...)).

export function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderMarkdown(target, text) {
  const { marked, DOMPurify } = globalThis;
  if (!marked || !DOMPurify) return void (target.textContent = text);
  target.innerHTML = DOMPurify.sanitize(marked.parse(text));
  for (const a of target.querySelectorAll("a[href]")) {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  }
}

const percent = (n) => `${Math.round(n * 100)}%`;

/**
 * The two chips under a triage_ticket call, from the tool's `metadata.answers`.
 * A refused question reads "Couldn't triage".
 */
export function triageChips({ urgent, area } = {}) {
  const chips = [];
  if (urgent) {
    if (urgent.type === "refusal") chips.push({ label: "Couldn't triage", tone: "violet" });
    else {
      const isUrgent = urgent.noul >= 0.5;
      const word = isUrgent ? "Urgent" : "Not urgent";
      const sure =
        typeof urgent.confidence === "number" ? `, ${percent(urgent.confidence)} sure` : "";
      chips.push({ label: word + sure, tone: isUrgent ? "pink" : "violet" });
    }
  }
  if (area) {
    if (area.type === "refusal") chips.push({ label: "Couldn't triage", tone: "violet" });
    else {
      const share = area.probabilities?.[area.choice] ?? area.confidence;
      const odds = typeof share === "number" ? `, ${percent(share)}` : "";
      chips.push({ label: `Area: ${area.choice}${odds}`, tone: "violet" });
    }
  }
  return chips;
}

export function createMessageList() {
  return el("div", "list");
}

function scrollDown(listEl) {
  const pane = listEl.parentElement;
  if (pane) pane.scrollTop = pane.scrollHeight;
}

/**
 * `attachments` are `{ name, type, url? }`; an image with a `url` shows as a thumbnail.
 * Returns the element it added, so a rejected send can take it out again.
 */
export function addUserMessage(listEl, text, attachments = []) {
  const bubble = el("div", "user-msg", text);
  let added = bubble;
  if (attachments.length === 0) {
    listEl.append(bubble);
  } else {
    const group = el("div", "user-group");
    for (const file of attachments) {
      const chip = el("div", "attach-chip");
      const thumb = el("span", "attach-thumb");
      thumb.setAttribute("aria-hidden", "true");
      if (file.url && file.type.startsWith("image/")) {
        thumb.style.backgroundImage = `url(${JSON.stringify(file.url)})`;
      }
      chip.append(thumb, file.name);
      group.append(chip);
    }
    group.append(bubble);
    listEl.append(group);
    added = group;
  }
  return added;
}

/**
 * Scrolls the pane so `messageEl` sits at its top, with the answer to come shown below it.
 * It lands where the previous message ends, so none of that message shows above it. The list
 * gets a min-height so there is room to scroll that far while the answer is still short.
 */
export function pinToTop(listEl, messageEl) {
  const pane = listEl.parentElement;
  if (!pane) return;
  const { paddingTop, paddingBottom } = getComputedStyle(pane);
  const above = messageEl.previousElementSibling;
  const edge = above
    ? above.getBoundingClientRect().bottom
    : messageEl.getBoundingClientRect().top - parseFloat(paddingTop);
  const target = pane.scrollTop + edge - pane.getBoundingClientRect().top;
  const padding = parseFloat(paddingTop) + parseFloat(paddingBottom);
  listEl.style.minHeight = `${target + pane.clientHeight - padding}px`;
  pane.scrollTop = target;
}

/** `kind` is "error" for a red banner; any other kind is a neutral one. */
export function showBanner(listEl, kind, text) {
  const banner = el("p", kind === "error" ? "banner error" : "banner", text);
  listEl.append(banner);
  scrollDown(listEl);
}

function reasoningText(message) {
  if (message.reasoning) return message.reasoning;
  return (message.reasoning_details ?? [])
    .map((d) => d.summary ?? d.text)
    .filter(Boolean)
    .join("\n\n");
}

/**
 * One assistant answer. Order inside it: reasoning, tool chips, triage chips, answer, sources.
 * Deltas re-render at most once per animation frame, so a long answer is not re-parsed per token.
 */
export class Turn {
  constructor(listEl) {
    this.listEl = listEl;
    this.buffer = "";
    this.frame = 0;
    this.ended = false;
    this.chips = new Map();
    this.sourceUrls = new Set();
    this.root = el("div", "turn");
    this.root.setAttribute("aria-busy", "true");
    this.toolChips = el("div", "chips");
    this.triage = el("div", "tags");
    this.answer = el("div", "msg assistant");
    this.sources = el("div", "sources");
    this.caret = el("span", "caret");
    this.caret.setAttribute("aria-hidden", "true");
    this.toolChips.hidden = this.triage.hidden = this.sources.hidden = true;
    this.root.append(this.toolChips, this.triage, this.answer, this.sources);
    listEl.append(this.root);
    this.render();
  }

  render() {
    this.frame = 0;
    if (this.buffer) renderMarkdown(this.answer, this.buffer);
    else this.answer.replaceChildren();
    this.answer.hidden = this.ended && !this.buffer;
    if (!this.ended) {
      const last = this.answer.lastElementChild;
      (last?.matches("p") ? last : this.answer).append(this.caret);
    }
  }

  appendDelta(text) {
    if (this.ended) return;
    this.buffer += text;
    if (!this.frame) this.frame = requestAnimationFrame(() => this.render());
  }

  /** Returns the provisional text (the model narrating before a tool call) and clears the bubble. */
  takePreamble() {
    cancelAnimationFrame(this.frame);
    const text = this.buffer;
    this.buffer = "";
    this.render();
    return text;
  }

  end() {
    cancelAnimationFrame(this.frame);
    this.ended = true;
    this.root.setAttribute("aria-busy", "false");
  }

  /** Renders the final answer without the caret and adds the Reasoning block, if the message has any. */
  finish(message) {
    if (this.ended) return;
    this.end();
    if (typeof message?.content === "string" && message.content) this.buffer = message.content;
    this.render();
    const reasoning = message ? reasoningText(message) : "";
    if (reasoning) {
      const details = el("details", "reasoning");
      details.append(el("summary", undefined, "Reasoning"), el("p", undefined, reasoning));
      this.root.prepend(details);
    }
    for (const chip of this.toolChips.querySelectorAll(".running"))
      chip.classList.remove("running");
  }

  /** Keeps the text so far, drops the caret and marks the turn as cut short. */
  interrupt() {
    if (this.ended) return;
    this.end();
    this.render();
    for (const chip of this.toolChips.querySelectorAll(".running")) {
      chip.classList.replace("running", "stopped");
    }
    this.root.append(el("p", "interrupted", "Interrupted"));
  }

  addToolChip(toolUseId, label) {
    const known = this.chips.get(toolUseId);
    if (known) {
      // The call was already waiting for approval: it starts running now.
      known.textContent = label;
      return;
    }
    const chip = el("span", "chip running", label);
    this.chips.set(toolUseId, chip);
    this.toolChips.append(chip);
    this.toolChips.hidden = false;
  }

  /** `state` is "done", "error", "declined" or "stopped". */
  settleToolChip(toolUseId, label, state) {
    const chip = this.chips.get(toolUseId);
    if (!chip) return;
    chip.textContent = label;
    chip.className = state === "done" ? "chip" : `chip ${state}`;
  }

  addTriage(chips) {
    for (const { label, tone } of chips) {
      this.triage.append(el("span", tone === "pink" ? "tag pink" : "tag", label));
    }
    this.triage.hidden = this.triage.childElementCount === 0;
  }

  /** Numbered links, opened in a new tab. Only http and https links are kept. */
  addSources(sources) {
    for (const { title, url } of sources) {
      let href;
      try {
        href = new URL(url);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(href.protocol) || this.sourceUrls.has(href.href)) continue;
      this.sourceUrls.add(href.href);
      const link = el("a", undefined, `${this.sourceUrls.size} ${title || href.hostname}`);
      link.href = href.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      this.sources.append(link);
    }
    this.sources.hidden = this.sources.childElementCount === 0;
  }
}

export function createTurn(listEl) {
  return new Turn(listEl);
}

/** A stored user message as the text and attachments `addUserMessage` takes. */
function userParts(content) {
  if (typeof content === "string") return { text: content, attachments: [] };
  const texts = [];
  const attachments = [];
  for (const part of content ?? []) {
    if (part.type === "text") texts.push(part.text);
    else if (part.type === "image_url") {
      // Only an inline image is shown; a stored remote URL is never fetched by the page.
      const url = part.image_url?.url ?? "";
      const type = /^data:(image\/[\w.+-]+)[;,]/.exec(url)?.[1];
      attachments.push({ name: "Image", type: type ?? "image/*", url: type ? url : undefined });
    } else if (part.type === "file") {
      attachments.push({ name: part.file?.filename ?? "File", type: "application/pdf" });
    }
  }
  return { text: texts.join("\n"), attachments };
}

/**
 * Fills `listEl` from a stored transcript: user messages, and the final assistant answers with
 * their reasoning. Assistant messages that only call tools, and the tool results, are left to the trace.
 */
export function renderHistory(listEl, messages) {
  for (const message of messages) {
    if (message.role === "user") {
      const { text, attachments } = userParts(message.content);
      addUserMessage(listEl, text, attachments);
    } else if (message.role === "assistant" && !message.tool_calls?.length) {
      if (message.content || reasoningText(message)) createTurn(listEl).finish(message);
    }
  }
}
