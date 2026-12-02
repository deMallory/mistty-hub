/**
 * The store's names and bounds: the two file names beside the stores, and
 * the limits that keep a log and the CLI's view readable.
 */

/** The store file, the child-to-root map and the recorded session, beside the stores. */
export const STORE_NAME = 'decisions.json';
export const ROOTS_NAME = 'roots.json';
export const SESSION_NAME = 'session-id';

/** Bounds the log and the CLI's view. */
export const MAX_LINES = 200;
export const SUMMARY_MAX = 120;
export const FIELD_MAX = 200;
export const EVIDENCE_MAX = 3;
export const VIEW_OPEN_MAX = 50;
export const VIEW_SETTLED_MAX = 20;

