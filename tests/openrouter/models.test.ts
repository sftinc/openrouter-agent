import { test, expect } from "vitest";
import {
  DEFAULT_CHAT_MODEL,
  DEFAULT_DECISIONS_MODEL,
  DEFAULT_EMBEDDINGS_MODEL,
  DEFAULT_TRANSCRIPTION_MODEL,
} from "../../src/openrouter/index.js";

test("the default model ids are non-empty vendor/model strings and distinct", () => {
  const ids = [
    DEFAULT_CHAT_MODEL,
    DEFAULT_EMBEDDINGS_MODEL,
    DEFAULT_TRANSCRIPTION_MODEL,
    DEFAULT_DECISIONS_MODEL,
  ];
  for (const id of ids) {
    expect(id).toMatch(/^[a-z0-9-]+\/[a-z0-9.:-]+$/); // no "~" alias prefix
    expect(id).not.toContain("-latest");
  }
  expect(new Set(ids).size).toBe(ids.length);
});
