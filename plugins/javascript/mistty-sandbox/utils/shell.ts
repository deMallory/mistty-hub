/**
 * Shell word quoting, the Python shlex way: quote, join and split exactly
 * like the twin, so a wrapped command survives the shell's own parsing.
 */

const APOSTROPHE_CODE = 39;
const DOUBLE_QUOTE_CODE = 34;

/** shlex.quote's replacement for each single quote: apostrophe, dquote, apostrophe, dquote, apostrophe. */
const QUOTE_REPLACEMENT = String.fromCharCode(
  APOSTROPHE_CODE,
  DOUBLE_QUOTE_CODE,
  APOSTROPHE_CODE,
  DOUBLE_QUOTE_CODE,
  APOSTROPHE_CODE,
);

/** Quotes one word like shlex.quote. */
export const shQuote = (s: string): string => {
  if ('' === s) {
    return '\'\'';
  }

  if (!/[^a-zA-Z0-9_@%+=:,./-]/.test(s)) {
    return s;
  }

  return `'${s.replace(/'/g, QUOTE_REPLACEMENT)}'`;
};

/** Joins argv into one shell command like shlex.join. */
export const shlexJoin = (argv: readonly string[]): string => argv.map(shQuote).join(' ');

/** Splits like Python's posix shlex.split; throws on a quote that never closes. */
export const shlexSplit = (s: string): string[] => {
  const tokens: string[] = [];
  let current = '';
  let has = false;
  let index = 0;

  while (index < s.length) {
    const ch = s[index] as string;

    if (' ' === ch || '\t' === ch || '\n' === ch || '\r' === ch) {
      if (has) {
        tokens.push(current);
        current = '';
        has = false;
      }
      index += 1;
      continue;
    }

    if ('\'' === ch) {
      const end = s.indexOf('\'', index + 1);

      if (0 > end) {
        throw new Error('No closing quotation');
      }
      current += s.slice(index + 1, end);
      index = end + 1;
      has = true;
      continue;
    }

    if ('"' === ch) {
      let j = index + 1;
      let closed = false;

      while (j < s.length) {
        const d = s[j] as string;

        if ('\\' === d && j + 1 < s.length && [ '"', '`', '$', '\\', '\n' ].includes(s[j + 1] as string)) {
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

      if (!closed) {
        throw new Error('No closing quotation');
      }
      index = j + 1;
      has = true;
      continue;
    }

    if ('\\' === ch) {
      if (index + 1 < s.length) {
        current += s[index + 1];
        index += 2;
      } else {
        current += ch;
        index += 1;
      }
      has = true;
      continue;
    }
    current += ch;
    index += 1;
    has = true;
  }

  if (has) {
    tokens.push(current);
  }

  return tokens;
};
