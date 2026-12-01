/**
 * Statement text into words, and word sets into scores: the folding and
 * similarity the dedup ladder and the recall ranking share.
 */

/** Lower-cased words of a statement: case, punctuation and whitespace folded. */
export const normalize = (statement: string): string =>
  statement.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';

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
