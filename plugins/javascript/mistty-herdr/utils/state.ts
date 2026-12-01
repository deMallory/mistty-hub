/**
 * The pane's state, in the exact bytes the Python twin writes: serialized as
 * Python json.dumps, parsed leniently, located under VIBE_HOME and sequenced
 * by the clock the caller passes.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PaneState } from '../types/state.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

const HEX_RADIX = 16;
const HEX_DIGITS = 4;
const BMP_MAX = 0xffff;
const SURROGATE_OFFSET = 0x10000;
const SURROGATE_SPAN = 0x400;
const HIGH_BASE = 0xd800;
const LOW_BASE = 0xdc00;

/** One code point as a lowercase \uXXXX escape, a surrogate pair above the BMP. */
const hex = (code: number): string => code.toString(HEX_RADIX).padStart(HEX_DIGITS, '0');

/** One non-ASCII character as Python's json.dumps escapes it with ensure_ascii. */
const pyChar = (ch: string): string => {
  const code = ch.codePointAt(0) ?? 0;

  if (code > BMP_MAX) {
    const high = Math.floor((code - SURROGATE_OFFSET) / SURROGATE_SPAN) + HIGH_BASE;
    const low = ((code - SURROGATE_OFFSET) % SURROGATE_SPAN) + LOW_BASE;

    return `\\u${hex(high)}\\u${hex(low)}`;
  }

  return `\\u${hex(code)}`;
};

/** One JSON string in Python json.dumps' default form: ASCII only. */
const pyString = (value: string): string => JSON.stringify(value).replace(/[^\x00-\x7f]/g, pyChar);

/** JSON text in Python json.dumps' default form: ', ' and ': ' separators, non-ASCII escaped. */
export const dumpState = (value: unknown): string => {
  if (null === value || 'number' === typeof value || 'boolean' === typeof value) {
    return String(value);
  }

  if ('string' === typeof value) {
    return pyString(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(dumpState).join(', ')}]`;
  }

  if (isRecord(value)) {
    const body = Object.entries(value).map(([ key, entry ]) => `${pyString(key)}: ${dumpState(entry)}`).join(', ');

    return `{${body}}`;
  }

  return 'null';
};

/** Parses the state file's text; unreadable or non-object content becomes {}. */
export const loadState = (text: string): PaneState => {
  try {
    const data: unknown = JSON.parse(text);

    return isRecord(data) ? data : {};
  } catch {
    return {};
  }
};

/** Expands a leading tilde like Path.expanduser. */
const expanduser = (path: string): string =>
  path.startsWith('~') ? join(homedir(), path.slice(1)) : path;

/**
 * The state file for a pane id under a VIBE_HOME value. Pure: the entry reads
 * the environment, this function only resolves.
 */
export const stateFilePath = (vibeHome: string | undefined, paneId: string): string => {
  const base = vibeHome ? expanduser(vibeHome) : join(homedir(), '.vibe');
  const safePane = paneId.replace(/[^A-Za-z0-9._-]/g, '_');

  return join(base, 'mistty-hub', 'herdr', `${safePane}.json`);
};

/**
 * The next seq: time based, so it keeps rising across sessions and restarts.
 * Mutates the state, like the Python twin's next_seq.
 */
export const nextSeq = (state: PaneState, nowMs: number): number => {
  const last = state.seq;
  const seq = Math.max('number' === typeof last ? last + 1 : 1, nowMs);

  state.seq = seq;

  return seq;
};
