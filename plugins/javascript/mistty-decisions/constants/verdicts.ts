/**
 * The tool's vocabulary: the kinds a line takes, the verdicts and undo
 * states it moves through, and the wording prefix of every refusal.
 */

/** The closed sets the tool and the store speak. */
export const KINDS = [ 'irreversible', 'direction' ] as const;
export const OPEN = 'open';
export const RATIFIED = 'ratified';
export const REVERSED = 'reversed';
export const UNDO_NONE = 'none';
export const UNDO_PENDING = 'pending';
export const UNDO_ASKED = 'asked';

/** The prefix of every refusal the tool returns. */
export const NOT_SAVED = 'The decision was not saved: ';

