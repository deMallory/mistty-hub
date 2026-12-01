/**
 * The guard: one hook event narrowed from unknown JSON, so downstream code
 * never touches the raw object.
 */

import type { Event } from '../types/event.ts';

/** True when the value is a plain JSON object. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** The string field, or null when it is missing or not a string. */
const text = (raw: Record<string, unknown>, key: string): string | null => {
  const value = raw[key];

  return 'string' === typeof value ? value : null;
};

/** Parses one hook event; input that is not an object becomes null. */
export const parseEvent = (raw: unknown): Event | null => {
  if (!isRecord(raw)) {
    return null;
  }

  return {
    name: text(raw, 'hook_event_name'),
    session_id: text(raw, 'session_id'),
    // Any truthy parent session id, whatever its type, still counts as a parent.
    is_root: !raw.parent_session_id,
    notification_type: text(raw, 'notification_type'),
    reason: text(raw, 'reason'),
  };
};
