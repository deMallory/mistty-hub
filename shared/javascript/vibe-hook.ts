/**
 * Read a Vibe hook event from stdin and write the hook reply to stdout. Node
 * builtins only.
 *
 * Each plugin gets a copy of this file under _shared/ at build time. A hook runs
 * with its working directory set to the plugin's pinned, read-only copy, so the
 * project folder comes from the event's `cwd` field, never process.cwd().
 */

/** A hook event at the boundary: an untyped object until the guard module narrows it. */
export type RawEvent = Record<string, unknown>;

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** Parses stdin text into an event: empty, invalid or non-object input becomes {}. */
export const parseEvent = (text: string): RawEvent => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text || '{}');
  } catch {
    return {};
  }

  return isRecord(parsed) ? parsed : {};
};

/** Reads all of stdin as text, chunk by chunk: a sync read can crash on an async pipe. */
const readStdin = async (): Promise<string> => {
  let text = '';

  for await (const chunk of process.stdin) {
    text += String(chunk);
  }

  return text;
};

/** The event Vibe wrote to stdin, narrowed by parseEvent. */
export const readEvent = async (): Promise<RawEvent> => parseEvent(await readStdin());

/** The project folder from the event's `cwd`, or null when the event has none. */
export const projectDir = (event: RawEvent): string | null => {
  const cwd = event.cwd;

  return 'string' === typeof cwd && '' !== cwd ? cwd : null;
};

/** Set only in a subagent's session: agent_name is the same for both. */
export const parentSessionId = (event: RawEvent): string | null => {
  const parent = event.parent_session_id;

  return 'string' === typeof parent && '' !== parent ? parent : null;
};

/** `write_file` for `file_system.write_file`: Vibe sends the qualified name. */
export const leafToolName = (event: RawEvent): string | null => {
  const name = event.tool_name;

  if ('string' !== typeof name || '' === name) {
    return null;
  }

  return name.split('.').at(-1) ?? null;
};

/** Writes the one reply object to stdout. Stdout is the reply channel; logs go to stderr. */
export const writeReply = (payload: unknown): void => {
  process.stdout.write(JSON.stringify(payload));
};
