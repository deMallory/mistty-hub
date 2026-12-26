/**
 * The check an edit leaves behind, ported from the Python twin's
 * hooks/check_edit.py: Python files get compiled (through python3, the same
 * interpreter the Python twin runs on) and, when ruff is on the PATH, linted
 * for names that do not resolve; Rust files get their Regex::new literals
 * scanned for syntax the regex crate rejects at run time.
 *
 * A finding goes back as additional_context, appended to the tool result
 * only the model reads. The hook always exits 0: a broken check never
 * blocks a tool.
 */

import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { COMPILE_SCRIPT, REGEX_CALL, RUFF_RULES, RUFF_TIMEOUT_MS, UNSUPPORTED } from '../constants/edit-check.ts';
import { pySuffix } from '../utils/py-suffix.ts';

/** System interpreters to try when a restricted PATH hides python3. */
const PYTHON_FALLBACKS = [ '/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3' ];

/** The side-effecting steps the check calls, injectable so tests pass fakes. */
export interface EditCheckDeps {
  isFile: (path: string) => boolean;
  readText: (path: string) => string;
  which: (name: string) => string | null;
  run: (argv: readonly string[], options: { input?: string; timeoutMs?: number }) => RunResult;
}

/** The outcome of one spawned program: stdout, and whether it failed or timed out. */
export interface RunResult {
  readonly stdout: string;
  readonly status: number | null;
  readonly failed: boolean;
}

/**
 * The real collaborators: node:fs and child_process wrappers. The PATH to
 * scan is passed in, read once by the entry, never mid-decision.
 */
export const defaultDeps = (pathEnv: string | undefined): EditCheckDeps => ({
  isFile: path => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  readText: path => readFileSync(path, 'utf8'),
  which: name => {
    for (const dir of (pathEnv ?? '').split(':')) {
      if ('' === dir) {
        continue;
      }
      const candidate = join(dir, name);

      try {
        if (statSync(candidate).isFile()) {
          accessSync(candidate, constants.X_OK);

          return candidate;
        }
      } catch {
        // Not executable or not a file: keep looking.
      }
    }

    if ('python3' !== name) {
      return null;
    }

    for (const candidate of PYTHON_FALLBACKS) {
      try {
        if (statSync(candidate).isFile()) {
          accessSync(candidate, constants.X_OK);

          return candidate;
        }
      } catch {
        // No usable system python3 here: keep looking.
      }
    }

    return null;
  },
  run: (argv, options) => {
    const done = spawnSync(argv[0] as string, argv.slice(1), {
      input: options.input,
      encoding: 'utf8',
      timeout: options.timeoutMs,
    });

    return {
      stdout: done.stdout ?? '',
      status: done.status,
      failed: undefined !== done.error || null === done.status,
    };
  },
});

/** The path the write or edit tool touched, or null when the event names none. */
export const editedPath = (toolInput: unknown): string | null => {
  if ('object' !== typeof toolInput || null === toolInput || Array.isArray(toolInput)) {
    return null;
  }
  const input = toolInput as Record<string, unknown>;
  const path = input.file_path || input.path;

  return 'string' === typeof path && '' !== path ? path : null;
};

/** The 1-based line of an offset in the source. */
const lineOf = (source: string, offset: number): number => {
  let line = 1;

  for (let index = 0; index < offset; index += 1) {
    if ('\n' === source[index]) {
      line += 1;
    }
  }

  return line;
};

/** Findings for the Regex::new literals in a Rust source. */
export const regexFindings = (path: string, source: string): string[] => {
  const found: string[] = [];

  for (const call of source.matchAll(REGEX_CALL)) {
    const groups = call.groups ?? {};
    const indices = call.indices?.groups ?? {};
    const raw = groups.raw;
    let body: string;
    let start: number;

    if (undefined !== raw) {
      body = raw;
      start = indices.raw?.[0] ?? 0;
    } else {
      body = groups.plain ?? '';
      start = indices.plain?.[0] ?? 0;
    }

    for (const [ pattern, label ] of UNSUPPORTED) {
      pattern.lastIndex = 0;
      let hit = pattern.exec(body);

      while (null !== hit) {
        const line = lineOf(source, start + hit.index);

        found.push(
          `${path}:${line}: ${label} \`${hit[0]}\` in a Regex::new literal; the regex crate rejects it at run time`,
        );
        hit = pattern.exec(body);
      }
    }
  }

  return found;
};

/** Findings for a Python file: a syntax error, then ruff's undefined-name lines when ruff is on the PATH. */
export const pythonFindings = (path: string, source: string, deps: EditCheckDeps): string[] => {
  const python = deps.which('python3') ?? deps.which('python');

  if (null !== python) {
    const compiled = deps.run([ python, '-X', 'utf8', '-c', COMPILE_SCRIPT, path ], { input: source });

    if (compiled.failed) {
      return [];
    }

    if (0 !== compiled.status) {
      // The Python twin's compile() raised something other than a SyntaxError:
      // the hook crashes, exits 0 and sends nothing back.
      throw new Error(`python3 compile check exited ${compiled.status ?? 'null'}`);
    }

    const text = compiled.stdout.trim();

    if ('' !== text) {
      const parsed = JSON.parse(text) as { lineno: number; msg: string };

      return [ `${path}:${parsed.lineno}: SyntaxError: ${parsed.msg}` ];
    }
  }

  const ruff = deps.which('ruff');

  if (null === ruff) {
    return [];
  }
  const result = deps.run(
    [ ruff, 'check', '--no-cache', '--quiet', '--output-format=concise', '--select', RUFF_RULES, path ],
    { timeoutMs: RUFF_TIMEOUT_MS },
  );

  if (result.failed) {
    return [];
  }

  return result.stdout.split(/[\n\r\u2028\u2029\v\f\x1c\x1d\x1e\x85]/).filter(line => '' !== line.trim());
};

/** All findings for the edited file: none when it is missing or not a checked kind. */
export const checkFile = (path: string, deps: EditCheckDeps): string[] => {
  if (!deps.isFile(path)) {
    return [];
  }
  const source = deps.readText(path);
  const suffix = pySuffix(path);

  if ('.py' === suffix) {
    return pythonFindings(path, source, deps);
  }

  if ('.rs' === suffix) {
    return regexFindings(path, source);
  }

  return [];
};
