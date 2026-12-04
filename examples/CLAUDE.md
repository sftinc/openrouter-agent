Runnable examples, one folder each, run with `npm run demo:<folder-name>`. This folder is published to npm (`files` in `package.json`), and each file's header tells users to copy it into their own project.

- **Import only from `@sftinc/openrouter-agent`**, never from `../src`. A copied file must work as is.
- **Each `demo:*` script builds first** (`npm run build && tsx …`), because under `tsx` the package name resolves through `exports` to `dist/index.js`. `demo:full-demo` builds once at start; restart it after a `src/` change.
- **`npm run typecheck` covers this folder** through `examples/tsconfig.json`, which maps the package name to `../src/index.ts`.
- All demos need `OPENROUTER_API_KEY` in a `.env` at the repo root and call the paid API. `demo:direct-client` and `demo:stream-client` take an optional prompt argument.
- A new example needs its folder, a `demo:*` script and an entry in the README's Examples list.

## full-demo

A `node:http` server (port 3000, or `PORT`) with a browser chat client. It is the reference integration for `handleAgentRun`. It is the only demo run with `tsx --watch`.

- `server.ts` routes `POST /api/chat` to `handleChat` and any `GET` to static files from `public/`.
- `backend.ts` validates the body `{ message, sessionId }` and calls `handleAgentRun`.
- `agent.ts` registers the client, then defines the tools, a `researcher` subagent, the exported `sessionStore` and the exported `agent`. The client is read when a run starts, so the order of registration and construction doesn't matter.
- **Session ids are server-owned.** The client sends the id it holds; if the store doesn't know it, the server issues a new UUID. The id comes back in `X-Session-Id` and the browser keeps it in `localStorage`.
- **`public/chat.js` is plain JS with no SDK import.** It decodes the NDJSON stream by hand and keeps its own copy of `defaultDisplay`; update it when `defaultDisplay` in `src/agent/events.ts` changes.
- It takes the top-level `runId` from the first `agent:start` without a `parentRunId`, and ignores `agent:end` and `error` events from other runs.
- `public/index.html` loads `marked` and `dompurify` from a CDN.
