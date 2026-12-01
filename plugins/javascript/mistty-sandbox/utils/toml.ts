/**
 * The TOML subset the config file speaks, parsed by hand like the Python
 * twin's tomllib failure mode: anything this parser cannot read throws, and
 * the caller keeps the wrap off.
 */

const UNICODE_ESCAPE_DIGITS = 4;
const LONG_UNICODE_ESCAPE_DIGITS = 8;

/** Removes # comments, keeping the ones inside basic strings. */
const stripComments = (text: string): string => {
  let out = '';
  let inString = false;

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index] as string;

    if (inString) {
      out += ch;

      if ('\\' === ch && index + 1 < text.length) {
        out += text[index + 1] as string;
        index += 1;
      } else if ('"' === ch) {
        inString = false;
      }
      continue;
    }

    if ('"' === ch) {
      inString = true;
      out += ch;
      continue;
    }

    if ('#' === ch) {
      const newline = text.indexOf('\n', index);

      index = 0 > newline ? text.length : newline;
      continue;
    }
    out += ch;
  }

  return out;
};

/** Splits into statements at newlines that close every open bracket. */
const splitStatements = (text: string): string[] => {
  const statements: string[] = [];
  let current = '';
  let depth = 0;
  let inString = false;

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index] as string;

    if (inString) {
      current += ch;

      if ('\\' === ch && index + 1 < text.length) {
        current += text[index + 1] as string;
        index += 1;
      } else if ('"' === ch) {
        inString = false;
      }
      continue;
    }

    if ('"' === ch) {
      inString = true;
      current += ch;
      continue;
    }

    if ('[' === ch) {
      depth += 1;
    } else if (']' === ch) {
      depth -= 1;
    }

    if ('\n' === ch && 0 === depth) {
      statements.push(current);
      current = '';
      continue;
    }
    current += ch;
  }

  statements.push(current);

  return statements.map(s => s.trim()).filter(s => '' !== s);
};

/** Parses one TOML value: boolean, basic string, number or array. Throws otherwise. */
const parseValue = (text: string): unknown => {
  if ('true' === text) {
    return true;
  }

  if ('false' === text) {
    return false;
  }

  if (text.startsWith('"')) {
    return parseBasicString(text);
  }

  if (text.startsWith('[')) {
    return parseArray(text);
  }

  if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) {
    return Number(text);
  }

  throw new Error(`unsupported value: ${text}`);
};

/** Parses a basic string, requiring the closing quote to end the text. */
const parseBasicString = (text: string): string => {
  let out = '';
  let index = 1;

  while (index < text.length) {
    const ch = text[index] as string;

    if ('"' === ch) {
      if (index + 1 !== text.length) {
        throw new Error('trailing content after string');
      }

      return out;
    }

    if ('\\' === ch && index + 1 < text.length) {
      const esc = text[index + 1] as string;
      const escapes: Record<string, string> = {
        '"': '"', '\\': '\\', n: '\n', t: '\t', r: '\r', b: '\b', f: '\f',
      };

      if (esc in escapes) {
        out += escapes[esc] as string;
        index += 2;
        continue;
      }

      if ('u' === esc || 'U' === esc) {
        const width = 'u' === esc ? UNICODE_ESCAPE_DIGITS : LONG_UNICODE_ESCAPE_DIGITS;
        const hex = text.slice(index + 2, index + 2 + width);

        if (width !== hex.length || !/^[0-9a-fA-F]+$/.test(hex)) {
          throw new Error('bad unicode escape');
        }
        out += String.fromCodePoint(parseInt(hex, 16));
        index += 2 + width;
        continue;
      }
      throw new Error(`bad escape: \\${esc}`);
    }
    out += ch;
    index += 1;
  }
  throw new Error('unterminated string');
};

/** Parses an array of values, allowing a trailing comma. */
const parseArray = (text: string): unknown[] => {
  if (!text.endsWith(']')) {
    throw new Error('unterminated array');
  }
  const inner = text.slice(1, -1);
  const items: string[] = [];
  let current = '';
  let inString = false;
  let depth = 0;

  for (let index = 0; index < inner.length; index += 1) {
    const ch = inner[index] as string;

    if (inString) {
      current += ch;

      if ('\\' === ch && index + 1 < inner.length) {
        current += inner[index + 1] as string;
        index += 1;
      } else if ('"' === ch) {
        inString = false;
      }
      continue;
    }

    if ('"' === ch) {
      inString = true;
      current += ch;
      continue;
    }

    if ('[' === ch) {
      depth += 1;
    } else if (']' === ch) {
      depth -= 1;
    }

    if (',' === ch && 0 === depth) {
      items.push(current);
      current = '';
      continue;
    }
    current += ch;
  }

  items.push(current);

  return items.map(item => item.trim()).filter(item => '' !== item).map(parseValue);
};

/**
 * Parses the config file's TOML subset: top-level `key = value` pairs whose
 * value is a boolean, a basic string, a number or an array of those, possibly
 * across lines. Anything else throws, and the caller keeps the wrap off.
 */
export const parseConfig = (text: string): Record<string, unknown> => {
  const result: Record<string, unknown> = {};

  for (const statement of splitStatements(stripComments(text))) {
    const eq = statement.indexOf('=');

    if (0 > eq) {
      throw new Error(`not a key = value line: ${statement}`);
    }
    const key = statement.slice(0, eq).trim();

    if (!/^[A-Za-z0-9_-]+$/.test(key)) {
      throw new Error(`bad key: ${key}`);
    }

    if (key in result) {
      throw new Error(`duplicate key: ${key}`);
    }
    result[key] = parseValue(statement.slice(eq + 1).trim());
  }

  return result;
};
