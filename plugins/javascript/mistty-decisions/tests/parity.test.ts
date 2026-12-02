/**
 * Proof that the state files are byte-identical between the twins: the same
 * scenario steps run through the Python plugin and this twin in two identically
 * staged temp homes, every step's stdout is compared, and every file under the
 * two homes is compared byte for byte. Staged timestamps are fixed, and verdict_at
 * is masked (write steps stamp the wall clock, which differs per process), so
 * the remaining bytes must match exactly.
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
      let bytes = readFileSync(path);

      if ('decisions.json' === entry.name) {
        // Write steps stamp verdict_at with the wall clock; mask it so the
        // remaining bytes still compare exactly.
        const parsed = JSON.parse(bytes.toString('utf8')) as { lines?: { verdict_at?: string }[] };

        for (const line of parsed.lines ?? []) {
          line.verdict_at = '';
        }

        bytes = Buffer.from(JSON.stringify(parsed));
      }

      out[path.slice(base.length + 1)] = bytes;
    }
  }

  return out;
};

/** One temp home with the staged state files written in; a value starting with `{` is inline content. */
const stagedHome = (files: Record<string, string>): { root: string; home: string } => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-decisions-parity-'));
  const home = join(root, 'vibe-home');

  for (const [ relpath, content ] of Object.entries(files)) {
    const target = join(home, relpath);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content.startsWith('{') ? content : readFileSync(join(STAGE, content), 'utf8'), 'utf8');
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

/** One staged line as the store file writes it. */
const storedLine = (id: string, session: string, verdict = 'open', undoState = 'none', at = '2026-11-26T10:00:00+00:00'): string =>
  JSON.stringify({
    id, session_id: session, kind: 'direction', summary: `Line ${id}.`, created_at: at,
    evidence: [], rejected: '', undo: '', author: 'model',
    verdict, verdict_note: '', verdict_at: '', undo_state: undoState,
  });

/** A staged store file body from whole line objects. */
const storeFile = (...lines: string[]): string => `{"next_id": 100, "lines": [${lines.join(',')}]}`;

const CLI_STEP = { py: 'bin/decisions.py', ts: 'bin/decisions.ts' };

test('parity: list prints the session beside an id from another session', () => {
  parity({
    name: 'list session column',
    files: {
      'mistty-hub/decisions/root/decisions.json': storeFile(
        storedLine('D1', 'root'),
        storedLine('D2', 'child-1', 'open', 'none', '2026-11-26T10:01:00+00:00'),
        storedLine('D3', 'root', 'ratified'),
      ),
    },
    steps: [
      { ...CLI_STEP, argv: [ '--session', 'root', 'list' ] },
      { ...CLI_STEP, argv: [ '--session', 'root', 'list', 'all' ] },
    ],
  });
});

test('parity: a unique id prefix ratifies and reverses', () => {
  parity({
    name: 'unique prefix',
    files: { 'mistty-hub/decisions/root/decisions.json': storeFile(storedLine('D20', 'root')) },
    steps: [
      { ...CLI_STEP, argv: [ '--session', 'root', 'ratify', 'D2' ] },
    ],
  });
  parity({
    name: 'unique prefix reverse',
    files: { 'mistty-hub/decisions/root/decisions.json': storeFile(storedLine('D20', 'root')) },
    steps: [
      { ...CLI_STEP, argv: [ '--session', 'root', 'reverse', 'd2' ] },
      { ...CLI_STEP, argv: [ '--session', 'root', 'list', 'all' ] },
    ],
  });
});

test('parity: an ambiguous prefix is refused and changes nothing', () => {
  parity({
    name: 'ambiguous prefix',
    files: { 'mistty-hub/decisions/root/decisions.json': storeFile(storedLine('D20', 'root'), storedLine('D21', 'root')) },
    steps: [
      { ...CLI_STEP, argv: [ '--session', 'root', 'ratify', 'D2' ] },
      { ...CLI_STEP, argv: [ '--session', 'root', 'reverse', 'D2' ] },
      { ...CLI_STEP, argv: [ '--session', 'root', 'list' ] },
    ],
  });
});

test('parity: reverse marks the pair in list and one ratify fixes it', () => {
  parity({
    name: 'reverse pair mark',
    files: { 'mistty-hub/decisions/root/decisions.json': storeFile(storedLine('D1', 'root')) },
    steps: [
      { ...CLI_STEP, argv: [ '--session', 'root', 'reverse', 'D1', 'wrong' ] },
      { ...CLI_STEP, argv: [ '--session', 'root', 'list', 'all' ] },
      { ...CLI_STEP, argv: [ '--session', 'root', 'ratify', 'D1' ] },
      { ...CLI_STEP, argv: [ '--session', 'root', 'list', 'all' ] },
    ],
  });
});

test('parity: ratify all proceeds on a pipe without --yes, and --yes skips the prompt', () => {
  parity({
    name: 'ratify all on a pipe',
    files: { 'mistty-hub/decisions/root/decisions.json': storeFile(storedLine('D1', 'root'), storedLine('D2', 'root')) },
    steps: [
      { ...CLI_STEP, argv: [ '--session', 'root', 'ratify', 'all', 'fine' ], event: '' },
      { ...CLI_STEP, argv: [ '--session', 'root', 'list' ] },
    ],
  });
  parity({
    name: 'ratify all with --yes',
    files: { 'mistty-hub/decisions/root/decisions.json': storeFile(storedLine('D1', 'root'), storedLine('D2', 'root')) },
    steps: [
      { ...CLI_STEP, argv: [ '--session', 'root', '--yes', 'ratify', 'all' ], event: '' },
      { ...CLI_STEP, argv: [ '--session', 'root', 'list', 'all' ] },
    ],
  });
});
