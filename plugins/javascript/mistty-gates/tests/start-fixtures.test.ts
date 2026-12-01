/**
 * Run every shared start fixture through the real session_start hook, one
 * subprocess each.
 *
 * The TypeScript twin of plugins/python/mistty-gates/tests/test_start_fixtures.py:
 * fixtures live in plugins/fixtures/mistty-gates/start/ so both twins run the
 * same inputs: {state, event, expect}, with /repo and /vibe-home placeholders
 * standing for the per-test temp repo and VIBE_HOME. expect also names the
 * state file after the run: a state fixture name, "damaged" for the untouched
 * broken file, or null when no state file may exist.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { StateStore, stateHome } from '../lib/state.ts';

/** One fixture file: the state name, the event, what the hook must answer, and the state file after. */
interface StartFixture {
  state: string | null;
  event: unknown;
  expect: { exit_code: number; reply: unknown; state_file: string | null };
}

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-gates/', import.meta.url));
const START = fileURLToPath(new URL('../hooks/start.ts', import.meta.url));
const DAMAGED = '{not json';

/** Writes the fixture's state for the temp repo: a named state, the off marker, or a damaged file. */
const writeState = (store: StateStore, repo: string, state: string | null, stateFile: string): void => {
  if ('damaged' === state) {
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, DAMAGED, 'utf8');
  } else if ('off' === state) {
    store.remove(repo);
  } else if (null !== state) {
    const content = readFileSync(join(FIXTURES, 'state', `${state}.json`), 'utf8')
      .replaceAll('/repo', store.projectKey(repo));
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, content, 'utf8');
  }
};

/** Runs one start fixture through the real hook in a subprocess, like the Python twin. */
const runFixture = (name: string): void => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-gates-start-'));

  try {
    const home = join(root, 'vibe-home');
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const fixture = JSON.parse(readFileSync(join(FIXTURES, 'start', name), 'utf8')) as StartFixture;
    const eventText = JSON.stringify(fixture.event)
      .replaceAll('/vibe-home', home)
      .replaceAll('/repo', repo);
    const store = new StateStore({ home: stateHome(home) });
    const stateFile = store.statePath(store.projectKey(repo));

    writeState(store, repo, fixture.state, stateFile);

    const done = spawnSync(process.execPath, [ START ], {
      input: eventText,
      encoding: 'utf8',
      env: { ...process.env, VIBE_HOME: home },
    });
    const expect = fixture.expect;

    assert.equal(expect.exit_code, done.status, `${name}: stderr: ${done.stderr}`);
    const reply = '' === done.stdout.trim() ? null : JSON.parse(done.stdout);

    assert.deepStrictEqual(reply, expect.reply, name);

    const want = expect.state_file;

    if (null === want) {
      assert.equal(existsSync(stateFile), false, name);
    } else if ('damaged' === want) {
      assert.equal(readFileSync(stateFile, 'utf8'), DAMAGED, name);
    } else {
      const expected = JSON.parse(
        readFileSync(join(FIXTURES, 'state', `${want}.json`), 'utf8')
          .replaceAll('/repo', store.projectKey(repo)),
      );

      assert.deepStrictEqual(JSON.parse(readFileSync(stateFile, 'utf8')), expected, name);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

for (const name of readdirSync(join(FIXTURES, 'start')).filter(file => file.endsWith('.json')).sort()) {
  test(`start fixture ${name}`, () => runFixture(name));
}

/** The off marker loads as off here too, exactly like no state file. */
test('the off marker loads as null', () => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-gates-start-'));

  try {
    const home = join(root, 'vibe-home');
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const store = new StateStore({ home: stateHome(home) });

    store.remove(repo);

    assert.equal(store.load(repo), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Off stays off: the start hook leaves the marker untouched. */
test('off then start stays off', () => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-gates-start-'));

  try {
    const home = join(root, 'vibe-home');
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const store = new StateStore({ home: stateHome(home) });
    const stateFile = store.statePath(store.projectKey(repo));

    store.remove(repo);

    const marker = readFileSync(stateFile, 'utf8');
    const event = JSON.stringify({
      session_id: 's1',
      cwd: repo,
      parent_session_id: null,
      hook_event_name: 'session_start',
      source: 'startup',
    });
    const done = spawnSync(process.execPath, [ START ], {
      input: event,
      encoding: 'utf8',
      env: { ...process.env, VIBE_HOME: home },
    });

    assert.equal(0, done.status);
    assert.equal('', done.stdout);
    assert.equal(readFileSync(stateFile, 'utf8'), marker);
    assert.equal(store.load(repo), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
