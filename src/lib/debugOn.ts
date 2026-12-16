/**
 * Whether `OPENROUTER_DEBUG` is set.
 *
 * Safe where there is no global `process`, such as Cloudflare Workers without
 * the `nodejs_compat` flag: there it returns `false` instead of throwing.
 *
 * @returns `true` when `process.env.OPENROUTER_DEBUG` is a non-empty string.
 */
export const debugOn = (): boolean =>
  typeof process !== "undefined" && !!process.env?.OPENROUTER_DEBUG;
