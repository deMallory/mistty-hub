/**
 * Small Python semantics the twin must keep so both twins read the same
 * input the same way: str.strip and str.splitlines, truthiness, str(),
 * code point lengths, set keys, sort order, pathlib's path text and
 * json.dumps with its default ensure_ascii. Pure helpers, no I/O.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { pyJson, pyJsonIndent } from '../_shared/py-json.ts';

/** The characters Python's str.isspace accepts, which str.strip removes. */
const PY_SPACE = '\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, 'g');

/** The line breaks Python's str.splitlines splits on. */
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;

/** What json.dumps escapes with ensure_ascii that JSON.stringify keeps raw. */
const NON_ASCII = /[\x7f-\uffff]/g;
const HEX_RADIX = 16;
const HEX_DIGITS = 4;

/** str.strip(): Python's whitespace, not JavaScript's. */
export const pyStrip = (text: string): string => text.replace(STRIP, '');

/** str.splitlines(): every Python line break, no trailing empty line. */
export const pySplitLines = (text: string): string[] => {
  const lines = text.split(LINE_BREAK);

  if (0 < lines.length && '' === lines[lines.length - 1]) {
    lines.pop();
  }

  return lines;
};

/** Python truthiness for a decoded JSON value. */
export const pyTruthy = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return 0 < value.length;
  }

  if ('object' === typeof value && null !== value) {
    return 0 < Object.keys(value).length;
  }

  return Boolean(value);
};

/** str() of a decoded JSON value; a container falls back to its JSON text. */
export const pyStr = (value: unknown): string => {
  if ('string' === typeof value) {
    return value;
  }

  if (null === value || undefined === value) {
    return 'None';
  }

  if ('boolean' === typeof value) {
    return value ? 'True' : 'False';
  }

  if ('number' === typeof value) {
    return String(value);
  }

  return pyJson(value);
};

/** len() of a str: code points, not UTF-16 units. */
export const pyLen = (text: string): number => [ ...text ].length;

/** text[:end] on code points. */
export const pyHead = (text: string, end: number): string => [ ...text ].slice(0, Math.max(end, 0)).join('');

/**
 * A set key with Python's equality: 1, 1.0 and True are one key. A list or
 * an object is unhashable and throws, like a Python set would.
 */
export const pyKey = (value: unknown): string => {
  if ('boolean' === typeof value) {
    return `n:${Number(value)}`;
  }

  if ('number' === typeof value) {
    return `n:${value}`;
  }

  if ('string' === typeof value) {
    return `s:${value}`;
  }

  if (null === value || undefined === value) {
    return 'none';
  }

  throw new TypeError('unhashable type');
};

/** Code point order, like Python's str comparison. */
const compareText = (a: string, b: string): number => {
  const left = [ ...a ];
  const right = [ ...b ];

  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const diff = (left[index]?.codePointAt(0) ?? 0) - (right[index]?.codePointAt(0) ?? 0);

    if (0 !== diff) {
      return diff;
    }
  }

  return left.length - right.length;
};

/** Python's a < b for scalars: equal values compare as 0, mixed types throw. */
export const pyCompare = (a: unknown, b: unknown): number => {
  const numeric = (value: unknown): value is number | boolean => 'number' === typeof value || 'boolean' === typeof value;

  if (numeric(a) && numeric(b)) {
    return Number(a) - Number(b);
  }

  if ('string' === typeof a && 'string' === typeof b) {
    return compareText(a, b);
  }

  if (pyJson(a) === pyJson(b)) {
    return 0;
  }

  throw new TypeError('\'<\' not supported between these types');
};

/** str(Path(text)) on POSIX: repeated slashes and single dots collapse, .. stays. */
export const pathlibText = (text: string): string => {
  const parts = text.split('/').filter(part => '' !== part && '.' !== part);
  let anchor = '';

  if (text.startsWith('//') && !text.startsWith('///')) {
    anchor = '//';
  } else if (text.startsWith('/')) {
    anchor = '/';
  }

  if (0 === parts.length) {
    return '' === anchor ? '.' : anchor;
  }

  return anchor + parts.join('/');
};

/** Path.expanduser for ~ and ~/... */
export const expandUser = (path: string): string =>
  '~' === path || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;

/** One character as json.dumps escapes it with ensure_ascii. */
const asciiChar = (ch: string): string => `\\u${(ch.codePointAt(0) ?? 0).toString(HEX_RADIX).padStart(HEX_DIGITS, '0')}`;

/** json.dumps(value) with Python's defaults: ", " and ": ", ASCII only. */
export const pyDumps = (value: unknown): string => pyJson(value).replace(NON_ASCII, asciiChar);

/** json.dumps(value, indent=2) with Python's defaults, ASCII only. */
export const pyDumpsIndent = (value: unknown): string => pyJsonIndent(value).replace(NON_ASCII, asciiChar);

/** bytes.decode("utf-8") read strictly: bad bytes throw, a BOM stays in the text. */
export const pyDecode = (bytes: Uint8Array): string => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
