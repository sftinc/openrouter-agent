// The message box: Enter sends, Shift+Enter adds a line, Stop replaces Send while a turn runs.

export function initComposer({ onSend, onStop }) {
  const form = document.getElementById("composer");
  const input = document.getElementById("input");
  const send = document.getElementById("send");
  const stop = document.getElementById("stop");
  const noteEl = document.getElementById("composer-note");
  let running = false;

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const message = input.value.trim();
    if (running || !message) return;
    input.value = "";
    onSend({ message, attachments: [] });
  });

  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (input.value.trim()) form.requestSubmit();
  });

  stop.addEventListener("click", () => onStop());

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
    note(text) {
      noteEl.textContent = text;
    },
    focus() {
      input.focus();
    },
  };
}
