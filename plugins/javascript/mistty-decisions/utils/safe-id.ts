/**
 * The folder-name transform every store path runs on a session id.
 */

/** A session id made safe as a folder name. */
export const safeId = (sessionId: string): string =>
  Array.from(sessionId).map(c => /[\p{L}\p{N}]/u.test(c) || '-_.'.includes(c) ? c : '_').join('');

