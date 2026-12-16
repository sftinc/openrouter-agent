# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.2.4](https://github.com/sftinc/openrouter-agent/compare/v2.2.3...v2.2.4) (2026-12-16)

### Fixed

* work on Cloudflare Workers without nodejs_compat ([caae879](https://github.com/sftinc/openrouter-agent/commit/caae87900b5ac5ff235ce37e23b665fb28aa32cb))

## [2.2.3](https://github.com/sftinc/openrouter-agent/compare/v2.2.2...v2.2.3) (2026-12-14)

### Fixed

* **examples:** send single-answer questions in the full demo to web_search ([29a02c3](https://github.com/sftinc/openrouter-agent/commit/29a02c3ca5111e2c7c61258e50f1567403d45b9d))

## [2.2.2](https://github.com/sftinc/openrouter-agent/compare/v2.2.1...v2.2.2) (2026-12-14)

### Changed

* drop parameter properties and enable erasableSyntaxOnly ([84e0df3](https://github.com/sftinc/openrouter-agent/commit/84e0df39a54a4a1aec1463553c7d20697c509722))

## [2.2.1](https://github.com/sftinc/openrouter-agent/compare/v2.2.0...v2.2.1) (2026-12-14)

### Fixed

* **examples:** only evaluate arithmetic in the quickstart calculator ([f69d3cd](https://github.com/sftinc/openrouter-agent/commit/f69d3cd10de153fa52494b132393b510fa40d414))

### Changed

* fix oxlint findings ([cbd8c20](https://github.com/sftinc/openrouter-agent/commit/cbd8c20ffc002b7363b9dfdf22ff92a518bfe000))

## [2.2.0](https://github.com/sftinc/openrouter-agent/compare/v2.1.2...v2.2.0) (2026-12-14)

### Added

* **agent:** log the served model and provider on usage-log entries ([4ed8d5f](https://github.com/sftinc/openrouter-agent/commit/4ed8d5fbf79e1feacae5ad8999483dcaee6715b3))

## [2.1.2](https://github.com/sftinc/openrouter-agent/compare/v2.1.1...v2.1.2) (2026-12-06)

### Fixed

* **agent:** drop reasoning from earlier runs when loading a session ([b20a721](https://github.com/sftinc/openrouter-agent/commit/b20a721e4a3f925970c5cc54d944700b0c248a5f))

## [2.1.1](https://github.com/sftinc/openrouter-agent/compare/v2.1.0...v2.1.1) (2026-12-05)

### Added

* **examples:** pin a sent message to the top of the full demo and keep the cursor in the message box ([04a35de](https://github.com/sftinc/openrouter-agent/commit/04a35de081dc0ec3672797390a0f7f0310b79d7a))

## [2.1.0](https://github.com/sftinc/openrouter-agent/compare/v2.0.0...v2.1.0) (2026-12-05)

### ⚠ BREAKING CHANGES

* **agent:** a turn's tool calls now run at the same time by default. Set parallelTools: false on the agent to run them one at a time, as before.
* **agent:** AgentEvent has a new member, "tool:approval", so code that handles every event type must add a case for it.
* **openrouter:** chat.complete is now chat.create and chat.completeStream is now chat.createStream. The old names are removed.
* **tool:** deps.complete is now deps.chat. The old name is removed.
* **agent:** Result.stopReason has a new value, "max_cost", so code that handles every stop reason must add a case for it.
* **tool:** ToolDeps has a new required member, decide, so a hand-built ToolDeps must supply it, and UsageLogSource has a new member, "decide".
* **tool:** ToolDeps has two new required members, toolUseId and startedAt, so a hand-built ToolDeps must supply them.
* **types:** Usage.cost_details, and its upstream_inference_cost and server_tool_cost fields, can be null. Code that reads them must handle null.

### Added

* **agent:** ask for approval before a tool runs ([3a89e6a](https://github.com/sftinc/openrouter-agent/commit/3a89e6a7b6bf1ffbb5bd9283db9dcdbc999b7171))
* **agent:** run a turn's tool calls in parallel ([9865603](https://github.com/sftinc/openrouter-agent/commit/986560310cdf11d8d074829a4bf05912bfc05bff))
* **agent:** stop a run at a spending cap with stopReason "max_cost" ([ff36659](https://github.com/sftinc/openrouter-agent/commit/ff366597e8d8eb9aa9ef7e9cb9f40b0a88930499))
* default to gpt-6.1-terra for chat and gpt-transcribe for transcription ([74451e0](https://github.com/sftinc/openrouter-agent/commit/74451e0318916207dbdc0f3a643510e2092f4531))
* **examples:** add model and effort pickers, image and PDF attachments and voice notes to the full demo composer ([58aaae3](https://github.com/sftinc/openrouter-agent/commit/58aaae3047265f3cd130173bd78373b97a53e5f1))
* **examples:** add model, attachment, history, delete and transcription routes to the full demo server ([f1f152d](https://github.com/sftinc/openrouter-agent/commit/f1f152d6fb67f8949842ff531d5b2dc825619c53))
* **examples:** add ticket triage, a session memory and prompt caching to the full demo agent ([2dfd071](https://github.com/sftinc/openrouter-agent/commit/2dfd07139bba2d2be2cf1984f752ffbf6614623f))
* **examples:** ask before the full demo saves a note, with approve and deny in the trace ([7aec0a7](https://github.com/sftinc/openrouter-agent/commit/7aec0a7fedc6fa39f5421952d826ad9106d2388a))
* **examples:** cap each full demo run at $1 and show spend against the cap ([ada2265](https://github.com/sftinc/openrouter-agent/commit/ada22657c0b704c15287c936f255c20e0e09c55e))
* **examples:** give the full demo a three-pane layout with light, dark and device themes ([3f6858d](https://github.com/sftinc/openrouter-agent/commit/3f6858d3a8b0f1a756c204c33c8e5342a855c51a))
* **examples:** keep several chats in the full demo, with history reload and an in-row delete confirm ([c16b773](https://github.com/sftinc/openrouter-agent/commit/c16b773f107cb0b0e8d2718bf0e9c730dfb2a0d7))
* **examples:** show a live run trace in the full demo, with arguments, results, retries, sub-agents and usage ([c47217b](https://github.com/sftinc/openrouter-agent/commit/c47217bafba07b1c4296e6243fd58d3142d411d6))
* **examples:** show web search progress and parallel tool calls in the full demo trace ([a9748a6](https://github.com/sftinc/openrouter-agent/commit/a9748a6a07c280cc11d40a0937b0ac4d0be59dd0))
* **examples:** stream full demo answers live, with reasoning, tool chips, sources, triage and stop banners ([fc38252](https://github.com/sftinc/openrouter-agent/commit/fc38252874ca56ebd2a89b8fd67f1cbdebb5ab38))
* **openrouter:** add client.decisions.create for the alpha Decisions endpoint ([688ce22](https://github.com/sftinc/openrouter-agent/commit/688ce22b672f8018d9da04238d0660a814178df6))
* **openrouter:** define the default models in one file and export them ([7b773c8](https://github.com/sftinc/openrouter-agent/commit/7b773c85e814bc32f41891ced7a243e644800b80))
* **tool:** add deps.decide ([d2844de](https://github.com/sftinc/openrouter-agent/commit/d2844de04743a6c544a08c7b9d87714d61fd2eeb))
* **tool:** give tools their call id and start time in deps ([a9fbde1](https://github.com/sftinc/openrouter-agent/commit/a9fbde19d31c4ee19224745ef7664348483f857a))
* **types:** export CompletionChunk, StreamingChoice, ToolCallDelta, NonStreamingChoice, ErrorResponse, FunctionTool and RetryBudget from the package root ([98c4cf3](https://github.com/sftinc/openrouter-agent/commit/98c4cf3361488b014b36e256aa635494562c3239))

### Fixed

* **types:** allow null in Usage.cost_details, as OpenRouter sends it ([e60a6ef](https://github.com/sftinc/openrouter-agent/commit/e60a6efb52fe3def44da6d0376e8e551fa036013))

### Changed

* **agent:** merge duplicated display, tool:end and error-envelope code in the run loop ([9f5f890](https://github.com/sftinc/openrouter-agent/commit/9f5f890fc823633653b79332b819786f2f3d97c0))
* **agent:** run a sub-agent without keeping a copy of its events ([2a66c16](https://github.com/sftinc/openrouter-agent/commit/2a66c16f9c545af9306b27b48cf30ca289542281))
* define INNER_RESULT_KEY in src/types and remove the runtime import cycles ([96482c5](https://github.com/sftinc/openrouter-agent/commit/96482c5ff4f3e7c9abbf48ece0c62f6a86e78d80))
* import across folders only through folder indexes ([06b3734](https://github.com/sftinc/openrouter-agent/commit/06b37348ea26bcfa3f65c4dc7caa878e3330a370))
* **openrouter:** define the embeddings types in embeddings.ts ([941edf9](https://github.com/sftinc/openrouter-agent/commit/941edf9881d6a3d36baccb006e6fe7a47baf4342))
* **openrouter:** log chat.complete's response once under OPENROUTER_DEBUG ([4b3ec85](https://github.com/sftinc/openrouter-agent/commit/4b3ec858c05a852c25358bb530e45107695aff31))
* **openrouter:** make the transport's base URL the API root ([0ed7b65](https://github.com/sftinc/openrouter-agent/commit/0ed7b6598b348d9b1ff616298c76342ef2352f48))
* **openrouter:** rename chat.complete and chat.completeStream to create and createStream ([b27bd2c](https://github.com/sftinc/openrouter-agent/commit/b27bd2cefd32e16a56a7d5f5ca391ee20a1dea5d))
* **openrouter:** share request-option parsing and withoutUndefined across namespaces ([619af5a](https://github.com/sftinc/openrouter-agent/commit/619af5ac26bc716bb69cfce202283ca8e2b27bf9))
* remove unused exports and re-exports outside folder indexes ([93f1e25](https://github.com/sftinc/openrouter-agent/commit/93f1e25e02475127c46c290ad1bc778c8886adcf))
* **tool:** rename deps.complete to deps.chat ([4a2d0e0](https://github.com/sftinc/openrouter-agent/commit/4a2d0e094fd767cc50b123783e7a11fea2ac29d4))

## [2.0.0](https://github.com/sftinc/openrouter-agent/compare/v1.7.0...v2.0.0) (2026-12-04)


### ⚠ BREAKING CHANGES

* **openrouter:** TranscriptionProviderOptions is removed and TranscriptionRequest.provider is a plain record, so pass provider routing fields directly.
* **agent:** every chat request now sends session_id, the run's sessionId (or its runId when there is none or it is over 256 characters), so if your session ids hold personal data change them or override with client: { session_id: "…" }.
* **agent:** the OpenRouter client is resolved when a run starts, so setOpenRouterClient after new Agent now takes effect, new Agent no longer throws without an API key but run() does, and code that patched the private openrouter field must pass the openrouter option on AgentConfig or run() instead.
* **agent:** assistant messages now carry reasoning, reasoning_details, refusal and annotations when the model returns them; they are saved to sessions, sent back on the next request and included in message events, so custom SessionStores must accept these fields.
* **openrouter:** chat.complete() rejects with OpenRouterError when the provider errors mid-stream, and the partial response is on err.body.
* **types:** Usage.server_tool_use is renamed to server_tool_use_details (tool_calls_requested, tool_calls_executed, web_search_requests), and Result.usage.cost is 0, not absent, when every call cost 0.
* **tool:** ToolDisplayHooks.progress is removed; it was never called, so delete it from your display hooks.
* **tool:** new Tool and new Agent throw when inputSchema can't be turned into JSON Schema (for example z.date()), instead of the run ending with an error.
* **agent:** with cache.tools, the cache marker goes on the last function tool, never on a server tool.
* **openrouter:** DatetimeServerTool and WebSearchServerTool are replaced by ServerTool ({ type: "openrouter:…", parameters }), and web search's user_location is now a flat object.
* **openrouter:** LLMConfig no longer types route or max_tokens (both are still sent), so use max_completion_tokens and provider.sort, and note that unknown keys, typos included, now compile.
* **types:** ContentPart gains file, input_audio and video_url parts and Annotation gains file and web_search_citation variants, so exhaustive switches on their type need new cases.
* Node 22 or newer is required, and zod ^4.6.6 is now a peer dependency that your project installs (npm 7 or newer installs it for you).

* require Node 22 and take zod as a peer dependency ([d011a5e](https://github.com/sftinc/openrouter-agent/commit/d011a5e898f87ca3ddd55ab7e4f4eea81904d2e2))


### Added

* **agent:** keep reasoning, refusals and citations on assistant messages and send reasoning back ([b77be75](https://github.com/sftinc/openrouter-agent/commit/b77be75f4564f2486f789ba276fd9d036d8b8301))
* **agent:** let an Agent send OpenRouter server tools ([4ac17ef](https://github.com/sftinc/openrouter-agent/commit/4ac17ef6ba535759ecfec239dfedbad716ac223b))
* **agent:** resolve the OpenRouter client per run and accept one per agent or per run ([5979083](https://github.com/sftinc/openrouter-agent/commit/59790837fb0ea08410ea268aa03ca7e94dfffc30))
* **agent:** send the run's session id to OpenRouter as session_id ([1c983d2](https://github.com/sftinc/openrouter-agent/commit/1c983d26017405052d571cb59e2f80f8c2138705))
* **openrouter:** accept every chat request field and cache ttl ([c0a50de](https://github.com/sftinc/openrouter-agent/commit/c0a50de3d374e1507f78072f12031aa10083a8c5))
* **openrouter:** assemble reasoning, refusals and annotations from the stream ([628fc6d](https://github.com/sftinc/openrouter-agent/commit/628fc6d57fbc8144315471afcc170f029ef9661e))
* **openrouter:** reject chat.complete() on a mid-stream provider error ([711d04f](https://github.com/sftinc/openrouter-agent/commit/711d04f01b5e23e78b3e3cd1231f432e4a1a3c11))
* **openrouter:** replace the datetime and web-search tool types with ServerTool ([5023b9c](https://github.com/sftinc/openrouter-agent/commit/5023b9c720f7d111509ddf10e3a3e134dbed6da0))
* **openrouter:** send every embeddings request field ([1ad5c1a](https://github.com/sftinc/openrouter-agent/commit/1ad5c1ac40556703d934e896fd63b19004de28a0))
* **openrouter:** send every transcription request field and type the verbose response ([5277154](https://github.com/sftinc/openrouter-agent/commit/527715461a51fc43261518896435de30d0ab43aa))
* **tool:** build the tool JSON Schema when a Tool is constructed ([c4162b4](https://github.com/sftinc/openrouter-agent/commit/c4162b4cce692ed4888621f6cfca870e7c82fae9))
* **tool:** remove the progress display hook ([0caa8cb](https://github.com/sftinc/openrouter-agent/commit/0caa8cb43ba3db8c6176402d69bdc18dddb9818a))
* **types:** read server-tool usage under server_tool_use_details and sum nested usage ([8888a8f](https://github.com/sftinc/openrouter-agent/commit/8888a8f47cd3dad94146817c74e7743c1f4be2f9))
* **types:** type reasoning, refusals, citations and file, audio and video parts ([2192a20](https://github.com/sftinc/openrouter-agent/commit/2192a206c914327c2cfcd3c55d846469334c7b42))


### Fixed

* **agent:** count the usage of a turn attempt that is retried ([fdffae6](https://github.com/sftinc/openrouter-agent/commit/fdffae65a79deefa0aaf19f2ec89510f9a7c324e))

## [1.7.0](https://github.com/sftinc/openrouter-agent/compare/v1.6.1...v1.7.0) (2026-12-03)


### Fixed

* **agent:** call the retry display hook ([e9797da](https://github.com/sftinc/openrouter-agent/commit/e9797da20b29cd49dc60c60c1c04a416da2cc2d8))
* **agent:** don't report an earlier run's answer as this run's content ([edacbda](https://github.com/sftinc/openrouter-agent/commit/edacbda831190e547c7f7e7622fbbbb790dbae1b))
* **agent:** end the run with an error when a tool schema can't be converted ([5842579](https://github.com/sftinc/openrouter-agent/commit/5842579b339d47e94492ad094a2f9f1baa0d71e0))
* **agent:** end the run with an error when the session store fails ([0b44373](https://github.com/sftinc/openrouter-agent/commit/0b4437354db5f99a559f355a148c70fb3fd6ab7b))
* **agent:** give a tool call without an id one id everywhere ([bb2e7a5](https://github.com/sftinc/openrouter-agent/commit/bb2e7a5d45ca184f9d69635b24284eab8477617a))
* **agent:** never save unanswered tool calls from a cut-off turn ([018a32c](https://github.com/sftinc/openrouter-agent/commit/018a32c6637550827ab27af8f6cbe4b36188e788))
* **agent:** read OpenRouter's top-level stream error and stop retrying ones that can't succeed ([aff010c](https://github.com/sftinc/openrouter-agent/commit/aff010ca16d372310932ccf46d56cdf2c1b42ffc))
* **agent:** report malformed tool arguments to the model instead of running the tool with {} ([494d92c](https://github.com/sftinc/openrouter-agent/commit/494d92c925250f5d7e2646a2a353d6a5dbf4b5be))
* **agent:** send a sub-agent's structured arguments as JSON ([0f1c4ac](https://github.com/sftinc/openrouter-agent/commit/0f1c4acd605483971ed72c9cd83f87cfa6b25a6e))
* **agent:** share the session lock between agents that share a store ([7a8778f](https://github.com/sftinc/openrouter-agent/commit/7a8778f6679b58e64e8486b5afd624eb914f6730))
* **agent:** stop a tool batch as soon as the run is aborted ([a23cc99](https://github.com/sftinc/openrouter-agent/commit/a23cc996f504570e8221003afae97b81391c1535))
* **agent:** turn an unserializable tool result into a tool error ([dcc2791](https://github.com/sftinc/openrouter-agent/commit/dcc27912e0d34ed05682be4df2ca1cc07059937e))
* **helpers:** cancel the body when a readEventStream consumer stops early ([227b8bf](https://github.com/sftinc/openrouter-agent/commit/227b8bfec1ebc41f725f0883b5c9c93e3e019f39))
* **helpers:** don't send a server error's message to the NDJSON client ([fb2f0c2](https://github.com/sftinc/openrouter-agent/commit/fb2f0c2685715a7d81f0c161359a7f83ef093079))
* **lib:** send "null" when a tool returns nothing ([396e8b1](https://github.com/sftinc/openrouter-agent/commit/396e8b16a873cdef089f3cf6aa8e8910a29d5f96))
* **openrouter:** apply idleTimeoutMs from agent, run and per-call retry config ([bb95f03](https://github.com/sftinc/openrouter-agent/commit/bb95f030a790124a080533e630febb2c8547f572))
* **openrouter:** log error responses only under OPENROUTER_DEBUG ([b05e67d](https://github.com/sftinc/openrouter-agent/commit/b05e67d6a211c81a52320f8911c48a827b5b1ae8))
* **openrouter:** report a provider error that ends the stream in chat.complete() ([8d9d5f4](https://github.com/sftinc/openrouter-agent/commit/8d9d5f4b58783fb8ab65f51edd0d785bf531749b))
* **openrouter:** retry HTTP 524 and 529 ([0a31d34](https://github.com/sftinc/openrouter-agent/commit/0a31d345dbcb99f2af90e68676fd237fdcc4d4ef))
* **openrouter:** throw when embeddings or transcriptions return an error body ([9204975](https://github.com/sftinc/openrouter-agent/commit/9204975d4c31491237db1c76e95ca1d12ea67a9c))
* **openrouter:** treat an undefined request field as not set ([6fc74f7](https://github.com/sftinc/openrouter-agent/commit/6fc74f73dce7e5c0104b54e88fc2a6aa97479b23))
* **session:** free expired sessions when writing to InMemorySessionStore ([b989531](https://github.com/sftinc/openrouter-agent/commit/b989531786e77cb05927a4cc888b6e523f2a1bfa))
* **tool:** deprecate the never-called progress display hook ([21dece2](https://github.com/sftinc/openrouter-agent/commit/21dece2110e1d61b4d91f68ebd678e5a8b5971ff))
* **tool:** describe tool arguments from the schema's input side ([f578748](https://github.com/sftinc/openrouter-agent/commit/f578748dc569c4a995725c050e467f53e7a1d830))
* **tool:** give display hooks the validated arguments ([9d0cfda](https://github.com/sftinc/openrouter-agent/commit/9d0cfda977039619c17e62223ac579a3778e2f0a))


### Behaviour changes

* `Result.content` is `""` when the run produced no text; it no longer returns an earlier run's answer from the session.
* A session store `get` or `set` that throws ends the run with `stopReason: "error"` and `agent:end` instead of rejecting it. A failed `get` skips every turn.
* A tool whose zod schema has no JSON Schema form ends the run with `stopReason: "error"` instead of rejecting it.
* A turn that ends on `length` or `content_filter` is saved without its tool calls. A turn that ends on `stop` with tool calls runs them.
* Tool arguments that aren't valid JSON are a tool error and the tool doesn't run. An empty arguments string still means `{}`.
* A tool result that can't be serialized is a tool error. A tool that returns nothing sends `"null"`.
* Tool display hooks get the validated arguments. When validation fails, no hook is called.
* A sub-agent with a custom `inputSchema` gets its arguments as a JSON string.
* A tool call without an id gets one generated `call_…` id, used by the messages and the events alike.
* An abort ends a tool batch at once: a running tool that ignores the signal is abandoned (its later events and usage are dropped), and it and every skipped call get `"Error: cancelled"`. A running sub-agent is awaited instead, since it stops on the signal itself. An abort during the last allowed turn ends as `aborted`, not `max_turns`.
* Mid-stream provider errors report the provider's code and message, and are not retried when the code can't succeed (400, 401, 402, 403, …). `deps.complete` rejects with `OpenRouterError` on a mid-stream error.
* `chat.complete()` resolves with `error` or `choices[].error` set when a provider error ends the stream, instead of throwing `StreamTruncatedError`. A bare `finish_reason: "error"` gets code 502.
* `embeddings.create` and `audio.transcriptions.create` reject with `OpenRouterError` when a 200 response carries an error.
* HTTP 524 and 529 are retried.
* `idleTimeoutMs` set on an agent, a run or a per-call retry config takes effect. In agent runs, HTTP retries use the client's delays, idle timeout and `isRetryable` when the agent and run set none.
* A request field set to `undefined` no longer removes the default.
* Error responses are logged only under `OPENROUTER_DEBUG`.
* Two agents that share one session store instance share the session lock.
* `InMemorySessionStore` with `ttlMs` frees expired sessions on every write.
* When the event source throws, the NDJSON error line says `"internal error"`; the real error goes to `console.error`.
* `readEventStream` cancels the body when the consumer stops early.
* The `retry` display hook is called.
* `ToolDisplayHooks.progress` is deprecated (removed in 2.0.0).

## [1.6.1](https://github.com/sftinc/openrouter-agent/compare/v1.6.0...v1.6.1) (2026-12-03)


### Fixed

* **deps:** require zod ^4.6.6 (GHSA-mrhx-c7xc-m3w5) ([4ae9a2d](https://github.com/sftinc/openrouter-agent/commit/4ae9a2dbff56592bc9925e197c608317b6e492fd))

## [1.6.0](https://github.com/sftinc/openrouter-agent/compare/v1.5.0...v1.6.0) (2026-05-27)


### Added

* **agent:** add applyCacheControl transform for prompt caching ([c2d9436](https://github.com/sftinc/openrouter-agent/commit/c2d9436efb5296f3ebaabd42b4701de66114e2f7))
* **agent:** apply cache_control transform in the run loop ([7de96c5](https://github.com/sftinc/openrouter-agent/commit/7de96c5bc9721f6adea6a3227346e299741d4daf))
* **agent:** expose AgentConfig.cache for prompt caching ([ecb0a19](https://github.com/sftinc/openrouter-agent/commit/ecb0a1953350050c13e786dc0b7a077c384738fa))

## [1.5.0](https://github.com/sftinc/openrouter-agent/compare/v1.4.0...v1.5.0) (2026-05-24)


### Added

* **examples:** add scoped-sessions example for per-client authorization ([112a3cf](https://github.com/sftinc/openrouter-agent/commit/112a3cf8759436d0de0c13116645a53801957fde))


### Changed

* **session:** rename Scoped* classes to ClientScoped* (docs and example only) ([f157265](https://github.com/sftinc/openrouter-agent/commit/f157265323b9474230d261d4b65c28dc95109c3f))

## [1.4.0](https://github.com/sftinc/openrouter-agent/compare/v1.3.1...v1.4.0) (2026-05-06)


### ⚠ BREAKING CHANGES

* `client.complete`, `client.completeStream` and `client.embed` are now `client.chat.complete`, `client.chat.completeStream` and `client.embeddings.create`.
* Top-level client options (`model`, `embedModel`, `temperature`, …) moved under `chat` and `embeddings`.
* `DEFAULT_MODEL` is no longer exported.
* `ToolDeps.transcribe` is required.
* `UsageLogEntry.model` is now `embeddingModel`.

See the [migration table](./docs/api/openrouter.md#migration-from-flat-client-to-namespaced-client).


### Added

* **examples:** add stream-client example and simplify direct-client ([d36b408](https://github.com/sftinc/openrouter-agent/commit/d36b408aaa8e7a8defeebb77046afc18ff8a3f4d))
* **examples:** migrate to namespaced OpenRouterClient surface ([23c3cd7](https://github.com/sftinc/openrouter-agent/commit/23c3cd7f6bd76f5684bb71d3107f2b73477514f9))
* **openrouter:** add ChatNamespace with drainer-based complete ([cefaf55](https://github.com/sftinc/openrouter-agent/commit/cefaf5530dfb81ca62fdd4c4fbb1df926df90d1d))
* **openrouter:** add EmbeddingsDefaults type ([e025f39](https://github.com/sftinc/openrouter-agent/commit/e025f397df4b7071b69049947de0d80d5153ed5f))
* **openrouter:** add EmbeddingsNamespace ([f28289b](https://github.com/sftinc/openrouter-agent/commit/f28289b22d4bbef382dd9860e85d05e72efcd1ae))
* **openrouter:** add transcription request/response types ([df55b3b](https://github.com/sftinc/openrouter-agent/commit/df55b3b63dc2c2608c51af65098f86a2a6d3d167))
* **openrouter:** add TranscriptionsNamespace and audio holder ([cc7844c](https://github.com/sftinc/openrouter-agent/commit/cc7844c89e60cf7a97bf2f57297d2d7b334ade88))
* **openrouter:** namespaced client surface (chat / embeddings / audio.transcriptions) ([da00aa1](https://github.com/sftinc/openrouter-agent/commit/da00aa1f38d972cffd5d0d77ebbacdf1959e44f7))


### Fixed

* **examples:** add referer alongside title to satisfy OpenRouter app attribution ([1680cc3](https://github.com/sftinc/openrouter-agent/commit/1680cc34fb11802f733060e76e7ff42537c088f7))
* **openrouter:** pass through provider, system_fingerprint, and errors in chat.complete ([e50f806](https://github.com/sftinc/openrouter-agent/commit/e50f806beea946448cd10e81420755c912159eec))
* **openrouter:** preserve delta.annotations in chat.complete drainer ([fc3a259](https://github.com/sftinc/openrouter-agent/commit/fc3a259407589ca48f48267352cb5d8cde82b3ac))
* **openrouter:** warn when localhost referer lacks a title ([da14c42](https://github.com/sftinc/openrouter-agent/commit/da14c429a3e9962dc751482f9c59081df2883ad2))
* **openrouter:** warn when title is set without referer ([8d32cb4](https://github.com/sftinc/openrouter-agent/commit/8d32cb43e3c7d3de55d4741527a6042e480303bc))


### Changed

* **examples:** rename websearch to direct-client/ ([fa8d362](https://github.com/sftinc/openrouter-agent/commit/fa8d362a40e499f67941079197533c5f0532f5b5))
* **openrouter:** extract Transport for shared auth/retry plumbing ([a103c4f](https://github.com/sftinc/openrouter-agent/commit/a103c4fac6f8caf5eac10598dd92f5c453cb021d))
* **openrouter:** move OpenRouterError to errors.ts ([019130a](https://github.com/sftinc/openrouter-agent/commit/019130a29519ad6f8415cbab798f7015bf11174b))

## [1.3.1](https://github.com/sftinc/openrouter-agent/compare/v1.3.0...v1.3.1) (2026-05-03)


### Fixed

* **openrouter:** redact embedding vectors in OPENROUTER_DEBUG log ([5c5b527](https://github.com/sftinc/openrouter-agent/commit/5c5b527181ba2de07de06a6ba73f74637f440f80))

## [1.3.0](https://github.com/sftinc/openrouter-agent/compare/v1.2.2...v1.3.0) (2026-05-02)


### Added

* **lib:** add flattenUsageLog helper ([cf3a48f](https://github.com/sftinc/openrouter-agent/commit/cf3a48f5a203db00ca113b8063628c8dc3cd6694))
* **loop:** record agent entries from subagent invocations and roll into Result.usage ([c6040b4](https://github.com/sftinc/openrouter-agent/commit/c6040b412fcd26d68793e13dd03d9476b9102e7f))
* **loop:** record embed entry generationId and clarify completion_tokens ([5eeb620](https://github.com/sftinc/openrouter-agent/commit/5eeb6206c9a021a92d96c5a9626bf443ecb79e9e))
* **loop:** record tool entries from deps.complete and roll into Result.usage ([8eb2011](https://github.com/sftinc/openrouter-agent/commit/8eb201168dbc11038ddd77235ec12a6ab5313a75))
* **loop:** record turn entries on usageLog ([1520382](https://github.com/sftinc/openrouter-agent/commit/15203824dd46630d6cc80ae78dd4aeaec12bb4d0))
* **tool:** add ToolDeps.embed with usage logging ([81e4452](https://github.com/sftinc/openrouter-agent/commit/81e4452068347a6f9da6bd4ccd544e195e21b7be))
* **types:** add Result.runId and Result.usageLog ([cbcdc5e](https://github.com/sftinc/openrouter-agent/commit/cbcdc5e3fed2330bb98ca6b5036601c3a1838720))
* **types:** add UsageLogSource and UsageLogEntry ([db94c08](https://github.com/sftinc/openrouter-agent/commit/db94c084ee4b657a53cc7f3bf508ea8aea4506e2))
* **types:** re-export UsageLogSource, UsageLogEntry, and flattenUsageLog from package root ([c4505e5](https://github.com/sftinc/openrouter-agent/commit/c4505e5ae918b6855567c3dabf9912ef9a51f913))


### Fixed

* **loop:** preserve partial usage on stream errors and harden embed against missing usage ([f9a4138](https://github.com/sftinc/openrouter-agent/commit/f9a41380e54525691a4bedae17801ec8947966ef))
* **usage:** stop aggregating is_byok in addUsage ([b633a80](https://github.com/sftinc/openrouter-agent/commit/b633a80355010da0111e2d56dcb745605187e257))


### Changed

* **openrouter:** type modality-specific prompt token fields on EmbedResponse ([e4bf355](https://github.com/sftinc/openrouter-agent/commit/e4bf3552ae2ad141dcac5d4a76d2b509be4d89f1))

## [1.2.2](https://github.com/sftinc/openrouter-agent/compare/v1.2.1...v1.2.2) (2026-05-01)


### Fixed

* **docs:** use new content field name in message:delta prose ([37ceb4d](https://github.com/sftinc/openrouter-agent/commit/37ceb4dadf086815bd01979fc8c4350ca418a24b))

## [1.2.1](https://github.com/sftinc/openrouter-agent/compare/v1.2.0...v1.2.1) (2026-05-01)


### Fixed

* **docs:** correct stale event field names and tool event types ([4baff6c](https://github.com/sftinc/openrouter-agent/commit/4baff6c1f937d59ce63eaf223115d64c995a9a85))

## [1.2.0](https://github.com/sftinc/openrouter-agent/compare/v1.1.2...v1.2.0) (2026-05-01)


### Added

* **openrouter:** add embedModel option to OpenRouterClient ([95c1220](https://github.com/sftinc/openrouter-agent/commit/95c1220d49af841c9d2a77f40eeb6c3237687cbb))
* **openrouter:** add EmbedRequest and EmbedResponse types ([72fa5a0](https://github.com/sftinc/openrouter-agent/commit/72fa5a09a514ba47c5f6226032ed565d727c6bb2))
* **openrouter:** add OpenRouterClient.embed() ([cae3762](https://github.com/sftinc/openrouter-agent/commit/cae376235ff860386bb6cad3c55ff8ab316cd30c))
* **openrouter:** connection-level retry on complete() at parity with completeStream ([3290efb](https://github.com/sftinc/openrouter-agent/commit/3290efbf675922daee1f3efa79c94a6b6e6d0f1a))
* **openrouter:** re-export RequestOptions, EmbedRequest, EmbedResponse ([8384435](https://github.com/sftinc/openrouter-agent/commit/8384435fe5de6a7a45b5b5457173fabf6235feb2))


### Changed

* **openrouter:** extract buildHeaders() shared by complete + completeStream ([acb5196](https://github.com/sftinc/openrouter-agent/commit/acb5196b6e9c1481fd37101261796905b4227df1))
* **openrouter:** rename CompleteStreamOptions to RequestOptions ([a8f1615](https://github.com/sftinc/openrouter-agent/commit/a8f161511f1b4168090f8c751e0161d17a428778))

## [1.1.2](https://github.com/sftinc/openrouter-agent/compare/v1.1.1...v1.1.2) (2026-05-01)


### Fixed

* handle parallel tool calls in deps.getMessages snapshot ([da6efb4](https://github.com/sftinc/openrouter-agent/commit/da6efb47ba12775a6704e7a2233c94df8db29de5))
* log error response body in completeStream non-2xx path ([83489d5](https://github.com/sftinc/openrouter-agent/commit/83489d5255c2f1fd81cab664362dfc9d7383cbd5))
* strip in-flight tool_use from deps.getMessages() snapshot ([9e5759a](https://github.com/sftinc/openrouter-agent/commit/9e5759a96f3a24c27b7c6e9418cd880292fe4ee8))

## [1.1.1](https://github.com/sftinc/openrouter-agent/compare/v1.1.0...v1.1.1) (2026-04-30)


### ⚠ BREAKING CHANGES

* `Result.text` is now `Result.content`.
* `message:delta.text` is now `message:delta.content`.
* `tool:end.output` is now `tool:end.content`.


### Changed

* rename message:delta.text to message:delta.content ([a378be9](https://github.com/sftinc/openrouter-agent/commit/a378be90b2cf60f596261261dbef1a4d7e9c5572))
* rename Result.text to Result.content ([e167c51](https://github.com/sftinc/openrouter-agent/commit/e167c5126386d3def02155ab39bf9eab8480fb8e))
* rename tool:end.output to tool:end.content ([db613da](https://github.com/sftinc/openrouter-agent/commit/db613daa88a8a373bfd684a7be1a1f15a9066781))

## [1.1.0](https://github.com/sftinc/openrouter-agent/compare/v1.0.2...v1.1.0) (2026-04-29)


### Added

* **package:** ship docs/api and runnable examples to consumers ([dac0f8b](https://github.com/sftinc/openrouter-agent/commit/dac0f8b74bc52be3a693cc332b7bd3508a4f4fd0))

## [1.0.2](https://github.com/sftinc/openrouter-agent/compare/v1.0.1...v1.0.2) (2026-04-29)

## [1.0.1](https://github.com/sftinc/openrouter-agent/compare/v1.0.0...v1.0.1) (2026-04-29)


### Fixed

* **package:** add repository, homepage, and bugs metadata ([da18011](https://github.com/sftinc/openrouter-agent/commit/da180110f50e3012d1b44cb3dee6a19637534fd9))
