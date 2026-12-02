/**
 * The decision log: one store of decision lines per root session. Node
 * builtins only. The TypeScript twin of
 * plugins/python/mistty-decisions/lib/decision_store.py: same store layout
 * under <VIBE_HOME>/mistty-hub/decisions/, same file bytes, same error texts.
 *
 * The model writes a line before it acts on a call no human answered; the
 * user later ratifies or reverses it. A child's line lands in its root's
 * store, found through roots.json, which the pre_agent hook fills. The MCP
 * server and the CLI can write one store at once, so every change holds an
 * exclusive lock on decisions.lock beside it (a lock file with O_EXCL, the
 * Node-builtin stand-in for flock).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pyJson, pyJsonIndent } from '../_shared/py-json.ts';
import { EVIDENCE_MAX, FIELD_MAX, MAX_LINES, ROOTS_NAME, SESSION_NAME, STORE_NAME, SUMMARY_MAX, VIEW_OPEN_MAX, VIEW_SETTLED_MAX } from '../constants/store.ts';
import { KINDS, NOT_SAVED, OPEN, RATIFIED, REVERSED, UNDO_ASKED, UNDO_NONE, UNDO_PENDING } from '../constants/verdicts.ts';
import { isRecord } from '../utils/is-record.ts';
import { safeId } from '../utils/safe-id.ts';
import type { DecisionLine, Store } from '../types/store.ts';

/** A tool call the log refuses, with the text the model sees. */
export class DecisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecisionError';
  }
}

/** The fields a stored line knows; unknown keys are ignored, as 2.x did. */
const LINE_FIELDS = [
  'id', 'session_id', 'kind', 'summary', 'created_at', 'evidence', 'rejected',
  'undo', 'author', 'verdict', 'verdict_note', 'verdict_at', 'undo_state',
] as const;

/** The fields a stored line must carry, or the store counts as unreadable. */
const REQUIRED_FIELDS = [ 'id', 'session_id', 'kind', 'summary', 'created_at' ] as const;

/** Python's repr of a JSON value, for the error texts the twins share. */
const pyRepr = (value: unknown): string => {
  if (null === value) {
    return 'None';
  }

  if ('string' === typeof value) {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`;
  }

  if ('boolean' === typeof value) {
    return value ? 'True' : 'False';
  }

  if ('number' === typeof value) {
    return String(value);
  }

  return pyJson(value);
};

/** The wall clock as Python's datetime.now(UTC).isoformat() prints it. */
export const realNow = (): string => {
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
  const d = new Date();
  const fraction = 0 === d.getUTCMilliseconds() ? '' : `.${pad(d.getUTCMilliseconds(), MS_DIGITS)}000`;

  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${fraction}+00:00`;
};

/** The decisions root under a VIBE_HOME, read once at an entry point. */
export const decisionsRoot = (vibeHome: string | undefined): string => {
  const base = vibeHome && '' !== vibeHome ? vibeHome : path.join(os.homedir(), '.vibe');
  const expanded = base.startsWith('~/') ? path.join(os.homedir(), base.slice(2)) : base;

  return path.join(expanded, 'mistty-hub', 'decisions');
};

/** The store path of one root session. */
export const storePath = (root: string, rootId: string): string =>
  path.join(root, safeId(rootId), STORE_NAME);

/** Over-long fields are cut to their bound with an ellipsis, never refused. */
export const cut = (text: string, bound: number): string =>
  Array.from(text).length <= bound ? text : `${Array.from(text).slice(0, bound - 1).join('')}…`;

/** One stored line as the JSON object the store file writes, field order kept. */
const lineToJson = (line: DecisionLine): Record<string, unknown> => ({
  id: line.id,
  session_id: line.session_id,
  kind: line.kind,
  summary: line.summary,
  created_at: line.created_at,
  evidence: line.evidence,
  rejected: line.rejected,
  undo: line.undo,
  author: line.author,
  verdict: line.verdict,
  verdict_note: line.verdict_note,
  verdict_at: line.verdict_at,
  undo_state: line.undo_state,
});

/** Narrows a stored line; unknown keys drop, missing required keys throw. */
const loadLine = (raw: unknown): DecisionLine => {
  if (!isRecord(raw)) {
    throw new TypeError('a stored line is not an object');
  }

  for (const field of REQUIRED_FIELDS) {
    if ('string' !== typeof raw[field]) {
      throw new TypeError(`a stored line has no string ${field}`);
    }
  }

  const line: Record<string, unknown> = {};

  for (const field of LINE_FIELDS) {
    if (undefined !== raw[field]) {
      line[field] = raw[field];
    }
  }

  return {
    id: line.id as string,
    session_id: line.session_id as string,
    kind: line.kind as string,
    summary: line.summary as string,
    created_at: line.created_at as string,
    evidence: Array.isArray(line.evidence) ? line.evidence as string[] : [],
    rejected: 'string' === typeof line.rejected ? line.rejected : '',
    undo: 'string' === typeof line.undo ? line.undo : '',
    author: 'string' === typeof line.author ? line.author : 'model',
    verdict: 'string' === typeof line.verdict ? line.verdict : OPEN,
    verdict_note: 'string' === typeof line.verdict_note ? line.verdict_note : '',
    verdict_at: 'string' === typeof line.verdict_at ? line.verdict_at : '',
    undo_state: 'string' === typeof line.undo_state ? line.undo_state : UNDO_NONE,
  };
};

/** int() of a stored value: a bad stored counter makes the store unreadable. */
const storedInt = (value: unknown): number => {
  if ('number' === typeof value) {
    return Math.trunc(value);
  }

  if ('boolean' === typeof value) {
    return value ? 1 : 0;
  }

  if ('string' === typeof value && /^[+-]?\d+$/.test(value.trim())) {
    return parseInt(value.trim(), 10);
  }

  throw new TypeError(`not a counter: ${pyRepr(value)}`);
};

/** The result of reading a store file: the store, and whether the file was unreadable. */
export interface LoadedStore {
  store: Store;
  unreadable: boolean;
}

/** The store at `storePath`, and whether the file there is unreadable. */
export const loadStore = (storePathValue: string): LoadedStore => {
  let text: string;

  try {
    text = fs.readFileSync(storePathValue, 'utf8');
  } catch (error) {
    if ('ENOENT' === (error as NodeJS.ErrnoException).code) {
      return { store: { next_id: 1, lines: [] }, unreadable: false };
    }

    return { store: { next_id: 1, lines: [] }, unreadable: true };
  }

  try {
    const raw: unknown = JSON.parse(text);

    if (!isRecord(raw)) {
      throw new TypeError('the store is not an object');
    }

    const rawLines: unknown = undefined === raw.lines ? [] : raw.lines;

    if (!Array.isArray(rawLines)) {
      throw new TypeError('the store lines are not a list');
    }

    const lines = rawLines.map(loadLine);
    const nextId = storedInt(undefined === raw.next_id ? lines.length + 1 : raw.next_id);

    return { store: { next_id: nextId, lines }, unreadable: false };
  } catch {
    return { store: { next_id: 1, lines: [] }, unreadable: true };
  }
};

/** Writes the store atomically, indent=2 like the Python twin. */
export const saveStore = (storePathValue: string, store: Store): void => {
  fs.mkdirSync(path.dirname(storePathValue), { recursive: true, mode: 0o700 });
  const temporary = `${storePathValue}.tmp`;
  const body = pyJsonIndent({ next_id: store.next_id, lines: store.lines.map(lineToJson) });

  fs.writeFileSync(temporary, body, 'utf8');
  fs.renameSync(temporary, storePathValue);
};

/** Sleeps synchronously for `ms`; the lock wait runs on the main thread. */
const sleepMs = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(LOCK_WORD_BYTES)), 0, 0, ms);
};

const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 10000;
const LOCK_POLL_MS = 5;
const LOCK_WORD_BYTES = 4;
const MS_DIGITS = 3;

/** The lock files this process has already created, so one process re-enters its own lock. */
const heldLocks = new Set<string>();

/** True when the error is the lock file already existing. */
const isEexist = (error: unknown): boolean =>
  'object' === typeof error && null !== error && 'EEXIST' === (error as NodeJS.ErrnoException).code;

/**
 * Holds the lock file exclusively until the returned release runs. The lock
 * is an O_EXCL create, the Node-builtin stand-in for flock. Unlike flock, the
 * file itself is the lock, so release deletes it: a file left behind would
 * block every later process until it went stale. A lock older than
 * LOCK_STALE_MS is broken as stale, since a crashed holder cannot release.
 * A nested acquire in the holding process gets a no-op release; the outer
 * release frees the lock.
 */
const acquireLock = (lockPath: string): (() => void) => {
  if (heldLocks.has(lockPath)) {
    return () => undefined;
  }

  const deadline = Date.now() + LOCK_WAIT_MS;

  for (;;) {
    try {
      fs.writeFileSync(lockPath, '', { flag: 'wx' });
      heldLocks.add(lockPath);

      return () => {
        heldLocks.delete(lockPath);
        fs.rmSync(lockPath, { force: true });
      };
    } catch (error) {
      if (!isEexist(error)) {
        throw error;
      }

      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
        }
      } catch {
        // Vanished between stat and unlink: retry the create.
      }

      if (Date.now() > deadline) {
        throw new Error(`could not lock ${lockPath}`);
      }

      sleepMs(LOCK_POLL_MS);
    }
  }
};

/**
 * The store under an exclusive lock; saved when the block exits cleanly. An
 * unreadable store loads empty and is kept beside it as `.bad`, so the log
 * writes on instead of failing every call.
 */
export const withStoreLock = <T>(dir: string, storePathValue: string, fn: (store: Store) => T): T => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const release = acquireLock(path.join(dir, 'decisions.lock'));

  try {
    const loaded = loadStore(storePathValue);

    if (loaded.unreadable) {
      fs.renameSync(storePathValue, path.join(dir, `${STORE_NAME}.bad`));
    }

    const result = fn(loaded.store);

    saveStore(storePathValue, loaded.store);

    return result;
  } finally {
    release();
  }
};

/** The child-to-root map under an exclusive lock; saved when the block exits cleanly. */
export const withRootsLock = <T>(root: string, fn: (roots: Record<string, string>) => T): T => {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const release = acquireLock(path.join(root, 'roots.lock'));

  try {
    return fn(loadRoots(root));
  } finally {
    release();
  }
};

/** Appends `line`, then drops the oldest settled lines past the bound. */
export const appendLine = (store: Store, line: DecisionLine): void => {
  store.lines.push(line);
  store.next_id += 1;
  let excess = store.lines.length - MAX_LINES;

  if (0 >= excess) {
    return;
  }

  const kept: DecisionLine[] = [];

  for (const existing of store.lines) {
    if (0 < excess && existing.verdict !== OPEN) {
      excess -= 1;
      continue;
    }

    kept.push(existing);
  }

  store.lines = kept;
};

/** The number of open lines. */
export const openCount = (store: Store): number =>
  store.lines.filter(line => OPEN === line.verdict).length;

/** Finds a line by id, case-insensitive like the CLI's upper(). */
export const findLine = (store: Store, lineId: string): DecisionLine | null =>
  store.lines.find(line => line.id === lineId.toUpperCase()) ?? null;

/** What an id prefix names: the line, or the matched ids when the prefix is ambiguous. */
export interface ResolvedLine {
  line: DecisionLine | null;
  ambiguous: string[];
}

/**
 * The line an id prefix names: the exact match, else a unique prefix. The
 * wanted prefix is capped at 8 chars, the length workers quote. More than one
 * prefix match returns the matched ids, so the caller refuses instead of
 * guessing.
 */
export const resolveLine = (store: Store, lineId: string): ResolvedLine => {
  const wanted = lineId.toUpperCase().slice(0, 8);
  const exact = store.lines.find(line => line.id === wanted) ?? null;

  if (null !== exact) {
    return { line: exact, ambiguous: [] };
  }

  const matches = store.lines.filter(line => line.id.startsWith(wanted));

  if (1 === matches.length) {
    return { line: matches[0] ?? null, ambiguous: [] };
  }

  return { line: null, ambiguous: matches.map(line => line.id) };
};

/** The tool's arguments, checked the way 2.x's DecisionLogArgs did. */
export const checkArgs = (args: unknown): { kind: string; summary: string; evidence: string[]; rejected: string; undo: string } => {
  if (!isRecord(args)) {
    throw new DecisionError(`${NOT_SAVED}the arguments are not an object.`);
  }

  const kind = args.kind;

  if (!KINDS.includes(kind as typeof KINDS[number])) {
    throw new DecisionError(`${NOT_SAVED}kind must be irreversible or direction, not ${pyRepr(kind)}.`);
  }

  const summary = args.summary;

  if ('string' !== typeof summary || '' === summary.trim()) {
    throw new DecisionError(`${NOT_SAVED}summary is empty.`);
  }

  const evidence = undefined === args.evidence ? [] : args.evidence;

  if (!Array.isArray(evidence) || !evidence.every(e => 'string' === typeof e)) {
    throw new DecisionError(`${NOT_SAVED}evidence must be a list of strings.`);
  }

  for (const name of [ 'rejected', 'undo' ] as const) {
    if ('string' !== typeof (args[name] ?? '')) {
      throw new DecisionError(`${NOT_SAVED}${name} must be a string.`);
    }
  }

  return {
    kind: kind as string,
    summary,
    evidence: evidence as string[],
    rejected: (args.rejected ?? '') as string,
    undo: (args.undo ?? '') as string,
  };
};

/** Store one model line in the root's store; return `{id, open}`. */
export const write = (
  root: string,
  sessionId: string,
  args: unknown,
  now: () => string = realNow,
): { id: string; open: number } => {
  const checked = checkArgs(args);
  const rootId = rootOf(root, sessionId);

  return withStoreLock(path.dirname(storePath(root, rootId)), storePath(root, rootId), store => {
    const line: DecisionLine = {
      id: `D${store.next_id}`,
      session_id: sessionId,
      kind: checked.kind,
      summary: cut(checked.summary.trim(), SUMMARY_MAX),
      evidence: checked.evidence.slice(0, EVIDENCE_MAX).map(ref => cut(ref, FIELD_MAX)),
      rejected: cut(checked.rejected, FIELD_MAX),
      undo: cut(checked.undo, FIELD_MAX),
      created_at: now(),
      author: 'model',
      verdict: OPEN,
      verdict_note: '',
      verdict_at: '',
      undo_state: UNDO_NONE,
    };

    appendLine(store, line);

    return { id: line.id, open: openCount(store) };
  });
};

/** The child-to-root map, or {} when it is missing or unreadable. */
export const loadRoots = (root: string): Record<string, string> => {
  let raw: unknown;

  try {
    raw = JSON.parse(fs.readFileSync(path.join(root, ROOTS_NAME), 'utf8'));
  } catch {
    return {};
  }

  if (!isRecord(raw)) {
    return {};
  }

  const roots: Record<string, string> = {};

  for (const [ key, value ] of Object.entries(raw)) {
    if ('string' === typeof value) {
      roots[key] = value;
    }
  }

  return roots;
};

/**
 * Records the session the pre_agent hook saw, for the MCP server. Never
 * throws. Since Vibe 3.2.0 PLUGIN_DATA belongs to the installed plugin and
 * carries no session id, so the per-session handoff lives here instead.
 */
export const recordSessionId = (root: string, sessionId: string): void => {
  const file = path.join(root, SESSION_NAME);

  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const temporary = `${file}.tmp`;

    fs.writeFileSync(temporary, sessionId, 'utf8');
    fs.renameSync(temporary, file);
  } catch {
    // Best effort: a missing session id fails the server's call, not the turn.
  }
};

/** The session the pre_agent hook last recorded, or null. */
export const currentSessionId = (root: string): string | null => {
  try {
    const text = fs.readFileSync(path.join(root, SESSION_NAME), 'utf8').trim();

    return '' === text ? null : text;
  } catch {
    return null;
  }
};

/** Record child to parent once; a grandchild then resolves to the root. */
export const noteParent = (root: string, child: string, parent: string): void =>
  withRootsLock(root, roots => {
    if (roots[child] === parent) {
      return;
    }

    roots[child] = parent;
    const file = path.join(root, ROOTS_NAME);
    const temporary = `${file}.tmp`;

    fs.writeFileSync(temporary, pyJsonIndent(roots), 'utf8');
    fs.renameSync(temporary, file);
  });

/** The root a session's lines belong to, walking the map to its end. */
export const rootOf = (root: string, sessionId: string): string => {
  const roots = loadRoots(root);
  const seen = new Set<string>();
  let current = sessionId;

  while (current in roots && !seen.has(current)) {
    seen.add(current);
    current = roots[current] as string;
  }

  return current;
};

/** The newest open lines, then the newest settled ones, each newest last. */
export const view = (store: Store): DecisionLine[] => {
  const openLines = store.lines.filter(line => OPEN === line.verdict);
  const settled = store.lines.filter(line => OPEN !== line.verdict);

  return [ ...openLines.slice(-VIEW_OPEN_MAX), ...settled.slice(-VIEW_SETTLED_MAX) ];
};

/** Ratifies a line: the verdict, the note, and when. A reversed line loses its pending undo, so one ratify fixes a wrong reverse. */
export const ratifyLine = (line: DecisionLine, note: string, now: () => string): void => {
  line.verdict = RATIFIED;
  line.verdict_note = note;
  line.verdict_at = now();
  line.undo_state = UNDO_NONE;
};

/**
 * Reverses `line`, and whether this reversal asks for a new undo. A line whose
 * undo is still pending takes the newer note and asks nothing new.
 */
export const reverseLine = (line: DecisionLine, note: string, now: () => string): boolean => {
  if (UNDO_PENDING === line.undo_state) {
    line.verdict_note = note || line.verdict_note;

    return false;
  }

  line.verdict = REVERSED;
  line.verdict_note = note;
  line.verdict_at = now();
  line.undo_state = UNDO_PENDING;

  return true;
};

/** The undo prompt of one reversed line: the note follows a fixed prefix. */
export const undoPrompt = (line: DecisionLine): string => {
  const note = line.verdict_note ? `: ${line.verdict_note}` : '';

  return `The user reversed ${line.id} (${line.summary})${note}. Undo it, or name what blocks the undo.`;
};

/** The undo prompts of every pending line, each marked asked so it rides once. */
export const takeUndoPrompts = (root: string, rootId: string): string[] => {
  const file = storePath(root, rootId);

  if (!fs.existsSync(file)) {
    return [];
  }

  return withStoreLock(path.dirname(file), file, store => {
    const pending = store.lines.filter(line => UNDO_PENDING === line.undo_state);

    for (const line of pending) {
      line.undo_state = UNDO_ASKED;
    }

    return pending.map(undoPrompt);
  });
};

/** The root whose store changed last: the CLI's default session. */
export const newestRoot = (root: string): string | null => {
  let entries: fs.Dirent[];

  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }

  const stores = entries
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, STORE_NAME)))
    .map(entry => ({ name: entry.name, mtime: fs.statSync(path.join(root, entry.name, STORE_NAME)).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime);

  return 0 === stores.length ? null : stores[stores.length - 1]?.name ?? null;
};

/** Runs `change` on the root's store under the lock and returns its message. */
export const update = (
  root: string,
  rootId: string,
  change: (store: Store, now: () => string) => string,
  now: () => string = realNow,
): string =>
  withStoreLock(path.dirname(storePath(root, rootId)), storePath(root, rootId), store => change(store, now));
