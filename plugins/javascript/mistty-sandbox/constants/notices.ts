/**
 * The wording the wrap prints when it cannot sandbox a command: every model
 * facing an unsandboxed run reads one of these.
 */

/** Windows ships no shell sandbox, so the command ran bare. */
export const WINDOWS_NOTICE = 'Windows has no shell sandbox; the command ran unsandboxed';

/** macOS without sandbox-exec runs the command bare and says so. */
export const MISSING_SEATBELT = 'sandbox-exec is not installed; the command ran unsandboxed';

/** Linux without bwrap runs the command bare and says so. */
export const MISSING_BWRAP = 'bwrap is not installed; the command ran unsandboxed';

/** A platform the wrap knows no sandbox for runs the command bare and says so. */
export const OTHER_PLATFORM = 'this platform has no shell sandbox; the command ran unsandboxed';

/** The notice on every wrapped command: writes limited to the worktree. */
export const SANDBOXED_NOTICE = 'sandboxed: writes limited to the worktree';
