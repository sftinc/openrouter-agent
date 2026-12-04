/**
 * Drop the keys of an object whose value is `undefined`.
 *
 * Used before spreading caller overrides on top of defaults, so a field the
 * caller left `undefined` never replaces a default. `null`, `0`, `false` and
 * `""` are kept. Shallow: nested objects are returned as they are.
 *
 * @param o Optional. The object to filter; `undefined` gives `{}`.
 * @returns A new object with the same keys minus those set to `undefined`.
 *   The input is not mutated.
 *
 * @example
 * ```ts
 * import { withoutUndefined } from "../lib";
 *
 * const merged = { maxAttempts: 3, ...withoutUndefined({ maxAttempts: undefined }) };
 * // => { maxAttempts: 3 }
 * ```
 */
export const withoutUndefined = <T extends object>(o: T | undefined): Partial<T> =>
  Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;
