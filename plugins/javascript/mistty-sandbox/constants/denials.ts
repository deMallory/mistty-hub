/**
 * The patterns that read a refused write or host out of the sandbox's own
 * output, so the hint can name what was denied.
 */

/** The path a sandbox-exec or a tool reports as not permitted to write. */
export const OPERATION_NOT_PERMITTED = /^(?<prog>[^:\n]+):\s*(?<path>.+):\s*Operation not permitted\s*$/m;

/** The path a tool quotes in a Permission denied line. */
export const QUOTED_PERMISSION = /cannot [^:\n]*'([^']+)': Permission denied/i;

/** The host a resolver failure names when the network is denied. */
export const HOST_DENIED = /Could not resolve host:?\s+([A-Za-z0-9._-]+)/i;
