/**
 * The record's closed vocabulary: the types, scopes, statuses and subject
 * rule a record speaks, the same values the Python twin shares.
 */

/** The types a record may carry. */
export const TYPES = [ 'rule', 'preference', 'correction', 'decision', 'project_fact', 'reference' ] as const;

/** The scopes a record lives under: this repo or every repo. */
export const SCOPES = [ 'repo', 'global' ] as const;

/** The status of the living snapshot of a record. */
export const CURRENT = 'current';

/** The status of a snapshot a newer one replaced. */
export const SUPERSEDED = 'superseded';

/** The status of a record that reads close to another: both kept, neither recalled as one. */
export const CONTESTED = 'contested';

/** The ladder's verdict for a record no live record matches. */
export const NEW = 'new';

/** The ladder's verdict for a record a live record already holds. */
export const RESIGHTING = 'resighting';

/** The ladder's verdict for a record forgotten for good. */
export const CLOSED = 'closed';

/** The kebab-case slug a record's subject must be. */
export const SUBJECT = /^[a-z0-9][a-z0-9-]*$/;
