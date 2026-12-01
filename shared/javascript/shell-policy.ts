import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Option rules for read-only shell programs: which flags make them write or run
 * code. Ported from the hub's Python `shared/python/shell_policy.py`, which is
 * trimmed from Mistral Vibe's `_shell_command_policy.py` (Apache 2.0).
 */

/** What one program's option rules say about a token list. */
export interface ShellCommandPolicy {
  readonly requiresApproval: boolean;
  readonly inspectPositionalPaths: boolean;
  readonly inspectGitRepository: boolean;
  readonly optionPathValues: readonly string[];
}

/** A policy with the given fields overridden; every field defaults off or empty. */
const policy = (over: Partial<ShellCommandPolicy> = {}): ShellCommandPolicy => ({
  requiresApproval: over.requiresApproval ?? false,
  inspectPositionalPaths: over.inspectPositionalPaths ?? false,
  inspectGitRepository: over.inspectGitRepository ?? false,
  optionPathValues: over.optionPathValues ?? [],
});

/** Split at the first `sep`, like Python's `str.partition`. */
const partition = (s: string, sep: string): [string, string, string] => {
  const i = s.indexOf(sep);

  if (0 > i) {return [ s, '', '' ]}

  return [ s.slice(0, i), sep, s.slice(i + sep.length) ];
};

const isDigit = (s: string): boolean => 0 < s.length && [ ...s ].every(c => '0' <= c && '9' >= c);

const isPrintable = (s: string): boolean =>
  [ ...s ].every(c => !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u.test(c));

const matchesLongOption = (token: string, option: string): boolean => {
  const optionToken = partition(token, '=')[0];

  return (
    optionToken === option ||
    (optionToken.startsWith('--') && '--' !== optionToken && option.startsWith(optionToken))
  );
};

const containsShortOption = (
  token: string,
  options: ReadonlySet<string>,
  precedingValueOptions: ReadonlySet<string>,
): boolean => {
  if (!token.startsWith('-') || token.startsWith('--')) {return false}

  for (const option of token.slice(1)) {
    if (options.has(option)) {return true}

    if (precedingValueOptions.has(option)) {return false}
  }

  return false;
};

/** Option tokens: everything before a `--` separator. */
const optionTokens = (args: readonly string[]): string[] => {
  const end = args.indexOf('--');

  return 0 > end ? [ ...args ] : args.slice(0, end);
};

const longOptionValues = (args: readonly string[], options: ReadonlySet<string>): string[] => {
  const tokens = optionTokens(args);
  const values: string[] = [];

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] as string;
    const [ , separator, attached ] = partition(token, '=');

    if (![ ...options ].some(option => matchesLongOption(token, option))) {continue}

    if ('' !== separator && '' !== attached) {
      values.push(attached);
    } else if ('' === separator && index + 1 < tokens.length) {
      values.push(tokens[index + 1] as string);
    }
  }

  return values;
};

const shortOptionValues = (
  args: readonly string[],
  options: ReadonlySet<string>,
  precedingValueOptions: ReadonlySet<string>,
): string[] => {
  const tokens = optionTokens(args);
  const values: string[] = [];

  for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex++) {
    const token = tokens[tokenIndex] as string;

    if (!token.startsWith('-') || token.startsWith('--')) {continue}
    const chars = [ ...token.slice(1) ];

    for (let optionIndex = 0; optionIndex < chars.length; optionIndex++) {
      const option = chars[optionIndex] as string;

      if (options.has(option)) {
        const attached = token.slice(optionIndex + 2);

        if ('' !== attached) {
          values.push(attached);
        } else if (tokenIndex + 1 < tokens.length) {
          values.push(tokens[tokenIndex + 1] as string);
        }
        break;
      }

      if (precedingValueOptions.has(option)) {break}
    }
  }

  return values;
};

const sortPolicy = (args: readonly string[]): ShellCommandPolicy => {
  const options = optionTokens(args);
  const sideEffectingLong = new Set([
    '--compress-program',
    '--files0-from',
    '--output',
    '--temporary-directory',
  ]);
  const requiresApproval = options.some(
    token =>
      [ ...sideEffectingLong ].some(option => matchesLongOption(token, option)) ||
      containsShortOption(token, new Set([ 'o', 'T' ]), new Set([ 'k', 'S', 't' ])),
  );

  return policy({
    requiresApproval,
    optionPathValues: longOptionValues(args, new Set([ '--random-source' ])),
  });
};

const sedPolicy = (args: readonly string[]): ShellCommandPolicy => {
  // In-place edits are writes: -i with or without an attached backup suffix,
  // and the GNU long form --in-place[=SUFFIX]. -e and -f take a value (script
  // text or script file), so a letter after them belongs to that value.
  const options = optionTokens(args);
  const requiresApproval = options.some(
    token =>
      matchesLongOption(token, '--in-place') ||
      containsShortOption(token, new Set([ 'i' ]), new Set([ 'e', 'f' ])),
  );

  return policy({ requiresApproval });
};

const grepPolicy = (args: readonly string[]): ShellCommandPolicy =>
  policy({
    optionPathValues: [
      ...longOptionValues(args, new Set([ '--exclude-from', '--file' ])),
      ...shortOptionValues(args, new Set([ 'f' ]), new Set([ 'A', 'B', 'C', 'D', 'd', 'e', 'm' ])),
    ],
  });

const filePolicy = (args: readonly string[]): ShellCommandPolicy => {
  const options = optionTokens(args);
  const filesFrom = [
    ...longOptionValues(args, new Set([ '--files-from' ])),
    ...shortOptionValues(args, new Set([ 'f' ]), new Set([ 'e', 'F', 'P' ])),
  ];
  const magicFiles = [
    ...longOptionValues(args, new Set([ '--magic-file' ])),
    ...shortOptionValues(args, new Set([ 'm' ]), new Set([ 'e', 'F', 'P' ])),
  ];
  const requiresApproval = options.some(
    token =>
      [ '--compile', '--files-from', '--uncompress', '--uncompress-noreport' ].some(option =>
        matchesLongOption(token, option),
      ) ||
      containsShortOption(token, new Set([ 'C', 'f', 'z', 'Z' ]), new Set([ 'e', 'F', 'm', 'P' ])),
  );

  return policy({
    requiresApproval,
    optionPathValues: [ ...filesFrom, ...magicFiles.flatMap(value => value.split(':')) ],
  });
};

const files0FromPolicy = (args: readonly string[]): ShellCommandPolicy => {
  const values = longOptionValues(args, new Set([ '--files0-from' ]));

  return policy({
    requiresApproval: optionTokens(args).some(token => matchesLongOption(token, '--files0-from')),
    optionPathValues: values,
  });
};

const duPolicy = (args: readonly string[]): ShellCommandPolicy => {
  const files0From = longOptionValues(args, new Set([ '--files0-from' ]));
  const excludeFrom = [
    ...longOptionValues(args, new Set([ '--exclude-from' ])),
    ...shortOptionValues(args, new Set([ 'X' ]), new Set([ 'B', 'd', 't' ])),
  ];

  return policy({
    requiresApproval: optionTokens(args).some(token => matchesLongOption(token, '--files0-from')),
    optionPathValues: [ ...files0From, ...excludeFrom ],
  });
};

// BSD's positional date setter uses [[[[[cc]yy]mm]dd]HH]MM[.ss]: the component
// lengths are the even numbers from 2 up, built here so no literal is magic.
const BSD_DATE_PARTS = 6;
const BSD_DATE_COMPONENT_LENGTHS = new Set(
  Array.from({ length: BSD_DATE_PARTS }, (_, i) => 2 * (i + 1)),
);
const BSD_DATE_SECONDS_LENGTH = 2;

/** Return -j seen, -f seen, and whether the next argument is consumed. */
const dateShortOptionState = (token: string): [boolean, boolean, boolean] => {
  let hasNoSet = false;
  let hasInputFormat = false;
  const valueOptions = new Set([ 'd', 'f', 'r', 'v', 'z' ]);
  const chars = [ ...token.slice(1) ];

  for (let index = 0; index < chars.length; index++) {
    const option = chars[index] as string;
    hasNoSet = hasNoSet || 'j' === option;
    hasInputFormat = hasInputFormat || 'f' === option;

    if ('I' === option) {break}

    if (valueOptions.has(option)) {return [ hasNoSet, hasInputFormat, index + 2 === token.length ]}
  }

  return [ hasNoSet, hasInputFormat, false ];
};

const matchesBsdDateSettingOperand = (value: string): boolean => {
  const [ datePart, separator, seconds ] = partition(value, '.');

  return (
    isDigit(datePart) &&
    BSD_DATE_COMPONENT_LENGTHS.has(datePart.length) &&
    ('' === separator || (BSD_DATE_SECONDS_LENGTH === seconds.length && isDigit(seconds)))
  );
};

/**
 * Detect BSD date's positional clock-setting forms. GNU date has no valid
 * non-option operand other than an output format, so applying this grammar on
 * every platform only turns invalid GNU invocations into approval prompts.
 */
const dateHasSettingOperand = (args: readonly string[]): boolean => {
  const [ hasNoSet, hasInputFormat, positional, tail ] = dateOptionsScan(args);
  positional.push(...args.slice(tail).filter(token => !token.startsWith('+')));

  if (hasNoSet || 0 === positional.length) {return false}

  if (hasInputFormat) {return true}

  return positional.some(matchesBsdDateSettingOperand);
};

/**
 * Scan date's option tokens: -j seen, -f seen, positionals, and the stop index
 * just past a `--`.
 */
const dateOptionsScan = (args: readonly string[]): [boolean, boolean, string[], number] => {
  let hasNoSet = false;
  let hasInputFormat = false;
  const positional: string[] = [];
  let skipNext = false;
  const longValueOptions = new Set([ '--date', '--file', '--reference', '--rfc-3339' ]);

  for (let index = 0; index < args.length; index++) {
    const token = args[index] as string;

    if (skipNext) {
      skipNext = false;
      continue;
    }

    if ('--' === token) {return [ hasNoSet, hasInputFormat, positional, index + 1 ]}

    if (token.startsWith('+')) {continue}

    if (token.startsWith('--')) {
      const [ option, separator ] = partition(token, '=');

      if ('' === separator && longValueOptions.has(option)) {skipNext = true}
      continue;
    }

    if (token.startsWith('-') && '-' !== token) {
      const [ tokenNoSet, tokenInputFormat, next ] = dateShortOptionState(token);
      hasNoSet = hasNoSet || tokenNoSet;
      hasInputFormat = hasInputFormat || tokenInputFormat;
      skipNext = next;
      continue;
    }
    positional.push(token);
  }

  return [ hasNoSet, hasInputFormat, positional, args.length ];
};

const datePolicy = (args: readonly string[]): ShellCommandPolicy => {
  // --set/-s writes the system clock. -I takes an optional attached value, so
  // it terminates a short cluster and keeps `date -Iseconds` out of the -s match.
  const requiresApproval =
    dateHasSettingOperand(args) ||
    optionTokens(args).some(
      token =>
        matchesLongOption(token, '--set') ||
        containsShortOption(token, new Set([ 's' ]), new Set([ 'd', 'f', 'I', 'r' ])),
    );

  return policy({
    requiresApproval,
    optionPathValues: [
      ...longOptionValues(args, new Set([ '--file' ])),
      ...shortOptionValues(args, new Set([ 'f' ]), new Set([ 'd', 's' ])),
    ],
  });
};

const diffPolicy = (args: readonly string[]): ShellCommandPolicy =>
  policy({
    optionPathValues: [
      ...longOptionValues(args, new Set([ '--exclude-from', '--from-file', '--to-file' ])),
      ...shortOptionValues(
        args,
        new Set([ 'X' ]),
        new Set([ 'C', 'D', 'F', 'I', 'L', 'S', 'U', 'W', 'x' ]),
      ),
    ],
  });

const findPolicy = (args: readonly string[]): ShellCommandPolicy => {
  const sideEffectingPredicates = new Set([
    '-delete', '-exec', '-execdir', '-fls', '-fprint', '-fprintf', '-fprint0', '-ok', '-okdir',
  ]);

  return policy({
    requiresApproval: optionTokens(args).some(
      token => sideEffectingPredicates.has(token) || '-files0-from' === token,
    ),
  });
};

const checksumPolicy = (args: readonly string[]): ShellCommandPolicy =>
  policy({
    requiresApproval: optionTokens(args).some(
      token =>
        matchesLongOption(token, '--check') ||
        containsShortOption(token, new Set([ 'c' ]), new Set([ 'a' ])),
    ),
  });

const LESS_LONG_VALUE_OPTIONS = new Set([
  '--autosave', '--buffers', '--cmd', '--color', '--emouse', '--end-prompt',
  '--jump-target', '--lesskey-content', '--lesskey-context', '--lesskey-file',
  '--lesskey-src', '--log-file', '--max-back-scroll', '--max-forw-scroll',
  '--pattern', '--prompt', '--quotes', '--rscroll', '--shift', '--tabs', '--tag',
  '--tag-file', '--window',
]);
const LESS_APPROVAL_LONG_OPTIONS = new Set([
  '--autosave', '--cmd', '--lesskey-content', '--lesskey-context', '--lesskey-file',
  '--lesskey-src', '--log-file', '--tag', '--tag-file',
]);
const LESS_SHORT_VALUE_OPTIONS = new Set([ ...'"#DbhjkopPtTxyz' ]);
const LESS_SHORT_NUMERIC_VALUE_OPTIONS = new Set([ ...'#bhjxyz' ]);
const LESS_LONG_NUMERIC_VALUE_OPTIONS = new Set([
  '--buffers', '--header', '--jump-target', '--line-num-width', '--match-shift',
  '--max-back-scroll', '--max-forw-scroll', '--modelines', '--shift',
  '--status-col-width', '--tabs', '--wheel-lines', '--window',
]);
const LESS_LONG_STRING_VALUE_OPTIONS = new Set([
  ...LESS_LONG_VALUE_OPTIONS, '--intr', '--search-options',
]);
const LESS_APPROVAL_SHORT_OPTIONS = new Set([ 'k', 'o', 'O', 't', 'T' ]);
// less accepts `--+name` as its long reset/default spelling.
const LESS_RESET_PREFIX = '--+'.length;

const normalizeLessLongOption = (token: string): string => {
  let t = token;

  if (t.startsWith('--+')) {t = `--${ t.slice(LESS_RESET_PREFIX)}`}
  const [ option, separator, value ] = partition(t, '=');

  return option.toLowerCase() + separator + value;
};

const lessStartupRequiresApproval = (token: string): boolean => {
  const command = token.startsWith('++') ? token.slice(2) : token.slice(1);

  if ('g' === command || 'G' === command || ('' !== command && isDigit(command))) {return false}

  if (!(command.startsWith('/') || command.startsWith('?')) || !isPrintable(command)) {return true}

  return lessStringValueRequiresApproval(command.slice(1));
};

/** Check options that less resumes parsing after a numeric value. */
const lessNumericValueRequiresApproval = (value: string): boolean => {
  let index = 0;

  if (
    1 < value.length &&
    '-' === value.charAt(0) &&
    (isDigit(value.charAt(1)) || '.' === value.charAt(1))
  ) {
    index = 1;
  }
  while (
    index < value.length &&
    (isDigit(value.charAt(index)) || '.' === value.charAt(index) || ',' === value.charAt(index))
  ) {
    index += 1;
  }
  let suffix = value.slice(index);

  if ('' === suffix) {return false}

  if (!suffix.startsWith('-') && !suffix.startsWith('+')) {suffix = `-${ suffix}`}

  return lessPolicy([ suffix ]).requiresApproval;
};

/** Check the option suffix after less's attached-string `$` terminator. */
const lessStringValueRequiresApproval = (value: string): boolean => {
  const [ , separator, rawSuffix ] = partition(value, '$');

  if ('' === separator || '' === rawSuffix) {return false}
  let suffix = rawSuffix;

  if (!suffix.startsWith('-') && !suffix.startsWith('+')) {suffix = `-${ suffix}`}

  return lessPolicy([ suffix ]).requiresApproval;
};

const lessLongOptionRequiresApproval = (token: string): boolean => {
  if ([ ...LESS_APPROVAL_LONG_OPTIONS ].some(option => matchesLongOption(token, option))) {return true}
  const [ option, separator, attached ] = partition(token, '=');

  if ('' === separator) {return false}

  if ([ ...LESS_LONG_NUMERIC_VALUE_OPTIONS ].some(o => matchesLongOption(option, o))) {
    return lessNumericValueRequiresApproval(attached);
  }

  if ([ ...LESS_LONG_STRING_VALUE_OPTIONS ].some(o => matchesLongOption(option, o))) {
    return lessStringValueRequiresApproval(attached);
  }

  // New less releases may add string-valued options whose attached values
  // share the `$` terminator grammar, so fail closed on a risky resumed suffix.
  if (attached.includes('$')) {return lessStringValueRequiresApproval(attached)}

  return false;
};

/** Return whether this token requires approval and consumes the next token. */
const lessShortOptionAction = (token: string): [boolean, boolean] => {
  let index = 1;
  while (index < token.length) {
    const remainder = token.slice(index);

    if (remainder.startsWith('--')) {
      const normalized = normalizeLessLongOption(remainder);

      return [ lessLongOptionRequiresApproval(normalized), false ];
    }
    const option = token[index] as string;

    if ('$' === option) {
      index += 1;
      continue;
    }

    if ('+' === option) {return [ lessStartupRequiresApproval(remainder), false ]}

    if ('0' <= option && '9' >= option) {return [ lessNumericValueRequiresApproval(remainder), false ]}

    if (LESS_APPROVAL_SHORT_OPTIONS.has(option)) {return [ true, false ]}

    if (!LESS_SHORT_VALUE_OPTIONS.has(option)) {
      index += 1;
      continue;
    }
    const attached = token.slice(index + 1);
    const requiresApproval = LESS_SHORT_NUMERIC_VALUE_OPTIONS.has(option)
      ? '' !== attached && lessNumericValueRequiresApproval(attached)
      : '' !== attached && lessStringValueRequiresApproval(attached);

    return [ requiresApproval, '' === attached ];
  }

  return [ false, false ];
};

const lessPolicy = (args: readonly string[]): ShellCommandPolicy => {
  if (args.some(argument => !isPrintable(argument))) {return policy({ requiresApproval: true })}

  if (lessResumedSuffixRequiresApproval(args)) {return policy({ requiresApproval: true })}

  if (lessOptionTokensRequireApproval(args)) {return policy({ requiresApproval: true })}

  return policy();
};

/** Whether an argument hides an approval-worthy option after its `$` end. */
const lessResumedSuffixRequiresApproval = (args: readonly string[]): boolean => {
  for (const argument of args) {
    const [ , separator, rawResumed ] = partition(argument, '$');

    if ('' === separator) {continue}
    let resumed = rawResumed.trimStart();

    if ('' === resumed) {continue}

    if (!resumed.startsWith('-') && !resumed.startsWith('+')) {resumed = `-${ resumed}`}

    if (lessPolicy([ resumed ]).requiresApproval) {return true}
  }

  return false;
};

/** Whether one of less's option tokens hides something needing approval. */
const lessOptionTokensRequireApproval = (args: readonly string[]): boolean => {
  let skipNext = false;
  const optionTokensList: Array<[string, boolean]> = args.flatMap(argument =>
    argument
      .split(/\s+/)
      .filter(token => '' !== token)
      .map((token): [string, boolean] => [ token, '--' === argument ]),
  );

  for (const [ token, endsOptions ] of optionTokensList) {
    if (skipNext) {
      skipNext = false;
      continue;
    }

    if ('--' === token && endsOptions) {break}

    if (token.startsWith('--')) {
      const [ requiresApproval, next ] = lessLongTokenAction(token);

      if (requiresApproval) {return true}
      skipNext = next;
      continue;
    }
    const action = lessOptionTokenAction(token);

    if (null === action) {continue}

    if (action[0]) {return true}
    skipNext = action[1];
  }

  return false;
};

/**
 * Whether a long option needs approval or consumes the next token. Only exact,
 * version-stable spellings may hide the following token; an ambiguous
 * abbreviation or an option unknown to an older less release does not consume
 * its apparent value.
 */
const lessLongTokenAction = (token: string): [boolean, boolean] => {
  const normalized = normalizeLessLongOption(token);

  if (lessLongOptionRequiresApproval(normalized)) {return [ true, false ]}

  return [ false, !normalized.includes('=') && LESS_LONG_VALUE_OPTIONS.has(normalized) ];
};

/** Approval need and next-token consumption for a short or `+` startup token. */
const lessOptionTokenAction = (token: string): [boolean, boolean] | null => {
  if (token.startsWith('+')) {return [ lessStartupRequiresApproval(token), false ]}

  if (!token.startsWith('-')) {return null}

  return lessShortOptionAction(token);
};

const treePolicy = (args: readonly string[]): ShellCommandPolicy => {
  // tree uses a custom parser which resumes scanning the same cluster after
  // options such as -H/-I/-L/-P/-T/-X, so any `o` in a short cluster reaches
  // the output-file option.
  const requiresApproval = optionTokens(args).some(
    token =>
      matchesLongOption(token, '--output') ||
      (token.startsWith('-') && !token.startsWith('--') && token.slice(1).includes('o')),
  );

  return policy({
    requiresApproval,
    inspectPositionalPaths: true,
    optionPathValues: longOptionValues(args, new Set([ '--gitfile' ])),
  });
};

const gitPolicy = (args: readonly string[]): ShellCommandPolicy => {
  if (0 === args.length || ![ 'diff', 'log', 'status' ].includes(args[0] as string)) {return policy()}
  const subcommand = args[0] as string;
  const subcommandArgs = args.slice(1);
  const options = optionTokens(subcommandArgs);
  const riskyOptions = new Set([
    '--ext-diff', '--help', '--output', '--remerge-diff', '--show-signature', '--textconv',
  ]);
  let requiresApproval = options.some(token =>
    [ ...riskyOptions ].some(option => matchesLongOption(token, option)),
  );
  const diffMergeValues = new Set(
    longOptionValues(subcommandArgs, new Set([ '--diff-merges' ])).map(v => v.toLowerCase()),
  );
  requiresApproval = requiresApproval || diffMergeValues.has('r') || diffMergeValues.has('remerge');
  let optionPaths = longOptionValues(subcommandArgs, new Set([ '--pathspec-from-file' ]));

  if ('diff' === subcommand || 'log' === subcommand) {
    optionPaths = [ ...optionPaths, ...shortOptionValues(subcommandArgs, new Set([ 'O' ]), new Set()) ];
  }

  return policy({
    requiresApproval,
    inspectPositionalPaths: 'diff' === subcommand && options.includes('--no-index'),
    // Plain commands stay auto-approved for ordinary repositories; the caller
    // separately checks local Git configuration for executable helpers.
    inspectGitRepository: true,
    optionPathValues: optionPaths,
  });
};

const GIT_CONFIG_ENTRY = /^(?<key>[A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(?<value>.*))?$/;
const BOM = 0xFEFF;

/** Strip a leading byte-order mark, like Python's `lstrip("\ufeff")`. */
const stripBom = (s: string): string => (BOM === s.charCodeAt(0) ? s.slice(1) : s);
const FALSE_GIT_CONFIG_VALUES = new Set([ '', '0', 'false', 'no', 'off' ]);
const GIT_SUBCOMMAND_INDEX = 1;
const WINDOWS_EXECUTABLE_SUFFIXES = [ '.exe', '.cmd', '.bat', '.com' ];

/** The program name of a token: basename, unquoted, suffix-stripped, folded. */
const commandName = (token: string): string => {
  let name = token.replace(/^["']|["']$/g, '').replace(/\\/g, '/').split('/').pop() ?? '';
  name = name.toLowerCase();

  for (const suffix of WINDOWS_EXECUTABLE_SUFFIXES) {
    if (name.endsWith(suffix)) {return name.slice(0, -suffix.length)}
  }

  return name;
};

const isFile = (p: string): boolean => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

const isDir = (p: string): boolean => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const readText = (p: string): string | null => {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};

/** Locate repository-owned config without invoking Git. */
const gitConfigPaths = (cwd: string): string[] => {
  let dir = cwd;

  for (;;) {
    const marker = path.join(dir, '.git');

    if (isDir(marker)) {
      return [ path.join(marker, 'config'), path.join(marker, 'config.worktree') ];
    }

    if (isBareRepository(dir)) {
      return [ path.join(dir, 'config'), path.join(dir, 'config.worktree') ];
    }

    if (isFile(marker)) {return worktreeConfigPaths(dir, marker)}
    const parent = path.dirname(dir);

    if (parent === dir) {return []}
    dir = parent;
  }
};

/** Git's relaxed bare check: HEAD and config beside objects and refs. */
const isBareRepository = (directory: string): boolean =>
  isFile(path.join(directory, 'HEAD')) &&
  isFile(path.join(directory, 'config')) &&
  isDir(path.join(directory, 'objects')) &&
  isDir(path.join(directory, 'refs'));

/**
 * Config paths named by a worktree's `.git` pointer file, or none. The pointer
 * file ends the walk up the tree.
 */
const worktreeConfigPaths = (directory: string, marker: string): string[] => {
  const markerValue = readText(marker);

  if (null === markerValue) {return []}
  const [ prefix, separator, value ] = partition(markerValue.trim(), ':');

  if ('' === separator || 'gitdir' !== prefix.toLowerCase()) {return []}
  let gitDir = value.trim();

  if (gitDir.startsWith('~/')) {gitDir = path.join(os.homedir(), gitDir.slice(2))}

  if (!path.isAbsolute(gitDir)) {gitDir = path.join(directory, gitDir)}

  return [ path.join(commonGitDir(gitDir), 'config'), path.join(gitDir, 'config.worktree') ];
};

/** The repository's common directory: `commondir` names it when readable. */
const commonGitDir = (gitDir: string): string => {
  const commonValue = readText(path.join(gitDir, 'commondir'));

  if (null === commonValue) {return gitDir}
  let commonDir = commonValue.trim();

  if (!path.isAbsolute(commonDir)) {commonDir = path.join(gitDir, commonDir)}

  return commonDir;
};

/**
 * A stable identity for the repository governing `cwd`. The worktree-specific
 * Git directory is used instead of the checkout path so symlinked paths resolve
 * to the same scope while linked worktrees stay distinct.
 */
export const gitRepositoryIdentity = (cwd: string): string | null => {
  const configPaths = gitConfigPaths(cwd);

  if (0 === configPaths.length) {return null}
  const last = configPaths[configPaths.length - 1] as string;
  try {
    return fs.realpathSync(path.dirname(last));
  } catch {
    return path.resolve(path.dirname(last));
  }
};

interface GitConfigEntry {
  readonly section: string;
  readonly key: string;
  readonly value: string;
}

const gitConfigEntries = (cwd: string): GitConfigEntry[] => {
  const entries: GitConfigEntry[] = [];

  for (const configPath of gitConfigPaths(cwd)) {
    const text = readText(configPath);

    if (null === text) {continue}
    let section = '';

    for (const rawLine of text.split('\n')) {
      const line = stripBom(rawLine.trim());

      if ('' === line || line.startsWith('#') || line.startsWith(';')) {continue}

      if (line.startsWith('[') && line.includes(']')) {
        const inner = line.slice(1, line.indexOf(']'));
        const first = inner.trim().split(/\s+/)[0] ?? '';
        section = first.split('.')[0]?.toLowerCase() ?? '';
        continue;
      }
      const match = GIT_CONFIG_ENTRY.exec(line);

      if (match) {
        entries.push({
          section,
          key: (match.groups?.key ?? '').toLowerCase(),
          value: (match.groups?.value ?? 'true').trim().replace(/^"+|"+$/g, ''),
        });
      }
    }
  }

  return entries;
};

const gitValueIsActive = (value: string): boolean => !FALSE_GIT_CONFIG_VALUES.has(value.toLowerCase());

/** Whether an otherwise-benign Git reader can run repository-owned code. */
export const gitRepositoryRequiresApproval = (tokens: readonly string[], cwd: string): boolean => {
  const fullPolicy = analyzeShellCommandPolicy(tokens);

  if (!fullPolicy.inspectGitRepository || tokens.length <= GIT_SUBCOMMAND_INDEX) {return false}
  const subcommand = (tokens[GIT_SUBCOMMAND_INDEX] as string).toLowerCase();
  const entries = gitConfigEntries(cwd);

  if (
    entries.some(
      e =>
        'include' === e.section ||
        'includeif' === e.section ||
        ('core' === e.section && 'pager' === e.key && gitValueIsActive(e.value)) ||
        ('pager' === e.section && e.key === subcommand && gitValueIsActive(e.value)),
    )
  ) {
    return true;
  }

  if ('diff' === subcommand || 'status' === subcommand) {
    if (
      entries.some(
        e =>
          ('core' === e.section && 'fsmonitor' === e.key && gitValueIsActive(e.value)) ||
          ('filter' === e.section && ('clean' === e.key || 'process' === e.key) && gitValueIsActive(e.value)),
      )
    ) {
      return true;
    }
  }

  if ('diff' === subcommand || 'log' === subcommand || 'status' === subcommand) {
    if (
      entries.some(
        e =>
          'diff' === e.section &&
          ('command' === e.key || 'external' === e.key || 'textconv' === e.key) &&
          gitValueIsActive(e.value),
      )
    ) {
      return true;
    }
  }

  if ('log' === subcommand) {
    // Remerge output can invoke repository-owned merge drivers, and a verifier
    // can be activated by local options, config, or a global log.showSignature.
    return entries.some(
      e =>
        (('merge' === e.section && 'driver' === e.key) ||
          ('gpg' === e.section && 'program' === e.key)) &&
        gitValueIsActive(e.value),
    );
  }

  return false;
};

const uniqPolicy = (args: readonly string[]): ShellCommandPolicy => {
  const operandCountWithOutput = 2;

  return policy({ requiresApproval: uniqPositionalCount(args) >= operandCountWithOutput });
};

/** Count uniq's operands, skipping option tokens and the values they take. */
const uniqPositionalCount = (args: readonly string[]): number => {
  let positionalCount = 0;
  let skipNext = false;
  let optionsEnded = false;

  for (const token of args) {
    if (skipNext) {
      skipNext = false;
      continue;
    }

    if (optionsEnded) {
      positionalCount += 1;
      continue;
    }

    if ('--' === token) {
      optionsEnded = true;
      continue;
    }

    if (uniqIsOption(token)) {
      skipNext = uniqOptionTakesValue(token);
      continue;
    }
    positionalCount += 1;
  }

  return positionalCount;
};

/** Whether the token opens uniq's options: long, short or legacy `+N`. */
const uniqIsOption = (token: string): boolean => {
  if (token.startsWith('--')) {return true}

  if (token.startsWith('-')) {return '-' !== token}

  return token.startsWith('+') && isDigit(token.slice(1));
};

/**
 * Whether a uniq option token consumes the next token as its value. A short
 * cluster does so only when it ends on -f, -s or -w; a legacy `+N` and a long
 * option with an attached value never do.
 */
const uniqOptionTakesValue = (token: string): boolean => {
  if (token.startsWith('--')) {
    const [ option, separator ] = partition(token, '=');

    return '' === separator && [ '--check-chars', '--skip-chars', '--skip-fields' ].includes(option);
  }
  const chars = [ ...token.slice(1) ];

  for (let index = 0; index < chars.length; index++) {
    const option = chars[index] as string;

    if ('f' === option || 's' === option || 'w' === option) {return index + 2 === token.length}
  }

  return false;
};

const COMMAND_POLICIES: Record<string, (args: readonly string[]) => ShellCommandPolicy> = {
  date: datePolicy,
  diff: diffPolicy,
  du: duPolicy,
  file: filePolicy,
  find: findPolicy,
  git: gitPolicy,
  grep: grepPolicy,
  less: lessPolicy,
  md5sum: checksumPolicy,
  more: lessPolicy,
  sha1sum: checksumPolicy,
  sha256sum: checksumPolicy,
  shasum: checksumPolicy,
  sed: sedPolicy,
  sort: sortPolicy,
  tree: treePolicy,
  uniq: uniqPolicy,
  wc: files0FromPolicy,
};

/** Describe option semantics that are unsafe to infer from token shape alone. */
export const analyzeShellCommandPolicy = (tokens: readonly string[]): ShellCommandPolicy => {
  if (0 === tokens.length) {return policy()}
  const command = commandName(tokens[0] as string);
  const commandPolicy = COMMAND_POLICIES[command];

  return commandPolicy ? commandPolicy(tokens.slice(1)) : policy();
};

// Policies that can set requiresApproval. The rest only nominate path
// candidates. An outside one makes the call ask for the program by name, and
// that grant answers for the path too, so widening one costs nothing.
const OPTION_GATED_COMMANDS = new Set([
  'date', 'du', 'file', 'find', 'git', 'less', 'md5sum', 'more', 'sed',
  'sha1sum', 'sha256sum', 'shasum', 'sort', 'tree', 'uniq', 'wc',
]);

/** Whether the program has option rules that can demand approval. */
export const hasOptionGuardrails = (tokens: readonly string[]): boolean =>
  0 < tokens.length && OPTION_GATED_COMMANDS.has(commandName(tokens[0] as string));

/** Return operands and known option values that may name filesystem paths. */
export const pathCandidates = (
  tokens: readonly string[],
  inspectPositionalPaths: boolean,
): string[] => {
  if (0 === tokens.length) {return []}
  const commandPolicy = analyzeShellCommandPolicy(tokens);
  const candidates = [ ...commandPolicy.optionPathValues ];

  if (!inspectPositionalPaths && !commandPolicy.inspectPositionalPaths) {return candidates}
  const command = commandName(tokens[0] as string);
  let optionsEnded = false;

  for (const token of tokens.slice(1)) {
    if ('--' === token) {
      optionsEnded = true;
      continue;
    }

    if (!optionsEnded && token.startsWith('-')) {continue}

    if ('chmod' === command && token.startsWith('+')) {continue}
    candidates.push(token);
  }

  return candidates;
};
