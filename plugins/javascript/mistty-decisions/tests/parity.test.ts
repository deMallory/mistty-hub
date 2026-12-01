/**
 * Proof that the state files are byte-identical between the twins: the same
 * scenario steps run through the Python plugin and this twin in two identically
 * staged temp homes, every step's stdout is compared, and every file under the
 * two homes is compared byte for byte. The scenarios avoid the wall clock (the
 * staged timestamps are fixed), so the bytes must match exactly.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PY = join(ROOT, 'plugins', 'python', 'mistty-decisions');
const TS = join(ROOT, 'plugins', 'javascript', 'mistty-decisions');
const STAGE = join(ROOT, 'plugins', 'fixtures', 'mistty-decisions', 'state');

/** One scenario step: an event on stdin for a hook, or argv for the CLI, per twin. */
interface Step {
  py: string;
  ts: string;
  event?: string;
  argv?: string[];
}

/** One scenario: staged state files and the steps run on both sides. */
interface Scenario {
  name: string;
  files: Record<string, string>;
  steps: Step[];
}

/** Every file under root but lock files, as {relative path: bytes}. */
const tree = (root: string, base = root): Record<string, Buffer> => {
  const out: Record<string, Buffer> = {};

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);

    if (entry.isDirectory()) {
      Object.assign(out, tree(path, base));
    } else if (!entry.name.endsWith('.lock')) {
      // Lock files are not state: Python's flock leaves its file behind, the
      // TypeScript O_EXCL lock deletes its own on release.
      out[path.slice(base.length + 1)] = readFileSync(path);
    }
  }

  return out;
};

/** One temp home with the staged fixture state files written in. */
const stagedHome = (files: Record<string, string>): { root: string; home: string } => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-decisions-parity-'));
  const home = join(root, 'vibe-home');

  for (const [ relpath, name ] of Object.entries(files)) {
    const target = join(home, relpath);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(join(STAGE, name), 'utf8'), 'utf8');
  }

  return { root, home };
};

/** Runs one step with a temp VIBE_HOME; returns the exit status and stdout. */
const run = (command: string, args: string[], stdin: string, home: string): { status: number | null; stdout: string } => {
  const done = spawnSync(command, args, {
    input: stdin,
    encoding: 'utf8',
    env: { ...process.env, VIBE_HOME: home, TZ: 'UTC' } as Record<string, string>,
  });

  return { status: done.status, stdout: done.stdout };
};

/** Runs one scenario on both twins and asserts identical stdout and identical state bytes. */
const parity = (scenario: Scenario): void => {
  const pySide = stagedHome(scenario.files);
  const tsSide = stagedHome(scenario.files);

  try {
    for (const step of scenario.steps) {
      const py = run('python3', [ join(PY, step.py), ...(step.argv ?? []) ], step.event ?? '', pySide.home);
      const ts = run(process.execPath, [ join(TS, step.ts), ...(step.argv ?? []) ], step.event ?? '', tsSide.home);

      assert.equal(py.status, ts.status, `${scenario.name}: exit differs`);

      if (undefined !== step.argv) {
        // A CLI step prints plain text, not the one JSON reply object.
        assert.equal(py.stdout, ts.stdout, `${scenario.name}: stdout differs`);
      } else {
        // A hook step's stdout is the reply channel, parsed by Vibe: compare it
        // parsed, like the fixture runners do; the state files below compare raw bytes.
        const pyReply = '' === py.stdout.trim() ? null : JSON.parse(py.stdout);
        const tsReply = '' === ts.stdout.trim() ? null : JSON.parse(ts.stdout);

        assert.deepStrictEqual(pyReply, tsReply, `${scenario.name}: stdout differs`);
      }
    }

    assert.deepStrictEqual(tree(pySide.home), tree(tsSide.home), `${scenario.name}: state files differ`);
  } finally {
    rmSync(pySide.root, { recursive: true, force: true });
    rmSync(tsSide.root, { recursive: true, force: true });
  }
};

test('parity: child maps to parent, then the root takes its undo once', () => {
  parity({
    name: 'undo flow',
    files: { 'mistty-hub/decisions/root/decisions.json': 'store-pending-undo.json' },
    steps: [
      {
        py: 'hooks/decisions_turn.py',
        ts: 'hooks/decisions-turn.ts',
        event: '{"hook_event_name":"pre_agent","session_id":"child-1","parent_session_id":"root","prompt":"go"}',
      },
      {
        py: 'hooks/decisions_turn.py',
        ts: 'hooks/decisions-turn.ts',
        event: '{"hook_event_name":"pre_agent","session_id":"root","prompt":"go"}',
      },
      {
        py: 'hooks/decisions_turn.py',
        ts: 'hooks/decisions-turn.ts',
        event: '{"hook_event_name":"pre_agent","session_id":"root","prompt":"go"}',
      },
    ],
  });
});

test('parity: a grandchild maps through the chain', () => {
  parity({
    name: 'grandchild',
    files: { 'mistty-hub/decisions/roots.json': 'roots-child.json' },
    steps: [
      {
        py: 'hooks/decisions_turn.py',
        ts: 'hooks/decisions-turn.ts',
        event: '{"hook_event_name":"pre_agent","session_id":"child-2","parent_session_id":"child-1","prompt":"go"}',
      },
    ],
  });
});

test('parity: the CLI lists a staged store', () => {
  parity({
    name: 'cli list',
    files: { 'mistty-hub/decisions/root/decisions.json': 'store-open-ratified.json' },
    steps: [ { py: 'bin/decisions.py', ts: 'bin/decisions.ts', argv: [ '--session', 'root', 'list', 'all' ] } ],
  });
});
