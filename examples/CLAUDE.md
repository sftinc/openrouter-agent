Runnable examples, one folder each, run with `npm run demo:<folder-name>`. This folder is published to npm (`files` in `package.json`), and each file's header tells users to copy it into their own project.

- **Import only from `@sftinc/openrouter-agent`**, never from `../src`. A copied file must work as is.
- **Node runs the `.ts` files directly** (type stripping; Node 22.18 or later), with no `tsx`. Relative imports here end in `.ts`, not `.js` as in `src/`, and `examples/tsconfig.json` sets `allowImportingTsExtensions` for that.
- **Each `demo:*` script builds first** (`npm run build && node …`), because the package name resolves through `exports` to `dist/index.js`. `demo:full-demo` builds once at start; restart it after a `src/` change.
- **`npm run typecheck` covers this folder** through `examples/tsconfig.json`, which maps the package name to `../src/index.ts`.
- All demos need `OPENROUTER_API_KEY` in a `.env` at the repo root and call the paid API. `demo:direct-client` and `demo:stream-client` take an optional prompt argument.
- A new example needs its folder, a `demo:*` script and an entry in the README's Examples list.

## full-demo

A `node:http` server (port 3000, or `PORT`) with a browser chat client. It is the reference integration for `handleAgentRun`. It is the only demo run with `node --watch`.

- `server.ts` routes `POST /api/chat`, `GET /api/models`, `GET` and `DELETE /api/chats/<id>`, `POST /api/transcribe`, `POST /api/chats/<id>/approvals/<toolUseId>`, and any other `GET` to static files from `public/`.
- `backend.ts` holds the handlers and the model list (`MODELS`). `handleChat` validates `{ message, sessionId, model, effort, timezone, attachments }` and calls `handleAgentRun`; attachments are PNG, JPEG, WebP, GIF or PDF, 5 MB each and 10 MB total decoded. `handleTranscribe` takes `{ data, format }` (up to 10 MB decoded). Both cap the request body at 14 MiB, then answer `413`. Every error body is `{ "error": "<sentence>" }`, and no body is ever logged.
- **Approvals.** `remember` has `needsApproval: true`, so each call waits in `pendingApprovals` (`backend.ts`, keyed `<sessionId>:<toolUseId>`) until `POST /api/chats/<id>/approvals/<toolUseId>` sends `{ allow }`; Stop or a closed tab aborts the run and denies. A second answer gets `404`. The trace shows the waiting call with Approve and Deny.
- **Spending cap.** `backend.ts` passes `MAX_COST` (`1`, US dollars) as `maxCost` and sends it in an `X-Max-Cost` response header; the browser shows the footer cost as "$0.04 of $1.00" and a banner when a run stops with `max_cost`.
- `notes.ts` holds the `remember` and `recall` tools and the notes map; `handleDeleteChat` clears a chat's notes. `triage.ts` holds `triage_ticket`.
- `agent.ts` registers the client, then defines the tools, a `researcher` subagent, the exported `sessionStore` and the exported `agent`. The client is read when a run starts, so the order of registration and construction doesn't matter.
- **Session ids are server-owned.** The client sends the id it holds; if the store doesn't know it, the server issues a new UUID. The id comes back in `X-Session-Id`. The browser keeps the chat list (`id`, title, time) in `localStorage`, and each chat's live state (message list, trace, running request) in a `Map` for as long as the page is open; `chat-list.js` owns the list. A chat that is not shown keeps streaming into its own detached DOM. A first turn that was stopped or failed is not saved, so the next send gets a new id and the list entry is renamed to it.
- **The browser client is plain ES modules with no SDK import.** `public/chat.js` is the entry: it decodes the NDJSON stream by hand and keeps its own copy of `defaultDisplay`; update it when `defaultDisplay` in `src/agent/events.ts` changes. `chat-view.js` draws the message list and each answer (`Turn`), `trace.js` the run trace, `composer.js` the message box, and `theme.js` the light, dark and device theme (`styles.css` holds the look). Both `chat-view.js` and `trace.js` can redraw a stored transcript (`renderHistory`) when a chat is reopened after a reload.
- It takes the top-level `runId` from the first `agent:start` without a `parentRunId`, and ignores `agent:end` and `error` events from other runs.
- `public/index.html` loads `marked` and `dompurify` from a CDN.
