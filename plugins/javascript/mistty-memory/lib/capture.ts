/**
 * The pre_agent capture scorer and the candidates log. Node builtins only.
 * The TypeScript twin of plugins/python/mistty-memory/lib/capture.py: same
 * signals, same sentence cap, same ids, same log lines, so either twin reads
 * the other's candidates.jsonl byte for byte.
 *
 * The hook scores the user's prompt for signals that a fact worth keeping was
 * stated: the word "remember", a correction verb, a rule shape, a quoted path
 * or a URL. Each sentence that scores becomes a candidate, and every candidate
 * runs the dedup ladder against the live records. Candidates append to
 * candidates.jsonl next to the repo's store, never to the store itself. The
 * user confirms one with the CLI's `accept`, which sends it through the same
 * path as `add`, so the ladder still decides and duplicates never land.
 *
 * The log's constants live at the top of this file: a constants/ module for
 * three values would be an extra file, and constants/ may not import lib/.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pyJson } from '../_shared/py-json.ts';
import { decide, makeRecord, repoHash, subjectFor, today } from './memory-store.ts';
import type { MemoryRecord } from '../types/record.ts';

/** The candidates log's file name, next to the repo's records.jsonl. */
const CANDIDATES_FILE = 'candidates.jsonl';

/** A turn is scored for its first twenty sentences only. */
export const SENTENCE_CAP = 20;

/** A sentence shorter than this is never a candidate. */
const MIN_SENTENCE_CHARS = 3;

/** The short id is this many hex chars of the sha256. */
const ID_CHARS = 8;

/** One line of the candidates log: a scored candidate, or an accept event. */
export type LogEntry = Record<string, unknown>;

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is LogEntry =>
  'object' === typeof value && null !== value && !Array.isArray(value);

const REMEMBER = /\bremember\b/;
const CORRECTION_VERBS = [ 'to be clear', 'no wait', 'i mean', 'actually', 'instead' ];
const RULE_WORDS = [ 'never', 'always' ];
const RULE_PHRASES = [ 'from now on', 'do not', 'don\'t' ];
const QUOTED = /`[^`\n]+`/g;
const URL = /https?:\/\/\S+/;
const SENTENCE = /(?<=[.!?])\s+|\n+/;

/** The capture signals one sentence matches, in a fixed order. */
export const signals = (sentence: string): string[] => {
  const low = sentence.toLowerCase();
  const found: string[] = [];

  if (REMEMBER.test(low)) {
    found.push('remember');
  }

  for (const verb of CORRECTION_VERBS) {
    if (low.includes(verb)) {
      found.push(`correction:${verb}`);
    }
  }

  for (const word of RULE_WORDS) {
    if (new RegExp(`\\b${word}\\b`).test(low)) {
      found.push(`rule-shape:${word}`);
    }
  }

  for (const phrase of RULE_PHRASES) {
    if (low.includes(phrase)) {
      found.push(`rule-shape:${phrase}`);
    }
  }

  const quoted = low.match(QUOTED) ?? [];

  if (quoted.some(token => token.includes('/'))) {
    found.push('quoted-path');
  }

  if (URL.test(low)) {
    found.push('url');
  }

  return found;
};

/** The first SENTENCE_CAP sentences of a turn, whitespace folded. */
export const sentences = (text: string): string[] => {
  const out: string[] = [];

  for (const chunk of text.trim().split(SENTENCE)) {
    const piece = chunk.split(/\s+/).filter(w => '' !== w).join(' ');

    if (piece.length >= MIN_SENTENCE_CHARS) {
      out.push(piece);
    }

    if (out.length === SENTENCE_CAP) {
      break;
    }
  }

  return out;
};

/** A short id for one candidate: eight hex chars of turn id plus statement. */
export const candidateId = (turnId: string, statement: string): string =>
  createHash('sha256').update(`${turnId}\n${statement}`, 'utf8').digest('hex').slice(0, ID_CHARS);

/** Score one turn into candidate entries, each with its ladder verdict. */
export const scoreTurn = (text: string, live: MemoryRecord[], turnId: string, at?: string): LogEntry[] => {
  const day = at ?? today();
  const entries: LogEntry[] = [];
  const seen = new Set<string>();

  for (const sentence of sentences(text)) {
    const matched = signals(sentence);

    if (0 === matched.length || seen.has(sentence)) {
      continue;
    }

    seen.add(sentence);
    const candidate = makeRecord({ type_: 'rule', scope: 'repo', subject: subjectFor(sentence), statement: sentence, origin: 'capture' });
    const [ verdict ] = decide(candidate, live);

    entries.push({
      id: candidateId(turnId, sentence),
      at: day,
      turn_id: turnId,
      score: matched.length,
      signals: matched,
      verdict,
      subject: candidate.subject,
      statement: sentence,
    });
  }

  return entries;
};

/** The candidates log of the repo holding cwd, under the memory root. */
export const candidatesPath = (cwd: string, root: string): string => path.join(root, repoHash(cwd), CANDIDATES_FILE);

/** Append lines to the candidates log; the file is never rewritten. */
export const appendLog = (cwd: string, root: string, entries: LogEntry[]): void => {
  const file = candidatesPath(cwd, root);

  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });

  for (const entry of entries) {
    fs.appendFileSync(file, `${pyJson(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
  }
};

/** Every parseable line of the log; a corrupt line is skipped. */
export const readLog = (cwd: string, root: string): LogEntry[] => {
  let text: string;

  try {
    text = fs.readFileSync(candidatesPath(cwd, root), 'utf8');
  } catch {
    return [];
  }

  const out: LogEntry[] = [];

  for (const line of text.split('\n')) {
    if ('' === line.trim()) {
      continue;
    }

    try {
      const entry: unknown = JSON.parse(line);

      if (isRecord(entry)) {
        out.push(entry);
      }
    } catch {
      // A corrupt line never breaks a read.
    }
  }

  return out;
};

/** The ids an accept line has already claimed. */
export const acceptedIds = (cwd: string, root: string): Set<string> => {
  const taken = new Set<string>();

  for (const entry of readLog(cwd, root)) {
    if ('accepted' === entry.event && 'string' === typeof entry.id) {
      taken.add(entry.id);
    }
  }

  return taken;
};

/** The NEW candidates no accept line has claimed yet. */
export const proposed = (cwd: string, root: string): LogEntry[] => {
  const taken = acceptedIds(cwd, root);

  return readLog(cwd, root).filter(entry =>
    'new' === entry.verdict && 'string' === typeof entry.id && !taken.has(entry.id));
};

/** The logged NEW candidate whose id is or starts with `ref`. */
export const findCandidate = (cwd: string, root: string, ref: string): LogEntry | null => {
  for (const entry of readLog(cwd, root)) {
    if ('new' === entry.verdict && 'string' === typeof entry.id && entry.id.startsWith(ref)) {
      return entry;
    }
  }

  return null;
};

/** Append the accept line that claims one candidate. */
export const markAccepted = (cwd: string, root: string, entryId: string, verdict: string, at?: string): void => {
  appendLog(cwd, root, [ { event: 'accepted', id: entryId, verdict, at: at ?? today() } ]);
};
