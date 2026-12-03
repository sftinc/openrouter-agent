The hand-written, user-facing API reference. It is published to npm with the package. One page per `src/` folder, plus `index.md` as the navigation page; `index.md` states the conventions.

- **Page shape:** an `## Imports` block, then one `##` section per export in source order, each with its source location, a signature, field tables and an example. Pages end with `## Internal helpers`.
- **Field tables** use the columns name, type, required, default, description.
- **Examples import only from `@sftinc/openrouter-agent`.**
- **Mark anything not exported from the package root** as folder-internal: it is exported from a folder's `index.ts` only and may change without a major version.
- **Source citations are written as `` `src/path/File.ts:LINE` `` and go stale.** Any edit that shifts lines in a cited file breaks them, so after changing a source file, grep these pages for its path and fix the numbers. `session.md` cites paths without line numbers.
- Links between pages are relative (`./tool.md`, `#anchor`); links out go to `../../README.md` and `../../examples/`.
