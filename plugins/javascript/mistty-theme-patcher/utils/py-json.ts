/**
 * JSON serialization that matches the Python twins byte for byte. Python's
 * json.dumps puts ", " and ": " between items and, with ensure_ascii=False,
 * keeps non-ASCII raw; JSON.stringify puts no spaces and escapes U+2028 and
 * U+2029. Every JavaScript twin that writes a state file the Python twin also
 * writes serializes through this module instead, so the two stores hold the
 * same bytes for the same input.
 *
 * This plugin has no hooks dir, so scripts/build.py vendors no _shared copy
 * of shared/javascript; this file is the in-plugin copy of that module.
 */

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** One string the way Python's json.dumps writes it: raw non-ASCII, no U+2028 escape. */
const pyString = (value: string): string =>
  JSON.stringify(value).replace(/\\u2028/g, '\u2028').replace(/\\u2029/g, '\u2029');

/** One scalar the way Python's json.dumps writes it. */
const scalar = (value: unknown): string => {
  if ('string' === typeof value) {
    return pyString(value);
  }

  if (null === value || 'number' === typeof value || 'boolean' === typeof value) {
    return JSON.stringify(value);
  }

  return String(value);
};

/** Compact JSON with Python's default separators: ", " between items, ": " after keys. */
export const pyJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(pyJson).join(', ')}]`;
  }

  if (isRecord(value)) {
    const body = Object.entries(value)
      .map(([ key, item ]) => `${pyString(key)}: ${pyJson(item)}`)
      .join(', ');

    return `{${body}}`;
  }

  return scalar(value);
};

/** JSON with Python's indent=2 layout; empty arrays and objects stay on one line. */
export const pyJsonIndent = (value: unknown, level = 0): string => {
  const pad = '  '.repeat(level);
  const inner = '  '.repeat(level + 1);

  if (Array.isArray(value)) {
    if (0 === value.length) {
      return '[]';
    }

    return `[\n${value.map(item => inner + pyJsonIndent(item, level + 1)).join(',\n')}\n${pad}]`;
  }

  if (isRecord(value)) {
    const entries = Object.entries(value);

    if (0 === entries.length) {
      return '{}';
    }

    const body = entries
      .map(([ key, item ]) => `${inner}${pyString(key)}: ${pyJsonIndent(item, level + 1)}`)
      .join(',\n');

    return `{\n${body}\n${pad}}`;
  }

  return scalar(value);
};
