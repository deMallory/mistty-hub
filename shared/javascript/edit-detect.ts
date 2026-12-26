import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { analyzeShellCommandPolicy, gitRepositoryIdentity, gitRepositoryRequiresApproval } from './shell-policy.ts';
import { resolve, ValueError, type ToolCall } from './call.ts';

export { readCall, resolve } from './call.ts';
export type { ToolCall } from './call.ts';

/**
 * Decide whether a Vibe tool call edits files, touches a secret, or commits
 * conflict markers. Ported from the hub's Python `shared/python/edit_detect.py`:
 * a small stdlib lexer, failing closed, so any syntax it cannot read counts as
 * an edit. A call through a tool this module does not know is never an edit.
 */

// Qualified 3.1.4 names, plus the names the model calls them by, so a replayed
// or translated call still classifies.
const FILE_WRITERS = new Set([
  'file_system.write_file',
  'file_system.edit',
  'write_file',
  'edit',
]);
const SHELLS = new Set([ 'file_system.bash', 'bash', 'process.start', 'process_start' ]);
// Text written to a live process's stdin: no command the gate can read.
const ALWAYS_MUTATING = new Set([ 'process.write', 'process_write' ]);

const SECRET_NAMES = new Set([ '.env', '.envrc', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'credentials.json' ]);
const SECRET_SUFFIXES = [ '.pem', '.key', '.p12', '.pfx', '.kdbx' ];
const SECRET_NAME_OK = new Set([ '.env.example', '.env.sample', '.env.template' ]);
const SECRET_IN_COMMAND =
  /(?:^|[\s/\\"'=<>`|;&()])(\.env(?:\.[\w-]+)?|id_rsa|id_ed25519|id_ecdsa|credentials\.json|[\w.-]+\.(?:pem|key|p12|pfx|kdbx))(?=$|[\s/\\"'=<>`|;&()])/gi;
const SECRET_GLOB_SAMPLES = [
  '.env', '.env.local', '.env.a', '.env1', '.envrc',
  'id_rsa', 'id_ed25519', 'id_ecdsa', 'credentials.json',
  'a.pem', 'a.key', 'a.p12', 'a.pfx', 'a.kdbx',
];

const READ_ONLY = new Set([
  'ls', 'cat', 'pwd', 'rg', 'grep', 'find', 'head', 'tail', 'wc', 'echo', 'which',
  'whoami', 'date', 'true', 'false', 'cd', 'tree', 'stat', 'file', 'git',
  // Their writing variants (sed -i, sort -o, uniq's output operand) are caught
  // by the option rules, which run for every program here.
  'sed', 'sort', 'uniq', 'tr', 'cut', 'jq',
]);
const READ_ONLY_GIT = new Set([ 'status', 'diff', 'log', 'show', 'blame', 'rev-parse' ]);
// git show takes log's options and blame --textconv runs diff drivers.
const GIT_CHECKED_AS = new Map([
  [ 'show', 'log' ],
  [ 'blame', 'diff' ],
]);
// A call that reaches past the session's own worktree. Each name is what a
// refusal names and what one `yes` releases: the remote branch, a commit another
// session may hold, the pull or merge request, the shared stash stack, a live
// worktree, another session's files, and the working tree itself.
export const SHARED_CLASSES: readonly string[] =
  [ 'push', 'amend', 'merge', 'stash', 'worktree', 'checkout', 'reset' ];
const FORCE_PUSH_FLAGS = new Set([ '-f', '--force', '--force-with-lease', '--force-if-includes' ]);
const SHARED_PUSH_FLAGS = new Set([ '--delete', '-d', '--all', '--mirror', '--prune', '--tags' ]);
const PROTECTED_BRANCHES = new Set([ 'main', 'master' ]);
const PROTECTED_PREFIXES = [ 'release/' ];
const WORKTREE_SUBCOMMANDS = new Set([ 'remove', 'rm', 'prune', 'move' ]);
// A subcommand that reads the stack shares nothing with another session.
const STASH_READS = new Set([ 'list', 'show' ]);
// Programs that run another one, so the class is the command after them.
const COMMAND_WRAPPERS = new Set([ 'command', 'env', 'exec', 'nohup', 'sudo', 'time', 'xargs' ]);
const GIT_OPTIONS_WITH_VALUE = new Set([ '-C', '-c', '--git-dir', '--work-tree', '--namespace' ]);
const RG_EXEC_OPTIONS = new Set([ '--pre', '--hostname-bin' ]);
const TEST_DIR_NAMES = new Set([ 'test', 'tests', '__tests__' ]);
const TEST_FILE_SUFFIXES = [ '_test.py', '.test.ts', '.spec.ts', '.test.js', '.spec.js' ];

const COMPOUND_WORDS = new Set([
  'if', 'then', 'elif', 'else', 'fi', 'for', 'while', 'until', 'do', 'done',
  'case', 'esac', 'function', 'select', '[[', ']]', '[', 'coproc',
]);
const CD_COMMANDS = new Set([ 'cd', 'pushd', 'chdir' ]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const DISCARD_TARGET = '/dev/null';

const GIT_GLOBAL_OPTS = String.raw`(?:\s+-C\s*\S+|\s+--git-dir[=\s]\S+|\s+--work-tree[=\s]\S+|\s+-c\s+\S+=\S+)*`;
const COMMIT = new RegExp(String.raw`\bgit` + GIT_GLOBAL_OPTS + String.raw`\s+commit\b`);
const MARKER_LINE = /^(?<file>.+?):\d+: leftover conflict marker\.?$/;
const SCAN_TIMEOUT_MS = 10_000;

/** Whether the call mutates anything: a writer tool, or a mutating shell command. */
export const isMutation = (call: ToolCall): boolean => {
  if (ALWAYS_MUTATING.has(call.tool) || FILE_WRITERS.has(call.tool)) {return true}

  if (!call.tool) {return 0 < call.paths.length || null !== call.command}

  if (!SHELLS.has(call.tool)) {return false}

  if (null === call.command || call.overridden) {return true}

  return shellMutates(call.command, call.cwd, call.shellCwd);
};

/** Whether a shell command writes, judged part by part after splitting. */
export const shellMutates = (command: string, cwd: string, shellCwd: string): boolean => {
  const { parts, reasons } = splitShell(command);

  // Redirects, substitutions and env prefixes all land in reasons, so a write
  // cannot hide behind a read-only program name.
  if (null === parts || 0 < reasons.length) {return true}
  const possibleCwds = new Set([ shellCwd ]);
  let cwdUnknown = false;

  for (const part of parts) {
    let tokens: string[];
    try {
      tokens = shlexSplit(part);
    } catch {
      return true;
    }

    if (0 === tokens.length) {continue}

    if (null !== partReason(tokens)) {return true}
    cwdUnknown = followCd(tokens, possibleCwds) || cwdUnknown;

    if (commandMutates(tokens)) {return true}

    if ('git' === tokens[0]) {
      if (cwdUnknown || !sameRepository(possibleCwds, cwd)) {return true}

      for (const candidate of possibleCwds) {
        if (gitRepositoryRequiresApproval(tokens, candidate)) {return true}
      }
    }
  }

  return false;
};

/** Whether one already-tokenized command mutates. */
export const commandMutates = (tokens: readonly string[]): boolean => {
  if (0 === tokens.length) {return false}
  // Exact match: `./scripts/cat` runs whatever the repo put there.
  const program = tokens[0] as string;
  let args = tokens.slice(1);

  if (!READ_ONLY.has(program)) {return true}

  if ('git' === program) {
    const rest = withoutGitOptions(args);

    if (0 === rest.length || !READ_ONLY_GIT.has(rest[0] as string)) {return true}
    const prefixLength = args.length - rest.length;
    const checkedAs = GIT_CHECKED_AS.get(rest[0] as string) ?? (rest[0] as string);
    args = [ ...args.slice(0, prefixLength), checkedAs, ...rest.slice(1) ];
    tokens = [ 'git', ...args ];
  }

  if ('rg' === program && args.some(arg => RG_EXEC_OPTIONS.has(arg.split('=')[0] ?? ''))) {return true}

  return analyzeShellCommandPolicy(tokens).requiresApproval;
};

/**
 * The shared class a shell call reaches, or null when it stays in the worktree.
 * The seven classes reach past the session's own worktree, where another
 * session may hold the branch, the worktree or the stash stack, so a session's
 * own answer cannot lift them. A command the lexer cannot read has no class:
 * it is still a mutation, and the mode gates answer it.
 */
export const sharedClasses = (call: ToolCall): string[] => {
  if (!SHELLS.has(call.tool) || null === call.command || call.overridden) {return []}
  const { parts } = splitShell(call.command);

  if (null === parts) {return []}
  const found: string[] = [];

  for (const part of parts) {
    let tokens: string[];

    try {
      tokens = shlexSplit(part);
    } catch {
      continue;
    }
    const [ named, args ] = programOf(tokens);
    const cls = classOf(named, args);

    if (null !== cls && !found.includes(cls)) {found.push(cls)}
  }

  return found;
};

/** The first shared class a shell call reaches, or null when it stays local. */
export const sharedClass = (call: ToolCall): string | null => {
  const classes = sharedClasses(call);

  return 0 === classes.length ? null : classes[0] as string;
};

/** The program and its arguments, past `env`, `sudo` and their own options. */
const programOf = (tokens: readonly string[]): [string, string[]] => {
  let rest = [ ...tokens ];
  while (0 < rest.length && COMMAND_WRAPPERS.has(rest[0] as string)) {
    rest = rest.slice(1);
    while (0 < rest.length && (rest[0] as string).startsWith('-')) {rest = rest.slice(1)}
  }

  return 0 === rest.length ? [ '', [] ] : [ rest[0] as string, rest.slice(1) ];
};

/** The shared class one command runs, or null when it runs none. */
const classOf = (program: string, args: readonly string[]): string | null => {
  if ('gh' === program) {return isPair(args, 'pr', 'merge') ? 'merge' : null}

  if ('glab' === program) {return isPair(args, 'mr', 'merge') ? 'merge' : null}

  if ('git' !== program) {return null}
  const rest = withoutGitOptions(args);

  if (0 === rest.length) {return null}
  const tail = rest.slice(1);
  switch (rest[0]) {
  case 'push':
    return pushClass(tail);
  case 'commit':
    return tail.includes('--amend') ? 'amend' : null;
  case 'stash':
    return 0 < tail.length && STASH_READS.has(tail[0] as string) ? null : 'stash';
  case 'worktree':
    return 0 < tail.length && WORKTREE_SUBCOMMANDS.has(tail[0] as string) ? 'worktree' : null;
  case 'checkout':
    return checkoutTakesPaths(tail) ? 'checkout' : null;
  case 'restore':
    return 'checkout';
  case 'reset':
    return tail.includes('--hard') ? 'reset' : null;
  case 'clean':
    return cleanForced(tail) ? 'reset' : null;
  default:
    return null;
  }
};

/** Whether the arguments start with the two words named. */
const isPair = (args: readonly string[], first: string, second: string): boolean =>
  first === args[0] && second === args[1];

/** The arguments past git's global options: `-C dir`, `-c key=value`, `--no-pager`. */
const withoutGitOptions = (args: readonly string[]): string[] => {
  let rest = [ ...args ];
  while (0 < rest.length && (rest[0] as string).startsWith('-')) {
    const option = rest[0] as string;
    rest = rest.slice(1);

    if (GIT_OPTIONS_WITH_VALUE.has(option)) {
      if (0 < rest.length) {rest = rest.slice(1)}
      continue;
    }

    if (
      2 < option.length
      && (
        option.startsWith('-C')
        || option.startsWith('-c')
        || option.startsWith('--git-dir=')
        || option.startsWith('--work-tree=')
        || option.startsWith('--namespace=')
      )
    ) {continue}
  }

  return rest;
};

/** Whether the push reaches a shared ref: a force, a delete, or a protected branch. */
const pushClass = (args: readonly string[]): string | null => {
  for (const arg of args) {
    if (arg.startsWith('+')) {return 'push'}

    if (arg.startsWith('-')) {
      if (forceFlag(arg) || SHARED_PUSH_FLAGS.has(arg.split('=')[0] ?? '')) {return 'push'}
      continue;
    }
    const destination = destinationOf(arg);

    if (
      PROTECTED_BRANCHES.has(destination)
      || PROTECTED_PREFIXES.some(prefix => destination.startsWith(prefix))
    ) {
      return 'push';
    }
  }

  return null;
};

/** The branch a push argument names: the part after its colon, or the whole word. */
const destinationOf = (arg: string): string => {
  const colon = arg.indexOf(':');
  const after = 0 > colon ? '' : arg.slice(colon + 1);
  const destination = '' === after ? arg : after;

  return destination.replace(/^refs\/heads\//, '').replace(/^refs\//, '');
};

/** Whether the flag forces the push, alone or inside a cluster like `-fu`. */
const forceFlag = (arg: string): boolean => {
  if (FORCE_PUSH_FLAGS.has(arg) || arg.startsWith('--force')) {return true}

  // A cluster of short flags, `-fu`, carries the force of a lone `-f`.
  return !arg.startsWith('--') && arg.slice(1).includes('f');
};

/** Whether the checkout or restore names a path rather than a branch. */
const checkoutTakesPaths = (args: readonly string[]): boolean => {
  if (args.includes('--')) {return true}

  return args.some(arg => !arg.startsWith('-') && readsAsPath(arg));
};

/** Whether one word reads as a path rather than a branch name. */
const readsAsPath = (word: string): boolean => {
  if ('..' === word || '.' === word) {return true}

  if ([ './', '../', '~', '/' ].some(head => word.startsWith(head))) {return true}

  return word.includes('/') || word.includes('.');
};

/** Whether the clean carries a forced short flag or `--force`. */
const cleanForced = (args: readonly string[]): boolean =>
  args.some(arg => arg.startsWith('-')
    && ('--force' === arg || (!arg.startsWith('--') && arg.slice(1).includes('f'))));

/** Whether the call touches a secret path or names one in its command. */
export const touchesSecret = (call: ToolCall): boolean => {
  if (call.paths.some(p => isSecret(p))) {return true}

  if (null === call.command) {return false}

  for (const match of call.command.matchAll(SECRET_IN_COMMAND)) {
    const group = match[1];

    if (undefined !== group && !SECRET_NAME_OK.has(group.toLowerCase())) {return true}
  }

  for (const word of shellWords(call.command)) {
    if (wordTouchesSecret(word)) {return true}

    try {
      if (isSecret(resolve(word, call.shellCwd))) {return true}
    } catch {
      // An unreadable command word cannot hide a secret; other checks still run.
    }
  }

  return false;
};

const secretNameIsSecret = (name: string): boolean => {
  name = name.toLowerCase();

  if (SECRET_NAME_OK.has(name)) {return false}

  if (SECRET_NAMES.has(name) || name.startsWith('.env')) {return true}

  return SECRET_SUFFIXES.some(suffix => name.endsWith(suffix));
};

/** Whether the path names a secret file, after resolving symlinks. */
export const isSecret = (p: string): boolean =>
  secretNameIsSecret(path.basename(p)) || secretNameIsSecret(path.basename(real(p)));

/** Match one shell-style glob against a name, case folded. */
const globMatches = (pattern: string, name: string): boolean => {
  pattern = pattern.toLowerCase();
  name = name.toLowerCase();
  const pieces: string[] = [ '^' ];
  let index = 0;
  while (index < pattern.length) {
    const character = pattern[index] as string;

    if ('*' === character) {
      pieces.push('.*');
      index += 1;
    } else if ('?' === character) {
      pieces.push('.');
      index += 1;
    } else if ('[' === character) {
      let end = index + 1;

      if (end < pattern.length && ('!' === pattern[end] || '^' === pattern[end])) {end += 1}

      if (end < pattern.length && ']' === pattern[end]) {end += 1}

      while (end < pattern.length && ']' !== pattern[end]) {end += 1}

      if (end >= pattern.length) {
        pieces.push('\\[');
        index += 1;
      } else {
        let stuff = pattern.slice(index + 1, end);

        if (stuff.startsWith('!')) {
          stuff = `^${ stuff.slice(1) }`;
        } else if (stuff.startsWith('^')) {
          stuff = `\\^${ stuff.slice(1) }`;
        }
        pieces.push(`[${ stuff.replaceAll('\\', '\\\\') }]`);
        index = end + 1;
      }
    } else {
      pieces.push(character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      index += 1;
    }
  }
  pieces.push('$');
  try {
    return new RegExp(pieces.join(''), 's').test(name);
  } catch {
    return true;
  }
};

const wordTouchesSecret = (word: string): boolean => {
  const candidates = [ word ];

  if (word.includes('=')) {candidates.push(word.slice(word.lastIndexOf('=') + 1))}

  for (const candidate of candidates) {
    const name = candidate.split(/[/\\]/).at(-1) ?? '';

    if ('' === name) {continue}

    if (secretNameIsSecret(name)) {return true}

    if ([ '*', '?', '[' ].some(mark => name.includes(mark))) {
      if (SECRET_GLOB_SAMPLES.some(sample => globMatches(name, sample))) {return true}
    }
  }

  return false;
};

/** Split shell text into unquoted words, cutting at operators and spaces. */
export const shellWords = (command: string): string[] => {
  const words: string[] = [];
  let current = '';
  let hasWord = false;
  let index = 0;
  const length = command.length;
  while (index < length) {
    const character = command[index] as string;

    if ('\'' === character || '"' === character) {
      const quote = character;

      index += 1;
      while (index < length && command[index] !== quote) {
        if (
          '"' === quote
          && '\\' === command[index]
          && index + 1 < length
          && '"\\$`'.includes(command[index + 1] as string)
        ) {
          current += command[index + 1];
          index += 2;
          continue;
        }
        current += command[index];
        index += 1;
      }

      if (index < length) {index += 1}
      hasWord = true;
      continue;
    }

    if ('\\' === character && index + 1 < length) {
      current += command[index + 1];
      index += 2;
      hasWord = true;
      continue;
    }

    if (' \t\r\n|&;<>()'.includes(character)) {
      if (hasWord) {
        words.push(current);
        current = '';
        hasWord = false;
      }
      index += 1;
      continue;
    }
    current += character;
    index += 1;
    hasWord = true;
  }

  if (hasWord) {words.push(current)}

  return words;
};

/** Whether the path is a test path: a test directory or name, after realpath. */
export const isTestPath = (p: string): boolean => {
  const resolved = real(p);

  if (resolved.split(/[\\/]/).some(part => TEST_DIR_NAMES.has(part.toLowerCase()))) {return true}
  const name = path.basename(resolved).toLowerCase();

  return name.startsWith('test_') || TEST_FILE_SUFFIXES.some(suffix => name.endsWith(suffix));
};

const isErrnoException = (error: unknown): error is NodeJS.ErrnoException =>
  error instanceof Error && 'code' in error && 'string' === typeof (error as NodeJS.ErrnoException).code;

/**
 * Resolve symlinks like Python's `os.path.realpath`: the longest existing
 * ancestor resolves and a missing tail is re-appended. A `ValueError` (NUL
 * byte) propagates, matching the Python twin. Exported so `state.ts` compares
 * project keys with the same resolution.
 */
export const real = (p: string): string => {
  const missing: string[] = [];
  let current = p;

  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...missing.reverse());
    } catch (error) {
      if (error instanceof ValueError) {throw error}

      if (!isErrnoException(error)) {throw error}
      const parent = path.dirname(current);

      if (parent === current) {throw error}
      missing.push(path.basename(current));
      current = parent;
    }
  }
};

const isRelativeTo = (p: string, base: string): boolean => {
  const rel = path.relative(base, p);

  return '' === rel || ('..' !== rel && !rel.startsWith('../') && !path.isAbsolute(rel));
};

/** Whether every path sits under root, compared after realpath. */
export const allUnder = (paths: readonly string[], root: string | null): boolean => {
  if (null === root || 0 === paths.length) {return false}
  const base = real(root);

  return paths.every(p => isRelativeTo(real(p), base));
};

/**
 * Refuse a `git commit` while the staged content holds conflict markers. Git
 * decides what a marker is, through `git diff --cached --check`. Any git error
 * fails open: the call then answers to the gates alone.
 */
const MARKER_CONTROL =
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[@-_])|[\x00-\x1f\x7f]/g;

const plainMarkerName = (name: string): string => name.replace(MARKER_CONTROL, '');

export const commitMarkerRefusal = (call: ToolCall): string | null => {
  if (null === call.command) {return null}
  const invocations = gitCommitInvocations(call.command);

  if (0 === invocations.length) {return null}
  const files: string[] = [];

  for (const repoOptions of invocations) {
    for (const file of stagedMarkerFiles(call.shellCwd, repoOptions)) {
      if (!files.includes(file)) {files.push(file)}
    }
  }

  if (0 === files.length) {return null}

  return `Refused: conflict markers are staged in ${ files.map(plainMarkerName).join(', ')}`;
};

/** The repository options of each `git ... commit` in the command text. */
const gitCommitInvocations = (command: string): string[][] => {
  const { parts } = splitShell(command);

  if (null === parts) {return COMMIT.test(command) ? [ [] ] : []}
  const invocations: string[][] = [];

  for (const part of parts) {
    let tokens: string[];

    try {
      tokens = shlexSplit(part);
    } catch {
      continue;
    }

    for (let index = 0; index < tokens.length; index += 1) {
      if ('git' !== tokens[index]) {continue}
      const repoOptions: string[] = [];
      let cursor = index + 1;

      while (cursor < tokens.length && (tokens[cursor] as string).startsWith('-')) {
        const option = tokens[cursor] as string;

        if ('-C' === option && cursor + 1 < tokens.length) {
          repoOptions.push(option, tokens[cursor + 1] as string);
          cursor += 2;
          continue;
        }

        if (option.startsWith('-C') && 2 < option.length) {
          repoOptions.push('-C', option.slice(2));
          cursor += 1;
          continue;
        }

        if (('--git-dir' === option || '--work-tree' === option) && cursor + 1 < tokens.length) {
          repoOptions.push(option, tokens[cursor + 1] as string);
          cursor += 2;
          continue;
        }

        if (option.startsWith('--git-dir=') || option.startsWith('--work-tree=')) {
          repoOptions.push(option);
          cursor += 1;
          continue;
        }

        if (('-c' === option || '--namespace' === option) && cursor + 1 < tokens.length) {
          cursor += 2;
          continue;
        }

        if ('--' === option) {
          cursor += 1;
          break;
        }
        cursor += 1;
      }

      if (cursor < tokens.length && 'commit' === tokens[cursor]) {
        invocations.push(repoOptions);
        break;
      }
    }
  }

  return invocations;
};

const stagedMarkerFiles = (cwd: string, repoOptions: readonly string[] = []): string[] => {
  const result = spawnSync('git', [ ...repoOptions, 'diff', '--cached', '--check' ], {
    cwd,
    encoding: 'utf8',
    timeout: SCAN_TIMEOUT_MS,
  });

  if (undefined !== result.error) {return []}
  const files: string[] = [];

  for (const line of (result.stdout ?? '').split('\n')) {
    const match = MARKER_LINE.exec(line);
    const file = match?.groups?.file;

    if (undefined !== file && !files.includes(file)) {files.push(file)}
  }

  return files;
};

interface SplitShell {
  readonly parts: string[] | null;
  readonly reasons: string[];
}

/**
 * Cut a command at `|`, `||`, `&&`, `;` and newlines. Returns the parts and the
 * reasons the text is not a plain list of commands (a redirect to a file, an
 * expansion, a subshell, background `&`). Parts are null when a quote never
 * closes.
 */
export const splitShell = (command: string): SplitShell => {
  const parts: string[] = [];
  const reasons: string[] = [];
  const current: string[] = [];
  let i = 0;
  const n = command.length;
  let wordStart = true;
  while (i < n) {
    const char = command[i] as string;

    if ('\'' === char || '"' === char) {
      const j = scanQuoted(command, i, current, reasons);

      if (0 > j) {return { parts: null, reasons }}
      i = j;
      wordStart = false;
      continue;
    }

    if ('\\' === char) {
      current.push(command.slice(i, i + 2));
      i += 2;
      wordStart = false;
      continue;
    }

    if ('\n;|&<>'.includes(char)) {
      const j = scanOperator(command, i, parts, current, reasons);

      if (null === j) {
        // A lone `&` only backgrounds the command: it stays in the part.
        current.push(char);
        wordStart = false;
        i += 1;
      } else {
        wordStart = true;
        i = j;
      }
      continue;
    }
    const [ next, nextWordStart ] = scanWord(command, i, current, reasons, wordStart);
    i = next;
    wordStart = nextWordStart;
  }
  parts.push(current.join(''));

  return { parts: parts.filter(part => '' !== part.trim()), reasons };
};

/** Index just past the quoted span at `i`, or -1 when it never closes. */
const scanQuoted = (command: string, i: number, current: string[], reasons: string[]): number => {
  if ('\'' === command[i]) {
    const end = command.indexOf('\'', i + 1);

    if (0 > end) {return -1}
    current.push(command.slice(i, end + 1));

    return end + 1;
  }
  const end = doubleQuoteEnd(command, i, reasons);

  if (command.length <= end) {return -1}
  current.push(command.slice(i, end + 1));

  return end + 1;
};

/** Index of the closing double quote at `i`, or past the end if none closes. */
const doubleQuoteEnd = (command: string, i: number, reasons: string[]): number => {
  let j = i + 1;
  const n = command.length;
  while (j < n && '"' !== command[j]) {
    if ('\\' === command[j]) {
      j += 2;
      continue;
    }

    if ('$' === command[j] || '`' === command[j]) {reasons.push('expansion')}
    j += 1;
  }

  return j;
};

/**
 * Cut or expand the separator, background or redirect at `i`. Returns the next
 * index, or null for a lone `&`, which stays in the current part.
 */
const scanOperator = (
  command: string,
  i: number,
  parts: string[],
  current: string[],
  reasons: string[],
): number | null => {
  const char = command[i] as string;
  const nxt = command.slice(i + 1, i + 2);

  if ('\n;|'.includes(char) || ('&' === char && '&' === nxt)) {
    parts.push(current.join(''));
    current.length = 0;
    const two = [ '||', '&&', '|&' ].includes(command.slice(i, i + 2));

    return i + (two ? 2 : 1);
  }

  if ('&' === char) {
    if ('>' === nxt) {return redirect(command, i, current, reasons)}
    reasons.push('background');

    return null;
  }

  if ('(' === nxt) {reasons.push('process substitution')}

  return redirect(command, i, current, reasons);
};

/**
 * Scan one character at `i` that is no quote, escape or operator. A `#` at a
 * word start comments out the rest of the line; `{}` is find's placeholder, a
 * plain word to bash.
 */
const scanWord = (
  command: string,
  i: number,
  current: string[],
  reasons: string[],
  wordStart: boolean,
): [number, boolean] => {
  const char = command[i] as string;

  if ('#' === char && wordStart) {
    const newline = command.indexOf('\n', i);

    return [ 0 > newline ? command.length : newline, wordStart ];
  }

  if ('{}' === command.slice(i, i + 2)) {
    current.push('{}');

    return [ i + 2, false ];
  }
  const reason = wordReason(char);

  if (null !== reason) {reasons.push(reason)}
  current.push(char);

  return [ i + 1, ' ' === char || '\t' === char ];
};

/** Why the character fails the plain-word grammar, if it does. */
const wordReason = (char: string): string | null => {
  if ('$' === char || '`' === char) {return 'expansion'}

  if ('(' === char || ')' === char) {return 'subshell'}

  if ('{' === char || '}' === char) {return 'brace'}

  return null;
};

/** Read one redirect at `i`; record a reason unless it reaches no file. */
const redirect = (command: string, i: number, current: string[], reasons: string[]): number => {
  const n = command.length;
  let j = i;
  while (j < n && '<>&|'.includes(command[j] as string)) {j += 1}
  const operator = command.slice(i, j);

  if (operator.startsWith('<<')) {
    reasons.push('here-document');

    return j;
  }
  while (j < n && (' ' === command[j] || '\t' === command[j])) {j += 1}
  let k = j;
  while (k < n && !' \t\n;|&<>()'.includes(command[k] as string)) {k += 1}
  const target = command.slice(j, k).replace(/^["']+|["']+$/g, '');
  const duplicates =
    ('>&' === operator || '<&' === operator) && (/^[0-9]+$/.test(target) || '-' === target);

  if (!duplicates && DISCARD_TARGET !== target) {reasons.push('redirection')}
  // A trailing descriptor number (the 2 of `2>`) is part of the redirect.
  while (0 < current.length && /^[0-9]+$/.test(current[current.length - 1] as string)) {current.pop()}
  current.push(' ');

  return k;
};

const partReason = (tokens: readonly string[]): string | null => {
  const first = tokens[0] as string;

  if (ASSIGNMENT.test(first)) {return 'environment assignment'}

  if (COMPOUND_WORDS.has(first)) {return 'compound statement'}

  for (const token of tokens) {
    // Zsh reads these words as expansions that bash treats as literals.
    if (token.startsWith('=') || token.includes('==') || token.includes('***')) {return 'zsh expansion'}

    if (token.startsWith('~') && '~' !== token && !token.startsWith('~/')) {return 'named directory'}
  }

  return null;
};

/** Track where a `cd` can land; true when the gate cannot follow it. */
const followCd = (tokens: readonly string[], possibleCwds: Set<string>): boolean => {
  const first = tokens[0] as string;

  if ('popd' === first) {return 1 !== tokens.length}

  if (!CD_COMMANDS.has(first)) {return false}

  if ('pushd' === first && 1 === tokens.length) {return false}

  if (2 !== tokens.length || (tokens[1] as string).startsWith('-')) {return true}

  for (const candidate of [ ...possibleCwds ]) {possibleCwds.add(resolve(tokens[1] as string, candidate))}

  return false;
};

const sameRepository = (possibleCwds: ReadonlySet<string>, cwd: string): boolean => {
  // A repository config can make git run programs. Git outside the session's
  // repository counts as a write.
  const session = gitRepositoryIdentity(cwd);

  for (const candidate of possibleCwds) {
    if (gitRepositoryIdentity(candidate) !== session) {return false}
  }

  return true;
};

/**
 * Split like Python's posix `shlex.split`: whitespace-separated tokens, single
 * and double quotes removed, backslash escaping outside single quotes. Throws
 * on a quote that never closes.
 */
const shlexSplit = (s: string): string[] => {
  const tokens: string[] = [];
  let current = '';
  let has = false;
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i] as string;

    if (' ' === c || '\t' === c || '\n' === c || '\r' === c) {
      if (has) {
        tokens.push(current);
        current = '';
        has = false;
      }
      i += 1;
      continue;
    }

    if ('\'' === c) {
      const end = s.indexOf('\'', i + 1);

      if (0 > end) {throw new Error('No closing quotation')}
      current += s.slice(i + 1, end);
      i = end + 1;
      has = true;
      continue;
    }

    if ('"' === c) {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const d = s[j] as string;

        if ('\\' === d && j + 1 < n && [ '"', '`', '$', '\\', '\n' ].includes(s[j + 1] as string)) {
          current += s[j + 1];
          j += 2;
          continue;
        }

        if ('"' === d) {
          closed = true;
          break;
        }
        current += d;
        j += 1;
      }

      if (!closed) {throw new Error('No closing quotation')}
      i = j + 1;
      has = true;
      continue;
    }

    if ('\\' === c) {
      if (i + 1 < n) {
        current += s[i + 1];
        i += 2;
      } else {
        current += c;
        i += 1;
      }
      has = true;
      continue;
    }
    current += c;
    i += 1;
    has = true;
  }

  if (has) {tokens.push(current)}

  return tokens;
};
