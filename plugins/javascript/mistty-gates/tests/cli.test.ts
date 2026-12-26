/**
 * Parity proof for the two gov CLIs: the Python twin and the TypeScript twin
 * each run one verb sequence over one shared project folder, against their
 * own temp VIBE_HOME under the hub tmp/. After every step the test asserts
 * the same exit code, the same stdout bytes and the same state file bytes.
 * The real home is never touched: VIBE_HOME points into the temp homes only.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PLUGIN = join(ROOT, 'plugins', 'javascript', 'mistty-gates');
const PY_CLI = join(ROOT, 'plugins', 'python', 'mistty-gates', 'bin', 'mistty-gov.py');
const TS_CLI = join(PLUGIN, 'bin', 'mistty-gov.ts');
const SHIM = join(PLUGIN, 'bin', 'approve');

/** The one verb sequence both CLIs run. */
const STEPS: string[][] = [
  [ 'mode', 'work' ],
  [ 'approve', 'plan' ],
  [ 'approve', 'plan', 'tests' ],
  [ 'plan' ],
  [ 'status' ],
  [ 'approve' ],
  [ 'mode', 'debug' ],
  [ 'root-cause', 'the', 'loader', 'race' ],
  [ 'status' ],
  [ 'mode', 'nonsense' ],
  [ 'approve', 'bogus' ],
  [ 'off' ],
  [ 'off' ],
  [ 'status' ],
];

interface Run {
  status: number | null;
  stdout: Buffer;
}

/** Runs one CLI once with stdout kept as bytes, against one temp home. */
const run = (command: string, args: string[], home: string): Run => {
  const done = spawnSync(command, args, {
    encoding: 'buffer',
    env: { ...process.env, VIBE_HOME: home },
  });

  if (done.error) {
    throw done.error;
  }

  return { status: done.status, stdout: done.stdout as Buffer };
};

/** The state files of one temp home: name and bytes, sorted by name. */
const stateFiles = (home: string): [string, Buffer][] => {
  const dir = join(home, 'mistty-hub', 'gates');

  if (!existsSync(dir)) {
    return [];
  }

  return readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name => [ name, readFileSync(join(dir, name)) ] as [string, Buffer]);
};

test('the Python and TypeScript gov CLIs answer identically over one verb sequence', () => {
  // tmp/ is gitignored, so a fresh clone has none.
  mkdirSync(join(ROOT, 'tmp'), { recursive: true });
  const scratch = mkdtempSync(join(ROOT, 'tmp', 'cli-parity-'));
  const homePy = join(scratch, 'vibe-home-py');
  const homeTs = join(scratch, 'vibe-home-ts');
  const project = join(scratch, 'project');

  mkdirSync(project, { recursive: true });

  try {
    for (const step of STEPS) {
      const label = step.join(' ');
      const py = run('python3', [ PY_CLI, '--project', project, ...step ], homePy);
      const ts = run(process.execPath, [ TS_CLI, '--project', project, ...step ], homeTs);

      assert.equal(py.status, ts.status, `exit code differs at '${label}'`);
      assert.ok(py.stdout.equals(ts.stdout), `stdout differs at '${label}': py=${JSON.stringify(py.stdout.toString('utf8'))} ts=${JSON.stringify(ts.stdout.toString('utf8'))}`);
      assert.deepStrictEqual(stateFiles(homePy), stateFiles(homeTs), `state file bytes differ at '${label}'`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('the approve shim prepends approve for plan and bare approve', () => {
  mkdirSync(join(ROOT, 'tmp'), { recursive: true });
  const scratch = mkdtempSync(join(ROOT, 'tmp', 'cli-shim-'));
  const home = join(scratch, 'vibe-home');
  const project = join(scratch, 'project');

  mkdirSync(project, { recursive: true });
  mkdirSync(join(home, 'plugins'), { recursive: true });
  symlinkSync(PLUGIN, join(home, 'plugins', 'mistty-gates'), 'dir');

  try {
    const env = { ...process.env, VIBE_HOME: home };

    assert.equal(run(process.execPath, [ TS_CLI, '--project', project, 'mode', 'work' ], home).status, 0);
    const one = spawnSync('/bin/sh', [ SHIM, 'plan' ], { cwd: project, encoding: 'utf8', env });

    assert.equal(one.status, 0, one.stderr);
    const stateFile = () => {
      const dir = join(home, 'mistty-hub', 'gates');
      const name = readdirSync(dir).find(file => file.endsWith('.json')) as string;

      return JSON.parse(readFileSync(join(dir, name), 'utf8')) as { approved: string[] };
    };

    assert.deepEqual(stateFile().approved, [ 'plan' ]);
    assert.equal(run(process.execPath, [ TS_CLI, '--project', project, 'mode', 'work' ], home).status, 0);
    const bare = spawnSync('/bin/sh', [ SHIM ], { cwd: project, encoding: 'utf8', env });

    assert.equal(bare.status, 0, bare.stderr);
    assert.deepEqual(stateFile().approved, [ 'plan', 'tests' ]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('CLI status and plan strip terminal escapes from repo text', () => {
  mkdirSync(join(ROOT, 'tmp'), { recursive: true });
  const scratch = mkdtempSync(join(ROOT, 'tmp', 'cli-ansi-'));
  const home = join(scratch, 'vibe-home');
  const project = join(scratch, 'project');

  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'plan.md'), '# \x1b[31mPlan\x1b[0m\n- [ ] \x1b]8;;https://x\x07link\x1b]8;;\x07\n');

  try {
    assert.equal(run(process.execPath, [ TS_CLI, '--project', project, 'mode', 'work' ], home).status, 0);
    const plan = run(process.execPath, [ TS_CLI, '--project', project, 'plan' ], home).stdout.toString('utf8');

    assert.ok(!plan.includes('\x1b'));
    assert.ok(plan.includes('Plan'));
    assert.equal(run(process.execPath, [ TS_CLI, '--project', project, 'mode', 'debug' ], home).status, 0);
    assert.equal(run(process.execPath, [ TS_CLI, '--project', project, 'root-cause', 'bad\x1b[31m' ], home).status, 0);
    const status = run(process.execPath, [ TS_CLI, '--project', project, 'status' ], home).stdout.toString('utf8');

    assert.ok(!status.includes('\x1b'));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
