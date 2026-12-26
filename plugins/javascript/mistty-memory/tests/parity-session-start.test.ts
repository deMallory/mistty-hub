/**
 * Proof that session_start and pre_agent recall share one sent-hash file in
 * both twins: the same scenario runs through the Python plugin and this twin,
 * comparing replies and every state file byte for byte.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { repoHash } from '../lib/memory-store.ts';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PY = join(ROOT, 'plugins', 'python', 'mistty-memory');
const TS = join(ROOT, 'plugins', 'javascript', 'mistty-memory');

interface Side {
  root: string;
  home: string;
  repo: string;
  hash: string;
}

const tempSide = (): Side => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-session-parity-'));
  const home = join(root, 'vibe-home');
  const repo = join(root, 'repo');

  mkdirSync(join(repo, '.git'), { recursive: true });

  return { root, home, repo, hash: repoHash(repo) };
};

const tree = (home: string, hash: string, base = home): Record<string, Buffer> => {
  const out: Record<string, Buffer> = {};

  for (const entry of readdirSync(home, { withFileTypes: true })) {
    const path = join(home, entry.name);

    if (entry.isDirectory()) {
      Object.assign(out, tree(path, hash, base));
    } else {
      out[path.slice(base.length + 1).replace(hash, '@REPO_HASH@')] = Buffer.from(readFileSync(path, 'utf8').replaceAll(hash, '@REPO_HASH@'), 'utf8');
    }
  }

  return out;
};

const run = (command: string, args: string[], stdin: string, side: Side) => {
  const done = spawnSync(command, args, {
    input: stdin,
    encoding: 'utf8',
    env: { ...process.env, VIBE_HOME: side.home, TZ: 'UTC' } as Record<string, string>,
    cwd: side.repo,
  });

  return { status: done.status, stdout: done.stdout };
};

test('parity: session_start and pre_agent share sent hashes and write identical bytes', () => {
  const pySide = tempSide();
  const tsSide = tempSide();

  try {
    const addRules = [
      [ 'add', '--type', 'rule', '--subject', 'release-notes', '--statement', 'Every release note names the migration step.', '--how', 'Add a Migration line.' ],
      [ 'add', '--scope', 'global', '--type', 'rule', '--subject', 'tables', '--statement', 'Answer with tables, not bullet lists.' ],
    ];

    for (const args of addRules) {
      const py = run('python3', [ join(PY, 'bin', 'mistty-memory.py'), '--cwd', pySide.repo, ...args ], '', pySide);
      const ts = run(process.execPath, [ join(TS, 'bin', 'mistty-memory.ts'), '--cwd', tsSide.repo, ...args ], '', tsSide);

      assert.equal(py.status, ts.status);
      assert.equal(py.stdout, ts.stdout);
    }

    const steps: { event: (side: Side) => string; py: string; ts: string }[] = [
      {
        py: 'hooks/memory_session_start.py',
        ts: 'hooks/memory-session-start.ts',
        event: side => JSON.stringify({
          hook_event_name: 'session_start', session_id: 's1', parent_session_id: null, cwd: side.repo, source: 'startup',
        }),
      },
      {
        py: 'hooks/memory_recall.py',
        ts: 'hooks/memory-recall.ts',
        event: side => JSON.stringify({
          hook_event_name: 'pre_agent', session_id: 's1', parent_session_id: null, cwd: side.repo, prompt: 'Draft the release note for 2.1',
        }),
      },
      {
        py: 'hooks/memory_session_start.py',
        ts: 'hooks/memory-session-start.ts',
        event: side => JSON.stringify({
          hook_event_name: 'session_start', session_id: 's1', parent_session_id: null, cwd: side.repo, source: 'resume',
        }),
      },
      {
        py: 'hooks/memory_recall.py',
        ts: 'hooks/memory-recall.ts',
        event: side => JSON.stringify({
          hook_event_name: 'pre_agent', session_id: 's2', parent_session_id: null, cwd: side.repo, prompt: 'Draft the release note for 2.1',
        }),
      },
      {
        py: 'hooks/memory_session_start.py',
        ts: 'hooks/memory-session-start.ts',
        event: side => JSON.stringify({
          hook_event_name: 'session_start', session_id: 's2', parent_session_id: null, cwd: side.repo, source: 'resume',
        }),
      },
    ];

    for (const step of steps) {
      const py = run('python3', [ join(PY, step.py) ], step.event(pySide), pySide);
      const ts = run(process.execPath, [ join(TS, step.ts) ], step.event(tsSide), tsSide);

      assert.equal(py.status, ts.status, 'exit differs');
      assert.deepEqual(
        '' === py.stdout.trim() ? null : JSON.parse(py.stdout),
        '' === ts.stdout.trim() ? null : JSON.parse(ts.stdout),
        'hook stdout differs',
      );
    }

    assert.deepStrictEqual(tree(pySide.home, pySide.hash), tree(tsSide.home, tsSide.hash), 'state files differ');
  } finally {
    rmSync(pySide.root, { recursive: true, force: true });
    rmSync(tsSide.root, { recursive: true, force: true });
  }
});
