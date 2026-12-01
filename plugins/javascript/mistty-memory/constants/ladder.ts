/**
 * The dedup ladder's data: the Jaccard thresholds, the word-count floor and
 * the word tables that flip a meaning.
 */

/** The Jaccard a close record must reach to be a resighting. */
export const RESIGHTING_JACCARD = 0.9;

/** The Jaccard a close record must reach to be contested. */
export const CONTESTED_JACCARD = 0.7;

/** The word count a statement needs for tier three to run. */
export const MIN_WORDS = 4;

// A word only one side has that flips the meaning. The lone "t" is what
// normalize leaves of "don't".
/** The words whose absence on one side flips a meaning. */
export const NEGATIONS = new Set([ 'not', 'never', 'no', 'none', 'nor', 'without', 'cannot', 't', 'always' ]);

/** The number words a numeric flip matches, spelled out. */
export const NUMBER_WORDS = new Set(
  ('zero one two three four five six seven eight nine ten eleven twelve ' +
    'thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty ' +
    'thirty forty fifty sixty seventy eighty ninety hundred thousand').split(' '),
);
