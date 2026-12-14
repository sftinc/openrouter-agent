# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Node.js + TypeScript. An agent wrapper around OpenRouter, published as `@sftinc/openrouter-agent`. OpenRouter's OpenAPI spec (`https://openrouter.ai/openapi.json`) and its docs are the source of truth for wire shapes. For offline work, save it with `curl -sS --create-dirs -o docs/openrouter/openapi.json https://openrouter.ai/openapi.json` (gitignored) and refresh it before relying on it. The user-facing API reference lives in `docs/api/` — keep it in sync with the SDK surface when changing exports, signatures, or behavior, and link only to tracked files and public URLs from there.

| Directory         | What it is                                                                            |
| ----------------- | ------------------------------------------------------------------------------------- |
| `src/agent/`      | `Agent`, the `AgentRun` handle, the run loop, the event union, prompt-cache transform |
| `src/openrouter/` | HTTP client, SSE parsing, retry, wire types, default-client registry                  |
| `src/tool/`       | `Tool` class and the types a tool's `execute` works with                              |
| `src/session/`    | `SessionStore` contract, the in-memory store, `SessionBusyError`                      |
| `src/helpers/`    | Event display and consumption, NDJSON codec, Node and Web HTTP adapters               |
| `tests/`          | Vitest suite and the fake-OpenRouter fixtures                                         |
| `examples/`       | Runnable demos, published with the package                                            |
| `docs/api/`       | User-facing API reference, published with the package                                 |
| `scripts/`        | `check-doc-snippets.mjs`, the doc-sample typecheck run by `npm run typecheck`         |

Two `src/` folders have no file of their own:

- `src/types/` — conversation and result shapes (`Message`, `Usage`, `Result`, `Annotation`, `ReasoningDetail`) and the `INNER_RESULT_KEY` symbol. It imports nothing. The final text on a `Result` is `content`.
- `src/lib/` — internal helpers shared by `agent` and `openrouter`. It imports only `src/types`. Only `flattenUsageLog` is exported from the package root.

Only `docs/api/` is tracked under `docs/`; the rest is gitignored and local.

## Overrides of the repo standards

- **Node floor stays at 22** (`engines` `>=22`, `@types/node` `^22`), not the standards' `>=26.15`. This is a published library, and Node 22 and 24 are still supported releases its users run. CI tests Node 22, 24 and 26. Raise the floor only as a deliberate breaking change.
- **Tests run on Vitest**, not `node:test`. The suite relies on `vi.spyOn`/`vi.fn` mocks of the OpenRouter client and on fake timers for retry backoff, so moving it would be a large rewrite for little gain.

## Commands

- `npm install` — install dependencies
- `npm run typecheck` — typecheck `src/`, `tests/`, `examples/` and the README and docs/api code samples
- `npm run lint` — oxlint with type-aware rules (`.oxlintrc.json`), then `tsc --noEmit`. `require-yield` is off under `tests/`, where mock streams that throw before yielding must still be generators
- `npm test` — run the Vitest suite once
- `npm run test:watch` — watch mode
- `npm run build` — emit `dist/`
- `npm run demo:<name>` — run an example (see `examples/CLAUDE.md`)
- `npm run format` — rewrite the whole repo with Prettier, minus what `.prettierignore` lists
- `npm run format:check` — the same files, check only (CI runs it)
- `git config blame.ignoreRevsFile .git-blame-ignore-revs` — makes local `git blame` skip the Prettier reformat
- CI (`.github/workflows/ci.yml`) runs format check, lint, typecheck, test and build on Node 22, 24 and 26 for every branch push and pull request.

Run a single test file: `npm test -- tests/agent/loop.test.ts`
Run a single test by name: `npm test -- -t "tool handler throws"`

## Architecture

- **One entry point.** `src/index.ts` is the whole public API (`exports` in `package.json` exposes nothing else). A folder's `index.ts` may export more than the root does; those extras are internal to the repo.
- **ESM with `NodeNext`.** Relative imports carry a `.js` extension.
- **Dependency direction:** `types` ← `openrouter`, `session`, `tool` ← `agent` ← `helpers`. `tool` imports only types from `agent`; `helpers` imports types plus `defaultDisplay` from `agent`. `lib` imports only `types`; `openrouter` and `agent` import `lib`; and `src/` has no runtime import cycle.
- **Main flow:** `Agent.run()` takes a per-session lock and returns an `AgentRun`. The loop loads history from the `SessionStore`, streams a completion through `OpenRouterClient.chat.createStream`, validates and runs any tool calls, and repeats until a stop reason. It writes the session back only after a clean stop.
- **Retry spans two folders.** `src/openrouter` retries the connection; `src/agent/loop.ts` retries the stream until the first content delta. They share one budget per turn.
- **Subagents:** `Agent extends Tool`, so an agent goes in another agent's `tools`. Its events carry `parentRunId`.
- **Environment:** `OPENROUTER_API_KEY` (required unless `apiKey` is passed) and `OPENROUTER_DEBUG` (logs responses, error responses and tool results; never vectors or audio).

## Code organization

- Organize code into subfolders by concern (e.g. `src/openrouter/`, `src/agent/`, `src/tool/`).
- One concern per file. Name the file after its main export when it has one (`Agent.ts`, `InMemorySessionStore.ts`), otherwise after its concern (`retry.ts`, `events.ts`, `types.ts`). An options type or a paired function may share the file. Don't rename files to fit.
- Each subfolder's `index.ts` re-exports its surface, and only `index.ts` files re-export. Code in another top-level folder imports from that folder's `index.ts`, with `import type { … }` for types (never only inline `type` specifiers). A subfolder may import a file of its own parent folder (`src/openrouter/audio/` imports `../transport.js`).
- Before adding a new class or function, check whether an existing one in the relevant subfolder can be reused or extended. Lift shared logic into a library folder rather than duplicating.

## JSDoc documentation

Every export from the package root, and every public method, carries JSDoc. Documentation is part of the API: keep it true, and update it with any signature or behaviour change. A false statement is a bug.

- **Summary:** one line on what it does, and a paragraph when the behaviour is not obvious.
- **`@example`** on public classes and functions, importing from `@sftinc/openrouter-agent` (what a consumer sees in hover docs). Types, fields and internal helpers may skip it. Examples must compile.
- **`@param`** for each parameter, with the default and accepted values when the type doesn't say them. State defaults even when the code also sets them.
- **`@returns`** when the type doesn't say what the value means (async, streaming and iterator behaviour included).
- **`@throws`** for each error a caller must handle, and when it is thrown.
- **Side effects** not visible in the signature: I/O, logging, mutation, events.
- `@see` when it helps find a related export; `@deprecated` with the replacement; `@experimental` for unstable APIs.
- Explain why and when, not what the signature already says.

# Git Rules

When committing, ensure all changed and untracked files are staged and included in the commit.

**Never push or release without being explicitly told to.** A user request to commit, refactor, fix, or implement is not a request to push. The release task being part of an approved plan is not a standing authorization to chain through it. Pause and ask for explicit confirmation before each of: `npm run release` and `git push` (or `git push --follow-tags`). The user must specifically say push or release (or equivalent) for that step. If the user authorizes one step, that does not extend to the other — confirm each.

**Never run `npm publish` locally.** Publishing is handled automatically by `.github/workflows/publish.yml` when a `v*` tag is pushed. If you find yourself reaching for `npm publish` (or `npm publish --dry-run`), stop — the workflow is the only path to npm.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/): `<type>(<scope>): <subject>`. The `type` drives how the change is grouped in the changelog and what kind of version bump it triggers:

- `feat` → **Added** (minor bump)
- `fix` → **Fixed** (patch bump)
- `perf`, `refactor`, `style`, `revert` → **Changed** (patch bump)
- `docs`, `chore`, `test`, `build`, `ci` → hidden from the changelog (no release-worthy impact on their own)

Breaking changes: add a `!` after the type (`feat!: ...`) or a `BREAKING CHANGE:` footer — this triggers a major bump.

## Releasing and publishing

The package is `@sftinc/openrouter-agent` on npmjs.com. The release flow has only two local steps; npm publish is handled by GitHub Actions on tag push.

1. **`npm run release`** — `commit-and-tag-version` bumps `package.json` based on conventional-commit types since the last tag, prepends a new section to `CHANGELOG.md`, creates a `chore(release): X.Y.Z` commit, and tags it `vX.Y.Z`. Use `npm run release:minor` / `release:patch` to force a bump. It needs Node 22 or later. Do **not** hand-edit `package.json` version or the section a release generates. Past entries may be corrected by hand: the tool writes only the new section above the newest version heading and keeps everything from that heading down as written. Never put notes above the first version heading; the next release drops them.
2. **`git push --follow-tags`** — pushes the release commit and the new tag. The `.github/workflows/publish.yml` workflow first runs the CI workflow, then `npm ci` and `npm publish --access public`. Authentication is npm trusted publishing (OIDC); there is no token secret, and provenance is attached automatically.

**Start every release from a clean working tree.** The release tool runs `git add` on the whole of `CHANGELOG.md`, `package.json` and `package-lock.json`, so an unrelated edit in any of them rides into the `chore(release): X.Y.Z` commit. Commit (or stash) unrelated work first.

There is no manual trigger for the publish workflow, and a re-run uses the workflow file from the tagged commit. A workflow fix after a failed publish needs a new tag.

## "Push" always means release-then-push (when there are release-worthy commits)

When the user asks to push:

1. Check `git log <last-vX.Y.Z-tag>..HEAD` for commits since the last version tag.
2. If any commits are release-worthy types (`feat`, `fix`, `perf`, `refactor`, `style`, `revert`) → ask before each of: `npm run release`, then `git push --follow-tags`. The workflow publishes from the tag.
3. If the only unreleased commits are hidden types (`docs`, `chore`, `test`, `build`, `ci`) or there are no new commits → just `git push` (nothing to release).
4. If the user explicitly says "push without releasing" (or equivalent), honor that and run a bare `git push`.
