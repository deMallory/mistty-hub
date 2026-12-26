/**
 * The turn checks' bounds: the retry budget Vibe gives the turn, and how long
 * a session's record file stays before the next write prunes it.
 */

const DAYS_UNTIL_STALE = 30;
const HOURS_PER_DAY = 24;
const SECONDS_PER_HOUR = 3600;

/** Vibe allows 3 retries per turn across every post_agent and post_llm hook; two leaves one for others. */
export const MAX_RETRIES = 2;

/** Files untouched for this long are dropped on the next write: one file per session would grow forever. */
export const STALE_SECONDS = DAYS_UNTIL_STALE * HOURS_PER_DAY * SECONDS_PER_HOUR;

/** State folder mode: only the user can list or enter it. */
export const STATE_DIR_MODE = 0o700;

/** Record file mode: only the user can read the claims inside. */
export const STATE_FILE_MODE = 0o600;
