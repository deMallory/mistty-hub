/**
 * Run every shared gate fixture through the real entry, one subprocess each.
 *
 * The TypeScript twin of plugins/python/mistty-gates/tests/test_fixtures.py:
 * fixtures live in plugins/fixtures/mistty-gates/ so both twins run the same
 * inputs. gate/*.json holds {state, event, expect}, state/*.json holds the
 * encoded state file. Placeholders /repo and /vibe-home stand for the per-test
 * temp repo and VIBE_HOME and are substituted before the run.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StateStore, stateHome } from '../lib/state.ts';

/** One fixture file: the state name, the event, what the hook must answer, and optional staged files. */
interface Fixture {
  state: string | null;
  event: unknown;
  expect: { exit_code: number; reply: unknown };
  staged?: Record<string, string>;
}

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-gates/', import.meta.url));
const ENTRY = fileURLToPath(new URL('../hooks/gate-entry.ts', import.meta.url));
const DAMAGED = '{not json';

/** Runs one fixture through the real gate-entry in a subprocess, like the Python twin. */
const runFixture = (name: string): void => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-gates-fixture-'));

  try {
    const home = join(root, 'vibe-home');
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const fixture = JSON.parse(readFileSync(join(FIXTURES, 'gate', name), 'utf8')) as Fixture;
    const eventText = JSON.stringify(fixture.event)
      .replaceAll('/vibe-home', home)
      .replaceAll('/repo', repo);
    const store = new StateStore({ home: stateHome(home) });
    const project = store.projectKey(repo);
    const stateFile = store.statePath(project);
    const state = fixture.state;

    if ('damaged' === state) {
      mkdirSync(dirname(stateFile), { recursive: true });
      writeFileSync(stateFile, DAMAGED, 'utf8');
    } else if (null !== state) {
      const content = readFileSync(join(FIXTURES, 'state', `${state}.json`), 'utf8').replaceAll('/repo', project);
      mkdirSync(dirname(stateFile), { recursive: true });
      writeFileSync(stateFile, content, 'utf8');
    }

    const staged = fixture.staged;

    if (undefined !== staged) {
      // Git runs only inside this test's temp repo, never in the hub checkout.
      spawnSync('git', [ 'init', '-q' ], { cwd: repo });

      for (const [ name, content ] of Object.entries(staged)) {
        const target = join(repo, name);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content, 'utf8');
        spawnSync('git', [ 'add', name ], { cwd: repo });
      }
    }

    const done = spawnSync(process.execPath, [ ENTRY ], {
      input: eventText,
      encoding: 'utf8',
      env: { ...process.env, VIBE_HOME: home },
    });
    const expect = fixture.expect;

    assert.equal(expect.exit_code, done.status, `${name}: stderr: ${done.stderr}`);
    const reply = '' === done.stdout.trim() ? null : JSON.parse(done.stdout);

    assert.deepStrictEqual(reply, expect.reply, name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

for (const name of readdirSync(join(FIXTURES, 'gate')).filter(file => file.endsWith('.json')).sort()) {
  test(`gate fixture ${name}`, () => runFixture(name));
}

test('gate entry denies below the Node floor instead of failing open', () => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-gates-floor-'));

  try {
    const home = join(root, 'vibe-home');
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    // Env-free seam: the prelude redefines the version field before the entry loads.
    const entryUrl = JSON.stringify(pathToFileURL(ENTRY).href);
    const script = `Object.defineProperty(process.versions, 'node', { value: '24.0.0' }); await import(${entryUrl});`;
    const done = spawnSync(process.execPath, [ '--input-type=module', '-e', script ], {
      encoding: 'utf8',
      env: { ...process.env, VIBE_HOME: home },
    });

    assert.equal(0, done.status);
    assert.deepStrictEqual(JSON.parse(done.stdout), {
      decision: 'deny',
      reason: 'Refused: the gate needs Node 24.1.0 or newer (found v24.0.0).',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('gate entry runs at the shared Node floor when the gate is off', () => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-gates-floor-ok-'));

  try {
    const home = join(root, 'vibe-home');
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const entryUrl = JSON.stringify(pathToFileURL(ENTRY).href);
    const script = `Object.defineProperty(process.versions, 'node', { value: '24.1.0' }); await import(${entryUrl});`;
    const event = JSON.stringify({ cwd: repo, tool_name: 'file_system.bash', tool_input: { command: 'rm -rf src' } });
    const done = spawnSync(process.execPath, [ '--input-type=module', '-e', script ], {
      encoding: 'utf8',
      env: { ...process.env, VIBE_HOME: home },
      input: event,
    });

    assert.equal(0, done.status, done.stderr);
    assert.equal('', done.stdout.trim());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
