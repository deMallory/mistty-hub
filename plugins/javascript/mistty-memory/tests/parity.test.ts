/**
 * Proof that the state files are byte-identical between the twins: the same
 * scenario steps run through the Python plugin and this twin in two temp homes
 * with two temp repos, and every file under the two homes is compared byte for
 * byte (the repo-hash folder name is normalized, since the temp repos differ).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { repoHash } from '../lib/memory-store.ts';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PY = join(ROOT, 'plugins', 'python', 'mistty-memory');
const TS = join(ROOT, 'plugins', 'javascript', 'mistty-memory');

/** One scenario step, per twin. */
interface Step {
  py: string;
  ts: string;
  event?: string;
  argv?: string[];
}

/** Every file under home as {relative path with the repo hash normalized: bytes}. */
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

/** A temp home plus a temp repo with .git, the scenario's starting point. */
const tempSide = (): { root: string; home: string; repo: string; hash: string } => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-memory-parity-'));
  const home = join(root, 'vibe-home');
  const repo = join(root, 'repo');

  mkdirSync(join(repo, '.git'), { recursive: true });

  return { root, home, repo, hash: repoHash(repo) };
};

/** Runs one step with a temp VIBE_HOME. */
const run = (
  command: string,
  args: string[],
  stdin: string,
  home: string,
  cwd: string,
): { status: number | null; stdout: string } => {
  const done = spawnSync(command, args, {
    input: stdin,
    encoding: 'utf8',
    env: { ...process.env, VIBE_HOME: home, TZ: 'UTC' } as Record<string, string>,
    cwd,
  });

  return { status: done.status, stdout: done.stdout };
};

test('parity: add, recall once, recall again, forget write identical bytes', () => {
  const pySide = tempSide();
  const tsSide = tempSide();
  const steps: Step[] = [
    {
      py: 'bin/mistty-memory.py',
      ts: 'bin/mistty-memory.ts',
      argv: [
        '--cwd', 'REPO', 'add', '--type', 'rule', '--subject', 'release-notes',
        '--statement', 'Every release note names the migration step.', '--how', 'Add a Migration line.',
      ],
    },
    {
      py: 'hooks/memory_recall.py',
      ts: 'hooks/memory-recall.ts',
      event: '{"hook_event_name":"pre_agent","session_id":"s1","cwd":"REPO","prompt":"Draft the release note for 2.1"}',
    },
    {
      py: 'hooks/memory_recall.py',
      ts: 'hooks/memory-recall.ts',
      event: '{"hook_event_name":"pre_agent","session_id":"s1","cwd":"REPO","prompt":"Draft the release note for 2.1"}',
    },
    {
      py: 'bin/mistty-memory.py',
      ts: 'bin/mistty-memory.ts',
      argv: [ '--cwd', 'REPO', 'list' ],
    },
    {
      py: 'bin/mistty-memory.py',
      ts: 'bin/mistty-memory.ts',
      argv: [ '--cwd', 'REPO', 'forget', 'rule/repo/release-notes' ],
    },
  ];

  try {
    for (const step of steps) {
      const pyArgs = [ join(PY, step.py), ...(step.argv ?? []).map(a => a.replaceAll('REPO', pySide.repo)) ];
      const tsArgs = [ join(TS, step.ts), ...(step.argv ?? []).map(a => a.replaceAll('REPO', tsSide.repo)) ];
      const event = (step.event ?? '').replaceAll('REPO', '{REPO}');

      const py = run('python3', pyArgs, event.replaceAll('{REPO}', pySide.repo), pySide.home, pySide.repo);
      const ts = run(process.execPath, tsArgs, event.replaceAll('{REPO}', tsSide.repo), tsSide.home, tsSide.repo);

      assert.equal(py.status, ts.status, 'exit differs');

      if (undefined !== step.argv) {
        assert.equal(py.stdout, ts.stdout, 'cli stdout differs');
      } else {
        const pyReply = '' === py.stdout.trim() ? null : JSON.parse(py.stdout);
        const tsReply = '' === ts.stdout.trim() ? null : JSON.parse(ts.stdout);

        assert.deepStrictEqual(pyReply, tsReply, 'hook stdout differs');
      }
    }

    assert.deepStrictEqual(tree(pySide.home, pySide.hash), tree(tsSide.home, tsSide.hash), 'state files differ');
  } finally {
    rmSync(pySide.root, { recursive: true, force: true });
    rmSync(tsSide.root, { recursive: true, force: true });
  }
});

test('parity: an imported index writes identical bytes', () => {
  const index = [
    '# Made-up index',
    '',
    '- [Tables over lists](tables.md) \u2014 answer several items as a table',
    '- Run the linter on changed paths only.',
    '- [Tables over lists](tables.md) \u2014 answer several items as a table',
    '',
  ].join('\n');
  const pySide = tempSide();
  const tsSide = tempSide();

  try {
    for (const side of [ pySide, tsSide ]) {
      writeFileSync(join(side.repo, 'index.md'), index, 'utf8');
    }

    const pyArgs = [ join(PY, 'bin', 'mistty-memory.py'), '--cwd', pySide.repo, 'import', join(pySide.repo, 'index.md'), '--apply' ];
    const py = run('python3', pyArgs, '', pySide.home, pySide.repo);
    const tsArgs = [ join(TS, 'bin', 'mistty-memory.ts'), '--cwd', tsSide.repo, 'import', join(tsSide.repo, 'index.md'), '--apply' ];
    const ts = run(process.execPath, tsArgs, '', tsSide.home, tsSide.repo);

    assert.equal(py.status, ts.status);
    assert.equal(py.stdout, ts.stdout);
    assert.deepStrictEqual(tree(pySide.home, pySide.hash), tree(tsSide.home, tsSide.hash), 'state files differ');
  } finally {
    rmSync(pySide.root, { recursive: true, force: true });
    rmSync(tsSide.root, { recursive: true, force: true });
  }
});
