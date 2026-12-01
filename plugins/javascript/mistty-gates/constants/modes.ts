/**
 * The mode and gate vocabulary as data: the closed sets the store and the
 * CLI parse against, and the table of the gates each mode waits on.
 */

import type { Mode } from '../types/gate-state.ts';

/** Every mode, in the order the Python twin lists them. */
export const MODES: readonly Mode[] = [ 'work', 'debug', 'investigate', 'review', 'conversation', 'patch', 'dev' ];

/** The mode a session starts in when the folder has no state file at all. */
export const DEFAULT_MODE: Mode = 'work';

/** Aliases the CLI accepts, mapped onto the closed set. */
export const ALIASES: Record<string, Mode> = { god: 'dev' };

/** The named gates a mode can wait on. */
export const GATES: readonly string[] = [ 'plan', 'tests', 'root-cause', 'write' ];

/** The gates each mode waits on. */
export const MODE_GATES: Record<Mode, readonly string[]> = {
  work: [ 'plan', 'tests' ],
  debug: [ 'root-cause' ],
  investigate: [ 'write' ],
  review: [],
  conversation: [],
  patch: [],
  dev: [],
};
