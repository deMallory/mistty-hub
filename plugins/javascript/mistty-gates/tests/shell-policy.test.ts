import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeShellCommandPolicy,
  gitRepositoryIdentity,
  gitRepositoryRequiresApproval,
  hasOptionGuardrails,
  pathCandidates,
} from '../../../../shared/javascript/shell-policy.ts';

// Direct rows over the option policies, one per program the gate knows.

test('sed in-place variants require approval, plain sed does not', () => {
  assert.equal(analyzeShellCommandPolicy([ 'sed', '-i', 's/a/b/', 'f' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'sed', '--in-place=.bak', 's/a/b/', 'f' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'sed', '-n', 's/a/b/i', 'f' ]).requiresApproval, false);
});

test('sed w, W, e and s///e require approval', () => {
  for (const tokens of [
    [ 'sed', 'w out', 'f' ],
    [ 'sed', 'W out', 'f' ],
    [ 'sed', '1e echo hi', 'f' ],
    [ 'sed', 's/a/b/e', 'f' ],
    [ 'sed', 's,a\\,b,c,e', 'f' ],
    [ 'sed', '-e', 's/a/b/w out', 'f' ],
  ]) {assert.equal(analyzeShellCommandPolicy(tokens).requiresApproval, true, tokens.join(' '))}

  for (const tokens of [
    [ 'sed', 's/a/b/', 'f' ],
    [ 'sed', 's/a/b/g', 'f' ],
    [ 'sed', 's,a\\,b,c,', 'f' ],
    [ 'sed', '-f', 'rewrite.sed', 'f' ],
  ]) {assert.equal(analyzeShellCommandPolicy(tokens).requiresApproval, false, tokens.join(' '))}
});

test('sort output and compress-program require approval', () => {
  assert.equal(analyzeShellCommandPolicy([ 'sort', '-o', 'out', 'in' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'sort', '--output=out', 'in' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'sort', '-u', 'in' ]).requiresApproval, false);
});

test('git readers flag repository inspection, writers require approval', () => {
  const status = analyzeShellCommandPolicy([ 'git', 'status' ]);
  assert.equal(status.requiresApproval, false);
  assert.equal(status.inspectGitRepository, true);
  assert.equal(analyzeShellCommandPolicy([ 'git', 'diff', '--output=f' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'git', 'log', '--out=f' ]).requiresApproval, true);
});

test('tree and find side-effecting options require approval', () => {
  assert.equal(analyzeShellCommandPolicy([ 'tree', '-o', 'f' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'tree', '-L', '2' ]).requiresApproval, false);
  assert.equal(analyzeShellCommandPolicy([ 'find', '.', '-delete' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'find', '.', '-name', '*.py' ]).requiresApproval, false);
});

test('date set and uniq output require approval', () => {
  assert.equal(analyzeShellCommandPolicy([ 'date', '--set=now' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'date', '-j' ]).requiresApproval, false);
  assert.equal(analyzeShellCommandPolicy([ 'uniq', 'in', 'out' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'uniq', 'in' ]).requiresApproval, false);
});

test('less startup commands and checksums', () => {
  assert.equal(analyzeShellCommandPolicy([ 'less', '-k', 'file' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'less', 'file' ]).requiresApproval, false);
  assert.equal(analyzeShellCommandPolicy([ 'sha256sum', '--check', 'f' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'sha256sum', 'f' ]).requiresApproval, false);
});

test('option path values are nominated', () => {
  assert.deepEqual(analyzeShellCommandPolicy([ 'grep', '--file=f', 'x' ]).optionPathValues, [ 'f' ]);
  assert.deepEqual(analyzeShellCommandPolicy([ 'diff', '-X', 'f', 'a', 'b' ]).optionPathValues, [ 'f' ]);
  assert.deepEqual(analyzeShellCommandPolicy([ 'du', '--files0-from=f' ]).optionPathValues, [ 'f' ]);
  assert.equal(analyzeShellCommandPolicy([ 'du', '--files0-from=f' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'wc', '--files0-from=f' ]).requiresApproval, true);
  assert.equal(analyzeShellCommandPolicy([ 'file', '--compile' ]).requiresApproval, true);
});

test('path candidates include positionals only when asked', () => {
  // tree's own policy inspects positional paths, so both the option value and
  // the positionals are nominated; the Python twin returns the same tuple.
  assert.deepEqual(pathCandidates([ 'tree', '--gitfile', 'g', '.' ], false), [ 'g', 'g', '.' ]);
  assert.deepEqual(pathCandidates([ 'ls', 'a', 'b' ], false), []);
  assert.deepEqual(pathCandidates([ 'ls', 'a', 'b' ], true), [ 'a', 'b' ]);
});

test('hasOptionGuardrails names the option-gated programs', () => {
  assert.equal(hasOptionGuardrails([ 'sed', '-i' ]), true);
  assert.equal(hasOptionGuardrails([ 'ls' ]), false);
});

test('git repository identity follows the .git directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-ts-'));
  try {
    fs.mkdirSync(path.join(root, 'work', '.git'), { recursive: true });
    fs.mkdirSync(path.join(root, 'other', '.git'), { recursive: true });
    const a = gitRepositoryIdentity(path.join(root, 'work'));
    fs.mkdirSync(path.join(root, 'work', 'sub'), { recursive: true });
    const b = gitRepositoryIdentity(path.join(root, 'other'));
    assert.notEqual(a, null);
    assert.equal(gitRepositoryIdentity(path.join(root, 'work', 'sub')), a);
    assert.notEqual(a, b);
    assert.equal(gitRepositoryIdentity(path.join(root, 'plain')), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('git repository config with an active pager requires approval', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-ts-'));
  try {
    fs.mkdirSync(path.join(root, 'repo', '.git'), { recursive: true });
    fs.mkdirSync(path.join(root, 'clean', '.git'), { recursive: true });
    fs.writeFileSync(path.join(root, 'clean', '.git', 'config'), '[core]\n');
    fs.writeFileSync(path.join(root, 'repo', '.git', 'config'), '[core]\n\tpager = cat\n');
    const repo = path.join(root, 'repo');
    const clean = path.join(root, 'clean');

    assert.equal(gitRepositoryRequiresApproval([ 'git', 'status' ], clean), false);
    assert.equal(gitRepositoryRequiresApproval([ 'git', 'show' ], clean), false);
    assert.equal(gitRepositoryRequiresApproval([ 'git', 'status' ], repo), true);
    assert.equal(gitRepositoryRequiresApproval([ 'git', 'show' ], repo), true);
    assert.equal(gitRepositoryRequiresApproval([ 'git', 'blame', 'a.py' ], repo), true);
    assert.equal(gitRepositoryRequiresApproval([ 'git', '-C', repo, 'show', 'HEAD' ], clean), true);
    assert.equal(gitRepositoryRequiresApproval([ 'git', `--git-dir=${path.join(repo, '.git')}`, 'show', 'HEAD' ], clean), true);
    fs.writeFileSync(path.join(root, 'repo', '.git', 'config'), '[core]\n\tpager =\n');
    assert.equal(gitRepositoryRequiresApproval([ 'git', 'status' ], repo), false);
    fs.writeFileSync(path.join(root, 'repo', '.git', 'config'), '[include]\n\tpath = extra\n');
    assert.equal(gitRepositoryRequiresApproval([ 'git', 'status' ], repo), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
