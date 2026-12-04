/**
 * @file Folds the chunks of one chat-completions SSE stream into the
 * non-streaming {@link CompletionsResponse} shape. Used by
 * `ChatNamespace.complete` and, through the folder index, by the agent loop,
 * so every drained stream is folded the same way.
 */

import type { Annotation, ReasoningDetail } from "../types/index.js";
import type { CompletionChunk, CompletionsResponse, ErrorResponse } from "./types.js";

/** Reasoning-detail types whose streamed fragments are merged by (`type`, `index`). */
const MERGED = new Set(["reasoning.text", "reasoning.summary", "reasoning.encrypted"]);

/** Copies `d` without the keys whose value is `null` or `undefined`. */
const dropNull = (d: object) => Object.fromEntries(Object.entries(d).filter(([, v]) => v != null));

/**
 * Adds one streamed reasoning-detail entry to `list`, mutating it.
 *
 * An entry of a {@link MERGED} type with a numeric `index` is merged into the
 * earlier entry with the same `type` and `index`: `text`, `summary` and `data`
 * are concatenated, and the last non-null `signature`, `id` and `format` win.
 * The first entry of such a pair is stored without its `null` keys, so a field
 * that never arrives is left out rather than written as `""` or `null`. Any
 * other entry (no `index`, `reasoning.server_tool_call`, an unknown type) is
 * appended whole, as a shallow copy.
 */
function mergeReasoningDetail(list: ReasoningDetail[], d: ReasoningDetail): void {
  if (typeof d.index !== "number" || !MERGED.has(d.type)) {
    list.push({ ...d });
    return;
  }
  const hit = list.find((e) => e.type === d.type && e.index === d.index) as
    Record<string, unknown> | undefined;
  if (!hit) {
    list.push(dropNull(d) as ReasoningDetail);
    return;
  }
  for (const k of ["text", "summary", "data"]) {
    const v = (d as Record<string, unknown>)[k];
    if (typeof v === "string") hit[k] = ((hit[k] as string | undefined) ?? "") + v;
  }
  for (const k of ["signature", "id", "format"]) {
    const v = (d as Record<string, unknown>)[k];
    if (v != null) hit[k] = v;
  }
}

/**
 * Folds an ordered list of streaming {@link CompletionChunk}s into one
 * non-streaming {@link CompletionsResponse}.
 *
 * Per choice (keyed by the wire `index`, falling back to array position), the
 * assembled `message` carries `role`, `content` (deltas joined, `null` when
 * none), `tool_calls` (fragments joined per tool-call index; a missing id is
 * written as `""`), `reasoning` and `refusal` (deltas joined), and
 * `reasoning_details` and `annotations` (every delta's entries, in arrival
 * order). `tool_calls`, `reasoning`, `refusal`, `reasoning_details` and
 * `annotations` are left out when nothing arrived for them. The choice also
 * keeps the last non-null `finish_reason` and `native_finish_reason`, and its
 * `error`; a choice that ends with `finish_reason: "error"` and no error object
 * gets `{ code: 502, message: "Unknown error from provider" }`.
 *
 * Reasoning-detail fragments of type `reasoning.text`, `reasoning.summary` or
 * `reasoning.encrypted` that share a `type` and `index` merge into one entry,
 * joining `text`, `summary` and `data` and keeping the last non-null
 * `signature`, `id` and `format`. Entries with no `index`, and
 * `reasoning.server_tool_call` or unknown types, are appended whole.
 *
 * The response's `id`, `model` and `created` come from the first chunk that
 * has them; `usage`, `provider`, `system_fingerprint` and the top-level `error`
 * from the last chunk that has them. No chunk is assumed to be usage-only: a
 * usage chunk may also carry `choices`. Images, audio, logprobs and other
 * fields the response type does not name are not assembled.
 *
 * Pure: it reads `chunks` without changing them and has no I/O.
 *
 * @example
 * ```ts
 * import { OpenRouterClient, assembleCompletionsResponse, type CompletionChunk } from "./openrouter";
 *
 * const client = new OpenRouterClient({ apiKey: process.env.OPENROUTER_API_KEY });
 * const chunks: CompletionChunk[] = [];
 * for await (const chunk of client.chat.completeStream({ messages: [{ role: "user", content: "hi" }] })) {
 *   chunks.push(chunk);
 * }
 * const res = assembleCompletionsResponse(chunks);
 * console.log(res.choices[0]?.message.content, res.choices[0]?.message.reasoning_details);
 * ```
 *
 * @param chunks Required. The stream's chunks in arrival order. An empty array
 *   gives a response with `id: ""`, `model: ""`, `created: 0` and no choices.
 * @returns The assembled {@link CompletionsResponse}, with `object:
 *   "chat.completion"` and choices sorted by index. `usage`, `provider`,
 *   `system_fingerprint` and `error` appear only when a chunk carried them.
 *   Neither `error` nor `choices[i].error` throws; see {@link completionsResponseError}.
 * @throws Never. Chunks it does not understand are skipped; a provider error is returned on the response, not thrown.
 * @see `ChatNamespace.complete`, which drains a stream and calls this, and {@link completionsResponseError}, which turns the result's error into an `OpenRouterError`.
 */
export function assembleCompletionsResponse(chunks: CompletionChunk[]): CompletionsResponse {
  type ToolAcc = { id?: string; type?: "function"; name?: string; arguments: string };
  type ChoiceAcc = {
    content: string;
    role: string;
    toolCalls: Map<number, ToolAcc>;
    reasoning: string;
    refusal: string;
    reasoningDetails: ReasoningDetail[];
    annotations: Annotation[];
    finish_reason: string | null;
    native_finish_reason: string | null;
    error?: ErrorResponse;
  };
  const choices = new Map<number, ChoiceAcc>();
  let id = "";
  let model = "";
  let created = 0;
  let usage: CompletionsResponse["usage"];
  let provider: string | undefined;
  let systemFingerprint: string | undefined;
  let topLevelError: ErrorResponse | undefined;

  for (const chunk of chunks) {
    if (!id && chunk.id) id = chunk.id;
    if (!model && chunk.model) model = chunk.model;
    if (!created && chunk.created) created = chunk.created;
    if (chunk.usage) usage = chunk.usage;
    if (chunk.provider) provider = chunk.provider;
    if (chunk.system_fingerprint) systemFingerprint = chunk.system_fingerprint;
    if (chunk.error) topLevelError = chunk.error;
    const cs = chunk.choices ?? [];
    for (let i = 0; i < cs.length; i++) {
      const sc = cs[i]!;
      const idx = sc.index ?? i;
      let acc = choices.get(idx);
      if (!acc) {
        acc = {
          content: "",
          role: "assistant",
          toolCalls: new Map(),
          reasoning: "",
          refusal: "",
          reasoningDetails: [],
          annotations: [],
          finish_reason: null,
          native_finish_reason: null,
        };
        choices.set(idx, acc);
      }
      const delta = sc.delta;
      if (typeof delta?.content === "string") acc.content += delta.content;
      if (delta?.role) acc.role = delta.role;
      if (typeof delta?.reasoning === "string") acc.reasoning += delta.reasoning;
      if (typeof delta?.refusal === "string") acc.refusal += delta.refusal;
      for (const d of delta?.reasoning_details ?? []) mergeReasoningDetail(acc.reasoningDetails, d);
      if (Array.isArray(delta?.annotations)) acc.annotations.push(...delta.annotations);
      for (const td of delta?.tool_calls ?? []) {
        let tc = acc.toolCalls.get(td.index);
        if (!tc) {
          tc = { id: td.id, type: td.type, name: td.function?.name, arguments: "" };
          acc.toolCalls.set(td.index, tc);
        } else {
          if (!tc.id && td.id) tc.id = td.id;
          if (!tc.type && td.type) tc.type = td.type;
          if (!tc.name && td.function?.name) tc.name = td.function.name;
        }
        if (typeof td.function?.arguments === "string") tc.arguments += td.function.arguments;
      }
      if (sc.finish_reason !== null && sc.finish_reason !== undefined)
        acc.finish_reason = sc.finish_reason;
      if (sc.native_finish_reason !== null && sc.native_finish_reason !== undefined)
        acc.native_finish_reason = sc.native_finish_reason;
      if (sc.error) acc.error = sc.error;
    }
  }

  const sortedIndexes = [...choices.keys()].sort((a, b) => a - b);
  return {
    id,
    object: "chat.completion",
    created,
    model,
    choices: sortedIndexes.map((idx) => {
      const acc = choices.get(idx)!;
      const toolCalls = [...acc.toolCalls.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, tc]) => ({
          id: tc.id ?? "",
          type: (tc.type ?? "function") as "function",
          function: { name: tc.name ?? "", arguments: tc.arguments },
        }));
      return {
        finish_reason: acc.finish_reason,
        native_finish_reason: acc.native_finish_reason,
        message: {
          role: acc.role,
          content: acc.content.length > 0 ? acc.content : null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          ...(acc.reasoning.length > 0 ? { reasoning: acc.reasoning } : {}),
          ...(acc.reasoningDetails.length > 0 ? { reasoning_details: acc.reasoningDetails } : {}),
          ...(acc.refusal.length > 0 ? { refusal: acc.refusal } : {}),
          ...(acc.annotations.length > 0 ? { annotations: acc.annotations } : {}),
        },
        ...(acc.error
          ? { error: acc.error }
          : acc.finish_reason === "error"
            ? { error: { code: 502, message: "Unknown error from provider" } }
            : {}),
      };
    }),
    ...(usage ? { usage } : {}),
    ...(provider ? { provider } : {}),
    ...(systemFingerprint ? { system_fingerprint: systemFingerprint } : {}),
    ...(topLevelError ? { error: topLevelError } : {}),
  };
}
