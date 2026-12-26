/**
 * The memory store, its dedup ladder and its recall ranking. Node builtins
 * only. The TypeScript twin of
 * plugins/python/mistty-memory/lib/memory_store.py: same JSONL log, same
 * bytes, same ladder verdicts, same BM25 ranking.
 *
 * A record is one fact, keyed `type/scope/subject`. The store is an
 * append-only JSONL log: a change appends a new snapshot of the record, and
 * reads fold the log to the latest snapshot per content_hash. Nothing deletes
 * a line. Repo-scoped records live under <VIBE_HOME>/mistty-hub/memory/
 * <repo-hash>/, the hash taken on the main checkout so every worktree of one
 * repo shares them; global records live under .../memory/global/.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pyJson } from '../_shared/py-json.ts';
import { CONTESTED_JACCARD, MIN_WORDS, NEGATIONS, NUMBER_WORDS, RESIGHTING_JACCARD } from '../constants/ladder.ts';
import { BM25_B, BM25_K1, RECALL_CAP, RECALL_CHAR_BUDGET, RECALL_HEADER, STOPWORDS } from '../constants/recall.ts';
import { CLOSED, CONTESTED, CURRENT, NEW, RESIGHTING, SCOPES, SUBJECT, SUPERSEDED, TYPES } from '../constants/record.ts';
import { GLOBAL_DIR, RECORDS_FILE } from '../constants/store.ts';
import type { MemoryRecord } from '../types/record.ts';
import { jaccard, normalize, textLength, whitespaceFold, words } from '../utils/text.ts';
import { CheckError, parseCheck, type RuleCheck } from './rule-check.ts';

const HASH_CHARS = 16;
const RADIX = 10;
const DATE_CHARS = 10;
const PLURAL_MIN = 3;
const HALF = 0.5;
const HEAD_WORDS = 5;
const TAIL_CHARS = 8;
const GITDIR = 'gitdir:';
const LOCK_DIR = '.store.lock';
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 10_000;
const LOCK_RETRY_MS = 10;

/** A record the store refuses to build: bad type, scope or subject. */
export class RecordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordError';
  }
}

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** A stored counter, read once: a bad stored value is raised, never quietly folded. */
export const recordInt = (record: MemoryRecord, key: string, fallback: number): number => {
  const value = record[key];

  if (undefined === value) {
    return fallback;
  }

  if ('number' === typeof value) {
    return Math.trunc(value);
  }

  if ('string' === typeof value && /^[+-]?\d+$/.test(value.trim())) {
    return parseInt(value.trim(), RADIX);
  }

  throw new RecordError(`${key} stored on ${record.key ?? '?'} is not a counter: ${pyJson(value)}`);
};

/** Today as an ISO date in UTC, the way the Python twin's date() prints it. */
export const today = (): string => new Date().toISOString().slice(0, DATE_CHARS);

/** The one digest of the store: sha256, sixteen hex chars. */
const sha16 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, HASH_CHARS);

/** The fingerprint of a statement's normalized words. */
export const fingerprint = (statement: string): string => sha16(normalize(statement));

/** The record's identity: the key plus the whitespace-folded statement. */
export const contentHash = (key: string, statement: string): string => sha16(`${key}\n${whitespaceFold(statement)}`);

/** True when the word is a number word or holds a Unicode decimal digit. */
const isNumber = (word: string): boolean => NUMBER_WORDS.has(word) || /\p{Nd}/u.test(word);

/** A negation one side lacks, or a number on each side the other lacks. */
export const flips = (left: string, right: string): boolean => {
  const leftWords = words(left);
  const rightWords = words(right);
  const onlyLeft = [ ...leftWords ].filter(w => !rightWords.has(w));
  const onlyRight = [ ...rightWords ].filter(w => !leftWords.has(w));

  if (onlyLeft.some(w => NEGATIONS.has(w)) || onlyRight.some(w => NEGATIONS.has(w))) {
    return true;
  }

  return onlyLeft.some(isNumber) && onlyRight.some(isNumber);
};

/** Builds one record, refusing a bad type, scope, subject or check. */
export const makeRecord = (options: {
  type_: string;
  scope: string;
  subject: string;
  statement: string;
  why?: string;
  how_to_apply?: string;
  origin?: string;
  at?: string;
  check?: unknown;
}): MemoryRecord => {
  const { type_, scope, subject, statement } = options;

  if (!(TYPES as readonly string[]).includes(type_)) {
    throw new RecordError(`type must be one of ${TYPES.join(', ')}`);
  }

  if (!(SCOPES as readonly string[]).includes(scope)) {
    throw new RecordError(`scope must be one of ${SCOPES.join(', ')}`);
  }

  if (!SUBJECT.test(subject)) {
    throw new RecordError(`subject is not a kebab-case slug: ${pyRepr(subject)}`);
  }

  if ('' === statement.trim()) {
    throw new RecordError('statement is empty');
  }

  let check: RuleCheck | undefined;

  if (undefined !== options.check && null !== options.check) {
    if ('rule' !== type_) {
      throw new RecordError('only rule records carry a check');
    }

    try {
      check = parseCheck(options.check);
    } catch (error) {
      if (error instanceof CheckError) {
        throw new RecordError(error.message);
      }

      throw error;
    }
  }

  const key = `${type_}/${scope}/${subject}`;
  const day = options.at ?? today();
  const record: MemoryRecord = {
    key,
    type: type_,
    scope,
    subject,
    statement: statement.trim(),
    why: (options.why ?? '').trim(),
    how_to_apply: (options.how_to_apply ?? '').trim(),
    status: CURRENT,
    valid_from: day,
    valid_to: null,
    superseded_by: null,
    contested_with: null,
    content_hash: contentHash(key, statement.trim()),
    source: { origin: options.origin ?? 'cli' },
    seen_count: 1,
    last_seen: day,
  };

  if (undefined !== check) {
    record.check = check;
  }

  return record;
};

/** Python's repr of a string, for the refusal texts the twins share. */
const pyRepr = (value: string): string => `'${value.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`;

/** The home directory of one ~user name, as os.path.expanduser looks it up. */
const userHome = (username: string): string | undefined => {
  try {
    for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
      const fields = line.split(':');

      if (fields[0] === username && 5 < fields.length && '' !== fields[5]) {
        return fields[5];
      }
    }
  } catch {
    // No passwd file: fall back to the current account below.
  }

  try {
    const info = os.userInfo();

    if (info.username === username) {
      return info.homedir;
    }
  } catch {
    // No current account: the login is unknown.
  }

  return undefined;
};

/** Expand a leading ~ the way Path.expanduser does, including ~user. */
const expandUser = (p: string): string => {
  if ('~' === p) {
    return os.homedir();
  }

  if (p.startsWith('~/')) {
    return path.join(os.homedir(), p.slice(2));
  }

  if (p.startsWith('~')) {
    const slash = p.indexOf('/');
    const username = -1 === slash ? p.slice(1) : p.slice(1, slash);
    const rest = -1 === slash ? '' : p.slice(slash + 1);
    const home = userHome(username);

    if (undefined === home) {
      throw new Error('Could not determine home directory.');
    }

    return '' === rest ? home : path.join(home, rest);
  }

  return p;
};

/** The VIBE_HOME, read once at an entry point. */
export const vibeHome = (home: string | undefined): string => {
  const base = home && '' !== home ? home : path.join(os.homedir(), '.vibe');

  return expandUser(base);
};

/** The memory root under a VIBE_HOME. */
export const memoryRoot = (home: string | undefined): string => path.join(vibeHome(home), 'mistty-hub', 'memory');

/** The nearest directory holding .git, else the resolved cwd itself. */
export const repoRoot = (cwd: string): string => {
  const resolved = path.resolve(expandUser(cwd));
  // Resolve symlinks as far as the path exists, like Path.resolve(strict=False).
  let existing = resolved;

  for (;;) {
    let real: string;

    try {
      real = fs.realpathSync(existing);
    } catch {
      const parent = path.dirname(existing);

      if (parent === existing) {
        real = resolved;
      } else {
        existing = parent;
        continue;
      }
    }

    const realResolved = path.join(real, resolved.slice(existing.length));

    for (let directory = realResolved; ; directory = path.dirname(directory)) {
      if (fs.existsSync(path.join(directory, '.git'))) {
        return directory;
      }

      if (directory === path.dirname(directory)) {
        return realResolved;
      }
    }
  }
};

/** The checkout a linked worktree was added from, else the path itself. */
export const mainCheckout = (root: string): string => {
  const dotGit = path.join(root, '.git');

  if (!fs.statSync(dotGit, { throwIfNoEntry: false })?.isFile()) {
    return root;
  }

  const pointer = fs.readFileSync(dotGit, 'utf8').trim();

  if (!pointer.startsWith(GITDIR)) {
    return root;
  }

  let gitdir = pointer.slice(GITDIR.length).trim();

  if (!path.isAbsolute(gitdir)) {
    gitdir = path.join(root, gitdir);
  }

  try {
    gitdir = fs.realpathSync(gitdir);
  } catch {
    gitdir = path.resolve(gitdir);
  }

  if ('worktrees' === path.basename(path.dirname(gitdir)) && '.git' === path.basename(path.dirname(path.dirname(gitdir)))) {
    return path.dirname(path.dirname(path.dirname(gitdir)));
  }

  return root;
};

/** The repo hash: sha256 of the main checkout path, sixteen hex chars. */
export const repoHash = (cwd: string): string => sha16(mainCheckout(repoRoot(cwd)));

/** Synchronous sleep for the short lock retry loop. */
const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** Serialize read-decide-append on one directory across processes. */
export const withDirectoryLock = <T>(directory: string, fn: () => T): T => {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = path.join(directory, LOCK_DIR);
  const deadline = Date.now() + LOCK_WAIT_MS;

  for (;;) {
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;

      if ('EEXIST' !== code) {
        throw error;
      }

      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) {
          fs.rmdirSync(lock);
          continue;
        }
      } catch {
        // Lock vanished meanwhile: retry at once.
      }

      if (Date.now() >= deadline) {
        throw new Error(`timed out waiting for memory store lock: ${lock}`);
      }

      sleepSync(LOCK_RETRY_MS);
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.rmdirSync(lock);
    } catch {
      // Already gone.
    }
  }
};

const STATUSES = new Set<string>([ CURRENT, SUPERSEDED, CONTESTED ]);
const REQUIRED_TEXT = [ 'content_hash', 'key', 'statement', 'subject', 'status' ];
const OPTIONAL_TEXT = [ 'why', 'how_to_apply', 'last_seen' ];

/** A folded record must carry the fields recall, list and admit dereference. */
const validRecord = (value: unknown): value is MemoryRecord => {
  if (!isRecord(value)) {
    return false;
  }

  if (!REQUIRED_TEXT.every(field => 'string' === typeof value[field])) {
    return false;
  }

  if (!STATUSES.has(value.status as string)) {
    return false;
  }

  if (!OPTIONAL_TEXT.every(field => !(field in value) || 'string' === typeof value[field])) {
    return false;
  }

  if ('seen_count' in value) {
    try {
      recordInt(value as unknown as MemoryRecord, 'seen_count', 1);
    } catch {
      return false;
    }
  }

  return true;
};

/** One append-only log, folded to the latest snapshot per record. */
export class Store {
  readonly directory: string;
  readonly path: string;

  constructor(directory: string) {
    this.directory = directory;
    this.path = path.join(directory, RECORDS_FILE);
  }

  /** The store of one scope: the global folder, or the repo hash folder. */
  static forScope(scope: string, cwd: string, root: string): Store {
    const name = GLOBAL_DIR === scope ? GLOBAL_DIR : repoHash(cwd);

    return new Store(path.join(root, name));
  }

  /** Appends one snapshot of a record to the log. */
  put(record: MemoryRecord): void {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    fs.appendFileSync(this.path, `${pyJson(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  }

  /** The latest snapshot per content hash, in first-seen order. */
  records(): MemoryRecord[] {
    let text: string;

    try {
      // Not splitlines: it also breaks on U+2028, which JSON keeps raw.
      text = fs.readFileSync(this.path, 'utf8');
    } catch {
      return [];
    }

    const latest = new Map<string, MemoryRecord>();

    for (const line of text.split('\n')) {
      if ('' === line.trim()) {
        continue;
      }

      let record: unknown;

      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }

      if (validRecord(record)) {
        latest.set(record.content_hash, record);
      }
    }

    return [ ...latest.values() ];
  }

  /** The records that are not superseded. */
  live(): MemoryRecord[] {
    return this.records().filter(r => SUPERSEDED !== r.status);
  }

  /** The records whose latest snapshot is current. */
  current(): MemoryRecord[] {
    return this.records().filter(r => CURRENT === r.status);
  }

  /** Runs the ladder on `candidate`, writes what it decided, returns the verdict and match. */
  admit(candidate: MemoryRecord, at?: string): [string, MemoryRecord | null] {
    return withDirectoryLock(this.directory, () => {
      const records = this.records();

      for (const record of records) {
        if (closedForGood(record) && (record.key === candidate.key || record.content_hash === candidate.content_hash)) {
          return [ CLOSED, record ];
        }
      }

      const liveRecords = records.filter(r => SUPERSEDED !== r.status);
      const [ verdict, match ] = decide(candidate, liveRecords);

      if (NEW === verdict) {
        this.put(candidate);
      } else if (RESIGHTING === verdict && null !== match) {
        match.seen_count = recordInt(match, 'seen_count', 1) + 1;
        match.last_seen = max(at ?? candidate.last_seen, (match.last_seen ?? '') as string);
        this.put(match);
      } else if (null !== match) {
        this.put({ ...candidate, status: CONTESTED, contested_with: match.content_hash });
      }

      return [ verdict, match ] as [string, MemoryRecord | null];
    });
  }

  /** Closes every live record whose key or content hash is `ref`, with no successor. */
  forget(ref: string, at?: string): MemoryRecord[] {
    const closed: MemoryRecord[] = [];

    withDirectoryLock(this.directory, () => {
      for (const record of this.live()) {
        if (ref === record.key || ref === record.content_hash) {
          const shut: MemoryRecord = { ...record, status: SUPERSEDED, valid_to: at ?? today(), superseded_by: null };

          this.put(shut);
          closed.push(shut);
        }
      }
    });

    return closed;
  }
}

/** A record closed with no successor: forgotten for good. */
const closedForGood = (record: MemoryRecord): boolean => SUPERSEDED === record.status && !record.superseded_by;

/** The later of two date strings. */
const max = (left: string, right: string): string => (left >= right ? left : right);

/** Tiers 1 and 2: a live record with the same key, or the same fingerprint. */
const twin = (candidate: MemoryRecord, ordered: MemoryRecord[]): MemoryRecord | null => {
  for (const record of ordered) {
    if (record.key === candidate.key) {
      return record;
    }
  }

  const stamp = fingerprint(candidate.statement);

  for (const record of ordered) {
    if (fingerprint(record.statement) === stamp) {
      return record;
    }
  }

  return null;
};

/** Orders records by content hash, the way sorted(itemgetter('content_hash')) does. */
const byContentHash = (a: MemoryRecord, b: MemoryRecord): number => {
  if (a.content_hash < b.content_hash) {
    return -1;
  }

  if (a.content_hash > b.content_hash) {
    return 1;
  }

  return 0;
};

/** Tier 3's shortlist: the closest live record by Jaccard, and its score. */
const bestJaccard = (mine: Set<string>, ordered: MemoryRecord[]): [MemoryRecord | null, number] => {
  let best: MemoryRecord | null = null;
  let bestScore = 0;

  // Every live record is compared: exact where 2.x shortlisted with MinHash.
  for (const record of [ ...ordered ].sort(byContentHash)) {
    const theirs = words(record.statement);

    if (theirs.size < MIN_WORDS) {
      continue;
    }

    const score = jaccard(mine, theirs);

    if (score > bestScore) {
      best = record;
      bestScore = score;
    }
  }

  return [ best, bestScore ];
};

/** Tiers 1 to 3 of the 2.x ladder. A current record outranks a contested one. */
export const decide = (candidate: MemoryRecord, liveRecords: MemoryRecord[]): [string, MemoryRecord | null] => {
  const ordered = [ ...liveRecords ].sort((a, b) => Number(CURRENT !== a.status) - Number(CURRENT !== b.status));
  const match = twin(candidate, ordered);

  if (null !== match) {
    return [ RESIGHTING, match ];
  }

  const mine = words(candidate.statement);

  if (mine.size < MIN_WORDS) {
    return [ NEW, null ];
  }

  const [ best, bestScore ] = bestJaccard(mine, ordered);

  if (null === best) {
    return [ NEW, null ];
  }

  if (bestScore >= RESIGHTING_JACCARD && !flips(candidate.statement, best.statement)) {
    return [ RESIGHTING, best ];
  }

  if (bestScore >= CONTESTED_JACCARD) {
    return [ CONTESTED, best ];
  }

  return [ NEW, null ];
};

/** Content words, folded so "tests" meets "test". */
export const terms = (text: string): string[] => {
  const out: string[] = [];

  for (let word of normalize(text).split(' ')) {
    if ('' === word || STOPWORDS.has(word)) {
      continue;
    }

    const length = textLength(word);

    if (2 > length) {
      continue;
    }

    if (PLURAL_MIN < length && word.endsWith('s') && !word.endsWith('ss')) {
      word = word.slice(0, -1);
    }

    out.push(word);
  }

  return out;
};

/** The words a record is ranked on: subject, statement, why, how to apply. */
const document = (record: MemoryRecord): string[] =>
  terms([ record.subject.replaceAll('-', ' '), record.statement, (record.why ?? '') as string, (record.how_to_apply ?? '') as string ].join(' '));

/** One ranked record: every tie break is a named field, insertion order included. */
interface Scored {
  score: number;
  seenCount: number;
  lastSeen: string;
  insertionOrder: number;
  record: MemoryRecord;
}

/** BM25 of each record against the prompt; records that share no term are dropped. */
export const rank = (prompt: string, records: MemoryRecord[]): [number, MemoryRecord][] => {
  const query = new Set(terms(prompt));

  if (0 === query.size || 0 === records.length) {
    return [];
  }

  const docs = records.map(document);
  const count = docs.length;
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / count || 1;
  const frequency = new Map<string, number>();

  for (const term of query) {
    frequency.set(term, docs.filter(doc => doc.includes(term)).length);
  }

  const scored: Scored[] = [];

  records.forEach((record, insertionOrder) => {
    const doc = docs[insertionOrder] ?? [];
    let score = 0;

    for (const term of query) {
      const tf = doc.filter(word => word === term).length;

      if (0 === tf) {
        continue;
      }

      const df = frequency.get(term) ?? 0;
      const idf = Math.log(1 + (count - df + HALF) / (df + HALF));

      score += idf * tf * (BM25_K1 + 1) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * doc.length / average));
    }

    if (0 < score) {
      scored.push({
        score,
        seenCount: recordInt(record, 'seen_count', 1),
        lastSeen: (record.last_seen ?? '') as string,
        insertionOrder,
        record,
      });
    }
  });

  scored.sort((a, b) =>
    b.score - a.score ||
    b.seenCount - a.seenCount ||
    byLastSeenDesc(a.lastSeen, b.lastSeen) ||
    b.insertionOrder - a.insertionOrder);

  return scored.map(entry => [ entry.score, entry.record ]);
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

const NEWLINES = /[\r\n\u2028\u2029]+/g;

/** Flatten newlines so one record can never forge another context bullet. */
const oneLine = (text: unknown): string => String(text).replace(NEWLINES, ' ').trim();

/** One record as a context line, with its how-to-apply under the statement. */
export const entry = (record: MemoryRecord): string => {
  let line = `- ${oneLine(record.statement)}`;

  if (record.how_to_apply) {
    line += `\n  How to apply: ${oneLine(record.how_to_apply)}`;
  }

  return line;
};

/** The context block for `prompt` and the hashes it holds, inside the caps. */
export const recallText = (prompt: string, records: MemoryRecord[], skip: Set<string>): [string | null, string[]] => {
  const kept: MemoryRecord[] = [];
  let chars = textLength(RECALL_HEADER);

  for (const [ , record ] of rank(prompt, records)) {
    if (skip.has(record.content_hash)) {
      continue;
    }

    if (kept.length === RECALL_CAP) {
      break;
    }

    const text = entry(record);
    const length = textLength(text);

    if (chars + length + 1 > RECALL_CHAR_BUDGET) {
      continue;
    }

    kept.push(record);
    chars += length + 1;
  }

  if (0 === kept.length) {
    return [ null, [] ];
  }

  return [ [ RECALL_HEADER, ...kept.map(entry) ].join('\n'), kept.map(r => r.content_hash) ];
};

const LINK = /^\[([^\]]+)\]\([^)]*\)\s*/;
// A hook after the link: an em dash, an en dash, a spaced hyphen or a colon.
const HOOK_SEPARATOR = /^(?:\u2014|\u2013|-|:)\s*/;

/** The statements of a markdown index: one per top-level `- ` line, outside fences. */
export const indexLines = (text: string): string[] => {
  const out: string[] = [];
  let fenced = false;

  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      fenced = !fenced;
      continue;
    }

    if (fenced || !line.startsWith('- ')) {
      continue;
    }

    let body = line.slice(2).trim().replaceAll('**', '');
    const link = LINK.exec(body);

    if (null !== link) {
      const title = link[1] ?? '';
      const hook = body.slice(link[0].length).replace(HOOK_SEPARATOR, '').trim();

      body = hook ? `${title.trim()}: ${hook}` : title.trim();
    }

    if ('' !== body) {
      out.push(body);
    }
  }

  return out;
};

/** The first five words as a slug, then the statement's fingerprint: one subject per fact. */
export const subjectFor = (statement: string): string => {
  let head = normalize(statement.split(':')[0] ?? '').split(' ').filter(w => '' !== w).slice(0, HEAD_WORDS).join('-');

  head = head.replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '');
  const tail = fingerprint(statement).slice(0, TAIL_CHARS);

  return '' !== head ? `${head}-${tail}` : `item-${tail}`;
};

/** What `admit` would decide for each candidate in turn, writing nothing. */
export const preview = (
  candidates: MemoryRecord[],
  existing: MemoryRecord[],
): [string, MemoryRecord, MemoryRecord | null][] => {
  const closed = existing.filter(closedForGood);
  const live = existing.filter(r => SUPERSEDED !== r.status);
  const out: [string, MemoryRecord, MemoryRecord | null][] = [];

  for (const candidate of candidates) {
    const gone = closed.find(r => candidate.key === r.key || candidate.content_hash === r.content_hash) ?? null;

    if (null !== gone) {
      out.push([ CLOSED, candidate, gone ]);
      continue;
    }

    const [ verdict, match ] = decide(candidate, live);

    if (NEW === verdict) {
      live.push(candidate);
    } else if (CONTESTED === verdict && null !== match) {
      live.push({ ...candidate, status: CONTESTED, contested_with: match.content_hash });
    }

    out.push([ verdict, candidate, match ]);
  }

  return out;
};
