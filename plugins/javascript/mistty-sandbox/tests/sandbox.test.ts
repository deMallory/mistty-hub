/**
 * Rows for lib/sandbox.ts, ported from the Python twin's test_sandbox.py
 * Library, LinkedWorktree and Hooks classes that do not need a real
 * sandbox-exec run (those stay macOS-only in the Python suite; the denial
 * parsing they exercise is covered here through denial()).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MISSING_BWRAP, MISSING_SEATBELT, OTHER_PLATFORM, WINDOWS_NOTICE } from '../constants/notices.ts';
import { ALLOW, DENY } from '../constants/policy.ts';
import type { Config, Policy } from '../types/policy.ts';
import type { SandboxDeps } from '../types/deps.ts';
import { shlexJoin } from '../utils/shell.ts';
import {
  bwrapArgv,
  decide,
  denial,
  eventCommand,
  expandWriteRoots,
  gitLinkedWorktreePaths,
  hint,
  isWrapped,
  loadConfig,
  outputText,
  policyForPaths,
  realDeps,
  seatbeltProfile,
  wrapCommand,
  writeProfile,
} from '../lib/sandbox.ts';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const EXECUTABLE_MODE = 0o755;
const ARGV_TAIL = 3;

/** A scratch home, repo and fake bin under the worktree's tmp/. */
interface ScratchEnv {
  root: string;
  home: string;
  repo: string;
  bin: string;
  deps: SandboxDeps;
  dispose: () => void;
}

/** "git" in binNames symlinks the real git, so git runs only inside the temp repo. */
const scratch = (binNames: readonly string[] = []): ScratchEnv => {
  mkdirSync(join(ROOT, 'tmp'), { recursive: true });
  const root = mkdtempSync(join(ROOT, 'tmp', 'mistty-sandbox-unit-'));
  const home = join(root, 'vibe-home');
  const repo = join(root, 'repo');
  const bin = join(root, 'bin');

  for (const folder of [ home, repo, bin ]) {
    mkdirSync(folder, { recursive: true });
  }

  for (const name of binNames) {
    if ('git' === name) {
      symlinkSync(findOnPath('git'), join(bin, name));
    } else {
      writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n', 'utf8');
      chmodSync(join(bin, name), EXECUTABLE_MODE);
    }
  }

  const deps = realDeps({ ...process.env, PATH: bin, VIBE_HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });

  return { root, home, repo, bin, deps, dispose: () => rmSync(root, { recursive: true, force: true }) };
};

/** Finds an executable on the test runner's PATH. */
const findOnPath = (name: string): string => {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if ('' === dir) {
      continue;
    }
    const candidate = join(dir, name);

    try {
      if (statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Keep looking.
    }
  }
  throw new Error(`${name} not on PATH`);
};

/** Writes a config into the scratch home and reloads it. */
const withConfig = (s: { home: string; deps: SandboxDeps }, text: string | null): Config => {
  if (null !== text) {
    const folder = join(s.home, 'mistty-hub', 'sandbox');

    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'config.toml'), text, 'utf8');
  }

  return loadConfig(s.deps);
};

const policy = (enabled: boolean, network: string, writable: readonly string[]): Policy => ({ enabled, network, writable });

test('a disabled policy leaves the command unwrapped', () => {
  const s = scratch();

  try {
    const wrap = wrapCommand('echo hi', s.repo, policy(false, DENY, []), s.deps, 'darwin');

    assert.deepEqual(wrap, { command: 'echo hi', notice: null, sandboxed: false });
  } finally {
    s.dispose();
  }
});

test('a missing or damaged config keeps the wrap off', () => {
  const s = scratch();

  try {
    assert.equal(false, withConfig(s, null).enabled);
    assert.equal(false, withConfig(s, 'enabled = [').enabled);
    const config = withConfig(s, 'enabled = true\nnetwork = "deny"\nwritable_paths = ["~/x", 3]\n');

    assert.deepEqual(config, { enabled: true, writable_paths: [ '~/x' ], network: DENY });
  } finally {
    s.dispose();
  }
});

test('the seatbelt profile names the write root and the network policy', () => {
  const s = scratch();

  try {
    const allowed = join(s.repo, 'work');
    const profile = seatbeltProfile(policyForPaths([ allowed ], s.deps, DENY));

    assert.ok(profile.includes('(deny default)'));
    assert.ok(profile.includes('(allow file-read*)'));
    assert.ok(profile.includes(`(subpath "${allowed}")`));
    assert.ok(profile.includes('(deny network*)'));
  } finally {
    s.dispose();
  }
});

test('an allowed network is not unshared and the profile allows it', () => {
  const s = scratch();

  try {
    const p = policyForPaths([ s.repo ], s.deps, ALLOW);

    assert.ok(!bwrapArgv([ '/bin/echo' ], s.repo, p, 'bwrap', s.deps).includes('--unshare-net'));
    assert.ok(seatbeltProfile(p).includes('(allow network*)'));
  } finally {
    s.dispose();
  }
});

test('bubblewrap argv unshares the network when denied and binds the write root', () => {
  const s = scratch();

  try {
    const p = policyForPaths([ s.repo ], s.deps, DENY);
    const argv = bwrapArgv([ '/bin/echo', 'hi' ], s.repo, p, 'bwrap', s.deps);

    assert.equal('bwrap', argv[0]);
    assert.ok(argv.includes('--unshare-net'));
    assert.ok(argv.includes('--bind'));
    assert.ok(argv.includes('/bin/echo'));
    assert.deepEqual(argv.slice(-ARGV_TAIL), [ '--', '/bin/echo', 'hi' ]);
  } finally {
    s.dispose();
  }
});

test('other platforms run unsandboxed and say so', () => {
  const s = scratch();

  try {
    const p = policyForPaths([ s.repo ], s.deps, ALLOW);

    assert.deepEqual(
      wrapCommand('ls', s.repo, p, s.deps, 'win32'),
      { command: 'ls', notice: WINDOWS_NOTICE, sandboxed: false },
    );
    assert.deepEqual(
      wrapCommand('ls', s.repo, p, s.deps, 'sunos5'),
      { command: 'ls', notice: OTHER_PLATFORM, sandboxed: false },
    );
  } finally {
    s.dispose();
  }
});

test('a missing binary runs the command unsandboxed and says so', () => {
  const s = scratch();

  try {
    const p = policyForPaths([ s.repo ], s.deps, ALLOW);

    assert.deepEqual(
      wrapCommand('ls', s.repo, p, s.deps, 'darwin'),
      { command: 'ls', notice: MISSING_SEATBELT, sandboxed: false },
    );
    assert.deepEqual(
      wrapCommand('ls', s.repo, p, s.deps, 'linux'),
      { command: 'ls', notice: MISSING_BWRAP, sandboxed: false },
    );
  } finally {
    s.dispose();
  }
});

test('denial reads the refused path or host out of the sandbox output', () => {
  assert.deepEqual(denial('sandbox-exec: /tmp/secret: Operation not permitted'), {
    message: 'sandbox denied write to /tmp/secret', path: '/tmp/secret', host: null,
  });
  assert.deepEqual(denial('cp: cannot open \'/etc/x\': Permission denied'), {
    message: 'sandbox denied write to /etc/x', path: '/etc/x', host: null,
  });
  assert.deepEqual(denial('curl: (6) Could not resolve host: example.test'), {
    message: 'sandbox denied network to example.test', path: null, host: 'example.test',
  });
  assert.equal(null, denial('all good\n'));
});

test('the profile is written once per policy', () => {
  const s = scratch();

  try {
    const first = writeProfile('(version 1)', s.deps);

    assert.equal(writeProfile('(version 1)', s.deps), first);
    assert.equal('(version 1)', readFileSync(first, 'utf8'));
    assert.equal(1, readdirSync(join(s.home, 'mistty-hub', 'sandbox', 'profiles')).length);
  } finally {
    s.dispose();
  }
});

test('expand_write_roots keeps abspath, realpath and private twins in order', () => {
  const s = scratch();

  try {
    assert.deepEqual(expandWriteRoots([ '/nowhere/a', '/nowhere/a//b/./c', '', ' /nowhere/a/ ' ], s.deps), [
      '/nowhere/a',
      '/nowhere/a/b/c',
    ]);
  } finally {
    s.dispose();
  }
});

test('is_wrapped reads the first word only', () => {
  assert.ok(isWrapped('bwrap --ro-bind / / ls'));
  assert.ok(isWrapped('/usr/bin/sandbox-exec -f p.sb sh -c ls'));
  assert.ok(!isWrapped('ls -la'));
  assert.ok(!isWrapped('echo \'x'));
});

test('shlexJoin quotes only what needs it', () => {
  assert.equal('a', shlexJoin([ 'a' ]));
  assert.equal('a \'b c\'', shlexJoin([ 'a', 'b c' ]));
  assert.equal('\'a b\'', shlexJoin([ 'a b' ]));
  assert.equal('\'\'', shlexJoin([ '' ]));
  assert.equal('\'it\'"\'"\'s\'', shlexJoin([ 'it\'s' ]));
});

test('outputText joins stdout and stderr unless the run was clean', () => {
  assert.equal(null, outputText({ returncode: 0, stdout: 'x', stderr: 'y' }, null));
  assert.equal(null, outputText({ returncode: false }, null));
  assert.equal('out\nerr', outputText({ returncode: 1, stdout: 'out', stderr: 'err' }, null));
  assert.equal('plain text', outputText(null, 'plain text'));
  assert.equal('', outputText(null, null));
});

test('eventCommand reads the command string only', () => {
  assert.equal('ls', eventCommand({ command: 'ls' }));
  assert.equal(null, eventCommand({ command: 5 }));
  assert.equal(null, eventCommand(null));
});

test('hint names the denied path and the config, and ignores the rest', () => {
  const s = scratch();

  try {
    const command = '/usr/bin/sandbox-exec -f p.sb /bin/bash -c ls';
    const text = hint(
      command,
      { returncode: 1, stdout: '', stderr: 'touch: /etc/x: Operation not permitted' },
      null,
      s.deps,
    );

    assert.ok(null !== text && text.includes('sandbox denied write to /etc/x'));
    assert.ok(null !== text && text.includes('writable_paths'));
    assert.ok(null !== text && text.includes(join(s.home, 'mistty-hub', 'sandbox', 'config.toml')));
    assert.equal(null, hint('touch /etc/x', { returncode: 1, stderr: 'x' }, null, s.deps));
    assert.equal(null, hint(command, { returncode: 0, stderr: 'x' }, null, s.deps));
    assert.equal(null, hint(command, null, 'no denial here', s.deps));

    const hostText = hint(command, { returncode: 1, stderr: 'Could not resolve host: example.test' }, null, s.deps);

    assert.ok(null !== hostText && hostText.includes('sandbox denied network to example.test'));
    assert.ok(null !== hostText && hostText.includes('network = "allow"'));
  } finally {
    s.dispose();
  }
});

const hasGit = (): boolean => {
  const done = spawnSync('git', [ '--version' ], { encoding: 'utf8' });

  return 0 === done.status;
};

/** Seeds a primary checkout with two linked worktrees, like the Python suite. */
const seedLinked = (s: { repo: string }): { primary: string; linked: string; common: string } => {
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t',
  };
  const git = (cwd: string, ...args: string[]): void => {
    const done = spawnSync('git', [ '-C', cwd, ...args ], { encoding: 'utf8', env: gitEnv, timeout: 15000 });

    assert.equal(0, done.status, `git ${args.join(' ')}: ${done.stderr}`);
  };
  const primary = join(s.repo, 'primary');
  const linked = join(s.repo, 'linked');

  mkdirSync(primary, { recursive: true });
  git(primary, 'init', '-q', '-b', 'main');
  writeFileSync(join(primary, 'a.txt'), 'a\n', 'utf8');
  git(primary, 'add', 'a.txt');
  git(primary, 'commit', '-q', '-m', 'init');
  git(primary, 'worktree', 'add', '-q', '-b', 'me/linked', linked);
  git(primary, 'worktree', 'add', '-q', '-b', 'other', join(s.repo, 'other'));

  return { primary, linked, common: join(primary, '.git') };
};

test('a linked worktree may write its git dir, objects and branch', { skip: !hasGit() && 'git is not on this machine' }, () => {
  const s = scratch([ 'git' ]);

  try {
    const { primary, linked, common } = seedLinked(s);
    const perFile = gitLinkedWorktreePaths(linked, s.deps, true);
    const heads = join(common, 'refs', 'heads', 'me');

    assert.deepEqual(new Set(perFile), new Set([
      join(common, 'worktrees', 'linked'),
      join(common, 'objects'),
      join(heads, 'linked'),
      `${join(heads, 'linked')}.lock`,
      join(common, 'logs', 'refs', 'heads', 'me', 'linked'),
    ]));

    const dirs = gitLinkedWorktreePaths(linked, s.deps, false);

    assert.ok(dirs.includes(join(common, 'refs', 'heads', 'me')));
    assert.ok(dirs.includes(join(common, 'logs', 'refs', 'heads', 'me')));
    assert.ok(!dirs.includes(join(common, 'refs', 'heads')));
    assert.deepEqual([], gitLinkedWorktreePaths(primary, s.deps));
  } finally {
    s.dispose();
  }
});

test('the policy leaves the rest of the shared git dir read-only', { skip: !hasGit() && 'git is not on this machine' }, () => {
  const s = scratch([ 'git' ]);

  try {
    const { linked, common } = seedLinked(s);
    const writable = decide(linked, { enabled: true, writable_paths: [], network: ALLOW }, s.deps).writable;

    for (const denied of [ common, join(common, 'config'), join(common, 'hooks'), join(common, 'refs') ]) {
      assert.ok(!writable.includes(denied), denied);
    }
    assert.ok(!writable.includes(join(common, 'worktrees', 'other')));
  } finally {
    s.dispose();
  }
});
