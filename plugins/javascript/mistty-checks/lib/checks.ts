/**
 * End-of-turn checks, ported from the Python twin's hooks/turn_checks.py.
 *
 * The turn keeps a small record of what it did: the files it changed, whether
 * a test command ran after them, and whether the last one failed. pre_agent
 * resets the record, post_tool fills it, post_agent judges the final answer
 * against it. Each hook call is a fresh process, so the record lives in a
 * file keyed by session under VIBE_HOME, byte-identical to the Python
 * twin's file.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { leafToolName, parentSessionId, type RawEvent } from '../_shared/vibe-hook.ts';
import { MAX_RETRIES, STALE_SECONDS } from '../constants/limits.ts';
import {
  ACTION_ANNOUNCEMENT,
  NEGATION,
  PROSE_EXTENSIONS,
  SENTENCE_END,
  TEST_COMMAND,
  TESTS_PASS_CLAIM,
  TRAILING_PROGRESS_NOTE,
} from '../constants/patterns.ts';
import { defined } from '../utils/defined.ts';
import { pySuffix } from '../utils/py-suffix.ts';

/** What the turn did: changes since the last test run, and how that run went. */
export interface TurnRecord {
  untested_edits: string[];
  ran_tests: boolean;
  last_test_failed: boolean;
  retries: number;
}

/** The fresh record a new turn starts with. */
export const freshRecord = (): TurnRecord => ({ untested_edits: [], ran_tests: false, last_test_failed: false, retries: 0 });

/**
 * The event's fields, read once at the boundary; nothing downstream touches
 * the raw event. name and tool_status stay unknown: the event may hold any
 * JSON value, and the callers only compare them against a known string.
 */
export interface TurnEvent {
  readonly name: unknown;
  readonly sessionId: string | null;
  readonly tool: string | null;
  readonly toolStatus: unknown;
  readonly toolInput: Record<string, unknown> | null;
  readonly toolOutput: Record<string, unknown> | null;
  readonly responseText: string;
  readonly hasParent: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** Parses the raw hook event into the one structure the checks take from here on. */
export const parseEvent = (event: RawEvent): TurnEvent => {
  const toolInput = event.tool_input;
  const toolOutput = event.tool_output;
  const finalText = event.response_text;
  const sessionId = event.session_id;

  return {
    name: event.hook_event_name,
    sessionId: 'string' === typeof sessionId && '' !== sessionId ? sessionId : null,
    tool: leafToolName(event),
    toolStatus: event.tool_status,
    toolInput: isRecord(toolInput) ? toolInput : null,
    toolOutput: isRecord(toolOutput) ? toolOutput : null,
    responseText: 'string' === typeof finalText ? finalText : '',
    hasParent: null !== parentSessionId(event),
  };
};

/** Whether a shell command is a test run. */
export const isTestCommand = (command: string): boolean => TEST_COMMAND.test(command);

/** How many times ch occurs in s. */
const count = (s: string, ch: string): number => s.split(ch).length - 1;

/** Whether the phrase sits inside quotes or backticks opened in its sentence. */
const isQuoted = (before: string): boolean =>
  1 === count(before, '"') % 2 ||
  1 === count(before, '`') % 2 ||
  count(before, '“') > count(before, '”');

/** The ends of the sentence-end marks at or before limit, in order. */
const sentenceEnds = (text: string, limit: number): number[] => {
  const ends: number[] = [];

  SENTENCE_END.lastIndex = 0;
  let match = SENTENCE_END.exec(text);

  while (null !== match && match.index + match[0].length <= limit) {
    ends.push(match.index + match[0].length);
    match = SENTENCE_END.exec(text);
  }

  return ends;
};

/** Whether the text claims the tests pass, ignoring quoted or negated phrases. */
export const claimsTestsPass = (text: string): boolean => {
  TESTS_PASS_CLAIM.lastIndex = 0;
  let match = TESTS_PASS_CLAIM.exec(text);

  while (null !== match) {
    const ends = sentenceEnds(text, match.index);
    const before = text.slice(0 === ends.length ? 0 : ends[ends.length - 1] as number, match.index);

    if (!NEGATION.test(before) && !isQuoted(before)) {
      return true;
    }
    match = TESTS_PASS_CLAIM.exec(text);
  }

  return false;
};

/** Whether the text announces an action without reporting its result. */
export const announcesAction = (text: string): boolean => {
  if (ACTION_ANNOUNCEMENT.test(text)) {
    return true;
  }
  const lines = text.split('\n').filter(line => '' !== line.trim());

  return 0 < lines.length && TRAILING_PROGRESS_NOTE.test(lines[lines.length - 1] as string);
};

/** Whether a changed file needs a test run before the turn may end. */
export const needsTests = (path: string): boolean => {
  const suffix = pySuffix(path);
  const extension = '' === suffix ? '' : suffix.slice(1).toLowerCase();

  if (PROSE_EXTENSIONS.has(extension)) {
    return false;
  }

  if ('html' === extension) {
    return !path.split(/[/\\]/).some(part => 'docs' === part.toLowerCase());
  }

  return true;
};

/** Notes one tool call that ran. Calls made from inside a program never get here. */
export const recordTool = (
  record: TurnRecord,
  tool: string,
  toolInput: Record<string, unknown>,
  output: Record<string, unknown> | null,
): void => {
  if ('write_file' === tool || 'edit' === tool) {
    noteEdit(record, toolInput.file_path || toolInput.path);
  } else if ('bash' === tool || 'start' === tool) {
    noteTestRun(record, toolInput.command, output);
  }
};

/** Adds the edited path to the untested list when it needs tests. */
export const noteEdit = (record: TurnRecord, path: unknown): void => {
  if ('string' === typeof path && '' !== path && needsTests(path) && !record.untested_edits.includes(path)) {
    record.untested_edits.push(path);
  }
};

/** A test run clears the untested edits and records how it went. */
export const noteTestRun = (record: TurnRecord, command: unknown, output: Record<string, unknown> | null): void => {
  if ('string' !== typeof command || !isTestCommand(command)) {
    return;
  }
  record.ran_tests = true;
  record.untested_edits = [];
  record.last_test_failed = exitCodeFailed(output);
};

/** Whether the tool output's exit code is a failure; a background process has none yet. */
export const exitCodeFailed = (output: Record<string, unknown> | null): boolean => {
  if (null === output) {
    return false;
  }
  const code = output.returncode;

  // Python's isinstance(code, int) also accepts a JSON true.
  return ('number' === typeof code && 0 !== code) || true === code;
};

/** Why the turn may not end yet, or null when it may. */
export const refusal = (record: TurnRecord, finalText: string): string | null => {
  const reasons: string[] = [];

  if (announcesAction(finalText)) {
    reasons.push(
      'Your last message announces an action but does not report its result. ' +
      'Run it and report the outcome, or state plainly that it was not run.',
    );
  }

  if (claimsTestsPass(finalText)) {
    if (!record.ran_tests) {
      reasons.push(
        'You said the tests pass, but no test command ran in this turn. ' +
        'Run them and report what they show, or say plainly that they were not run.',
      );
    } else if (record.last_test_failed) {
      reasons.push(
        'You said the tests pass, but the last test command in this turn failed. ' +
        'Report the failure, or fix it and run the tests again.',
      );
    }
  }

  if (0 < record.untested_edits.length) {
    const files = [ ...record.untested_edits ].sort().join(', ');

    reasons.push(
      `These files changed after the last test run in this turn: ${files}. ` +
      'Run the tests that cover them before you finish, or say why they cannot run.',
    );
  }

  return 0 < reasons.length ? reasons.join('\n\n') : null;
};

/** The turn was sent back: the files named once are not named again. */
export const sentBack = (record: TurnRecord): void => {
  record.retries += 1;
  record.untested_edits = [];
};

/** Expands a leading tilde like Path.expanduser. */
const expanduser = (path: string): string =>
  path.startsWith('~') ? join(homedir(), path.slice(1)) : path;

/** The state folder for a VIBE_HOME value. Pure: the caller reads the environment. */
export const recordHome = (vibeHome: string | undefined): string => {
  const base = vibeHome ? expanduser(vibeHome) : join(homedir(), '.vibe');

  return join(base, 'mistty-hub', 'checks');
};

/** The record file for a session id: disallowed characters become underscores. */
export const recordPath = (home: string, sessionId: string): string =>
  join(home, `${sessionId.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);

const HEX_RADIX = 16;
const HEX_DIGITS = 4;

/**
 * JSON text in the record file's exact on-disk form: Python's json.dumps
 * separators (", " and ": ") and non-ASCII escaped, so the file is
 * byte-identical to the Python twin's.
 */
const pyJsonString = (value: string): string =>
  JSON.stringify(value).replace(/[^\x00-\x7f]/g, ch => {
    const hex = ch.charCodeAt(0).toString(HEX_RADIX).padStart(HEX_DIGITS, '0');

    return `\\u${hex}`;
  });

/** Serializes the record exactly as the Python twin's json.dumps(asdict(record)) does. */
export const dumpRecord = (record: TurnRecord): string =>
  `{"untested_edits": [${record.untested_edits.map(pyJsonString).join(', ')}], ` +
  `"ran_tests": ${record.ran_tests}, "last_test_failed": ${record.last_test_failed}, "retries": ${record.retries}}`;

const RECORD_FIELDS: readonly (keyof TurnRecord)[] = [ 'untested_edits', 'ran_tests', 'last_test_failed', 'retries' ];

/**
 * The saved record, taking over any key the file holds as it stands. A value
 * of the wrong type throws, like the Python twin crashing on it later: the
 * envelope then exits 0 with no output, so a damaged record never blocks.
 */
export const loadRecord = (text: string | null): TurnRecord => {
  const record = freshRecord();

  if (null === text) {
    return record;
  }

  let saved: unknown;

  try {
    saved = JSON.parse(text);
  } catch {
    return record;
  }

  if (!isRecord(saved)) {
    return record;
  }

  for (const key of RECORD_FIELDS) {
    if (!(key in saved)) {
      continue;
    }
    const value = saved[key];

    if ('untested_edits' === key) {
      if (!Array.isArray(value) || value.some(item => 'string' !== typeof item)) {
        throw new TypeError(`record field ${key} is not a string list`);
      }
      record.untested_edits = value;
    } else if ('ran_tests' === key || 'last_test_failed' === key) {
      if ('boolean' !== typeof value) {
        throw new TypeError(`record field ${key} is not a boolean`);
      }
      record[key] = value;
    } else {
      if ('number' !== typeof value) {
        throw new TypeError(`record field ${key} is not a number`);
      }
      record.retries = value;
    }
  }

  return record;
};

/**
 * The side-effecting steps the record store calls. All default to the real
 * node:fs wrappers, so tests feed an in-memory store and only the entry
 * reads the environment.
 */
export interface RecordDeps {
  readFile: (path: string) => string;
  writeFileAtomic: (path: string, text: string) => void;
  remove: (path: string) => void;
  listJson: (folder: string) => string[];
  mtimeSeconds: (path: string) => number;
  nowSeconds: () => number;
}

/** Named collaborators for the store: the home is required, the rest default. */
export interface RecordStoreOptions {
  home: string;
  deps?: Partial<RecordDeps>;
}

const MS_PER_SECOND = 1000;

/** Reads and writes the per-session record files. */
export class RecordStore {
  readonly #home: string;
  readonly #deps: RecordDeps;

  constructor(options: RecordStoreOptions) {
    this.#home = options.home;
    this.#deps = { ...RecordStore.defaults(), ...defined(options).deps };
  }

  static defaults(): RecordDeps {
    return {
      readFile: path => readFileSync(path, 'utf8'),
      writeFileAtomic: (path, text) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(`${path.slice(0, -'.json'.length)}.tmp`, text, 'utf8');
        renameSync(`${path.slice(0, -'.json'.length)}.tmp`, path);
      },
      remove: path => {
        unlinkSync(path);
      },
      listJson: folder => readdirSync(folder).filter(name => name.endsWith('.json')),
      mtimeSeconds: path => statSync(path).mtimeMs / MS_PER_SECOND,
      nowSeconds: () => Date.now() / MS_PER_SECOND,
    };
  }

  /** The resolved state folder this store reads and writes. */
  get home(): string {
    return this.#home;
  }

  /** The saved record, or a fresh one when the file is missing or unreadable. */
  load(path: string): TurnRecord {
    let text: string | null = null;

    try {
      text = this.#deps.readFile(path);
    } catch {
      text = null;
    }

    return loadRecord(text);
  }

  /**
   * Writes the record atomically and prunes stale session files. Any OS
   * error is ignored, like the Python twin's suppress(OSError): a record
   * that cannot be written changes nothing.
   */
  save(path: string, record: TurnRecord): void {
    try {
      this.#deps.writeFileAtomic(path, dumpRecord(record));
      this.pruneStale(dirname(path), path);
    } catch {
      // A record that cannot be saved is simply not saved.
    }
  }

  /** Drops session files untouched for STALE_SECONDS, keeping the one just written. */
  pruneStale(folder: string, keep: string): void {
    const cutoff = this.#deps.nowSeconds() - STALE_SECONDS;

    for (const name of this.#deps.listJson(folder)) {
      const old = join(folder, name);

      try {
        if (old !== keep && this.#deps.mtimeSeconds(old) < cutoff) {
          this.#deps.remove(old);
        }
      } catch {
        // One unreadable file never stops the prune.
      }
    }
  }
}

/** The deny reply a send-back writes; null lets the turn end. */
export interface TurnReply {
  decision: 'deny';
  reason: string;
}

/** post_tool: notes the tool call that ran into the session's record. */
export const noteToolCall = (event: TurnEvent, store: RecordStore, path: string): void => {
  if (!event.tool || 'success' !== event.toolStatus || null === event.toolInput) {
    return;
  }
  const record = store.load(path);

  recordTool(record, event.tool, event.toolInput, event.toolOutput);
  store.save(path, record);
};

/** post_agent: the send-back decision for a main session's final answer. */
export const considerSendBack = (event: TurnEvent, store: RecordStore, path: string): TurnReply | null => {
  // A child's retry replaces the report its parent receives.
  if (event.hasParent) {
    return null;
  }
  const record = store.load(path);

  if (record.retries >= MAX_RETRIES) {
    return null;
  }
  const reason = refusal(record, event.responseText);

  if (null === reason) {
    return null;
  }
  sentBack(record);
  store.save(path, record);

  return { decision: 'deny', reason };
};

/** Answers one turn event: resets, records or judges, and returns the reply when there is one. */
export const answerTurnEvent = (event: TurnEvent, store: RecordStore, path: string): TurnReply | null => {
  if ('pre_agent' === event.name) {
    store.save(path, freshRecord());

    return null;
  }

  if ('post_tool' === event.name) {
    noteToolCall(event, store, path);

    return null;
  }

  if ('post_agent' === event.name) {
    return considerSendBack(event, store, path);
  }

  return null;
};

/** Whether a state file exists, used by the fixture runners. */
export const recordExists = (path: string): boolean => existsSync(path);
