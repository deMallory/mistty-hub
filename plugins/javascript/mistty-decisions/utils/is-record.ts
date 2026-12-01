/**
 * The plain-object guard the store and the MCP server share: one
 * definition, not one copy per module.
 */

/** True when the value is a plain JSON object. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

