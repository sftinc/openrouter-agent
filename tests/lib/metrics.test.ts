import { describe, test, expect } from "vitest";
import { mergeNumericRecords } from "../../src/lib/metrics.js";

describe("mergeNumericRecords", () => {
  test("returns undefined when both inputs undefined", () => {
    expect(mergeNumericRecords(undefined, undefined)).toBeUndefined();
  });

  test("returns a if b is undefined (merged clone)", () => {
    const a = { cached_tokens: 5 };
    const result = mergeNumericRecords(a, undefined);
    expect(result).toEqual({ cached_tokens: 5 });
  });

  test("returns b if a is undefined (merged clone)", () => {
    const b = { reasoning_tokens: 7 };
    expect(mergeNumericRecords(undefined, b)).toEqual({ reasoning_tokens: 7 });
  });

  test("sums overlapping numeric keys", () => {
    const a = { cached_tokens: 5, cache_write_tokens: 2 };
    const b = { cached_tokens: 3, cache_write_tokens: 1 };
    expect(mergeNumericRecords(a, b)).toEqual({ cached_tokens: 8, cache_write_tokens: 3 });
  });

  test("unions non-overlapping keys", () => {
    const a = { cached_tokens: 5 };
    const b = { reasoning_tokens: 7 };
    expect(mergeNumericRecords<Record<string, number>>(a, b)).toEqual({
      cached_tokens: 5,
      reasoning_tokens: 7,
    });
  });

  test("skips non-numeric values", () => {
    const a = { cached_tokens: 5, ratio: "high" as unknown as number };
    const b = { cached_tokens: 3 };
    expect(mergeNumericRecords(a, b)).toEqual({ cached_tokens: 8 });
    expect(
      mergeNumericRecords(
        { a: 1, flag: true, s: "x", n: null } as any,
        { a: 1, flag: false } as any,
      ),
    ).toEqual({ a: 2 });
  });

  test("sums nested records key by key", () => {
    expect(mergeNumericRecords({ a: 1, d: { x: 1, y: 2 } }, { a: 2, d: { y: 3, z: 4 } })).toEqual({
      a: 3,
      d: { x: 1, y: 5, z: 4 },
    });
  });

  test("carries a nested key present on one side only", () => {
    expect(mergeNumericRecords({ d: { x: 1 } }, {} as any)).toEqual({ d: { x: 1 } });
  });

  test("keeps a's value when a key is a number on one side and an object on the other", () => {
    expect(mergeNumericRecords({ k: 1 } as any, { k: { x: 2 } } as any)).toEqual({ k: 1 });
  });
});
