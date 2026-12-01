/**
 * Run every shared banner fixture through the real banner entry, one subprocess each.
 *
 * The TypeScript twin of plugins/python/mistty-gates/tests/test_banner_fixtures.py:
 * fixtures in plugins/fixtures/mistty-gates/banner/ hold {state, event, expect},
 * with /repo and /vibe-home standing for the per-test temp repo and VIBE_HOME.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { StateStore, stateHome } from '../lib/state.ts';

/** One fixture file: the state name, the event, and what the hook must answer. */
interface Fixture {
  state: string | null;
  event: unknown;
  expect: { exit_code: number; reply: unknown };
}

const FIXTURES_ROOT = fileURLToPath(new URL('../../../fixtures/mistty-gates/', import.meta.url));
const FIXTURES = join(FIXTURES_ROOT, 'banner');
const ENTRY = fileURLToPath(new URL('../hooks/banner.ts', import.meta.url));
const DAMAGED = '{not json';

/** Runs one fixture through the real banner entry in a subprocess, like the Python twin. */
const runFixture = (name: string): void => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-banner-fixture-'));

  try {
    const home = join(root, 'vibe-home');
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const fixture = JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as Fixture;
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
      const content = readFileSync(join(FIXTURES_ROOT, 'state', `${state}.json`), 'utf8').replaceAll('/repo', project);
      mkdirSync(dirname(stateFile), { recursive: true });
      writeFileSync(stateFile, content, 'utf8');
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

for (const name of readdirSync(FIXTURES).filter(file => file.endsWith('.json')).sort()) {
  test(`banner fixture ${name}`, () => runFixture(name));
}
