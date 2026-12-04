// The chat list in the left pane. The list itself lives in `localStorage`; the chats' messages live
// on the server. Nothing here touches the DOM or `localStorage` until a function is called.
// All text goes in through textContent.
import { el } from "./chat-view.js";

const KEY = "openrouter-agent-demo-chats";
const TRASH =
  '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"></path></svg>';

/** The saved chats as `{ id, title, updatedAt }`, in the order they were saved. */
export function loadChats() {
  try {
    const chats = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(chats) ? chats.filter((c) => typeof c?.id === "string") : [];
  } catch {
    return [];
  }
}

const store = (chats) => localStorage.setItem(KEY, JSON.stringify(chats));

/** Adds the chat, or replaces the entry with the same `id`. */
export function saveChat(entry) {
  store([...loadChats().filter((c) => c.id !== entry.id), entry]);
}

/** Gives a chat a new id, keeping its title and time. */
export function renameChat(oldId, newId) {
  store(loadChats().map((c) => (c.id === oldId ? { ...c, id: newId } : c)));
}

export function removeChat(id) {
  store(loadChats().filter((c) => c.id !== id));
}

/** "Today, 7:20 PM", or "Dec 3, 7:20 PM" for another day. */
function formatWhen(ms) {
  const date = new Date(ms);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day =
    date.toDateString() === new Date().toDateString()
      ? "Today"
      : date.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${day}, ${time}`;
}

/**
 * Fills `listEl` (a `<ul>`) with one row per saved chat, newest first. The trash button opens a
 * confirm inside the row; the row's other buttons are inert until it closes.
 */
export function renderChatList(listEl, { activeId, onOpen, onDelete }) {
  const rows = loadChats()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ id, title, updatedAt }) => {
      const row = el("li", id === activeId ? "chat-item active" : "chat-item");
      const open = el("button", "chat-open", title);
      open.type = "button";
      if (id === activeId) open.setAttribute("aria-current", "true");
      open.append(el("span", "chat-when", formatWhen(updatedAt)));
      open.addEventListener("click", () => onOpen(id));

      const trash = el("button", "chat-delete");
      trash.type = "button";
      trash.setAttribute("aria-label", `Delete ${title}`);
      trash.innerHTML = TRASH;
      const main = [open, trash];
      row.append(open, trash);

      trash.addEventListener("click", () => {
        const cancel = el("button", undefined, "Cancel");
        const remove = el("button", "danger", "Delete");
        cancel.type = remove.type = "button";
        const buttons = el("div");
        buttons.append(cancel, remove);
        const confirm = el("div", "confirm");
        confirm.setAttribute("role", "alertdialog");
        confirm.setAttribute("aria-label", `Delete ${title}?`);
        confirm.append(el("span", undefined, "Delete this chat?"), buttons);
        const close = () => {
          confirm.remove();
          for (const b of main) b.inert = false;
          trash.focus();
        };
        cancel.addEventListener("click", close);
        remove.addEventListener("click", () => onDelete(id));
        confirm.addEventListener("keydown", (e) => {
          if (e.key === "Escape") close();
        });
        for (const b of main) b.inert = true;
        row.append(confirm);
        cancel.focus();
      });
      return row;
    });
  listEl.replaceChildren(...rows);
}
