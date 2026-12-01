/**
 * Run every shared herdr fixture through the real entry, one subprocess each.
 *
 * The TypeScript twin of plugins/python/mistty-herdr/tests/test_fixtures.py:
 * fixtures live in plugins/fixtures/mistty-herdr/ so both twins run the same
 * inputs. report/*.json holds {event or input, env, state, expect}; the stub
 * herdr binary records each argv as one JSON line, env overrides the base
 * herdr environment (null unsets a variable), state names a state/*.json file
 * to stage as the pane's state file ("damaged" writes broken JSON), and <seq>
 * stands for the time-based seq in calls and in the state file text.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stateFilePath } from '../utils/state.ts';

/** One fixture file: the raw input or the event, env overrides, staged state, expectations. */
interface Fixture {
  event?: unknown;
  input?: string;
  env?: Record<string, string | null>;
  state?: string | null;
  expect: { exit_code: number; stdout?: string; calls: string[][]; state_text: string | null };
}

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-herdr/', import.meta.url));
const ENTRY = fileURLToPath(new URL('../hooks/herdr-report.ts', import.meta.url));
const STUB = join(FIXTURES, 'herdr-stub.mjs');
const PANE_ID = 'pane-1';
const SEQ = /"seq": \d+/g;

/** Replaces the value after --seq with <seq>, so time never enters the expectation. */
const normalizeCalls = (calls: string[][]): string[][] =>
  calls.map(argv => {
    const at = argv.indexOf('--seq');

    return 0 > at ? argv : argv.map((arg, index) => (index === at + 1 ? '<seq>' : arg));
  });

/** Runs one fixture through the real entry in a subprocess, like the Python twin. */
const runFixture = (name: string): void => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-herdr-fixture-'));

  try {
    const home = join(root, 'vibe-home');
    const log = join(root, 'calls.jsonl');
    const fixture = JSON.parse(readFileSync(join(FIXTURES, 'report', name), 'utf8')) as Fixture;
    const input = 'string' === typeof fixture.input ? fixture.input : JSON.stringify(fixture.event ?? {});
    const env: Record<string, string | undefined> = {
      ...process.env,
      VIBE_HOME: home,
      HERDR_ENV: '1',
      HERDR_BIN_PATH: STUB,
      HERDR_PANE_ID: PANE_ID,
      HERDR_STUB_LOG: log,
    };

    for (const [ key, value ] of Object.entries(fixture.env ?? {})) {
      if (null === value) {
        delete env[key];
      } else {
        env[key] = value;
      }
    }

    const stateFile = stateFilePath(home, PANE_ID);
    const state = fixture.state;

    if ('damaged' === state) {
      mkdirSync(dirname(stateFile), { recursive: true });
      writeFileSync(stateFile, '{not json', 'utf8');
    } else if ('string' === typeof state) {
      const content = readFileSync(join(FIXTURES, 'state', `${state}.json`), 'utf8');
      mkdirSync(dirname(stateFile), { recursive: true });
      writeFileSync(stateFile, content, 'utf8');
    }

    const done = spawnSync(process.execPath, [ ENTRY ], { input, encoding: 'utf8', env });
    const expect = fixture.expect;

    assert.equal(expect.exit_code, done.status, `${name}: stderr: ${done.stderr}`);
    assert.equal(expect.stdout ?? '', done.stdout, name);

    const lines = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(line => '' !== line) : [];
    const calls = lines.map(line => JSON.parse(line) as string[]);

    assert.deepStrictEqual(normalizeCalls(calls), expect.calls, name);

    let stateText: string | null = null;

    if (existsSync(stateFile)) {
      const text = readFileSync(stateFile, 'utf8');
      // A saved state carries the time-based seq; an untouched file keeps its staged text.
      stateText = 0 < expect.calls.length ? text.replace(SEQ, '"seq": <seq>') : text;
    }

    assert.equal(expect.state_text, stateText, name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

for (const name of readdirSync(join(FIXTURES, 'report')).filter(file => file.endsWith('.json')).sort()) {
  test(`herdr fixture ${name}`, () => runFixture(name));
}
