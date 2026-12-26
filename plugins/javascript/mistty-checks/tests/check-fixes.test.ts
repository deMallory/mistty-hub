/**
 * Regression rows for the checks audit fixes: process_start, real test
 * commands, mutation evidence, private atomic state, home recovery, and the
 * edit check with python3 missing from PATH.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  freshRecord,
  isTestCommand,
  RecordStore,
  recordPath,
  recordTool,
} from '../lib/checks.ts';
import { mutationLine } from '../lib/claims.ts';
import { pythonFindings, type EditCheckDeps } from '../lib/edit-check.ts';
import { vibeHome } from '../lib/journal.ts';

test('real test commands count, mentions of runner names do not', () => {
  for (const command of [
    'pytest -q',
    'FOO=1 pytest',
    'env CI=1 npm test',
    'python3.12 -m pytest -q',
    'uv run --no-sync python -m unittest discover',
    'npx jest',
    'sudo -u ci pytest',
    '(pytest)',
    'cd app && make test',
  ]) {
    assert.ok(isTestCommand(command), command);
  }

  for (const command of [
    'echo pytest',
    'which pytest',
    'git log pytest',
    'printf \'pytest\'',
    'echo \'cd app && pytest\'',
    'cat \'npm test\'',
    'git commit -m \'make tests pass\'',
  ]) {
    assert.ok(!isTestCommand(command), command);
  }
});

test('process_start and start record test runs', () => {
  for (const tool of [ 'process_start', 'start' ]) {
    const record = freshRecord();

    record.untested_edits = [ 'src/a.py' ];
    recordTool(record, tool, { command: 'pytest -q' }, { returncode: 1 });
    assert.equal(true, record.ran_tests, tool);
    assert.equal(true, record.last_test_failed, tool);
    assert.deepEqual([], record.untested_edits, tool);
  }
});

test('mutation evidence must look like evidence, not placeholders', () => {
  assert.deepEqual(
    {
      broke: 'pytest -k cache',
      red: '2 failed',
      revert: 'deadbeef',
      green: 'all green',
      diff: 'no changes',
    },
    mutationLine(
      'mutation: broke=pytest -k cache red=2 failed revert=deadbeef green=all green diff=no changes',
    ),
  );
  assert.deepEqual(
    {
      broke: 'pytest',
      red: '2 failed',
      revert: '512cdde',
      green: 'passed',
      diff: 'clean',
    },
    mutationLine('mutation: broke=pytest red=2 failed revert=512cdde green=passed diff=clean'),
  );

  for (const text of [
    'mutation: broke=x red=2 failed revert=512cdde green=42/42 passed diff=clean',
    'mutation: broke=ok red=2 failed revert=512cdde green=42/42 passed diff=clean',
    'mutation: broke=pytest red=ok revert=512cdde green=42/42 passed diff=clean',
    'mutation: broke=pytest red=2 failed revert=notasha green=42/42 passed diff=clean',
    'mutation: broke=pytest red=2 failed revert=512cdde green=ok diff=clean',
    'mutation: broke=pytest red=2 failed revert=512cdde green=passed diff=ok',
  ]) {
    assert.equal(null, mutationLine(text), text);
  }
});

test('state folder and record are private and written atomically', () => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-checks-state-'));

  try {
    const folder = join(root, 'checks');

    mkdirSync(folder, { recursive: true, mode: 0o755 });
    chmodSync(folder, 0o755);
    const store = new RecordStore({ home: folder });
    const path = recordPath(folder, 's1');

    store.save(path, freshRecord(123));

    assert.equal(0o700, statSync(folder).mode & 0o777);
    assert.equal(0o600, statSync(path).mode & 0o777);
    assert.equal(0, readdirSync(folder).filter(name => name.endsWith('.tmp')).length);
    assert.equal(123, store.load(path).turn_started_at);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('home recovery follows PLUGIN_DATA the way the Python twin does', () => {
  assert.equal('.', vibeHome(undefined, 'logs/data/s/p'));
  assert.equal('/tmp/other', vibeHome(undefined, '/tmp/other//logs/data/s/p'));
  assert.equal('/', vibeHome(undefined, '/logs/data/s/p'));
  assert.equal(homedir(), vibeHome(undefined, '~/logs/data/s/p'));
  assert.equal(join(homedir(), 'chosen'), vibeHome('~/chosen'));
});

test('a missing python3 still lets the edit check run ruff', () => {
  const calls: string[][] = [];
  const deps: EditCheckDeps = {
    isFile: () => false,
    readText: () => '',
    which: name => ('ruff' === name ? '/bin/ruff' : null),
    run: argv => {
      calls.push([ ...argv ]);

      return { stdout: 'a.py:1: F821 undefined name `x`', status: 1, failed: false };
    },
  };

  assert.deepEqual([ 'a.py:1: F821 undefined name `x`' ], pythonFindings('a.py', 'x = missing\n', deps));
  assert.equal(1, calls.length);
  assert.equal('/bin/ruff', calls[0]?.[0]);
});
