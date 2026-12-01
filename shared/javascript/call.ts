import os from 'node:os';
import path from 'node:path';

/** Truthiness matching Python's `bool`: an empty dict or list is false. */
const pythonBool = (v: unknown): boolean => {
  if (null === v || v === undefined) {return false}

  if ('object' === typeof v) {return 0 < Object.keys(v).length}

  return Boolean(v);
};

/**
 * Thrown on a path with an embedded NUL byte. Named like Python's `ValueError`
 * so a crash report prints the same class name in both twins.
 */
export class ValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValueError';
  }
}

/** Expand a leading `~` the way the Python twin's `Path.expanduser` does. */
const expandUser = (p: string): string => {
  if ('~' === p) {return os.homedir()}

  if (p.startsWith('~/')) {return path.join(os.homedir(), p.slice(2))}

  return p;
};

/**
 * Resolve a path from the event against the event's `cwd`, never the process
 * working directory. Absolute paths pass through; relative ones join onto
 * `cwd` without normalization, matching the Python twin.
 */
export const resolve = (p: string, cwd: string): string => {
  if (p.includes('\0')) {
    throw new ValueError(`embedded null byte in path: ${JSON.stringify(p)}`);
  }
  const candidate = expandUser(p);

  if (path.isAbsolute(candidate)) {return candidate}

  return cwd.endsWith('/') ? cwd + candidate : `${cwd}/${candidate}`;
};

/** One tool call as the gate reads it: the event narrowed once at the boundary. */
export interface ToolCall {
  readonly tool: string;
  readonly paths: readonly string[];
  readonly command: string | null;
  readonly cwd: string;
  readonly shellCwd: string;
  /** A custom environment or shell means the command text no longer says what runs. */
  readonly overridden: boolean;
}

/**
 * The call a pre_tool event describes, or null without a project folder.
 * Reads `file_path` then `path` from the tool input, in that order.
 */
export const readCall = (event: unknown): ToolCall | null => {
  if ('object' !== typeof event || null === event) {return null}
  const e = event as Record<string, unknown>;
  const rawCwd = e.cwd;

  if ('string' !== typeof rawCwd || '' === rawCwd) {return null}
  const cwd = rawCwd;
  const tool = e.tool_name;
  let toolInput: Record<string, unknown> = {};

  if ('object' === typeof e.tool_input && null !== e.tool_input) {
    toolInput = e.tool_input as Record<string, unknown>;
  }
  const paths: string[] = [];

  for (const key of [ 'file_path', 'path' ]) {
    const value = toolInput[key];

    if ('string' === typeof value && '' !== value.trim()) {
      paths.push(resolve(value.trim(), cwd));
    }
  }
  const command = toolInput.command;
  const shellCwdRaw = toolInput.cwd;
  const shellCwd =
    'string' === typeof shellCwdRaw && '' !== shellCwdRaw.trim()
      ? resolve(shellCwdRaw.trim(), cwd)
      : cwd;

  return {
    tool: 'string' === typeof tool ? tool : '',
    paths,
    command: 'string' === typeof command ? command : null,
    cwd,
    shellCwd,
    overridden: pythonBool(toolInput.env) || pythonBool(toolInput.shell),
  };
};
