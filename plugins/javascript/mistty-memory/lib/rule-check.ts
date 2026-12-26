/**
 * Rule checks: parse, validate and match a rule record's check field. Node
 * builtins only. The TypeScript twin of
 * plugins/python/mistty-memory/lib/rule_check.py: same kinds, same matchers,
 * same deny reasons, same fail-open behavior.
 *
 * A record of type rule may carry `check` = { kind, value } with kind one of
 * reply_regex, tool_pattern, path_glob. reply_regex tests the final reply of
 * a turn, tool_pattern tests the leaf tool name plus its JSON input, and
 * path_glob tests the input fields path, file_path and file with fnmatch. A
 * match means the rule broke. A rule without a check is recalled, never
 * enforced. Closed (superseded) records never enforce either.
 *
 * Two engine gaps are ported deliberately, not papered over: the haystack is
 * serialized with a sort_keys=True clone of json.dumps (pyJsonSorted below),
 * and the glob matcher reimplements fnmatchcase instead of leaning on RegExp,
 * because Python's fnmatch.translate output is not valid JavaScript.
 *
 * A rule stored by one twin is enforced by whichever twin is installed, so a
 * pattern must mean the same in both or be refused at add time: parseCheck
 * refuses any regex containing a construct whose meaning differs, with a
 * one-line reason naming the construct. At load time a stored pattern this
 * twin cannot parse or compile is skipped, never thrown.
 */

import { pyJson } from '../_shared/py-json.ts';
import { SCOPES } from '../constants/record.ts';
import type { MemoryRecord } from '../types/record.ts';
import { Store } from './memory-store.ts';

/** The kinds a check may carry. */
export const CHECK_KINDS = [ 'reply_regex', 'tool_pattern', 'path_glob' ] as const;

/** The kinds whose value is a regular expression. */
const REGEX_KINDS: readonly string[] = [ 'reply_regex', 'tool_pattern' ];

/** The tool_input fields a path_glob tests. */
const PATH_FIELDS = [ 'path', 'file_path', 'file' ];

/** Only rule records carry a check. */
const RULE_TYPE = 'rule';

/** One validated check: a plain { kind, value } pair. */
export interface RuleCheck {
  kind: string;
  value: string;
}

/** A check the plugin refuses: bad shape, bad kind, a bad regex or a non-portable one. */
export class CheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckError';
  }
}

/**
 * Constructs whose meaning differs between the Python and the JavaScript
 * regex engines, in refusal order. The lookbehinds (?<= and (?<! mean the
 * same in both and stay allowed. An empty label means the matched text is
 * the construct's name.
 */
const PORTABILITY: [RegExp, string, string?][] = [
  [ /\\A/, '\\A', '^' ],
  [ /\\Z/, '\\Z', '$' ],
  [ /\\z/, '\\z' ],
  [ /\(\?P</, '(?P<name>' ],
  [ /\(\?<[A-Za-z_]/, '(?<name>' ],
  [ /\\k</, '\\k<' ],
  [ /\\u\{/, '\\u{' ],
  // Python's \N{name} is not a JS escape; JS reads \N as a literal N.
  [ /\\N(?:\{[^}]*\})?/, '' ],
  // Python conditionals (?(id)yes|no) are not JS groups.
  [ /\(\?\(/, '(?(...' ],
  // Python re has no Unicode property escapes; JS reads \p as a literal p.
  [ /\\[pP](?:\{[^}]*\})?/, '' ],
  [ /\(\?>/, '(?>' ],
  [ /\(\?#/, '(?#' ],
  // An inline flag group such as (?i), (?i:) or (?-i:).
  [ /\(\?[A-Za-z-]+[):]/, '' ],
  // A possessive quantifier: ++ *+ ?+ }+
  [ /\+\+|\*\+|\?\+|\}\+/, '' ],
  // \d \s \w \b (and upper-case forms) are Unicode in Python re, ASCII in JS.
  [ /\\[dDsSwWbB]/, '' ],
];

/** The one-line refusal for the first construct the value contains, or null when it is portable. */
export const portabilityRefusal = (value: string): string | null => {
  for (const [ pattern, label, hint ] of PORTABILITY) {
    const match = pattern.exec(value);

    if (null !== match) {
      const name = '' === label ? match[0] : label;
      const use = undefined === hint ? '' : `; use ${hint}`;

      return `${name} means different things in the Python and JavaScript twins${use}.`;
    }
  }

  return null;
};

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** Compiled patterns, cached the way the Python twin's lru_cache caches them. */
const compiled = new Map<string, RegExp>();

/** Compiles one pattern once; an invalid pattern throws, and parseCheck refuses it. */
const compile = (value: string): RegExp => {
  const cached = compiled.get(value);

  if (undefined !== cached) {
    return cached;
  }

  const pattern = new RegExp(value);

  compiled.set(value, pattern);

  return pattern;
};

/** Validates a check and returns it as a plain { kind, value } pair. */
export const parseCheck = (check: unknown): RuleCheck => {
  if (!isRecord(check)) {
    throw new CheckError(`check is not an object: ${pyJson(check)}`);
  }

  const kind = check.kind;

  if ('string' !== typeof kind || !(CHECK_KINDS as readonly string[]).includes(kind)) {
    throw new CheckError(`check kind must be one of ${CHECK_KINDS.join(', ')}: ${pyJson(kind)}`);
  }

  const value = check.value;

  if ('string' !== typeof value || '' === value) {
    throw new CheckError(`check value must be a non-empty string: ${pyJson(value)}`);
  }

  if (REGEX_KINDS.includes(kind)) {
    const refusal = portabilityRefusal(value);

    if (null !== refusal) {
      throw new CheckError(refusal);
    }

    try {
      compile(value);
    } catch (error) {
      throw new CheckError(`check value is not a valid regex: ${pyJson(value)} (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  return { kind, value };
};

/** Orders two strings by code point, the way Python sorts dict keys with sort_keys=True. */
const byCodePoint = (left: string, right: string): number => {
  const a = Array.from(left);
  const b = Array.from(right);
  const shared = Math.min(a.length, b.length);

  for (let i = 0; i < shared; i++) {
    const leftPoint = a[i].codePointAt(0) ?? 0;
    const rightPoint = b[i].codePointAt(0) ?? 0;

    if (leftPoint !== rightPoint) {
      return leftPoint - rightPoint;
    }
  }

  return a.length - b.length;
};

/** One string the way Python's json.dumps writes it: raw non-ASCII, no U+2028 escape. */
const pyString = (value: string): string =>
  JSON.stringify(value).replace(/\\u2028/g, '\u2028').replace(/\\u2029/g, '\u2029');

/** One scalar the way Python's json.dumps writes it, default=str for the rest. */
const scalar = (value: unknown): string => {
  if ('string' === typeof value) {
    return pyString(value);
  }

  if (null === value || 'number' === typeof value || 'boolean' === typeof value) {
    return JSON.stringify(value);
  }

  return String(value);
};

/**
 * json.dumps(value, ensure_ascii=False, sort_keys=True, default=str), byte for
 * byte. pyJson alone cannot do this: it walks a plain object, and JavaScript
 * reorders integer-like keys numerically no matter the insertion order, so the
 * sorted keys are emitted directly instead of through a sorted copy.
 */
export const pyJsonSorted = (value: unknown, seen: Set<unknown> = new Set()): string => {
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new TypeError('circular reference');
    }

    seen.add(value);
    const body = value.map(item => pyJsonSorted(item, seen)).join(', ');

    seen.delete(value);

    return `[${body}]`;
  }

  if (isRecord(value)) {
    if (seen.has(value)) {
      throw new TypeError('circular reference');
    }

    seen.add(value);
    const body = Object.keys(value).sort(byCodePoint)
      .map(key => `${pyString(key)}: ${pyJsonSorted(value[key], seen)}`)
      .join(', ');

    seen.delete(value);

    return `{${body}}`;
  }

  return scalar(undefined === value ? null : value);
};

/** What tool_pattern searches: the leaf tool name, then its JSON input. */
export const toolHaystack = (leafName: string, toolInput: unknown): string => {
  let blob: string;

  try {
    blob = pyJsonSorted(toolInput);
  } catch {
    blob = String(toolInput);
  }

  return `${leafName}\n${blob}`;
};

/** reply_regex: the pattern searches the final reply. */
export const matchReply = (check: RuleCheck, reply: string): boolean => compile(check.value).test(reply);

/** tool_pattern: the pattern searches the leaf tool name plus its JSON input. */
export const matchTool = (check: RuleCheck, leafName: string, toolInput: unknown): boolean =>
  compile(check.value).test(toolHaystack(leafName, toolInput));

/** One glob char escaped for a regex outside a class, the way re.escape does. */
const escapeChar = (c: string): string => /[^a-zA-Z0-9_]/.test(c) ? `\\${c}` : c;

/** One glob class body escaped for a JS character class: \ and ] are the two that bite. */
const escapeClass = (stuff: string): string => stuff.replace(/[\\\]]/g, '\\$&');

/** The regex one glob compiles to: fnmatch.translate's (?s:...)\Z, built directly for JS. */
const globRegex = (pattern: string): RegExp => {
  const chars = Array.from(pattern);
  let out = '';

  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];

    if ('*' === c) {
      // DOTALL: * crosses / and newlines alike.
      out += '[\\s\\S]*';
    } else if ('?' === c) {
      out += '[\\s\\S]';
    } else if ('[' === c) {
      let j = i + 1;

      if (j < chars.length && '!' === chars[j]) {
        j += 1;
      }

      if (j < chars.length && ']' === chars[j]) {
        j += 1;
      }

      while (j < chars.length && ']' !== chars[j]) {
        j += 1;
      }

      if (j >= chars.length) {
        out += '\\[';
      } else {
        let stuff = chars.slice(i + 1, j).join('');

        if ('!' === stuff.charAt(0)) {
          stuff = `^${escapeClass(stuff.slice(1))}`;
        } else if ('^' === stuff.charAt(0)) {
          stuff = `\\^${escapeClass(stuff.slice(1))}`;
        } else {
          stuff = escapeClass(stuff);
        }

        out += `[${stuff}]`;
        i = j;
      }
    } else {
      out += escapeChar(c);
    }
  }

  // \Z is the absolute end; without the m flag JS ^ and $ are the absolute ends.
  return new RegExp(`^${out}$`);
};

/** fnmatchcase: case-sensitive shell glob, * crosses /, [seq] and [!seq] classes. */
export const fnmatchcase = (name: string, pattern: string): boolean => globRegex(pattern).test(name);

/** path_glob: fnmatch on the input fields path, file_path and file. */
export const matchPath = (check: RuleCheck, toolInput: unknown): boolean => {
  if (!isRecord(toolInput)) {
    return false;
  }

  const pattern = check.value;

  return PATH_FIELDS.some(field => {
    const value = toolInput[field];

    return 'string' === typeof value && fnmatchcase(value, pattern);
  });
};

/**
 * The live rule records of a folder that carry a check: (check, record) pairs,
 * repo scope first. A stored check this twin cannot parse or compile is
 * skipped (fail open), never thrown: one bad stored pattern must not silence
 * the rest.
 */
export const activeChecks = (cwd: string, root: string): [RuleCheck, MemoryRecord][] => {
  const out: [RuleCheck, MemoryRecord][] = [];

  for (const scope of SCOPES) {
    for (const record of Store.forScope(scope, cwd, root).live()) {
      if (RULE_TYPE !== record.type || undefined === record.check || null === record.check) {
        continue;
      }

      try {
        out.push([ parseCheck(record.check), record ]);
      } catch (error) {
        process.stderr.write(`skipped: ${record.key}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
  }

  return out;
};

/** The checked rules a final reply breaks. */
export const breakingReply = (cwd: string, root: string, reply: string): MemoryRecord[] =>
  activeChecks(cwd, root)
    .filter(([ check ]) => 'reply_regex' === check.kind && matchReply(check, reply))
    .map(([ , record ]) => record);

/** The checked rules a tool call breaks: tool_pattern and path_glob kinds. */
export const breakingCall = (cwd: string, root: string, leafName: string, toolInput: unknown): MemoryRecord[] => {
  const out: MemoryRecord[] = [];

  for (const [ check, record ] of activeChecks(cwd, root)) {
    if ('tool_pattern' === check.kind && matchTool(check, leafName, toolInput)) {
      out.push(record);
    } else if ('path_glob' === check.kind && matchPath(check, toolInput)) {
      out.push(record);
    }
  }

  return out;
};

/** The deny reason: every broken rule named by subject and statement. */
export const reasonFor = (records: MemoryRecord[]): string =>
  records.map(r => `broke the rule '${r.subject}': ${r.statement}`).join('; ');
