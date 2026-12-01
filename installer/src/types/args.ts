/**
 * The argument contract shared by the parser, the add command and the entry.
 */

/** The language twin an install copies. */
export type Lang = 'python' | 'javascript';

/** One parsed command line for `mistty-hub add`. */
export interface AddArgs {
  readonly target: string;
  readonly lang: Lang;
  readonly agent: string;
  readonly source: string | null;
}
