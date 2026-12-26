/**
 * The session journal, read for the approvals one turn asked for, ported from
 * the Python twin's lib/journal.py.
 *
 * The ask is in no hook event: the app server writes it to the session's
 * journal under `<home>/logs/session/unified/<session>/journal/`, one `.jsonl`
 * per generation. The counter reads the newest generation's tail and counts the
 * approval callbacks registered at or after the turn started, so a long session
 * pays one bounded read and never the whole journal.
 *
 * Nothing here throws. A missing store, a malformed line and an unreadable file
 * all count zero: a check that cannot see the journal must never block a turn.
 */

import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, normalize } from 'node:path';

const MS_PER_HOUR = 3600000;

/** The tail a count reads. A turn writes far less than this. */
export const TAIL_BYTES = 1024 * 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** One user's home from the passwd file, or null when the login is unknown. */
const userHome = (login: string): string | null => {
  try {
    for (const line of readFileSync('/etc/passwd', 'utf8').split('\n')) {
      const fields = line.split(':');

      if (fields[0] === login && 6 <= fields.length && '' !== fields[5]) {
        return fields[5];
      }
    }
  } catch {
    // No passwd file: the login cannot be resolved.
  }

  return null;
};

/** Expands a leading tilde like Path.expanduser. */
const expanduser = (value: string): string => {
  if (!value.startsWith('~')) {
    return value;
  }

  if ('~' === value) {
    return homedir();
  }

  if (value.startsWith('~/')) {
    return join(homedir(), value.slice(2));
  }
  const slash = value.indexOf('/');
  const login = value.slice(1, -1 === slash ? undefined : slash);
  const home = userHome(login);

  if (null === home) {
    throw new Error('Could not determine home directory.');
  }

  return -1 === slash ? home : join(home, value.slice(slash + 1));
};

/**
 * The home PLUGIN_DATA sits under, or null when it cannot be seen. PLUGIN_DATA
 * is <home>/logs/.../data/<session>/<plugin>, a convention of Vibe 3.1.4 rather
 * than a contract, so the walk takes the closest "logs" folder's parent.
 */
const recoveredHome = (pluginData: string | undefined): string | null => {
  if (!pluginData) {
    return null;
  }
  const path = normalize(expanduser(pluginData));
  const parts = path.split('/');
  const logs = parts.lastIndexOf('logs');

  if (0 > logs) {
    return null;
  }

  if (0 === logs) {
    return '.';
  }

  return parts.slice(0, logs).join('/') || '/';
};

/** The Vibe home a run belongs to: VIBE_HOME, else PLUGIN_DATA's home, else ~/.vibe. */
export const vibeHome = (value: string | undefined, pluginData?: string): string => {
  if (value) {
    return expanduser(value);
  }

  return recoveredHome(pluginData) ?? join(homedir(), '.vibe');
};

/** One session id as a single folder name: every other char becomes `_`. */
export const safeToken = (value: string): string => value.replace(/[^A-Za-z0-9_.-]/g, '_') || 'session';

/** The journal folder of one session. */
export const journalFolder = (home: string, sessionId: string): string =>
  join(home, 'logs', 'session', 'unified', safeToken(sessionId), 'journal');

/** Every journal file, newest first; the names are zero-padded and sort as written. */
export const generations = (folder: string): string[] => {
  try {
    return readdirSync(folder)
      .filter(name => name.endsWith('.jsonl'))
      .sort()
      .reverse()
      .map(name => join(folder, name));
  } catch {
    return [];
  }
};

/** The last `limit` bytes of the file; its first line may be partial. */
export const tailText = (path: string, limit = TAIL_BYTES): string => {
  let fd: number | null = null;

  try {
    fd = openSync(path, 'r');
    const size = statSync(path).size;
    const length = Math.min(size, limit);
    const buffer = Buffer.alloc(length);

    readSync(fd, buffer, 0, length, Math.max(0, size - length));

    return buffer.toString('utf8');
  } catch {
    return '';
  } finally {
    if (null !== fd) {
      try {
        closeSync(fd);
      } catch {
        // A handle that will not close changes nothing here.
      }
    }
  }
};

/** When one journal line registered an approval callback, or null for any other line. */
export const approvalCreatedAt = (line: string): number | null => {
  let entry: unknown;

  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }

  if (!isRecord(entry) || 'callback_registered' !== entry.type) {
    return null;
  }
  const payload = entry.payload;

  if (!isRecord(payload) || 'approval' !== payload.kind) {
    return null;
  }
  const routing = payload.routing;

  if (!isRecord(routing) || 'number' !== typeof routing.createdAt) {
    return null;
  }

  return routing.createdAt;
};

/**
 * How many approvals the session registered since the turn started.
 *
 * Generations are read newest first and the first one holding approval lines
 * is the one counted. A session that just opened a generation has an empty
 * newest file beside the tail of the turn that just ran, so a newest-only read
 * counts zero on exactly the long sessions C-26 measures.
 */
export const asksSince = (home: string, sessionId: string, startedAtMs: number | null): number => {
  if (null === startedAtMs) {
    return 0;
  }

  for (const path of generations(journalFolder(home, sessionId))) {
    const created = tailText(path)
      .split('\n')
      .map(line => approvalCreatedAt(line))
      .filter((at): at is number => null !== at);

    if (0 < created.length) {
      return created.filter(at => at >= startedAtMs).length;
    }
  }

  return 0;
};

/** Asks per active hour over the window the journal bounds give, 0 for no window. */
export const askRate = (asks: number, windowMs: number): number =>
  0 >= windowMs ? 0 : (asks * MS_PER_HOUR) / windowMs;
