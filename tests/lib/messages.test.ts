import { test, expect } from "vitest";
import { buildToolResultMessage } from "../../src/lib/messages.js";

test.each([undefined, () => 1, Symbol("s")])("buildToolResultMessage sends \"null\" for %s", (v) => {
  expect(buildToolResultMessage("c1", v).content).toBe("null");
});
