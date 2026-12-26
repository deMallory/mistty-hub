import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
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
