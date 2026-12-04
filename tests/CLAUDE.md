The Vitest suite. Folders mirror `src/`, plus `fixtures/` and `integration/`. At the root, `setup.ts` is the shared setup file and `index.test.ts` pins the package root's runtime exports. Update `index.test.ts` with any export change. No test touches the network or needs a real API key.

`tests/setup.ts` replaces `fetch` with a guard that records each call and fails the test in an `afterEach`, even when the code under test catches the error. Stub `fetch` in every test that sends a request.

- **Import `describe`, `test`, `expect` and `vi` from `vitest`.** Globals are off.
- **Import the code under test with a `.js` extension**, from `../../src/<folder>/index.js` or the file itself.
- **Tests are typechecked** by `npm run typecheck` (`tests/tsconfig.json`), with the same options as `src/`. Build fixtures complete; `tests/fixtures/events.ts` has `makeResult`, `agentStart` and `agentEnd`.

## Faking OpenRouter

`fixtures/completions.ts` builds chunks (`mockCompletionChunks`, `mockChunkStream`) and real SSE `Response` objects (`sseOfChunks`, `mockOkSse`, and `sseOfLines` for hand-written or malformed frames). Pick the lowest seam that covers what you're testing:

- **Stub `fetch`:** `vi.spyOn(globalThis, "fetch")` returning `sseOfChunks(...)`, restored in `afterEach`. Used for the client and for end-to-end runs. Set `process.env.OPENROUTER_API_KEY` to a dummy value, since `Transport` throws without one.
- **Give an agent a stub client:** pass it as `openrouter` in `AgentConfig` (cast with `as unknown as OpenRouterClient`). Don't patch private fields. The stub needs `chat.createStream`, `embeddings` and `audio`.
- **Call `runLoop` directly** with a `RunLoopConfig` whose `openrouter` is `{ createStream: vi.fn(), embed, transcribe, decide }`.

## Time

- **No test sleeps on real backoff.** A test whose call fails passes `retry: { maxAttempts: 1 }`, or zero delays (`initialDelayMs: 0, maxDelayMs: 0`) when it tests retries.
- Fake timers are used only in `openrouter/retry.test.ts`, for backoff sleeps and `Retry-After` dates.
- TTL tests inject a clock into `InMemorySessionStore` with `now`.

## `integration/`

- `end-to-end.test.ts` runs the real `Agent`, `Tool` and `OpenRouterClient` against a stubbed `fetch`.
- `retry.test.ts` pins the retry boundary through `Agent.run`: retry before the first delta, error with no session write after it, abort during backoff, `maxAttempts: 1`, and a case with a real `OpenRouterClient` over a stubbed `fetch` (HTTP 503 retries share the turn's budget).
