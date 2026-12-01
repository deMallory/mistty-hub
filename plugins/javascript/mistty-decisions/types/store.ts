/**
 * The store's shape, shared by the store module, the CLI and the tests:
 * one line of the log, and the store that keeps them.
 */

/** One line of the log, in the field order the store file keeps. */
export interface DecisionLine {
  id: string;
  session_id: string;
  kind: string;
  summary: string;
  created_at: string;
  evidence: string[];
  rejected: string;
  undo: string;
  author: string;
  verdict: string;
  verdict_note: string;
  verdict_at: string;
  undo_state: string;
}

/** The store: the next id and every line kept. */
export interface Store {
  next_id: number;
  lines: DecisionLine[];
}

