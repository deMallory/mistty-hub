import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  decodeGate,
  hashProject,
  parseMode,
  StateStore,
  stateHome,
  type StateDeps,
} from '../lib/state.ts';
import type { GateState } from '../types/gate-state.ts';

const HOME = '/home/test/mistty-hub/gates';

/** An in-memory StateDeps: a map standing in for the disk. */
const memFs = (files: Record<string, string> = {}): { files: Map<string, string>; deps: Omit<StateDeps, 'home'> } => {
  const disk = new Map<string, string>(Object.entries(files));
  const enoent = (): NodeJS.ErrnoException => Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });

  return {
    files: disk,
    deps: {
      readFile: path => {
        const text = disk.get(path);

        if (undefined === text) {
          throw enoent();
        }

        return text;
      },
      writeFileAtomic: (path, text) => {
        disk.set(path, text);
      },
      remove: path => {
        if (!disk.delete(path)) {
          throw enoent();
        }
      },
      rename: (from, to) => {
        const text = disk.get(from);

        if (undefined === text) {
          throw enoent();
        }

        disk.delete(from);
        disk.set(to, text);
      },
      realpath: path => path,
      exists: path => disk.has(path),
      lock: () => () => undefined,
    },
  };
};

const memStore = (files: Record<string, string> = {}): { store: StateStore; files: Map<string, string> } => {
  const mem = memFs(files);

  return { store: new StateStore({ home: HOME, deps: mem.deps }), files: mem.files };
};

const state = (project: string, mode: 'work' | 'debug' | 'review', approved: string[] = [], rootCause = ''): GateState => ({
  project,
  gate: decodeGate(mode, approved, rootCause),
});

test('parseMode honors aliases and case, and rejects unknown names', () => {
  assert.equal(parseMode('god'), 'dev');
  assert.equal(parseMode(' WORK '), 'work');
  assert.equal(parseMode('nope'), null);
});

test('hashProject matches the Python twin: sha256 of the real path, first 16 chars', () => {
  assert.equal(hashProject('/proj/alpha'), '2af86da55e2c9f70');
});

test('stateHome resolves VIBE_HOME and the default home', () => {
  assert.equal(stateHome('/x'), '/x/mistty-hub/gates');
  assert.ok(stateHome(undefined).endsWith(join('.vibe', 'mistty-hub', 'gates')));
});

test('save writes the exact on-disk bytes the Python twin writes', () => {
  const { store, files } = memStore();
  const expected = [
    '{',
    '  "project": "/proj/alpha",',
    '  "mode": "work",',
    '  "approved": [',
    '    "plan",',
    '    "tests"',
    '  ],',
    '  "root_cause": ""',
    '}',
  ].join('\n');

  const path = store.save(state('/proj/alpha', 'work', [ 'plan', 'tests' ]));

  assert.equal(path, join(HOME, `${hashProject('/proj/alpha')}.json`));
  assert.equal(files.get(path), expected);
});

test('save renders an empty approved list inline, like Python', () => {
  const { store, files } = memStore();
  const expected = [
    '{',
    '  "project": "/proj/gamma",',
    '  "mode": "review",',
    '  "approved": [],',
    '  "root_cause": ""',
    '}',
  ].join('\n');

  const path = store.save(state('/proj/gamma', 'review'));

  assert.equal(files.get(path), expected);
});

test('save then load round-trips a debug state with its root cause', () => {
  const { store } = memStore();

  store.save(state('/proj/beta', 'debug', [], 'race in loader'));

  const loaded = store.load('/proj/beta');

  assert.ok(loaded);
  assert.deepEqual(loaded.gate, { mode: 'debug', approved: [], rootCause: 'race in loader' });
});

test('load returns null when no state file exists', () => {
  const { store } = memStore();

  assert.equal(store.load('/proj/none'), null);
  assert.equal(store.has('/proj/none'), false);
});

test('load fails closed to review on a damaged file', () => {
  const { store } = memStore();
  const path = store.save(state('/proj/beta', 'debug'));
  const damaged = new StateStore({ home: HOME, deps: memFs({ [path]: 'not json' }).deps });

  assert.equal(store.has('/proj/beta'), true);

  const loaded = damaged.load('/proj/beta');

  assert.ok(loaded);
  assert.equal(loaded.gate.mode, 'review');
});

test('load drops approved gates outside the known set', () => {
  const raw = JSON.stringify({ project: '/proj/alpha', mode: 'work', approved: [ 'plan', 'bogus' ], root_cause: '' });
  const { store } = memStore({ [join(HOME, `${hashProject('/proj/alpha')}.json`)]: raw });

  const loaded = store.load('/proj/alpha');

  assert.ok(loaded);
  assert.deepEqual(loaded.gate, { mode: 'work', approved: [ 'plan' ] });
});

test('remove pins the gate off with the marker and reports whether a mode was set', () => {
  const { store, files } = memStore();
  const path = store.statePath('/proj/alpha');
  const marker = [
    '{',
    '  "project": "/proj/alpha",',
    '  "off": true',
    '}',
  ].join('\n');

  assert.equal(store.remove('/proj/alpha'), false);
  assert.equal(files.get(path), marker);
  assert.equal(store.load('/proj/alpha'), null);

  store.save(state('/proj/alpha', 'work'));
  assert.equal(store.remove('/proj/alpha'), true);
  assert.equal(files.get(path), marker);
  assert.equal(store.load('/proj/alpha'), null);
  assert.equal(store.remove('/proj/alpha'), false);
});

test('projectKey resolves through the realpath dep alone, never a resolve fallback', () => {
  const prefixReal = (p: string): string => p.replace('/var/', '/private/var/');
  const mem = memFs();
  const store = new StateStore({ home: HOME, deps: { ...mem.deps, realpath: prefixReal } });
  const project = store.projectKey('/var/repo');

  assert.equal(project, '/private/var/repo');
  assert.equal(store.projectKey('/var/repo/plan.md'), `${project}/plan.md`);

  const strict = new StateStore({
    home: HOME,
    deps: { ...mem.deps, realpath: () => { throw new Error('ENOENT: no such file') } },
  });

  assert.throws(() => strict.projectKey('/var/repo/plan.md'));
});

test('the real defaults write the Python twin\'s bytes for three states', () => {
  const home = mkdtempSync(join(tmpdir(), 'gates-store-test-'));

  try {
    const store = new StateStore({ home });

    store.save(state('/proj/alpha', 'work', [ 'plan', 'tests' ]));
    store.save(state('/proj/beta', 'debug', [], 'race in loader'));
    store.save(state('/proj/gamma', 'review'));

    const alpha = [
      '{',
      '  "project": "/proj/alpha",',
      '  "mode": "work",',
      '  "approved": [',
      '    "plan",',
      '    "tests"',
      '  ],',
      '  "root_cause": ""',
      '}',
    ].join('\n');
    const beta = [
      '{',
      '  "project": "/proj/beta",',
      '  "mode": "debug",',
      '  "approved": [],',
      '  "root_cause": "race in loader"',
      '}',
    ].join('\n');
    const gamma = [
      '{',
      '  "project": "/proj/gamma",',
      '  "mode": "review",',
      '  "approved": [],',
      '  "root_cause": ""',
      '}',
    ].join('\n');

    assert.equal(readFileSync(store.statePath('/proj/alpha'), 'utf8'), alpha);
    assert.equal(readFileSync(store.statePath('/proj/beta'), 'utf8'), beta);
    assert.equal(readFileSync(store.statePath('/proj/gamma'), 'utf8'), gamma);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('concurrent lease consumption keeps both classes and spends both leases', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gates-lease-lock-'));
  const home = join(root, 'state');
  const project = join(root, 'repo');
  const moduleUrl = new URL('../lib/state.ts', import.meta.url).href;
  const script = [
    'import { existsSync, readFileSync, writeFileSync } from \'node:fs\';',
    `const { StateStore } = await import(${JSON.stringify(moduleUrl)});`,
    'const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);',
    'const { GATES_HOME: home, GATES_PROJECT: project, GATES_CLASS: cls, GATES_READY: ready, GATES_GO: go } = process.env;',
    'writeFileSync(ready, \'\');',
    'while (!existsSync(go)) {sleep(1)}',
    'const store = new StateStore({ home, deps: { readFile: path => { const text = readFileSync(path, \'utf8\'); sleep(150); return text; } } });',
    'process.stdout.write(String(store.consumeLease(project, cls)));',
  ].join('\n');

  try {
    mkdirSync(project, { recursive: true });
    const store = new StateStore({ home });

    store.grantLease(project, 'stash');
    store.grantLease(project, 'push');
    const ready = [ join(root, 'ready-1'), join(root, 'ready-2') ];
    const go = join(root, 'go');
    const children = [ 'stash', 'push' ].map((cls, index) => new Promise<{ status: number | null; stdout: string; stderr: string }>(resolve => {
      const child = spawn(process.execPath, [ '--input-type=module', '-e', script ], {
        env: {
          ...process.env,
          GATES_HOME: home,
          GATES_PROJECT: project,
          GATES_CLASS: cls,
          GATES_READY: ready[index] as string,
          GATES_GO: go,
        },
      });
      let stdout = '';
      let stderr = '';

      child.stdout.on('data', chunk => {stdout += String(chunk)});
      child.stderr.on('data', chunk => {stderr += String(chunk)});
      child.on('close', status => resolve({ status, stdout, stderr }));
    }));

    while (!ready.every(path => existsSync(path))) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
    writeFileSync(go, '');

    const done = await Promise.all(children);

    for (const result of done) {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'true', result.stderr);
    }
    assert.equal(store.leased(project, 'stash'), false);
    assert.equal(store.leased(project, 'push'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('concurrent lease grants keep every class', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gates-grant-lock-'));
  const home = join(root, 'state');
  const project = join(root, 'repo');
  const moduleUrl = new URL('../lib/state.ts', import.meta.url).href;
  const script = [
    'import { existsSync, readFileSync, writeFileSync } from \'node:fs\';',
    `const { StateStore } = await import(${JSON.stringify(moduleUrl)});`,
    'const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);',
    'const { GATES_HOME: home, GATES_PROJECT: project, GATES_CLASS: cls, GATES_READY: ready, GATES_GO: go } = process.env;',
    'writeFileSync(ready, \'\');',
    'while (!existsSync(go)) {sleep(1)}',
    'const store = new StateStore({ home, deps: { readFile: path => { const text = readFileSync(path, \'utf8\'); sleep(150); return text; } } });',
    'store.grantLease(project, cls);',
    'process.stdout.write(\'ok\');',
  ].join('\n');

  try {
    mkdirSync(project, { recursive: true });
    const ready = [ join(root, 'ready-1'), join(root, 'ready-2') ];
    const go = join(root, 'go');
    const children = [ 'stash', 'push' ].map((cls, index) => new Promise<{ status: number | null; stdout: string; stderr: string }>(resolve => {
      const child = spawn(process.execPath, [ '--input-type=module', '-e', script ], {
        env: {
          ...process.env,
          GATES_HOME: home,
          GATES_PROJECT: project,
          GATES_CLASS: cls,
          GATES_READY: ready[index] as string,
          GATES_GO: go,
        },
      });
      let stdout = '';
      let stderr = '';

      child.stdout.on('data', chunk => {stdout += String(chunk)});
      child.stderr.on('data', chunk => {stderr += String(chunk)});
      child.on('close', status => resolve({ status, stdout, stderr }));
    }));

    while (!ready.every(path => existsSync(path))) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
    writeFileSync(go, '');

    const done = await Promise.all(children);

    for (const result of done) {
      assert.equal(result.status, 0, result.stderr);
    }
    const store = new StateStore({ home });

    assert.equal(store.leased(project, 'stash'), true);
    assert.equal(store.leased(project, 'push'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const PY_HOOKS = fileURLToPath(new URL('../../../python/mistty-gates/hooks', import.meta.url));

/** Runs the Python twin's lease grant or consume against a shared VIBE_HOME. */
const pyLease = (verb: string, project: string, vibeHome: string, cls: string): string => {
  const script = [
    'import sys',
    'from pathlib import Path',
    'sys.path.insert(0, sys.argv[1])',
    'import gates',
    'if sys.argv[2] == "grant":',
    '    gates.grant_lease(gates.project_key(Path(sys.argv[3])), sys.argv[4])',
    'else:',
    '    print(gates.consume_lease(Path(sys.argv[3]), sys.argv[4]))',
  ].join('\n');
  const done = spawnSync('python3', [ '-c', script, PY_HOOKS, verb, project, cls ], {
    encoding: 'utf8',
    env: { ...process.env, VIBE_HOME: vibeHome },
  });

  assert.equal(done.status, 0, done.stderr);

  return done.stdout.trim();
};

test('the Python and JS twins share one lease lock convention', () => {
  const root = mkdtempSync(join(tmpdir(), 'gates-cross-lock-'));
  const vibeHome = join(root, 'vibe-home');
  const home = stateHome(vibeHome);
  const project = join(root, 'repo');

  try {
    mkdirSync(project, { recursive: true });
    const store = new StateStore({ home });

    pyLease('grant', project, vibeHome, 'stash');
    assert.deepEqual(readdirSync(home).filter(name => name.endsWith('.lock')), []);
    assert.equal(store.consumeLease(project, 'stash'), true);
    assert.deepEqual(readdirSync(home).filter(name => name.endsWith('.lock')), []);

    store.grantLease(project, 'push');
    assert.deepEqual(readdirSync(home).filter(name => name.endsWith('.lock')), []);
    assert.equal(pyLease('consume', project, vibeHome, 'push'), 'True');
    assert.equal(store.leased(project, 'push'), false);
    assert.deepEqual(readdirSync(home).filter(name => name.endsWith('.lock')), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the real defaults write state and leases 0600 with unique temp names', () => {
  const home = mkdtempSync(join(tmpdir(), 'gates-mode-test-'));

  try {
    const store = new StateStore({ home });
    const statePath = store.save(state('/proj/alpha', 'work'));
    const leasePath = store.grantLease('/proj/alpha', 'stash');

    assert.equal(statSync(statePath).mode & 0o777, 0o600);
    assert.equal(statSync(leasePath).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(home).filter(name => name.endsWith('.tmp')), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
