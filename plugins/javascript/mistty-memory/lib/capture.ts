/**
 * The pre_agent capture scorer and the candidates log. Node builtins only.
 * The TypeScript twin of plugins/python/mistty-memory/lib/capture.py: same
 * signals, same sentence cap, same ids, same log lines, so either twin reads
 * the other's candidates.jsonl byte for byte.
 *
 * The hook scores the user's prompt for signals that a fact worth keeping was
 * stated: the word "remember", a correction verb, a rule shape, a quoted path
 * or a URL. Each sentence that scores becomes a candidate. With
 * capture_auto_write on (the default), every candidate runs through Store.admit
 * and may write the store; its action and verdict are logged in
 * candidates.jsonl next to the repo's store. With capture_auto_write off,
 * candidates only log and the user confirms one with the CLI's `accept`, which
 * sends it through the same path as `add`.
 *
 * The log's constants live at the top of this file: a constants/ module for
 * three values would be an extra file, and constants/ may not import lib/.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pyJson } from '../_shared/py-json.ts';
import { CLOSED, SUPERSEDED } from '../constants/record.ts';
import { Store, decide, makeRecord, repoHash, subjectFor, today, withDirectoryLock } from './memory-store.ts';
import type { MemoryRecord } from '../types/record.ts';

/** The candidates log's file name, next to the repo's records.jsonl. */
const CANDIDATES_FILE = 'candidates.jsonl';

/** Action when auto-write is off: the candidate only waits for accept. */
export const PROPOSED_ACTION = 'proposed';

/** The capture action for each ladder verdict when auto-write is on. */
export const ACTION_BY_VERDICT: Record<string, string> = {
  new: 'stored',
  resighting: 'resighted',
  contested: 'contested',
  closed: 'closed',
};

/** A turn is scored for its first twenty sentences only. */
export const SENTENCE_CAP = 20;

/** A sentence shorter than this is never a candidate. */
const MIN_SENTENCE_CHARS = 3;

/** The short id is this many hex chars of the sha256. */
const ID_CHARS = 8;

/** Old candidate lines and lines beyond this cap are pruned on append. */
const CANDIDATE_MAX_AGE_DAYS = 30;
export const CANDIDATE_MAX_ENTRIES = 200;

/** A hidden secret marker in logged candidate text. */
export const REDACTED = '[REDACTED]';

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
const URL_USERINFO = /(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_KEY = /\b(token|secret|password|passwd|pwd|api[_-]?key|apikey|access[_-]?key|auth[_-]?token|client[_-]?secret|credentials?)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi;
const TOKEN_SHAPES = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
];

/** Hide common credentials before prompt text reaches candidates.jsonl. */
export const redact = (text: string): string => {
  let out = text.replace(URL_USERINFO, `$1${REDACTED}@`);

  out = out.replace(BEARER, `Bearer ${REDACTED}`);
  out = out.replace(SECRET_KEY, (_match, key: string, separator: string) => `${key}${separator}${REDACTED}`);

  for (const pattern of TOKEN_SHAPES) {
    out = out.replace(pattern, REDACTED);
  }

  return out;
};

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
  const closed = live.filter(r => SUPERSEDED === r.status && !r.superseded_by);
  const active = live.filter(r => SUPERSEDED !== r.status);

  for (const sentence of sentences(text)) {
    const matched = signals(sentence);

    if (0 === matched.length) {
      continue;
    }

    const statement = redact(sentence);

    if (seen.has(statement)) {
      continue;
    }

    seen.add(statement);
    const candidate = makeRecord({ type_: 'rule', scope: 'repo', subject: subjectFor(statement), statement, origin: 'capture' });
    const gone = closed.some(r => r.key === candidate.key || r.content_hash === candidate.content_hash);
    const verdict = gone ? CLOSED : decide(candidate, active)[0];

    entries.push({
      id: candidateId(turnId, statement),
      at: day,
      turn_id: turnId,
      score: matched.length,
      signals: matched,
      verdict,
      subject: candidate.subject,
      statement,
    });
  }

  return entries;
};

/** The candidates log of the repo holding cwd, under the memory root. */
export const candidatesPath = (cwd: string, root: string): string => path.join(root, repoHash(cwd), CANDIDATES_FILE);

const rewriteAtomic = (file: string, text: string): void => {
  const folder = path.dirname(file);
  const temporary = path.join(folder, `.candidates.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);

  try {
    fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // Never created.
    }

    throw error;
  }
};

/** Drop old, over-cap and corrupt candidate lines, keeping the log bounded. */
const pruneLocked = (file: string): void => {
  let original: string;

  try {
    original = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }

  const cutoff = new Date(Date.now() - CANDIDATE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  let kept: string[] = [];

  for (const line of original.split('\n')) {
    if ('' === line.trim()) {
      continue;
    }

    let entry: unknown;

    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (!isRecord(entry)) {
      continue;
    }

    const at = entry.at;

    if ('string' === typeof at && 10 <= at.length && at.slice(0, 10) < cutoff) {
      continue;
    }

    kept.push(line);
  }

  if (CANDIDATE_MAX_ENTRIES < kept.length) {
    kept = kept.slice(-CANDIDATE_MAX_ENTRIES);
  }

  const text = kept.map(line => `${line}\n`).join('');

  if (text !== original) {
    rewriteAtomic(file, text);
  }
};

/** Drop old, over-cap and corrupt candidate lines, keeping the log bounded. */
export const pruneLog = (cwd: string, root: string): void => {
  const file = candidatesPath(cwd, root);

  withDirectoryLock(path.dirname(file), () => pruneLocked(file));
};

/** Append lines to the candidates log, then prune it. */
export const appendLog = (cwd: string, root: string, entries: LogEntry[]): void => {
  const file = candidatesPath(cwd, root);

  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  withDirectoryLock(path.dirname(file), () => {
    for (const entry of entries) {
      fs.appendFileSync(file, `${pyJson(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    }

    pruneLocked(file);
  });
};

/**
 * Admit each scored candidate through Store.admit when auto-write is on.
 * Every entry gets an action (stored, resighted, contested, closed or
 * proposed) and the ladder's actual verdict, not the stale scoring preview.
 */
export const applyCandidates = (
  cwd: string,
  root: string,
  entries: LogEntry[],
  autoWrite = true,
): LogEntry[] => {
  if (!autoWrite) {
    for (const entry of entries) {
      entry.action = PROPOSED_ACTION;
    }

    return entries;
  }

  const store = Store.forScope('repo', cwd, root);

  for (const entry of entries) {
    const record = makeRecord({
      type_: 'rule',
      scope: 'repo',
      subject: String(entry.subject),
      statement: String(entry.statement),
      origin: 'capture',
    });
    const [ verdict ] = store.admit(record);

    entry.verdict = verdict;
    entry.action = ACTION_BY_VERDICT[verdict] ?? verdict;
  }

  return entries;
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

/** A candidate line carries enough to list and accept. */
const claimable = (entry: LogEntry): boolean =>
  'new' === entry.verdict
  && (undefined === entry.action || null === entry.action || PROPOSED_ACTION === entry.action)
  && 'string' === typeof entry.id
  && 'string' === typeof entry.statement
  && 'string' === typeof entry.subject;

/** The NEW candidates no accept line has claimed yet. */
export const proposed = (cwd: string, root: string): LogEntry[] => {
  const taken = acceptedIds(cwd, root);

  return readLog(cwd, root).filter(entry => claimable(entry) && !taken.has(entry.id as string));
};

/** The unclaimed NEW candidate with exactly this id. */
export const findCandidate = (cwd: string, root: string, ref: string): LogEntry | null => {
  if ('' === ref) {
    return null;
  }

  const taken = acceptedIds(cwd, root);

  for (const entry of readLog(cwd, root)) {
    if (claimable(entry) && entry.id === ref && !taken.has(entry.id as string)) {
      return entry;
    }
  }

  return null;
};

/** Append the accept line that claims one candidate. */
export const markAccepted = (cwd: string, root: string, entryId: string, verdict: string, at?: string): void => {
  appendLog(cwd, root, [ { event: 'accepted', id: entryId, verdict, at: at ?? today() } ]);
};
