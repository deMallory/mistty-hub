/**
 * The add command's suite, run against the built dist: `npm test` builds
 * first, then node --test loads this file. Every case drives the real built
 * CLI or the dist modules against a fake hub tree and a temp Vibe home, so
 * nothing here touches the real checkout or the user's home.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parseArgs } from '../dist/utils/args.js';
import { resolveSource } from '../dist/lib/add.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'dist', 'cli.js');
const NOT_YET_SUPPORTED = 'not yet supported, the installer maps skills and MCP servers to other agents after the public launch';

/** A fake hub: two python plugins, one javascript twin, plus scripts/install.py. */
const fakeHub = (): string => {
  const hub = mkdtempSync(join(tmpdir(), 'mistty-hub-installer-'));

  for (const [ lang, name ] of [ [ 'python', 'mistty-alpha' ], [ 'python', 'mistty-beta' ], [ 'javascript', 'mistty-alpha' ] ] as const) {
    const folder = join(hub, 'plugins', lang, name);

    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'plugin.json'), JSON.stringify({ name, version: '0.1.0' }), 'utf8');
    mkdirSync(join(folder, '__pycache__'));
    writeFileSync(join(folder, '__pycache__', 'junk.pyc'), 'x', 'utf8');
  }
  mkdirSync(join(hub, 'scripts'));
  writeFileSync(join(hub, 'scripts', 'install.py'), '# the hub\n', 'utf8');

  return hub;
};

/** The CLI as a subprocess: the exact path a user's shell takes. */
const runCli = (args: readonly string[], home: string, cwd: string): { status: number | null; stdout: string } => {
  const done = spawnSync(process.execPath, [ CLI, ...args ], {
    encoding: 'utf8',
    cwd,
    env: { ...process.env, VIBE_HOME: home },
  });

  return { status: done.status, stdout: done.stdout };
};

test('parseArgs reads the command, the flags and their values', () => {
  const plain = parseArgs([ 'add', 'mistty-alpha' ]);

  assert.ok(!('error' in plain));
  assert.deepEqual('error' in plain ? null : plain.args, { target: 'mistty-alpha', lang: 'python', agent: 'vibe', source: null });

  const full = parseArgs([ 'add', 'all', '--lang', 'javascript', '-a', 'vibe', '--source', '/hub' ]);

  assert.ok(!('error' in full));
  assert.equal('error' in full ? null : full.args?.lang, 'javascript');
  assert.equal('error' in full ? null : full.args?.source, '/hub');

  assert.ok('error' in parseArgs([ 'add' ]));
  assert.ok('error' in parseArgs([ 'remove', 'mistty-alpha' ]));
  assert.ok('error' in parseArgs([ 'add', 'x', '--lang', 'ruby' ]));
});

test('resolveSource walks up from cwd to the folder holding plugins and scripts/install.py', () => {
  const hub = fakeHub();
  const nested = join(hub, 'plugins', 'python', 'mistty-alpha');

  assert.equal(resolveSource(null, nested), hub);
  assert.equal(resolveSource(hub, join(hub, 'plugins')), hub);

  const bare = mkdtempSync(join(tmpdir(), 'mistty-hub-bare-'));

  try {
    assert.equal(resolveSource(null, bare), null);
  } finally {
    rmSync(bare, { recursive: true, force: true });
    rmSync(hub, { recursive: true, force: true });
  }
});

test('resolveSource falls back to the bundled tree when the walk-up misses', () => {
  const miss = { isDir: (path: string): boolean => '/bundle/plugins' === path, isFile: (): boolean => false };

  assert.equal(resolveSource(null, '/tmp', miss, '/bundle'), '/bundle');
  assert.equal(resolveSource(null, '/tmp', miss, null), null);
  assert.equal(resolveSource(null, '/tmp', miss, '/nowhere'), null);
});

test('the walk-up wins over the bundled tree and an explicit --source stays untouched', () => {
  const probe = {
    isDir: (path: string): boolean => '/clone/plugins' === path || '/src/plugins' === path,
    isFile: (path: string): boolean => '/clone/scripts/install.py' === path || '/src/scripts/install.py' === path,
  };

  assert.equal(resolveSource(null, '/clone/deep', probe, '/bundle'), '/clone');
  assert.equal(resolveSource('/src', '/anywhere', probe, '/bundle'), '/src');
  assert.equal(resolveSource('/not-a-hub', '/anywhere', probe, '/bundle'), null);
});

test('add copies the plugin into VIBE_HOME/plugins and skips pycache junk', () => {
  const hub = fakeHub();
  const home = mkdtempSync(join(tmpdir(), 'mistty-hub-home-'));

  try {
    const done = runCli([ 'add', 'mistty-alpha', '--source', hub ], home, tmpdir());

    assert.equal(0, done.status, done.stdout);
    assert.match(done.stdout, /mistty-alpha: .* -> /);
    const installedFolder = join(home, 'plugins', 'mistty-alpha');

    assert.ok(readdirSync(installedFolder).includes('plugin.json'));
    assert.ok(!readdirSync(installedFolder).includes('__pycache__'));

    const again = runCli([ 'add', 'mistty-alpha', '--source', hub ], home, tmpdir());

    assert.equal(0, again.status, again.stdout);
  } finally {
    rmSync(hub, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('add all installs every manifest name in the hub', () => {
  const hub = fakeHub();
  const home = mkdtempSync(join(tmpdir(), 'mistty-hub-home-'));

  try {
    const done = runCli([ 'add', 'all', '--source', hub ], home, tmpdir());

    assert.equal(0, done.status, done.stdout);
    assert.ok(done.stdout.includes('mistty-alpha'));
    assert.ok(done.stdout.includes('mistty-beta'));
    assert.deepEqual(readdirSync(join(home, 'plugins')).sort(), [ 'mistty-alpha', 'mistty-beta' ]);
  } finally {
    rmSync(hub, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('an unknown plugin lists the valid names and exits 1', () => {
  const hub = fakeHub();
  const home = mkdtempSync(join(tmpdir(), 'mistty-hub-home-'));

  try {
    const done = runCli([ 'add', 'no-such-plugin', '--source', hub ], home, tmpdir());

    assert.equal(1, done.status);
    assert.match(done.stdout, /unknown plugin: no-such-plugin/);
    assert.ok(done.stdout.includes('mistty-alpha'));
  } finally {
    rmSync(hub, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('the javascript twin lands when it exists and the no-twin message when it does not', () => {
  const hub = fakeHub();
  const home = mkdtempSync(join(tmpdir(), 'mistty-hub-home-'));

  try {
    const twin = runCli([ 'add', 'mistty-alpha', '--lang', 'javascript', '--source', hub ], home, tmpdir());

    assert.equal(0, twin.status, twin.stdout);
    assert.ok(twin.stdout.includes('javascript/mistty-alpha'));
    assert.ok(readdirSync(join(home, 'plugins', 'mistty-alpha')).includes('plugin.json'));

    const noTwinRun = runCli([ 'add', 'mistty-beta', '--lang', 'javascript', '--source', hub ], home, tmpdir());

    assert.equal(1, noTwinRun.status);
    assert.match(noTwinRun.stdout, /mistty-beta: no javascript twin under this hub; nothing installed/);
    assert.ok(!readdirSync(join(home, 'plugins')).includes('mistty-beta'));
  } finally {
    rmSync(hub, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('a non-vibe target prints the not-yet-supported sentence and exits 1', () => {
  const hub = fakeHub();
  const home = mkdtempSync(join(tmpdir(), 'mistty-hub-home-'));

  try {
    const done = runCli([ 'add', 'mistty-alpha', '-a', 'cursor', '--source', hub ], home, tmpdir());

    assert.equal(1, done.status);
    assert.match(done.stdout, new RegExp(NOT_YET_SUPPORTED));
    assert.ok(!existsSync(join(home, 'plugins', 'mistty-alpha')));
  } finally {
    rmSync(hub, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
