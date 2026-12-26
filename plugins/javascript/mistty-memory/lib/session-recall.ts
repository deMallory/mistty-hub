/**
 * Per-session sent hashes and the session-start rule block. Node builtins only.
 * The TypeScript twin of plugins/python/mistty-memory/lib/session_recall.py.
 *
 * A record given once in a session stays in the conversation, so the
 * session_start hook and the pre_agent recall hook share one file of sent
 * content_hash values per session under the memory folder. Session start
 * injects the repo's and the user's global current rule records, ordered by
 * seen_count, inside the 60 rules / 200 lines / 40,000 characters caps.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pyJson } from '../_shared/py-json.ts';
import { CURRENT } from '../constants/record.ts';
import { SESSIONS_DIR } from '../constants/store.ts';
import type { MemoryRecord } from '../types/record.ts';
import { textLength } from '../utils/text.ts';
import { entry, recordInt } from './memory-store.ts';

/** Session ids become file names: anything outside [A-Za-z0-9_.-] turns to _. */
const SAFE = /[^A-Za-z0-9_.-]/g;

/** The session-start caps and header, shared with the Python twin. */
export const SESSION_START_CAP = 60;
export const SESSION_START_LINE_CAP = 200;
export const SESSION_START_CHAR_BUDGET = 40_000;
export const SESSION_START_HEADER = 'Rules from Mistty memory, most seen first:';

/** One file per session would grow forever: drop those untouched for 30 days. */
const STALE_DAYS = 30;
const HOURS_PER_DAY = 24;
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;
const STALE_SECONDS = STALE_DAYS * HOURS_PER_DAY * MINUTES_PER_HOUR * SECONDS_PER_MINUTE;

/** The sent-hashes file of one session. */
export const sentPath = (root: string, sessionId: string): string =>
  path.join(root, SESSIONS_DIR, `${sessionId.replace(SAFE, '_')}.json`);

/** The hashes already sent this session, or the empty set. */
export const loadSent = (file: string): Set<string> => {
  let data: unknown;

  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return new Set();
  }

  return Array.isArray(data) ? new Set(data.filter((h): h is string => 'string' === typeof h)) : new Set();
};

/** Writes the sent hashes, then prunes session files untouched for 30 days. */
export const saveSent = (file: string, hashes: Set<string>): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file.replace(/\.json$/, '.tmp');

  fs.writeFileSync(temporary, pyJson([ ...hashes ].sort()), 'utf8');
  fs.renameSync(temporary, file);

  const cutoff = Date.now() / MS_PER_SECOND - STALE_SECONDS;
  const folder = path.dirname(file);

  for (const old of fs.readdirSync(folder)) {
    if (!old.endsWith('.json')) {
      continue;
    }

    const oldPath = path.join(folder, old);

    if (oldPath === file) {
      continue;
    }

    try {
      if (fs.statSync(oldPath).mtimeMs / MS_PER_SECOND < cutoff) {
        fs.unlinkSync(oldPath);
      }
    } catch {
      // Vanished meanwhile: nothing to prune.
    }
  }
};

/** Orders two date strings newest first, the way reverse=True on last_seen does. */
const byLastSeenDesc = (a: string, b: string): number => {
  if (a < b) {
    return 1;
  }

  if (a > b) {
    return -1;
  }

  return 0;
};

/** Current rule records, most seen first; ties by last_seen, then key. */
export const orderedRules = (records: MemoryRecord[]): MemoryRecord[] =>
  records
    .filter(r => 'rule' === r.type && CURRENT === r.status)
    .sort((a, b) =>
      recordInt(b, 'seen_count', 1) - recordInt(a, 'seen_count', 1) ||
      byLastSeenDesc((a.last_seen ?? '') as string, (b.last_seen ?? '') as string) ||
      (a.key < b.key ? -1 : Number(a.key > b.key)));

/** The session-start context block and the hashes it holds, inside the caps. */
export const sessionStartText = (records: MemoryRecord[], skip: Set<string>): [string | null, string[]] => {
  const kept: [string, string][] = [];
  let lines = 1;
  let chars = textLength(SESSION_START_HEADER);

  for (const record of orderedRules(records)) {
    if (skip.has(record.content_hash)) {
      continue;
    }

    if (kept.length === SESSION_START_CAP) {
      break;
    }

    const text = entry(record);
    const entryLines = text.split('\n').length;
    const newChars = chars + 1 + textLength(text);
    const newLines = lines + entryLines;

    if (newChars > SESSION_START_CHAR_BUDGET || newLines > SESSION_START_LINE_CAP) {
      continue;
    }

    kept.push([ text, record.content_hash ]);
    chars = newChars;
    lines = newLines;
  }

  if (0 === kept.length) {
    return [ null, [] ];
  }

  return [ [ SESSION_START_HEADER, ...kept.map(([ text ]) => text) ].join('\n'), kept.map(([ , hash ]) => hash) ];
};
