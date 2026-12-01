/**
 * The guard module: the hook event narrowed once at the boundary, so
 * downstream code never touches the raw object.
 */

import type { RawEvent } from '../_shared/vibe-hook.ts';
import type { Event } from '../types/event.ts';

/** The string field at key, or null when the event holds another type there. */
const text = (raw: RawEvent, key: string): string | null => {
  const value = raw[key];

  return 'string' === typeof value ? value : null;
};

/** Narrows the raw event to an Event; an empty event narrows to all-null fields. */
export const parseEvent = (raw: RawEvent): Event => ({
  name: text(raw, 'hook_event_name'),
  sessionId: text(raw, 'session_id'),
  // Any truthy parent session id, whatever its type, still counts as a parent.
  isRoot: !raw.parent_session_id,
  notificationType: text(raw, 'notification_type'),
  message: text(raw, 'message'),
  reason: text(raw, 'reason'),
});
