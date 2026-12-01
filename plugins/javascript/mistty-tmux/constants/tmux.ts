/**
 * The fixed bounds of the tmux integration: the call timeout and the session
 * id shapes a resume argument may carry.
 */

/** The longest a tmux call may run, so a hung server never stalls a turn. */
export const TMUX_TIMEOUT_MS = 3000;

/** The session id shapes a resume argument may carry: letters, digits, dot, underscore, hyphen. */
export const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/;
