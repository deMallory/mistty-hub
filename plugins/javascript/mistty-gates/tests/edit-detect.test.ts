import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readCall, type ToolCall } from '../../../../shared/javascript/call.ts';
import {
  commitMarkerRefusal,
  isMutation,
  isTestPath,
  touchesSecret,
} from '../../../../shared/javascript/edit-detect.ts';

// Port of plugins/python/mistty-gates/tests/test_edit_detect.py: every row of
// the Python suite, run against the TypeScript port.

const CWD = '/repo';

const call = (tool: string, command?: string, extra: Record<string, unknown> = {}): ToolCall => {
  const toolInput: Record<string, unknown> = { ...extra };

  if (command !== undefined) {toolInput.command = command}
  const found = readCall({ cwd: CWD, tool_name: tool, tool_input: toolInput });
  assert.notEqual(found, null);

  return found as ToolCall;
};

const edits = (command: string): boolean => isMutation(call('file_system.bash', command));

const WRITES_BEHIND_READERS = [
  'echo hi > src/app.py',
  'echo hi>>src/app.py',
  'echo hi >| src/app.py',
  'echo hi &> src/app.py',
  'echo hi >&src/app.py',
  'echo hi 1>src/app.py',
  'cat > src/app.py <<EOF\nx\nEOF',
  'echo $(rm -rf src)',
  'echo `rm -rf src`',
  'cat <(rm -rf src)',
  'find . -delete',
  'find . -exec rm {} +',
  'find . -execdir rm {} +',
  'find . -fprint out.txt',
  'git diff --output=src/app.py',
  'git log --out=src/app.py',
  'git show --output=src/app.py HEAD',
  'tree -o src/app.py',
  'rg --pre ./x foo',
  'rg --hostname-bin=./x foo',
  'GIT_EXTERNAL_DIFF=./x git diff',
  './scripts/cat src/app.py',
  'git blame --textconv src/app.py',
  'git commit -m ship',
  'ls & rm -rf src',
  '(rm -rf src)',
  'if true; then rm x; fi',
  'echo \'unclosed',
];

const WRITING_FILTERS = [
  'sed -i \'s/old/new/\' notes.md',
  'sed -i.bak \'s/old/new/\' notes.md',
  'sed --in-place \'s/old/new/\' notes.md',
  'sed --in-place=.bak \'s/old/new/\' notes.md',
  'sed -ni \'s/a/b/\' notes.md',
  'sed -n \'1s/.*/PWNED/w src/app.py\' notes.md',
  'sed \'W /tmp/out\' notes.md',
  'sed \'1e echo hi\' notes.md',
  'sed \'s/old/new/e\' notes.md',
  'sed -e \'s/a/b/w out\' notes.md',
  'sort -o sorted.txt names.txt',
  'sort --output=sorted.txt names.txt',
  'sort -o/tmp/sorted.txt names.txt',
  'sort -T /tmp names.txt -o out.txt',
  'sort --compress-program=gzip names.txt',
  'uniq in out',
  'uniq -f 1 in out',
  'uniq --skip-fields=1 in out',
];

const READS = [
  'ls',
  'ls 2>&1',
  'ls >/dev/null',
  'git diff | head -20',
  'git show HEAD --stat',
  'rg \'>\' src',
  'find . -name \'*.py\'',
  'tree -L 2',
  'sort names.txt',
  'sort -u -n scores.txt',
  'sed -n \'2,$p\' chapter.md',
  'sed \'s/old/new/\' notes.md',
  'sed -n \'s/a/b/i\' notes.md',
  'sed -e \'s/a/b/i\' notes.md',
  'sed -f rewrite.sed notes.md',
  'cat data.txt | tr a-z A-Z',
  'cat package.json | jq .name',
  'rg TODO vibe | cut -d: -f1 | sort | uniq -c',
  'grep -o x f | sort | uniq -c',
  'sed \'s/a/b/\' f | tr -s \' \'',
  'ls # a comment',
];

test('writes behind read-only programs are edits', () => {
  for (const command of WRITES_BEHIND_READERS) {assert.ok(edits(command), command)}
});

test('writing variants of filters are edits', () => {
  for (const command of WRITING_FILTERS) {assert.ok(edits(command), command)}
});

test('read-only shell is not an edit', () => {
  for (const command of READS) {assert.ok(!edits(command), command)}
});

test('file writers and process input are edits', () => {
  for (const tool of [ 'file_system.write_file', 'file_system.edit', 'process.write' ]) {
    assert.ok(isMutation(call(tool, undefined, { file_path: 'src/app.py' })), tool);
  }
});

test('reads and unknown tools are not edits', () => {
  for (const tool of [ 'file_system.read_file', 'agents.spawn', 'some_mcp.tool' ]) {
    assert.ok(!isMutation(call(tool, undefined, { file_path: 'src/app.py' })), tool);
  }
});

test('process.start reads its command', () => {
  assert.ok(!isMutation(call('process.start', 'ls')));
  assert.ok(isMutation(call('process.start', 'rm -rf src')));
});

test('an env override makes any command an edit', () => {
  assert.ok(isMutation(call('process.start', 'git diff', { env: { X: '1' } })));
  assert.ok(!isMutation(call('process.start', 'git status', { env: {} })));
});

test('a shell without a command is an edit', () => {
  assert.ok(isMutation(call('file_system.bash')));
});

test('secret paths and commands', () => {
  assert.ok(touchesSecret(call('file_system.read_file', undefined, { file_path: '.env' })));
  assert.ok(touchesSecret(call('file_system.read_file', undefined, { path: 'k/id_rsa' })));
  assert.ok(!touchesSecret(call('file_system.read_file', undefined, { file_path: '.env.example' })));
  assert.ok(touchesSecret(call('file_system.bash', 'cat .env')));
  assert.ok(touchesSecret(call('file_system.bash', 'cat certs/a.pem')));
  assert.ok(!touchesSecret(call('file_system.bash', 'ls')));
});

test('an env override does not hide a secret', () => {
  const found = call('process.start', 'cat .env', { env: { LANG: 'C' } });
  assert.ok(touchesSecret(found));
});

test('secret redirects, globs and symlinks', () => {
  for (const command of [
    'cat<.env', 'echo x>.env', 'cat .en?', 'cat *env*', 'cat *.pem',
    'cat ./src/../.env', 'cat >.env.local', 'cat ".env"',
  ]) {assert.ok(touchesSecret(call('file_system.bash', command)), command)}

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-secret-ts-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    fs.mkdirSync(path.join(root, 'tests'));
    fs.writeFileSync(path.join(root, '.env'), 'TOKEN=x');
    fs.writeFileSync(path.join(root, 'src', 'app.py'), 'x = 1');
    fs.writeFileSync(path.join(root, 'tests', 'test_app.py'), 'x = 1');
    fs.symlinkSync(path.join(root, '.env'), path.join(root, 'cfg.txt'));
    fs.symlinkSync(path.join(root, 'src', 'app.py'), path.join(root, 'test_alias.py'));
    fs.symlinkSync(path.join(root, 'tests', 'test_app.py'), path.join(root, 'src', 'test_link.py'));
    const pathCall = readCall({
      cwd: root,
      tool_name: 'file_system.read_file',
      tool_input: { file_path: 'cfg.txt' },
    }) as ToolCall;

    assert.ok(touchesSecret(pathCall));
    const cmdCall = readCall({
      cwd: root,
      tool_name: 'file_system.bash',
      tool_input: { command: 'cat cfg.txt' },
    }) as ToolCall;

    assert.ok(touchesSecret(cmdCall));
    assert.ok(!isTestPath(path.join(root, 'tests', '..', 'src', 'app.py')));
    assert.ok(isTestPath(path.join(root, 'tests', 'test_app.py')));
    assert.ok(!isTestPath(path.join(root, 'test_alias.py')));
    assert.ok(isTestPath(path.join(root, 'src', 'test_link.py')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a malformed tool name with work fails closed', () => {
  const found = readCall({
    cwd: CWD,
    tool_name: [ 'file_system.bash' ],
    tool_input: { command: 'rm -rf src' },
  }) as ToolCall;

  assert.ok(isMutation(found));
});

const makeTree = (): { root: string; cleanup: () => void } => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-ts-'));

  for (const d of [ 'work/.git', 'work/src', 'work/vendor/lib/.git', 'scratch/repo/.git' ]) {
    fs.mkdirSync(path.join(dir, d), { recursive: true });
  }

  return { root: dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
};

const shellCall = (root: string, command: string, shellCwd?: string): ToolCall => {
  const toolInput: Record<string, unknown> = { command };

  if (shellCwd !== undefined) {toolInput.cwd = shellCwd}
  const found = readCall({
    cwd: path.join(root, 'work'),
    tool_name: 'process.start',
    tool_input: toolInput,
  });
  assert.notEqual(found, null);

  return found as ToolCall;
};

test('git after cd into another repository is an edit', () => {
  const { root, cleanup } = makeTree();
  try {
    for (const target of [ 'scratch/repo', 'work/vendor/lib' ]) {
      assert.ok(isMutation(shellCall(root, `cd ${path.join(root, target)} && git status`)), target);
    }
  } finally {
    cleanup();
  }
});

test('git with a cwd in another repository is an edit', () => {
  const { root, cleanup } = makeTree();
  try {
    assert.ok(isMutation(shellCall(root, 'git status', path.join(root, 'scratch', 'repo'))));
  } finally {
    cleanup();
  }
});

test('git after a cd the gate cannot follow is an edit', () => {
  const { root, cleanup } = makeTree();
  try {
    assert.ok(isMutation(shellCall(root, 'cd - && git status')));
  } finally {
    cleanup();
  }
});

test('git in the session repository is a read', () => {
  const { root, cleanup } = makeTree();
  try {
    for (const command of [ 'git status', 'git diff', 'git log --oneline', 'cd src && git status' ]) {
      assert.ok(!isMutation(shellCall(root, command)), command);
    }
  } finally {
    cleanup();
  }
});

test('reads elsewhere stay reads', () => {
  const { root, cleanup } = makeTree();
  try {
    assert.ok(!isMutation(shellCall(root, `cd ${path.join(root, 'scratch', 'repo')} && ls`)));
  } finally {
    cleanup();
  }
});

const git = (cwd: string, ...args: string[]): void => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
};

const markerCall = (repo: string, command: string): ToolCall => {
  const found = readCall({
    cwd: repo,
    tool_name: 'file_system.bash',
    tool_input: { command },
  });
  assert.notEqual(found, null);

  return found as ToolCall;
};

test('a staged marker refuses the commit and names the file', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-ts-repo-'));
  try {
    git(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, 'a.py'), 'x = 1\n<<<<<<< HEAD\ny\n=======\nz\n>>>>>>> b\n');
    git(repo, 'add', 'a.py');
    const reason = commitMarkerRefusal(markerCall(repo, 'git commit -m merge'));
    assert.notEqual(reason, null);
    assert.ok((reason ?? '').includes('a.py'));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('a global option cannot hide the commit', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-ts-repo-'));
  try {
    git(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, 'a.py'), '<<<<<<< HEAD\ny\n=======\nz\n>>>>>>> b\n');
    git(repo, 'add', 'a.py');
    assert.notEqual(commitMarkerRefusal(markerCall(repo, 'git -C . commit -m merge')), null);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('git -C, --git-dir and --work-tree find markers in the other repo', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-ts-repo-'));
  try {
    git(repo, 'init', '-q');
    const other = path.join(repo, 'other');
    fs.mkdirSync(other);
    git(other, 'init', '-q');
    fs.writeFileSync(path.join(other, 'b.py'), '<<<<<<< HEAD\ny\n=======\nz\n>>>>>>> b\n');
    git(other, 'add', 'b.py');
    const viaC = commitMarkerRefusal(markerCall(repo, `git -C ${other} commit -m merge`));
    assert.notEqual(viaC, null);
    assert.ok((viaC ?? '').includes('b.py'));
    const viaGitDir = commitMarkerRefusal(markerCall(
      repo,
      `git --git-dir=${path.join(other, '.git')} --work-tree=${other} commit -m merge`,
    ));
    assert.notEqual(viaGitDir, null);
    assert.ok((viaGitDir ?? '').includes('b.py'));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('a clean commit and a non-commit pass', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-ts-repo-'));
  try {
    git(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, 'a.py'), 'x = 1\n');
    git(repo, 'add', 'a.py');
    assert.equal(commitMarkerRefusal(markerCall(repo, 'git commit -m ok')), null);
    fs.writeFileSync(path.join(repo, 'b.py'), '<<<<<<< HEAD\ny\n=======\nz\n>>>>>>> b\n');
    assert.equal(commitMarkerRefusal(markerCall(repo, 'git status')), null);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('outside a repository the scan fails open', () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-ts-plain-'));
  try {
    assert.equal(commitMarkerRefusal(markerCall(plain, 'git commit -m x')), null);
  } finally {
    fs.rmSync(plain, { recursive: true, force: true });
  }
});
