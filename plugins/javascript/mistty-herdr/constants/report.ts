/**
 * The fixed values of every herdr call: the source and agent names, the call
 * bound and the session id shapes a resume argument may carry.
 */

/** The source name herdr expects on every call. */
export const SOURCE = 'mistty';

/** The agent name herdr expects on every call. */
export const AGENT = 'vibe';

/** The herdr call never gets more than this, so a hung pane cannot stall a turn. */
export const REPORT_TIMEOUT_MS = 3000;

/** herdr rejects resume argv holding apostrophes or control characters. */
export const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/;
