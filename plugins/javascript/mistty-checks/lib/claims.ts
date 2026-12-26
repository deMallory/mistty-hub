/**
 * The parsers the turn check reads a final answer with, ported from the Python
 * twin's lib/claims.py.
 *
 * Pure functions over text: no event, no clock, no file, so every shape they
 * read has a row of its own in tests/checks.test.ts, and the false-positive
 * rate C-40 kills the slice on is measured on these rows.
 */

import {
  BEHAVIOUR,
  CAUSAL_CLAIM,
  DENIED_CAUSE,
  FIX_CLAIM,
  MUTATION_DIFF,
  MUTATION_GREEN,
  MUTATION_KEY,
  MUTATION_LINE,
  MUTATION_PLACEHOLDERS,
  MUTATION_RED,
  MUTATION_REVERT,
  RATIO,
  SENTENCE,
  SHA_TOKEN,
  THOUSANDS,
} from '../constants/patterns.ts';

/** One answer cites a handful of numbers and shas: the cap keeps it from filling the record. */
export const MAX_TOKENS = 200;

/** The five keys a mutation line carries, in the order the record holds them. */
export const MUTATION_KEYS = [ 'broke', 'red', 'revert', 'green', 'diff' ] as const;

/** A flagged cause is one sentence, cut here. */
export const MAX_CAUSE_CHARS = 200;

/** The values in order, each once, under the record's cap. */
const unique = (values: string[]): string[] => [ ...new Set(values) ].slice(0, MAX_TOKENS);

/** Every match of one global pattern, reset first so the last call is not resumed. */
const matches = (pattern: RegExp, text: string): RegExpExecArray[] => {
  pattern.lastIndex = 0;
  const found: RegExpExecArray[] = [];
  let match = pattern.exec(text);

  while (null !== match) {
    found.push(match);
    match = pattern.exec(text);
  }

  return found;
};

/** The ratios and thousands counts in the text, in the order they appear. */
export const numbers = (text: string): string[] => {
  const hits = [
    ...matches(RATIO, text).map(match => ({ at: match.index, value: match[1] as string })),
    ...matches(THOUSANDS, text).map(match => ({ at: match.index, value: match[1] as string })),
  ].sort((left, right) => left.at - right.at);

  return unique(hits.map(hit => hit.value));
};

/** The commit shas in the text, lower case, so a cited sha matches either case. */
export const shas = (text: string): string[] => unique(matches(SHA_TOKEN, text).map(match => match[0].toLowerCase()));

/** The numbers and the shas one final answer cites. */
export const claimed = (text: string): [string[], string[]] => [ numbers(text), shas(text) ];

/** The numbers and the shas a turn's tool input and output carried. */
export const seen = (texts: readonly string[]): [string[], string[]] => {
  const joined = texts.join('\n');

  return [ numbers(joined), shas(joined) ];
};

/** Whether the five mutation values look like evidence, not placeholders. */
const validMutation = (found: Map<string, string>): boolean => {
  const broke = found.get('broke') ?? '';

  if (2 > broke.length || MUTATION_PLACEHOLDERS.has(broke.toLowerCase()) || !/[A-Za-z0-9]/.test(broke)) {
    return false;
  }

  return (
    MUTATION_RED.test(found.get('red') ?? '') &&
    MUTATION_REVERT.test(found.get('revert') ?? '') &&
    MUTATION_GREEN.test(found.get('green') ?? '') &&
    MUTATION_DIFF.test(found.get('diff') ?? '')
  );
};

/** The five keys of one `mutation:` line with evidence, or null when invalid. */
export const mutationLine = (text: string): Record<string, string> | null => {
  const line = matches(MUTATION_LINE, text)[0];

  if (undefined === line) {
    return null;
  }
  const body = line[1] as string;
  const marks = matches(MUTATION_KEY, body);
  const found = new Map<string, string>();

  for (const [ index, mark ] of marks.entries()) {
    const stop = marks[index + 1]?.index ?? body.length;

    if (!found.has(mark[1].toLowerCase())) {
      found.set(mark[1].toLowerCase(), body.slice(mark.index + mark[0].length, stop).trim());
    }
  }

  if (MUTATION_KEYS.some(key => !found.get(key)) || !validMutation(found)) {
    return null;
  }

  return Object.fromEntries(MUTATION_KEYS.map(key => [ key, found.get(key) as string ]));
};

/** The first sentence that explains a behaviour with a cause, or null. */
export const causalClaim = (text: string): string | null => {
  for (const sentence of text.split(SENTENCE)) {
    const line = sentence.split(/\s+/).filter(part => '' !== part).join(' ');
    const cause = CAUSAL_CLAIM.exec(line);

    if (null === cause || !BEHAVIOUR.test(line)) {
      continue;
    }
    const before = line.slice(Math.max(0, cause.index - 40), cause.index);

    if (DENIED_CAUSE.test(before)) {
      continue;
    }

    return line.slice(0, MAX_CAUSE_CHARS);
  }

  return null;
};

/** Whether the answer says a fix was verified, not merely made. */
export const claimsFix = (text: string): boolean => FIX_CLAIM.test(text);
