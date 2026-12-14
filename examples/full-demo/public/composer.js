// The message box: Enter sends, Shift+Enter adds a line, Stop replaces Send while a turn runs.
// Also the model and effort pickers, file attachments and voice notes. The picks live in the
// page, not in a chat, so they carry over when you switch chats.

const MB = 1024 * 1024;
const MAX_FILE_BYTES = 5 * MB;
const MAX_TOTAL_BYTES = 10 * MB;
const MAX_AUDIO_BYTES = 10 * MB;
const FILE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf"];
const PROVIDERS = { anthropic: "Anthropic", openai: "OpenAI", google: "Google" };
// Chrome reports "audio/webm;codecs=opus", so these match by prefix.
const AUDIO_FORMATS = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a" };
const PDF_ICON =
  '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg>';

/** The base64 of a Blob, without the `data:…;base64,` prefix. */
function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(/** @type {string} */ (reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * `onSend` gets `{ message, attachments, model, effort }`; each attachment is
 * `{ name, type, data, size, url }` (`data` is base64, `url` an object URL for thumbnails).
 */
export function initComposer({ onSend, onStop }) {
  const form = document.getElementById("composer");
  const input = document.getElementById("input");
  const send = document.getElementById("send");
  const stop = document.getElementById("stop");
  const attach = document.getElementById("attach");
  const fileInput = document.getElementById("file");
  const record = document.getElementById("record");
  const modelSelect = document.getElementById("model");
  const effortSelect = document.getElementById("effort");
  const chipsEl = document.getElementById("attachments");
  const noteEl = document.getElementById("composer-note");
  const note = (text) => void (noteEl.textContent = text);
  let running = false;
  let reading = 0;
  let files = [];

  // The server's model list; if it can't be fetched the "Default" option stays and the server picks.
  fetch("/api/models")
    .then((response) => (response.ok ? response.json() : Promise.reject()))
    .then((models) => {
      const groups = new Map();
      for (const { id, label, isDefault } of models) {
        const provider = id.split("/")[0];
        if (!groups.has(provider)) {
          const group = document.createElement("optgroup");
          group.label = PROVIDERS[provider] ?? provider;
          groups.set(provider, group);
        }
        const text = isDefault ? `${label} (default)` : label;
        groups.get(provider).append(new Option(text, id, isDefault, isDefault));
      }
      modelSelect.replaceChildren(...groups.values());
    })
    .catch(() => {});

  function renderChips() {
    chipsEl.replaceChildren(
      ...files.map((file) => {
        const chip = document.createElement("span");
        chip.className = "attach-chip";
        const thumb = document.createElement("span");
        thumb.className = "attach-thumb";
        thumb.setAttribute("aria-hidden", "true");
        if (file.type.startsWith("image/")) {
          thumb.style.backgroundImage = `url(${JSON.stringify(file.url)})`;
        } else {
          thumb.innerHTML = PDF_ICON;
        }
        const name = document.createElement("span");
        name.className = "attach-name";
        name.textContent = file.name;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "attach-remove";
        remove.setAttribute("aria-label", `Remove ${file.name}`);
        remove.textContent = "×";
        remove.addEventListener("click", () => {
          URL.revokeObjectURL(file.url);
          files = files.filter((f) => f !== file);
          renderChips();
          note("");
          input.focus();
        });
        chip.append(thumb, name, remove);
        return chip;
      }),
    );
  }

  async function addFiles(picked) {
    const problems = [];
    reading++;
    try {
      for (const file of picked) {
        const total = files.reduce((sum, f) => sum + f.size, 0);
        if (!FILE_TYPES.includes(file.type)) {
          problems.push(`"${file.name}" isn't a PNG, JPEG, WebP, GIF or PDF file.`);
        } else if (file.size > MAX_FILE_BYTES) {
          problems.push(`"${file.name}" is over the 5 MB limit for one file.`);
        } else if (total + file.size > MAX_TOTAL_BYTES) {
          problems.push(`"${file.name}" would take the attachments past the 10 MB limit.`);
        } else {
          try {
            const data = await toBase64(file);
            const url = URL.createObjectURL(file);
            files.push({ name: file.name, type: file.type, data, size: file.size, url });
          } catch {
            problems.push(`Couldn't read "${file.name}".`);
          }
        }
      }
    } finally {
      reading--;
    }
    renderChips();
    note(problems.join(" "));
  }

  attach.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const picked = [...fileInput.files];
    fileInput.value = "";
    void addFiles(picked);
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const message = input.value.trim();
    if (running || reading || !message) return;
    const attachments = files;
    input.value = "";
    files = [];
    renderChips();
    note("");
    onSend({ message, attachments, model: modelSelect.value, effort: effortSelect.value });
    input.focus();
  });

  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (input.value.trim()) form.requestSubmit();
  });

  stop.addEventListener("click", () => onStop());

  // Voice notes: record, transcribe on the server, put the text in the box. Never sends.
  let recorder = null;
  record.setAttribute("aria-pressed", "false");

  async function transcribe(blob, format) {
    if (blob.size > MAX_AUDIO_BYTES) return note("That recording is over the 10 MB limit.");
    note("Transcribing…");
    record.disabled = true;
    try {
      const response = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: await toBase64(blob), format }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) return note(body.error ?? `Couldn't transcribe: HTTP ${response.status}.`);
      const text = String(body.text ?? "").trim();
      if (!text) return note("No speech was picked up.");
      note("");
      const existing = input.value;
      input.value = existing && !/\s$/.test(existing) ? `${existing} ${text}` : existing + text;
      input.focus();
    } catch {
      note("Couldn't reach the server to transcribe. Check your connection and try again.");
    } finally {
      record.disabled = false;
    }
  }

  async function startRecording() {
    // A second click while the permission prompt is open must not start a second recorder.
    record.disabled = true;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      record.disabled = false;
      return note(
        err?.name === "NotAllowedError"
          ? "Microphone access is blocked. Allow it in the browser's site settings to record."
          : "Couldn't start the microphone. Check that one is connected.",
      );
    }
    const chunks = [];
    try {
      const current = new MediaRecorder(stream);
      current.addEventListener("dataavailable", (e) => e.data.size && chunks.push(e.data));
      current.addEventListener("stop", () => {
        for (const track of stream.getTracks()) track.stop();
        recorder = null;
        record.setAttribute("aria-pressed", "false");
        const { mimeType } = current;
        const format = Object.entries(AUDIO_FORMATS).find(([p]) => mimeType.startsWith(p))?.[1];
        if (!format) return note("This browser records audio in a format the demo can't send.");
        void transcribe(new Blob(chunks, { type: mimeType }), format);
      });
      current.start();
      recorder = current;
    } catch {
      for (const track of stream.getTracks()) track.stop();
      return note("This browser can't record audio here.");
    } finally {
      record.disabled = false;
    }
    note("");
    record.setAttribute("aria-pressed", "true");
  }

  record.addEventListener("click", () => (recorder ? recorder.stop() : startRecording()));

  return {
    setRunning(value) {
      running = value;
      send.hidden = value;
      stop.hidden = !value;
    },
    setText(text) {
      input.value = text;
      input.focus();
    },
    /** Puts back the attachments a send took, after the server refused the message. */
    setAttachments(list) {
      files = list;
      renderChips();
    },
    note,
    focus() {
      input.focus();
    },
  };
}
