/**
 * The herdr hook event, narrowed once at the boundary.
 */

/** The hook event, read once: every field narrowed, nothing raw left. */
export interface Event {
  name: string | null;
  sessionId: string | null;
  isRoot: boolean;
  notificationType: string | null;
  message: string | null;
  reason: string | null;
}
