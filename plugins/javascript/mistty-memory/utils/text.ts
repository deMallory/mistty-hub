/**
 * Statement text into words, and word sets into scores: the folding and
 * similarity the dedup ladder and the recall ranking share.
 */

/** Lower-cased words of a statement: case, punctuation and whitespace folded. */
export const normalize = (statement: string): string =>
  statement.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';

/** The whitespace Python's str.split() folds: Unicode whitespace plus 0x1c-0x1f, no BOM. */
const PY_WHITESPACE = /[\t\n\v\f\r \x1c-\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;

/** Lower-cased statement with each whitespace run folded to one space, matching Python's str.split(). */
export const whitespaceFold = (statement: string): string =>
  statement.toLowerCase().split(PY_WHITESPACE).filter(part => '' !== part).join(' ');

/** Code-point length, the way Python's len() counts a string, not UTF-16 code units. */
export const textLength = (text: string): number => Array.from(text).length;

/** The distinct words of a statement. */
export const words = (statement: string): Set<string> => new Set(normalize(statement).split(' ').filter(w => '' !== w));

/** The Jaccard of two word sets. */
export const jaccard = (left: Set<string>, right: Set<string>): number => {
  if (0 === left.size || 0 === right.size) {
    return 0;
  }

  let shared = 0;

  for (const word of left) {
    if (right.has(word)) {
      shared += 1;
    }
  }

  return shared / (left.size + right.size - shared);
};
