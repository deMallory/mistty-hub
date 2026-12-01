/**
 * Run every shared tmux fixture through the real entry, one subprocess each.
 *
 * The TypeScript twin of plugins/python/mistty-tmux/tests/test_fixtures.py:
 * fixtures live in plugins/fixtures/mistty-tmux/ so both twins run the same
 * inputs. Each *.json holds {event, env, expect} plus optional raw_stdin,
 * prior_state and stub_exit; expect.calls holds the argv lists the stub tmux
 * recorded. The placeholder /pane stands for the pane id. The stub tmux on
 * PATH records argv to $TMUX_STUB_LOG; no real server is ever contacted.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/** One fixture file: the event (or raw_stdin), the env, what the hook must do. */
interface Fixture {
  event?: unknown;
  raw_stdin?: string;
  env?: Record<string, string>;
  prior_state?: Record<string, unknown>;
  stub_exit?: number;
  expect: { exit_code: number; stdout?: string; calls: string[][] };
}

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-tmux/', import.meta.url));
const ENTRY = fileURLToPath(new URL('../hooks/tmux-state.ts', import.meta.url));
const PANE = '%7';
const RECORD_SEP = 0x1e;
const ARG_SEP = 0x1f;
/** The mode the staged stub copy gets: executable by its owner. */
const STUB_MODE = 0o755;

/** The argv lists the stub tmux recorded, in call order. */
const recordedCalls = (log: string): string[][] => {
  if (!existsSync(log)) {
    return [];
  }
  // latin1 keeps one character per byte, so the parts round-trip back to utf8.
  const raw = readFileSync(log).toString('latin1');
  const calls: string[][] = [];

  for (const record of raw.split(String.fromCharCode(RECORD_SEP))) {
    if ('' === record) {
      continue;
    }
    const args = record
      .split(String.fromCharCode(ARG_SEP))
      .filter(part => '' !== part)
      .map(part => Buffer.from(part, 'latin1').toString('utf8'));

    calls.push(args);
  }

  return calls;
};

/** Runs one fixture through the real entry in a subprocess, like the Python twin. */
const runFixture = (name: string): void => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-tmux-fixture-'));

  try {
    const home = join(root, 'vibe-home');
    const log = join(root, 'tmux-calls.bin');
    // An executable copy of the stub, staged in the temp dir: the repo
    // checkout stays untouched and no real tmux is ever on the PATH.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    copyFileSync(join(FIXTURES, 'stub', 'tmux'), join(bin, 'tmux'));
    chmodSync(join(bin, 'tmux'), STUB_MODE);
    const fixture = JSON.parse(readFileSync(join(FIXTURES, name), 'utf8').replaceAll('/pane', PANE)) as Fixture;
    const env: Record<string, string> = {};

    for (const [ key, value ] of Object.entries(process.env)) {
      if ('TMUX' === key || 'TMUX_PANE' === key || undefined === value) {
        continue;
      }
      env[key] = value;
    }
    env.PATH = bin + delimiter + (env.PATH ?? '');
    env.TMUX_STUB_LOG = log;
    env.VIBE_HOME = home;
    Object.assign(env, fixture.env ?? {});

    if (undefined !== fixture.stub_exit) {
      env.TMUX_STUB_EXIT = String(fixture.stub_exit);
    }
    const prior = fixture.prior_state;

    if (undefined !== prior) {
      const safe = PANE.replace(/[^A-Za-z0-9._-]/g, '_');
      const statePath = join(home, 'mistty-hub', 'mistty-tmux', `${safe}.json`);
      mkdirSync(dirname(statePath), { recursive: true });
      writeFileSync(statePath, JSON.stringify(prior));
    }
    const stdin = fixture.raw_stdin ?? JSON.stringify(fixture.event ?? {});
    const done = spawnSync(process.execPath, [ ENTRY ], { input: stdin, encoding: 'utf8', env });
    const expect = fixture.expect;

    assert.equal(expect.exit_code, done.status, `${name}: stderr: ${done.stderr}`);
    assert.equal(expect.stdout ?? '', done.stdout, name);
    assert.deepStrictEqual(expect.calls, recordedCalls(log), name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

for (const name of readdirSync(FIXTURES).filter(file => file.endsWith('.json')).sort()) {
  test(`tmux fixture ${name}`, () => runFixture(name));
}
