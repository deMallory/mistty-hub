/**
 * The pane's persisted state: what the pane last showed, keyed by pane id.
 */

/** The pane's last status, kept in a small state file keyed by pane id. */
export interface PaneState {
  status?: string;
}
