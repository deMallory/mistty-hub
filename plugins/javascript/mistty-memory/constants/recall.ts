/**
 * The recall ranking's data: the caps, the header wording and the BM25
 * constants, plus the words no record is ranked on.
 */

/** The most records one recall may add. */
export const RECALL_CAP = 8;

/** The most characters the context block may hold. */
export const RECALL_CHAR_BUDGET = 6000;

/** The first line of the context block, sent verbatim. */
export const RECALL_HEADER = 'Records from Mistty memory that match this message, best match first:';

/** BM25's k1 constant: term saturation. */
export const BM25_K1 = 1.2;

/** BM25's b constant: length normalization. */
export const BM25_B = 0.75;

// Recall ranks on content words only: "the" in a prompt matches every record.
/** The words a prompt is not ranked on. */
export const STOPWORDS = new Set(
  ('a an and are as at be but by can do does for from has have how i if in ' +
    'into is it its me my of on or our so that the their them then there these ' +
    'this to us was we what when where which who why will with you your').split(' '),
);
