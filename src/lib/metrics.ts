/**
 * Numeric-record arithmetic helpers used to accumulate usage metrics across
 * multiple LLM calls in a single agent run.
 *
 * Currently exposes a single helper, {@link mergeNumericRecords}, which
 * performs an additive merge of two optional records of numeric counters,
 * nested records included. This is used by the agent loop to fold together
 * OpenRouter's per-call `Usage` into a single run-level total.
 *
 * @module lib/metrics
 * @see {@link ../types!Usage}
 */

/** True for a plain object, false for `null`, arrays and primitives. */
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Sums two optional records of numeric counters by key, descending into
 * nested records and skipping everything that is not a number or a record.
 *
 * Behaviour:
 * - Returns `undefined` only when both inputs are `undefined` (or `null`).
 *   Otherwise the result is a freshly-allocated record; no input is mutated
 *   or returned by reference.
 * - Numbers are summed key by key. `0` is preserved. `NaN` is still a number
 *   and propagates.
 * - Plain objects are merged by the same rule, recursively.
 * - Anything else (`boolean`, `string`, `null`, `undefined`, arrays) is
 *   skipped, so a `null` detail object or a per-call flag such as `is_byok`
 *   never reaches the result.
 * - A key that is a number on one side and an object on the other keeps
 *   `a`'s value.
 * - Keys present on one side only are carried through.
 *
 * Used to accumulate `Usage` across every LLM call in a single agent run, so
 * a counter OpenRouter adds to a nested record is summed with no code change.
 *
 * @template T - The record type. The return type is widened back to `T` via
 *   an unchecked cast since the accumulator is built untyped internally.
 * @param a - First record, or `undefined`.
 * @param b - Second record, or `undefined`.
 * @returns A new record with the per-key sum of `a` and `b`, or `undefined`
 *   if both inputs were `undefined`.
 *
 * @example
 * ```ts
 * import { mergeNumericRecords } from "./lib";
 *
 * mergeNumericRecords({ a: 1, b: 2 }, { b: 3, c: 4 });
 * // => { a: 1, b: 5, c: 4 }
 *
 * mergeNumericRecords({ a: 1, d: { x: 1 } }, { a: 2, d: { x: 2, y: 3 } });
 * // => { a: 3, d: { x: 3, y: 3 } }
 *
 * mergeNumericRecords({ a: 1, flag: true }, { a: 1, flag: false });
 * // => { a: 2 }   (booleans are skipped)
 *
 * mergeNumericRecords(undefined, undefined); // => undefined
 * ```
 */
export function mergeNumericRecords<T extends object>(
  a: T | undefined,
  b: T | undefined,
): T | undefined {
  if (!a && !b) return undefined;
  const out: Record<string, unknown> = {};
  for (const src of [a, b]) {
    for (const [k, v] of Object.entries(src ?? {})) {
      const cur = out[k];
      if (typeof v === "number") {
        if (cur === undefined) out[k] = v;
        else if (typeof cur === "number") out[k] = cur + v;
      } else if (isRecord(v)) {
        if (cur === undefined) out[k] = mergeNumericRecords(v, undefined);
        else if (isRecord(cur)) out[k] = mergeNumericRecords(cur, v);
      }
    }
  }
  return out as T;
}
