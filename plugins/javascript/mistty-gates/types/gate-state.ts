/**
 * The state's shape shared by the store, the decision module, the crash path
 * and the CLI: the closed set of modes and the one variant a mode holds.
 */

/** The closed set of gate modes. */
export type Mode = 'work' | 'debug' | 'investigate' | 'review' | 'conversation' | 'patch' | 'dev';

/** One state variant: the mode names it, the fields it carries. */
export type GateVariant =
  | { mode: 'work'; approved: string[] }
  | { mode: 'debug'; approved: string[]; rootCause: string }
  | { mode: 'investigate'; approved: string[] }
  | { mode: 'review' }
  | { mode: 'conversation' }
  | { mode: 'patch' }
  | { mode: 'dev' };

/** A project's state: its real path and the one variant its mode holds. */
export interface GateState {
  project: string;
  gate: GateVariant;
}
