/**
 * The hook event, parsed once at the boundary, so downstream code never
 * touches the raw object.
 */

/** The tmux hook event: every field narrowed, nothing raw left. */
export interface Event {
  name: string | null;
  session_id: string | null;
  is_root: boolean;
  notification_type: string | null;
  reason: string | null;
}
