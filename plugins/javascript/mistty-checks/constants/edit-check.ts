/**
 * The edit check's fixed recipe: the ruff rules and timeout, the python3
 * compile script, and the Regex::new scan patterns with their labels.
 */

/** The ruff rules that name undefined or redefined names. */
export const RUFF_RULES = 'F821,F811,F822,F823';

/** ruff gets this long; a repo's own .venv ruff is never run, only PATH's. */
export const RUFF_TIMEOUT_MS = 15_000;

/**
 * The python3 script that compiles stdin like the Python twin's compile():
 * on a SyntaxError it prints the line and message as JSON, so the finding
 * text is identical to the Python twin's.
 */
export const COMPILE_SCRIPT = 'import json,sys\n' +
  'try:\n' +
  '    compile(sys.stdin.read(), sys.argv[1], "exec")\n' +
  'except SyntaxError as e:\n' +
  '    sys.stdout.write(json.dumps({"lineno": e.lineno, "msg": e.msg}))\n';

/** One Regex::new-style call: a raw r"..." literal with hashes, or a plain "..." literal. */
export const REGEX_CALL = /(?:Regex|RegexBuilder|RegexSet)::new\(\s*(?:r(?<hashes>#*)"(?<raw>[\s\S]*?)"\k<hashes>|"(?<plain>(?:[^"\\]|\\.)*)")/gd;

/** Syntax the regex crate rejects at run time, with the label the finding carries. */
export const UNSUPPORTED: readonly [RegExp, string][] = [
  [ /\(\?[=!]/g, 'lookahead' ],
  [ /\(\?<[=!]/g, 'lookbehind' ],
  [ /\(\?>/g, 'atomic group' ],
  [ /\\[1-9]/g, 'backreference' ],
  [ /\\k</g, 'named backreference' ],
  [ /(?<!\\)[*+?}]\+/g, 'possessive quantifier' ],
];
