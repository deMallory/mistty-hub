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

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { leafToolName, parentSessionId, type RawEvent } from '../_shared/vibe-hook.ts';
import { MAX_RETRIES, STALE_SECONDS, STATE_DIR_MODE, STATE_FILE_MODE } from '../constants/limits.ts';
import { causalClaim, claimed, claimsFix, MAX_TOKENS, mutationLine, seen } from './claims.ts';
import { asksSince } from './journal.ts';
import {
  ACTION_ANNOUNCEMENT,
  NEGATION,
  PROSE_EXTENSIONS,
  SENTENCE_END,
  TESTS_PASS_CLAIM,
  TRAILING_PROGRESS_NOTE,
} from '../constants/patterns.ts';
import { defined } from '../utils/defined.ts';
import { pySuffix } from '../utils/py-suffix.ts';

/**
 * What the turn did: its changes and test runs, and what it claimed beside
 * them. The field order is the file's key order, and the Python twin writes
 * the same keys in the same order, so the two runtimes keep one contract.
 */
export interface TurnRecord {
  untested_edits: string[];
  ran_tests: boolean;
  last_test_failed: boolean;
  retries: number;
  turn_started_at: number | null;
  asks: number;
  claimed_numbers: string[];
  claimed_shas: string[];
  seen_numbers: string[];
  seen_shas: string[];
  mutation: Record<string, string> | null;
  mutation_asked: boolean;
  read_bytes: number;
  reads_truncated: number;
  causal_claim: string | null;
  causal_asked: boolean;
  reviewer_pass: boolean;
}

/** The keys the record file carries, in the order it writes them. */
export const RECORD_FIELDS: readonly (keyof TurnRecord)[] = [
  'untested_edits',
  'ran_tests',
  'last_test_failed',
  'retries',
  'turn_started_at',
  'asks',
  'claimed_numbers',
  'claimed_shas',
  'seen_numbers',
  'seen_shas',
  'mutation',
  'mutation_asked',
  'read_bytes',
  'reads_truncated',
  'causal_claim',
  'causal_asked',
  'reviewer_pass',
];

/** The fresh record a new turn starts with, holding the clock it started at. */
export const freshRecord = (turnStartedAt: number | null = null): TurnRecord => ({
  untested_edits: [],
  ran_tests: false,
  last_test_failed: false,
  retries: 0,
  turn_started_at: turnStartedAt,
  asks: 0,
  claimed_numbers: [],
  claimed_shas: [],
  seen_numbers: [],
  seen_shas: [],
  mutation: null,
  mutation_asked: false,
  read_bytes: 0,
  reads_truncated: 0,
  causal_claim: null,
  causal_asked: false,
  reviewer_pass: false,
});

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

/** The command split into shell words per segment, respecting quotes. */
const shellSegments = (command: string): string[][] => {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = '';
  let quote: string | null = null;
  let escaped = false;

  const endWord = (): void => {
    if ('' !== word) {
      words.push(word);
      word = '';
    }
  };
  const endSegment = (): void => {
    endWord();

    if (0 < words.length) {
      segments.push(words);
      words = [];
    }
  };

  for (const char of command) {
    if (escaped) {
      word += char;
      escaped = false;
      continue;
    }

    if ('\'' === quote) {
      if ('\'' === char) {
        quote = null;
      } else {
        word += char;
      }
      continue;
    }

    if ('"' === quote) {
      if ('"' === char) {
        quote = null;
      } else if ('\\' === char) {
        escaped = true;
      } else {
        word += char;
      }
      continue;
    }

    if ('\'' === char || '"' === char) {
      quote = char;
      continue;
    }

    if ('\\' === char) {
      escaped = true;
      continue;
    }

    if (' \t\r\n\v\f'.includes(char)) {
      endWord();
      continue;
    }

    if (';|&()'.includes(char)) {
      endSegment();
      continue;
    }
    word += char;
  }
  endSegment();

  return segments;
};

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const PYTHON = /^python(?:\d+(?:\.\d+)?)?$/;
const DIRECT_RUNNERS = new Set([ 'pytest', 'py.test', 'tox', 'nox', 'jest', 'vitest', 'mocha', 'phpunit', 'rspec', 'ctest' ]);
const TEST_SUBCOMMAND = new Set([ 'go', 'dotnet', 'swift', 'mix', 'gradle', 'gradlew' ]);

/** Drop assignments and command wrappers before the invoked program. */
const stripPrefix = (tokens: string[]): string[] => {
  let rest = tokens;

  while (0 < rest.length) {
    const head = rest[0] as string;

    if (ASSIGNMENT.test(head)) {
      rest = rest.slice(1);
      continue;
    }

    if ('sudo' === head) {
      rest = rest.slice(1);
      while (0 < rest.length && (rest[0] as string).startsWith('-')) {
        const option = rest[0] as string;

        rest = rest.slice(1);

        if ([ '-u', '-g', '-C', '-h', '-p', '-r', '-t', '-U', '-T' ].includes(option) && 0 < rest.length) {
          rest = rest.slice(1);
        }
      }
      continue;
    }

    if ([ 'command', 'exec', 'nohup', 'time' ].includes(head)) {
      rest = rest.slice(1);
      while (0 < rest.length && (rest[0] as string).startsWith('-')) {
        rest = rest.slice(1);
      }
      continue;
    }

    if ('env' === head) {
      rest = rest.slice(1);
      while (0 < rest.length && ((rest[0] as string).startsWith('-') || ASSIGNMENT.test(rest[0] as string))) {
        rest = rest.slice(1);
      }
      continue;
    }

    if ([ 'uv', 'poetry', 'pipenv', 'npx', 'bunx', 'pnpx' ].includes(head)) {
      rest = rest.slice(1);

      if ([ 'uv', 'poetry', 'pipenv' ].includes(head) && 'run' === rest[0]) {
        rest = rest.slice(1);
      }
      while (0 < rest.length && (rest[0] as string).startsWith('-')) {
        rest = rest.slice(1);
      }
      continue;
    }
    break;
  }

  return rest;
};

/** The first argument that is not an option. */
const firstArgument = (tokens: string[]): string | null => {
  for (const token of tokens) {
    if (!token.startsWith('-') && !token.startsWith('+')) {
      return token;
    }
  }

  return null;
};

const matchesInvocation = (tokens: string[]): boolean => {
  const rest = stripPrefix(tokens);

  if (0 === rest.length) {
    return false;
  }
  const head = (rest[0] as string).split('/').at(-1) ?? '';
  const args = rest.slice(1);

  if (PYTHON.test(head)) {
    return args.some((arg, index) => '-m' === arg && [ 'pytest', 'unittest' ].includes(args[index + 1] ?? ''));
  }

  if (DIRECT_RUNNERS.has(head)) {
    return true;
  }

  if ('playwright' === head) {
    return 'test' === args[0];
  }

  if ('cargo' === head) {
    return [ 'test', 'nextest' ].includes(firstArgument(args) ?? '');
  }

  if (TEST_SUBCOMMAND.has(head)) {
    return 'test' === firstArgument(args);
  }

  if ('mvn' === head) {
    return [ 'test', 'verify' ].includes(firstArgument(args) ?? '');
  }

  if ('make' === head || 'just' === head) {
    return 'test' === firstArgument(args);
  }

  if ([ 'npm', 'pnpm', 'yarn', 'bun' ].includes(head)) {
    let index = 0;

    while (index < args.length && (args[index] as string).startsWith('-')) {
      index += 1;
    }

    if (index >= args.length) {
      return false;
    }

    if ('test' === args[index]) {
      return true;
    }

    return 'run' === args[index] && 'test' === args[index + 1];
  }

  return false;
};

/** Whether a shell command runs tests, not merely mentions a runner word. */
export const isTestCommand = (command: string): boolean => shellSegments(command).some(matchesInvocation);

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
  } else if ('bash' === tool || 'start' === tool || 'process_start' === tool) {
    noteTestRun(record, toolInput.command, output);
  } else if ('read_file' === tool) {
    noteRead(record, output);
  } else if ('task' === tool) {
    noteReviewer(record, toolInput);
  }

  noteSeen(record, [ toolInput, output ]);
};

/**
 * The two read fields: the bytes of content, and how many results were cut
 * short. The read result carries no byte total, only `was_truncated`,
 * `num_lines` and `total_lines`, so the bytes counted are the content's own: a
 * result without content counts zero.
 */
export const noteRead = (record: TurnRecord, output: Record<string, unknown> | null): void => {
  if (null === output) {
    return;
  }

  if ('string' === typeof output.content) {
    record.read_bytes += Buffer.byteLength(output.content, 'utf8');
  }

  if (true === output.was_truncated) {
    record.reads_truncated += 1;
  }
};

/** A `task` call that ran the reviewer subagent answers a flagged causal claim. */
export const noteReviewer = (record: TurnRecord, toolInput: Record<string, unknown>): void => {
  if ('reviewer' === toolInput.agent) {
    record.reviewer_pass = true;
  }
};

/** The numbers and shas this call carried, kept in the order they first appear. */
export const noteSeen = (record: TurnRecord, parts: (Record<string, unknown> | null)[]): void => {
  const texts = parts.filter((part): part is Record<string, unknown> => null !== part).map(part => JSON.stringify(part));
  const [ newNumbers, newShas ] = seen(texts);

  for (const token of newNumbers) {
    if (!record.seen_numbers.includes(token)) {
      record.seen_numbers.push(token);
    }
  }

  for (const token of newShas) {
    if (!record.seen_shas.includes(token)) {
      record.seen_shas.push(token);
    }
  }

  record.seen_numbers = record.seen_numbers.slice(0, MAX_TOKENS);
  record.seen_shas = record.seen_shas.slice(0, MAX_TOKENS);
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

const MUTATION_REASON =
  'A fix claim needs its mutation record: break the fix, see the cited tests fail, revert, ' +
  'see them pass, and show the diff is back. Write one `mutation: broke=<cmd> red=<what you ' +
  'saw> revert=<sha> green=<what you saw> diff=<clean>` line, or say why the check cannot run.';

/** The sentence with one end mark, so a reason that follows it never doubles it. */
const stopped = (sentence: string): string => (sentence.endsWith('.') || sentence.endsWith('!') || sentence.endsWith('?') ? sentence : `${sentence}.`);

const CAUSAL_REASON = (sentence: string): string =>
  `You flagged this causal claim: ${stopped(sentence)} Have the reviewer subagent check it ` +
  '(`task`, agent `reviewer`), then report its verdict, or drop the cause. That call asks ' +
  'for approval unless `reviewer` sits in `[tools.task] allowlist`.';

const TOKEN_REASON = (token: string): string =>
  `You cited ${token}, and no tool input or output in this turn shows it. ` +
  'Cite the output it came from, or drop it.';

/** One send-back names a few tokens, not every number the answer carried. */
const MAX_NAMED_TOKENS = 5;

/** The numbers and shas the answer cited that no tool input or output carried. */
export const missingTokens = (record: TurnRecord, finalText: string): string[] => {
  const [ citedNumbers, citedShas ] = claimed(finalText);
  const shown = new Set([ ...record.seen_numbers, ...record.seen_shas ]);

  return [ ...citedNumbers, ...citedShas ].filter(token => !shown.has(token)).slice(0, MAX_NAMED_TOKENS);
};

/**
 * Why the turn may not end yet, or null when it may. Asking spends the
 * question: the mutation and causal reasons flip their own asked flag on the
 * record, so a second send-back in the same turn asks what it has not asked.
 */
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

  if (claimsFix(finalText) && null === record.mutation && !record.mutation_asked) {
    reasons.push(MUTATION_REASON);
    record.mutation_asked = true;
  }

  for (const token of missingTokens(record, finalText)) {
    reasons.push(TOKEN_REASON(token));
  }

  const sentence = causalClaim(finalText);

  if (null !== sentence && !record.reviewer_pass && !record.causal_asked) {
    reasons.push(CAUSAL_REASON(sentence));
    record.causal_asked = true;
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

/** The state folder under one resolved Vibe home. */
export const recordHome = (home: string): string => join(home, 'mistty-hub', 'checks');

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

/** One JSON value in the record file's exact on-disk form: Python's separators, non-ASCII escaped. */
const pyJson = (value: unknown): string => {
  if (null === value || undefined === value) {
    return 'null';
  }

  if ('boolean' === typeof value) {
    return value ? 'true' : 'false';
  }

  if ('number' === typeof value) {
    return String(value);
  }

  if ('string' === typeof value) {
    return pyJsonString(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(item => pyJson(item)).join(', ')}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>);

  return `{${entries.map(([ key, item ]) => `${pyJsonString(key)}: ${pyJson(item)}`).join(', ')}}`;
};

/** Serializes the record exactly as the Python twin's json.dumps(asdict(record)) does. */
export const dumpRecord = (record: TurnRecord): string => {
  const ordered: Record<string, unknown> = {};

  for (const key of RECORD_FIELDS) {
    ordered[key] = record[key];
  }

  return pyJson(ordered);
};

/** The saved string list, or the fresh default when the file has no such key. */
const stringList = (saved: Record<string, unknown>, key: string, fallback: string[]): string[] => {
  if (!(key in saved)) {
    return fallback;
  }
  const value = saved[key];

  if (!Array.isArray(value) || value.some(item => 'string' !== typeof item)) {
    throw new TypeError(`record field ${key} is not a string list`);
  }

  return value;
};

/** The saved boolean, or the fresh default. */
const flagField = (saved: Record<string, unknown>, key: string, fallback: boolean): boolean => {
  if (!(key in saved)) {
    return fallback;
  }
  const value = saved[key];

  if ('boolean' !== typeof value) {
    throw new TypeError(`record field ${key} is not a boolean`);
  }

  return value;
};

/** The saved count, or the fresh default. */
const numberField = (saved: Record<string, unknown>, key: string, fallback: number): number => {
  if (!(key in saved)) {
    return fallback;
  }
  const value = saved[key];

  if ('number' !== typeof value) {
    throw new TypeError(`record field ${key} is not a number`);
  }

  return value;
};

/** The saved optional value, or the fresh default when the key is absent or null. */
const optionalField = <T>(saved: Record<string, unknown>, key: string, fallback: T | null, accepts: (value: unknown) => value is T): T | null => {
  if (!(key in saved) || null === saved[key]) {
    return fallback;
  }
  const value = saved[key];

  if (!accepts(value)) {
    throw new TypeError(`record field ${key} holds the wrong type`);
  }

  return value;
};

const isNumber = (value: unknown): value is number => 'number' === typeof value;
const isText = (value: unknown): value is string => 'string' === typeof value;
const isTextRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every(item => 'string' === typeof item);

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

  record.untested_edits = stringList(saved, 'untested_edits', record.untested_edits);
  record.ran_tests = flagField(saved, 'ran_tests', record.ran_tests);
  record.last_test_failed = flagField(saved, 'last_test_failed', record.last_test_failed);
  record.retries = numberField(saved, 'retries', record.retries);
  record.turn_started_at = optionalField(saved, 'turn_started_at', record.turn_started_at, isNumber);
  record.asks = numberField(saved, 'asks', record.asks);
  record.claimed_numbers = stringList(saved, 'claimed_numbers', record.claimed_numbers);
  record.claimed_shas = stringList(saved, 'claimed_shas', record.claimed_shas);
  record.seen_numbers = stringList(saved, 'seen_numbers', record.seen_numbers);
  record.seen_shas = stringList(saved, 'seen_shas', record.seen_shas);
  record.mutation = optionalField(saved, 'mutation', record.mutation, isTextRecord);
  record.mutation_asked = flagField(saved, 'mutation_asked', record.mutation_asked);
  record.read_bytes = numberField(saved, 'read_bytes', record.read_bytes);
  record.reads_truncated = numberField(saved, 'reads_truncated', record.reads_truncated);
  record.causal_claim = optionalField(saved, 'causal_claim', record.causal_claim, isText);
  record.causal_asked = flagField(saved, 'causal_asked', record.causal_asked);
  record.reviewer_pass = flagField(saved, 'reviewer_pass', record.reviewer_pass);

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
        const folder = dirname(path);

        mkdirSync(folder, { recursive: true, mode: STATE_DIR_MODE });
        chmodSync(folder, STATE_DIR_MODE);
        const temp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;

        try {
          writeFileSync(temp, text, { encoding: 'utf8', mode: STATE_FILE_MODE });
          chmodSync(temp, STATE_FILE_MODE);
          renameSync(temp, path);
        } catch (error) {
          try {
            unlinkSync(temp);
          } catch {
            // A temp file already gone changes nothing.
          }
          throw error;
        }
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

/** What one final answer claims: the numbers, the shas, the fix and the cause. */
export const noteAnswer = (record: TurnRecord, finalText: string): void => {
  [ record.claimed_numbers, record.claimed_shas ] = claimed(finalText);
  record.mutation = mutationLine(finalText);
  record.causal_claim = causalClaim(finalText);
};

/** post_agent: the send-back decision for a main session's final answer. */
export const considerSendBack = (event: TurnEvent, store: RecordStore, path: string, vibeHome: string): TurnReply | null => {
  // A child's retry replaces the report its parent receives.
  if (event.hasParent) {
    return null;
  }
  const record = store.load(path);

  noteAnswer(record, event.responseText);
  record.asks = asksSince(vibeHome, event.sessionId ?? '', record.turn_started_at);

  if (record.retries < MAX_RETRIES) {
    const reason = refusal(record, event.responseText);

    if (null !== reason) {
      sentBack(record);
      store.save(path, record);

      return { decision: 'deny', reason };
    }
  }
  store.save(path, record);

  return null;
};

/** The pulse a turn event needs from outside the record: where the journal is, and the clock. */
export interface TurnContext {
  readonly vibeHome: string;
  readonly now: number;
}

/** Answers one turn event: resets, records or judges, and returns the reply when there is one. */
export const answerTurnEvent = (event: TurnEvent, store: RecordStore, path: string, context: TurnContext): TurnReply | null => {
  if ('pre_agent' === event.name) {
    store.save(path, freshRecord(context.now));

    return null;
  }

  if ('post_tool' === event.name) {
    noteToolCall(event, store, path);

    return null;
  }

  if ('post_agent' === event.name) {
    return considerSendBack(event, store, path, context.vibeHome);
  }

  return null;
};

/**
 * The clock a turn starts on. MISTTY_CHECKS_NOW_MS pins it, so a replay
 * fixture asserts the timestamp exactly.
 */
export const nowMs = (pinned: string | undefined): number => (/^\d+$/.test(pinned ?? '') ? Number(pinned) : Date.now());

/** Whether a state file exists, used by the fixture runners. */
export const recordExists = (path: string): boolean => existsSync(path);
