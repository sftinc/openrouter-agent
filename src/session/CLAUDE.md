The persistence contract (`SessionStore`, `SessionRecord`), the bundled `InMemorySessionStore`, and `SessionBusyError`.

## `SessionStore` contract

Three async methods: `get(id)` resolves to a `SessionRecord` or `null`, `set(id, messages)`, and `delete(id)`, which is idempotent. Consumers implement this interface against their own storage, so changing it is a breaking change.

- **The store owns the timestamps.** It stamps `createdAt` on the first write and keeps it, and refreshes `updatedAt` on every write. Both are ISO-8601 strings. The loop passes none.
- **`set` receives the full history**, never a system message, and only after a run that ended cleanly. Those rules are enforced by `src/agent/loop.ts`; a store doesn't need to check them.
- **A store needs no per-session locking.** The lock is in `Agent`, per store instance within one process (see `src/agent/CLAUDE.md`); processes sharing a backend must serialize per session themselves. `SessionBusyError` is defined here but thrown only from there.

## `InMemorySessionStore`

- TTL is an idle timeout checked lazily in `get`. The comparison is `>=`, so `ttlMs: 0` expires an entry at once. A negative or `NaN` `ttlMs` throws `RangeError`.
- `set` sweeps every expired entry when a TTL is set. It keeps `createdAt` for its own session even when that entry had expired.
- The clock is injected as `now?: () => Date`. Tests use it instead of fake timers.
- `get` and `set` copy the `messages` array but share the `Message` objects.
