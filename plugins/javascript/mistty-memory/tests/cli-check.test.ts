/**
 * Rows for the add check flags, the list output and the rule-check-call hook,
 * ported from plugins/python/mistty-memory/tests/test_cli_check.py, plus one
 * refusal case per construct whose meaning differs between the twins.
 * Node builtins only: node --test
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store, memoryRoot } from '../lib/memory-store.ts';
import { CheckError, parseCheck } from '../lib/rule-check.ts';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(PLUGIN, 'bin', 'mistty-memory.ts');
const CALL_HOOK = join(PLUGIN, 'hooks', 'rule-check-call.ts');

const STATEMENT = 'Never write under secrets.';

/** One temp home with a temp repo that has a .git folder. */
interface Side {
  root: string;
  home: string;
  repo: string;
  cleanup: () => void;
}

const tempSide = (): Side => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-cli-check-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');

  mkdirSync(join(repo, '.git'), { recursive: true });

  return { root, home, repo, cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

/** Runs fn inside one temp side, cleaning up after. */
const withSide = (fn: (side: Side) => void): void => {
  const side = tempSide();

  try {
    fn(side);
  } finally {
    side.cleanup();
  }
};

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the CLI in a subprocess with VIBE_HOME set to the side. */
const cli = (side: Side, ...args: string[]): Run => {
  const done = spawnSync(process.execPath, [ CLI, '--cwd', side.repo, ...args ], {
    encoding: 'utf8',
    env: { ...process.env, VIBE_HOME: side.home, TZ: 'UTC' } as Record<string, string>,
    cwd: side.repo,
  });

  return { status: done.status, stdout: done.stdout, stderr: done.stderr };
};

/** The add command with the shared subject and statement. */
const add = (side: Side, ...extra: string[]): Run =>
  cli(side, 'add', '--type', 'rule', '--subject', 'no-secrets', '--statement', STATEMENT, ...extra);

/** Every record in the repo store of one side. */
const records = (side: Side) => Store.forScope('repo', side.repo, memoryRoot(side.home)).records();

/** Runs the rule-check-call hook in a subprocess with the real wire shape. */
const preTool = (side: Side, toolName: string, toolInput: unknown): Run => {
  const done = spawnSync(process.execPath, [ CALL_HOOK ], {
    input: JSON.stringify({
      hook_event_name: 'pre_tool',
      session_id: 's1',
      parent_session_id: null,
      transcript_path: join(side.root, 'transcript.jsonl'),
      cwd: side.repo,
      tool_name: toolName,
      tool_call_id: 'call_1',
      tool_input: toolInput,
    }),
    encoding: 'utf8',
    env: { ...process.env, VIBE_HOME: side.home, TZ: 'UTC' } as Record<string, string>,
    cwd: side.repo,
  });

  return { status: done.status, stdout: done.stdout, stderr: done.stderr };
};

test('add: each check flag stores the right check', () => withSide(side => {
  const flags: [string, string, string][] = [
    [ '--check-reply', 'reply_regex', 'full suite' ],
    [ '--check-tool', 'tool_pattern', 'rm\\s+-rf' ],
    [ '--check-path', 'path_glob', '*/secrets/*' ],
  ];

  flags.forEach(([ flag, kind, value ], i) => {
    const run = cli(side, 'add', '--type', 'rule', '--subject', `rule-${i}`, '--statement', `Statement ${i}.`, flag, value);

    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(records(side).at(-1)?.check, { kind, value }, flag);
  });
}));

test('add: two check flags are refused', () => withSide(side => {
  const run = add(side, '--check-reply', 'a', '--check-path', 'b');

  assert.equal(run.status, 2);
  assert.equal(records(side).length, 0);
}));

test('add: a check flag without a rule type is refused', () => withSide(side => {
  const run = cli(side, 'add', '--type', 'preference', '--subject', 'no-secrets', '--statement', STATEMENT, '--check-reply', 'a');

  assert.equal(run.status, 2);
  assert.equal(run.stderr.trim().split('\n').length, 1);
  assert.ok(run.stderr.includes('rule'));
  assert.equal(records(side).length, 0);
}));

test('add: a bad regex is refused with a one-line reason', () => withSide(side => {
  for (const flag of [ '--check-reply', '--check-tool' ]) {
    const run = add(side, flag, '([');

    assert.equal(run.status, 2, flag);
    assert.ok(run.stderr.includes('not a valid regex'), flag);
    assert.equal(run.stderr.trim().split('\n').length, 1, flag);
  }

  assert.equal(records(side).length, 0);
}));

/** One refusal case per construct whose meaning differs between the twins: [pattern, one-line reason]. */
const REFUSALS: [string, string][] = [
  [ '\\Afoo', '\\A means different things in the Python and JavaScript twins; use ^.' ],
  [ 'foo\\Z', '\\Z means different things in the Python and JavaScript twins; use $.' ],
  [ 'foo\\z', '\\z means different things in the Python and JavaScript twins.' ],
  [ '(?P<name>x)', '(?P<name> means different things in the Python and JavaScript twins.' ],
  [ '(?<name>x)', '(?<name> means different things in the Python and JavaScript twins.' ],
  [ 'x\\k<name>', '\\k< means different things in the Python and JavaScript twins.' ],
  [ '\\u{41}', '\\u{ means different things in the Python and JavaScript twins.' ],
  [ '(?>x)', '(?> means different things in the Python and JavaScript twins.' ],
  [ '(?# note)x', '(?# means different things in the Python and JavaScript twins.' ],
  [ '(?i)x', '(?i) means different things in the Python and JavaScript twins.' ],
  [ 'a++', '++ means different things in the Python and JavaScript twins.' ],
];

test('add: a pattern whose meaning differs between the twins is refused, one case per construct', () => withSide(side => {
  REFUSALS.forEach(([ pattern, reason ], i) => {
    const run = cli(side, 'add', '--type', 'rule', '--subject', `refuse-${i}`, '--statement', `Statement ${i}.`, '--check-tool', pattern);

    assert.equal(run.status, 2, pattern);
    assert.equal(run.stderr, `refused: ${reason}\n`, pattern);
    assert.equal(records(side).length, 0, pattern);
    assert.throws(
      () => parseCheck({ kind: 'tool_pattern', value: pattern }),
      (error: unknown) => error instanceof CheckError && error.message === reason,
      pattern,
    );
  });
}));

test('add: the lookbehinds and a path glob are not refused', () => withSide(side => {
  [ '(?<=a)b', '(?<!a)b' ].forEach((value, i) => {
    const run = cli(side, 'add', '--type', 'rule', '--subject', `lookbehind-${i}`, '--statement', `Statement ${i}.`, '--check-reply', value);

    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(records(side).at(-1)?.check, { kind: 'reply_regex', value }, value);
  });

  const glob = cli(side, 'add', '--type', 'rule', '--subject', 'glob-rule', '--statement', 'Statement glob.', '--check-path', '\\Afoo');

  assert.equal(glob.status, 0, glob.stderr);
  assert.deepEqual(records(side).at(-1)?.check, { kind: 'path_glob', value: '\\Afoo' });
}));

test('list: prints the check after the statement', () => withSide(side => {
  add(side, '--check-path', '*/secrets/*');

  const lines = cli(side, 'list').stdout.split('\n');
  const statement = lines.findIndex(line => line.includes(STATEMENT));
  const check = lines.findIndex(line => line.includes('check:'));

  assert.ok(0 <= statement && statement < check);
  assert.ok(lines[check].includes('path_glob'));
  assert.ok(lines[check].includes('*/secrets/*'));
}));

test('a stored path check denies a matching pre_tool write', () => withSide(side => {
  const added = add(side, '--check-path', '*/secrets/*');

  assert.ok(added.stdout.includes('stored:'));

  const run = preTool(side, 'file_system.write_file', { path: 'config/secrets/a.env', content: 'token' });

  assert.equal(run.status, 0);

  const payload = JSON.parse(run.stdout) as { decision: string; reason: string };

  assert.equal(payload.decision, 'deny');
  assert.ok(payload.reason.includes('no-secrets'));
  assert.ok(payload.reason.includes(STATEMENT));

  const clean = preTool(side, 'file_system.write_file', { path: 'src/main.py', content: 'x' });

  assert.equal(clean.status, 0);
  assert.equal(clean.stdout, '');
}));
