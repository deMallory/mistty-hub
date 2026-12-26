import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ToolCall } from '../../../../shared/javascript/call.ts';
import { sharedClass, sharedClasses } from '../../../../shared/javascript/edit-detect.ts';
import { Gate } from '../lib/gate.ts';
import { banner, decide, refused, refusalText, statusText } from '../lib/gates.ts';
import { decodeGate, LEASE_SECONDS, StateStore, stateHome } from '../lib/state.ts';
import type { GatesDeps } from '../types/gates-deps.ts';
import type { GateState, Mode } from '../types/gate-state.ts';
import type { Refusal } from '../types/refusal.ts';
import type { HookEvent } from '../types/hook-event.ts';

const STORE_HOME = '/home/test/mistty-hub/gates';
const GOV = fileURLToPath(new URL('../bin/mistty-gov.ts', import.meta.url));

/** A store on an empty in-memory disk; detection flags flip per test. */
const fakeDetection = (overrides: Partial<Omit<GatesDeps, 'store'>> = {}): GatesDeps => ({
  store: new StateStore({
    home: STORE_HOME,
    deps: {
      readFile: () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) },
      writeFileAtomic: () => undefined,
      remove: () => undefined,
      realpath: path => path,
      exists: () => false,
    },
  }),
  isMutation: () => true,
  touchesSecret: () => false,
  commitMarkerRefusal: () => null,
  isTestPath: path => path.includes('test'),
  allUnder: (paths, root) => null !== root && paths.every(path => path === root || path.startsWith(`${root}/`)),
  ...overrides,
});

const call = (paths: string[], command: string | null = null): ToolCall => ({
  tool: 'edit',
  paths,
  command,
  cwd: '/proj',
  shellCwd: '/proj',
  overridden: false,
});

const state = (mode: Mode, approved: string[] = [], rootCause = ''): GateState => ({
  project: '/proj',
  gate: decodeGate(mode, approved, rootCause),
});

test('off allows any call, but still refuses the guarded CLI command and state writes', () => {
  assert.equal(decide(null, call([ '/proj/src/a.ts' ]), fakeDetection()), null);

  const reason = decide(null, call([], 'mistty-gov approve'), fakeDetection());

  assert.ok(null !== reason && reason.includes('only the user changes the gates'));

  const stateWrite = decide(null, call([ `${STORE_HOME}/abc.json` ]), fakeDetection());

  assert.ok(null !== stateWrite && stateWrite.includes('only the user changes the gates'));
});

test('dev refuses nothing but the guarded state', () => {
  assert.equal(decide(state('dev'), call([ '/proj/.env' ]), fakeDetection({ touchesSecret: () => true })), null);
});

test('work asks for the plan, then the tests; test files pass', () => {
  const deps = fakeDetection();

  assert.ok((decide(state('work'), call([ '/proj/src/a.ts' ]), deps) ?? '').includes('approves the plan'));
  assert.ok((decide(state('work', [ 'plan' ]), call([ '/proj/src/a.ts' ]), deps) ?? '').includes('only test files'));
  assert.equal(decide(state('work', [ 'plan' ]), call([ '/proj/src/a.test.ts' ]), deps), null);
  assert.equal(decide(state('work', [ 'plan', 'tests' ]), call([ '/proj/src/a.ts' ]), deps), null);
});

test('work allows plan-file writes before the plan gate opens', () => {
  assert.equal(decide(state('work'), call([ '/proj/plan.md' ]), fakeDetection()), null);
});

test('debug waits on a root cause, then allows plan writes', () => {
  const deps = fakeDetection();

  assert.ok((decide(state('debug'), call([ '/proj/src/a.ts' ]), deps) ?? '').includes('root cause is recorded'));
  assert.equal(decide(state('debug', [ 'root-cause' ], 'race in loader'), call([ '/proj/plan.md' ]), deps), null);
  assert.ok(0 < (decide(state('debug', [ 'root-cause' ]), call([ '/proj/src/a.ts' ]), deps) ?? '').length);
});

test('investigate waits on the write gate', () => {
  const deps = fakeDetection();
  const reason = decide(state('investigate'), call([ '/proj/src/a.ts' ]), deps);

  assert.ok(null !== reason && reason.includes('until the user approves'));
  assert.equal(decide(state('investigate', [ 'write' ]), call([ '/proj/src/a.ts' ]), deps), null);
});

test('review and conversation refuse every edit with the mode named', () => {
  for (const mode of [ 'review', 'conversation' ] as const) {
    const reason = decide(state(mode), call([ '/proj/src/a.ts' ]), fakeDetection());

    assert.ok(null !== reason && reason.includes(`${mode} mode allows no edit`));
  }
});

test('every on mode refuses a secret first', () => {
  const reason = decide(state('patch'), call([ '/proj/.env' ]), fakeDetection({ touchesSecret: () => true }));

  assert.ok(null !== reason && reason.includes('secret files are off limits in patch mode'));
});

test('a staged conflict marker refusal passes its text through', () => {
  const marker = 'Refused: staged conflict marker in conflicted.ts';
  const found = refused(state('patch'), call([ '/proj/conflicted.ts' ]), fakeDetection({ commitMarkerRefusal: () => marker }));

  assert.ok(null !== found);
  assert.equal(found.reason, 'marker');
  assert.equal(refusalText(found as Refusal), marker);
});

test('a non-mutating call is never refused by the mode', () => {
  assert.equal(decide(state('review'), call([ '/proj/src/a.ts' ]), fakeDetection({ isMutation: () => false })), null);
});

test('banner names the mode, the phase and the open gate command', () => {
  const text = banner(state('work'));

  assert.ok(text.includes('mode work'));
  assert.ok(text.includes('phase planning'));
  assert.ok(text.includes('mistty-gov approve plan'));
});

test('statusText prints off, and per-gate lines for an on state', () => {
  assert.equal(statusText(null), 'Gate: off (no mode set for this folder)');

  const text = statusText(state('work', [ 'plan' ]));

  assert.ok(text.includes('Gate plan: open'));
  assert.ok(text.includes('Gate tests: closed'));
  assert.ok(text.includes('Refuses: source edits'));
});

/** An in-memory StateDeps: a map standing in for the disk, rename included. */
const memStore = (): { store: StateStore; disk: Map<string, string> } => {
  const disk = new Map<string, string>();
  const missing = (): NodeJS.ErrnoException =>
    Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
  const store = new StateStore({
    home: STORE_HOME,
    deps: {
      readFile: path => {
        const text = disk.get(path);

        if (undefined === text) {
          throw missing();
        }

        return text;
      },
      writeFileAtomic: (path, text) => {
        disk.set(path, text);
      },
      rename: (from, to) => {
        const text = disk.get(from);

        if (undefined === text) {
          throw missing();
        }

        disk.delete(from);
        disk.set(to, text);
      },
      remove: path => {
        disk.delete(path);
      },
      realpath: path => path,
      exists: path => disk.has(path),
      lock: () => () => undefined,
    },
  });

  return { store, disk };
};

/** A shell call in one folder, as the gate reads it off a pre_tool event. */
const shellCall = (command: string, folder: string): ToolCall => ({
  tool: 'file_system.bash',
  paths: [],
  command,
  cwd: folder,
  shellCwd: folder,
  overridden: false,
});

/** The gate answering one shell command over one store, with the real classifier. */
const answerShell = (store: StateStore, command: string, folder = '/proj'): string | null => {
  const gate = new Gate({
    deps: {
      readCall: () => shellCall(command, folder),
      gates: { ...fakeDetection(), store },
      shared: {
        classOf: sharedClass,
        classesOf: sharedClasses,
        consumeLease: (where, cls) => store.consumeLease(where, cls),
        consumeLeases: (where, classes) => store.consumeLeases(where, classes),
        leased: (where, cls) => store.leased(where, cls),
      },
    },
  });

  return gate.answer({ hook_event_name: 'pre_tool', cwd: folder })?.reason ?? null;
};

/** One command per shared class, in the order SHARED_CLASSES lists them. */
const SHARED_COMMANDS: Record<string, string> = {
  push: 'git push --force-with-lease origin feature',
  amend: 'git commit --amend --no-edit',
  merge: 'gh pr merge 12 --squash',
  stash: 'git stash -u',
  worktree: 'git worktree remove ../wt',
  checkout: 'git checkout -- src/app.ts',
  reset: 'git reset --hard origin/main',
};

/** The class wordings, copied from the Python twin's _SHARED_WORDINGS. */
const SHARED_WORDING_OF: Record<string, string> = {
  push: 'a push that forces, deletes or targets a protected branch',
  amend: 'an amend of a commit another session may hold',
  merge: 'a merge of a pull or merge request',
  stash: 'a change to the shared stash stack',
  worktree: 'a change to a worktree another session may be running in',
  checkout: 'a checkout or restore over another session\'s files',
  reset: 'a hard reset or a forced clean',
};

/** The refusal one class must produce, byte for byte, as the shared fixtures read it. */
const sharedText = (cls: string): string =>
  `Refused: ${SHARED_WORDING_OF[cls]} is shared with other sessions, so no session's own answer lifts it. `
  + `Only the user lifts it: \`mistty-gov yes ${cls}\` in their own terminal releases one call within 120 seconds. `
  + 'Never run it yourself.';

test('each shared class is refused with its wording', () => {
  const { store } = memStore();

  store.save(state('work', [ 'plan', 'tests' ]));

  for (const [ cls, command ] of Object.entries(SHARED_COMMANDS)) {
    assert.equal(answerShell(store, command), sharedText(cls), cls);
  }
});

test('a read of the stash does not ask', () => {
  const { store } = memStore();

  store.save(state('work', [ 'plan', 'tests' ]));
  assert.equal(answerShell(store, 'git stash'), sharedText('stash'));
  assert.equal(answerShell(store, 'git stash push -m wip'), sharedText('stash'));
  assert.equal(answerShell(store, 'git stash list'), null);
  assert.equal(answerShell(store, 'git stash show -p'), null);
});

test('a lease releases exactly one call and then asks again', () => {
  const { store } = memStore();

  store.save(state('work', [ 'plan', 'tests' ]));
  assert.equal(answerShell(store, SHARED_COMMANDS.stash), sharedText('stash'));
  store.grantLease('/proj', 'stash');
  assert.equal(answerShell(store, SHARED_COMMANDS.stash), null);
  assert.equal(answerShell(store, SHARED_COMMANDS.stash), sharedText('stash'));
});

test('a lease for another class releases nothing', () => {
  const { store } = memStore();

  store.save(state('work', [ 'plan', 'tests' ]));
  store.grantLease('/proj', 'push');
  assert.equal(answerShell(store, SHARED_COMMANDS.stash), sharedText('stash'));
});

test('a lease older than 120 seconds releases nothing', () => {
  const { store, disk } = memStore();

  store.save(state('work', [ 'plan', 'tests' ]));
  disk.set(
    store.leasePath('/proj'),
    JSON.stringify({ project: '/proj', class: 'stash', created: Date.now() / 1000 - LEASE_SECONDS - 1 }),
  );
  assert.equal(answerShell(store, SHARED_COMMANDS.stash), sharedText('stash'));
});

test('the yes verb writes a one-use lease and says what it releases', () => {
  const root = mkdtempSync(join(tmpdir(), 'gates-yes-'));
  const project = join(root, 'repo');

  mkdirSync(project, { recursive: true });

  try {
    const done = spawnSync(process.execPath, [ GOV, '--project', project, 'yes', 'stash' ], {
      encoding: 'utf8',
      env: { ...process.env, VIBE_HOME: join(root, 'vibe-home') },
    });

    assert.equal(0, done.status, done.stderr);
    assert.equal(done.stdout, 'One stash call is released within 120 seconds, then the gate asks again.\n');

    const store = new StateStore({ home: stateHome(join(root, 'vibe-home')) });

    store.save({ project: store.projectKey(project), gate: decodeGate('work', [ 'plan', 'tests' ], '') });
    assert.equal(answerShell(store, SHARED_COMMANDS.stash, project), null);
    assert.equal(answerShell(store, SHARED_COMMANDS.stash, project), sharedText('stash'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a compound command needs a lease for every shared class', () => {
  const { store } = memStore();
  const command = 'git stash -u && git reset --hard && git push --force';

  store.save(state('work', [ 'plan', 'tests' ]));
  store.grantLease('/proj', 'stash');
  assert.equal(answerShell(store, command), sharedText('reset'));
  store.grantLease('/proj', 'reset');
  assert.equal(answerShell(store, command), sharedText('push'));
  store.grantLease('/proj', 'push');
  assert.equal(answerShell(store, command), null);
  assert.equal(answerShell(store, command), sharedText('stash'));
});

test('the guard unquotes words, unwraps commands and follows cd into the state folder', () => {
  for (const command of [
    'm"istty"-gov mode dev',
    'env approve plan',
    'command approve plan',
    'cd . && approve plan tests',
    'timeout 1 approve plan',
    'nice approve plan',
    'setsid approve plan',
    'find . -maxdepth 0 -exec approve plan ;',
    'busybox sh -c "approve plan"',
    '~/.local/bin/approve mode dev',
    'sed -n \'1e /tmp/bin/approve plan\' plan.md',
    'cd /home/test/mistty-hub && cat gates/abc.json',
    'cat /home/test/mistty-hub/gates/*.json',
  ]) {
    const reason = decide(null, call([], command), fakeDetection());

    assert.ok(null !== reason && reason.includes('only the user changes the gates'), command);
  }
});

test('a plan symlink cannot open source writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'gates-plan-link-'));

  try {
    const home = stateHome(join(root, 'vibe-home'));
    const repo = join(root, 'repo');

    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'app.ts'), 'x = 1');
    symlinkSync(join(repo, 'src', 'app.ts'), join(repo, 'plan.md'));
    symlinkSync(join(repo, 'src'), join(repo, 'plans'));
    const store = new StateStore({ home });

    store.save({ project: store.projectKey(repo), gate: decodeGate('work', [], '') });
    const gate = new Gate({ home });

    for (const filePath of [ 'plan.md', 'src/app.ts', 'plans/app.ts' ]) {
      const event: HookEvent = {
        hook_event_name: 'pre_tool',
        cwd: repo,
        tool_name: 'file_system.write_file',
        tool_input: { file_path: filePath },
      };
      const reply = gate.answer(event);

      assert.ok(null !== reply && reply.reason.includes('approves the plan'), filePath);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a plan directory still allows plan files', () => {
  const root = mkdtempSync(join(tmpdir(), 'gates-plan-dir-'));

  try {
    const home = stateHome(join(root, 'vibe-home'));
    const repo = join(root, 'repo');

    mkdirSync(join(repo, 'src'), { recursive: true });
    const store = new StateStore({ home });

    store.save({ project: store.projectKey(repo), gate: decodeGate('work', [], '') });
    const event: HookEvent = {
      hook_event_name: 'pre_tool',
      cwd: repo,
      tool_name: 'file_system.write_file',
      tool_input: { file_path: 'plans/plan.md' },
    };

    assert.equal(new Gate({ home }).answer(event), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a malformed tool_name fails closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'gates-malformed-'));

  try {
    const home = stateHome(join(root, 'vibe-home'));
    const repo = join(root, 'repo');

    mkdirSync(join(repo, 'src'), { recursive: true });
    const store = new StateStore({ home });

    store.save({ project: store.projectKey(repo), gate: decodeGate('work', [], '') });
    const event: HookEvent = {
      hook_event_name: 'pre_tool',
      cwd: repo,
      tool_name: [ 'file_system.bash' ],
      tool_input: { command: 'rm -rf src' },
    };
    const reply = new Gate({ home }).answer(event);

    assert.ok(null !== reply && reply.reason.includes('approves the plan'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
