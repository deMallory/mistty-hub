/**
 * Rows for the capture scorer, the candidates log and the capture hook,
 * ported from plugins/python/mistty-memory/tests/test_capture.py. The scorer
 * and the log drive lib/capture.ts directly with a temp home and repo; the
 * end-to-end rows run the real hook and CLI in subprocesses.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NEW, RESIGHTING } from '../constants/record.ts';
import {
  SENTENCE_CAP,
  appendLog,
  candidatesPath,
  findCandidate,
  markAccepted,
  proposed,
  readLog,
  scoreTurn,
  sentences,
  signals,
} from '../lib/capture.ts';
import { Store, makeRecord, memoryRoot } from '../lib/memory-store.ts';
import type { MemoryRecord } from '../types/record.ts';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const HOOK = join(PLUGIN, 'hooks', 'memory-capture.ts');
const CLI = join(PLUGIN, 'bin', 'mistty-memory.ts');

const LONG = 'run only the targeted tests for each change, never the whole suite, ' +
  'because a complete pass takes ten minutes on this machine and blocks ' +
  'every next step of the batch while nobody reads its output';

const liveRecord = (statement = LONG): MemoryRecord =>
  makeRecord({ type_: 'rule', scope: 'repo', subject: 'no-full-suite', statement });

/** A temp home with a repo that has a .git folder. */
const tempHome = (): { root: string; home: string; repo: string; rootPath: string; cleanup: () => void } => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-memory-capture-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');

  mkdirSync(join(repo, '.git'), { recursive: true });

  return { root, home, repo, rootPath: memoryRoot(home), cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

/** The subprocess env: a temp VIBE_HOME, UTC. */
const envOf = (home: string): Record<string, string> => ({ ...process.env, VIBE_HOME: home, TZ: 'UTC' });

/** Runs the CLI with a temp VIBE_HOME. */
const cli = (home: string, repo: string, ...args: string[]) =>
  spawnSync(process.execPath, [ CLI, '--cwd', repo, ...args ], { encoding: 'utf8', env: envOf(home), cwd: repo });

/** Runs the capture hook with one pre_agent event, the real wire shape. */
const hook = (home: string, repo: string, tmp: string, prompt: string, extra: Record<string, unknown> = {}) => {
  const event = {
    hook_event_name: 'pre_agent',
    session_id: 's1',
    parent_session_id: null,
    transcript_path: join(tmp, 'transcript.jsonl'),
    cwd: repo,
    agent_name: 'default',
    turn_id: 't1',
    prompt,
    ...extra,
  };

  return spawnSync(process.execPath, [ HOOK ], { input: JSON.stringify(event), encoding: 'utf8', env: envOf(home), cwd: repo });
};

test('each signal fires and a plain sentence scores nothing', () => {
  const cases: [string, string][] = [
    [ 'Remember: purge the cache before each deploy.', 'remember' ],
    [ 'Actually, pin the runner image to a digest.', 'correction:actually' ],
    [ 'Never commit secrets to the repo, always use the vault.', 'rule-shape:never' ],
    [ 'From now on, run the linter on every change.', 'rule-shape:from now on' ],
    [ 'Set the token in `config/secrets.env` instead.', 'quoted-path' ],
    [ 'Read https://example.com/runbook first.', 'url' ],
  ];

  for (const [ sentence, signal ] of cases) {
    assert.ok(signals(sentence).includes(signal), sentence);
  }

  assert.deepStrictEqual(signals('How do I list the pods?'), []);
});

test('the score counts the signals of one sentence', () => {
  assert.deepStrictEqual(
    signals('Remember: never run the full suite, always the targeted tests.'),
    [ 'remember', 'rule-shape:never', 'rule-shape:always' ]);
});

test('the turn is capped at twenty sentences', () => {
  const text = Array.from({ length: 30 }, (_v, i) => `Remember this fact number ${i} about deploys.`).join(' ');

  assert.equal(sentences(text).length, SENTENCE_CAP);
  assert.equal(scoreTurn(text, [], 't1').length, SENTENCE_CAP);
});

test('a duplicate gets the ladder verdict and is never proposed', () => {
  const side = tempHome();

  try {
    const entries = scoreTurn(`Remember: ${LONG}`, [ liveRecord() ], 't1');

    assert.deepStrictEqual(entries.map(e => e.verdict), [ RESIGHTING ]);
    appendLog(side.repo, side.rootPath, entries);
    assert.deepStrictEqual(proposed(side.repo, side.rootPath), []);
    assert.equal(readLog(side.repo, side.rootPath).length, 1);
  } finally {
    side.cleanup();
  }
});

test('a new candidate is proposed until an accept line claims it', () => {
  const side = tempHome();

  try {
    const entries = scoreTurn('Remember: purge the deploy cache every Friday morning.', [], 't1');

    assert.equal(entries[0]?.verdict, NEW);
    appendLog(side.repo, side.rootPath, entries);
    const entry = proposed(side.repo, side.rootPath)[0];

    assert.equal(entry?.id, entries[0]?.id);
    markAccepted(side.repo, side.rootPath, String(entry?.id), NEW);
    assert.deepStrictEqual(proposed(side.repo, side.rootPath), []);
    assert.equal(findCandidate(side.repo, side.rootPath, String(entry?.id)), null);
  } finally {
    side.cleanup();
  }
});

test('a corrupt line is skipped', () => {
  const side = tempHome();

  try {
    appendLog(side.repo, side.rootPath, [ { id: 'aa', verdict: 'new' } ]);
    appendFileSync(candidatesPath(side.repo, side.rootPath), '{not json\n', 'utf8');
    assert.equal(readLog(side.repo, side.rootPath).length, 1);
  } finally {
    side.cleanup();
  }
});

const PROMPT = 'Remember: never run the full suite, always run the targeted tests for each change and nothing else.';

/** Writes config.json under the temp home to turn auto-write off. */
const disableAutoWrite = (home: string): void => {
  const folder = join(home, 'mistty-hub', 'memory');

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'config.json'), '{"capture_auto_write": false}', 'utf8');
};

test('end to end: hook, candidates, accept, accept again', () => {
  const side = tempHome();

  try {
    disableAutoWrite(side.home);
    const run = hook(side.home, side.repo, side.root, PROMPT);

    assert.equal(run.status, 0);
    assert.equal(run.stdout, '');
    const listing = cli(side.home, side.repo, 'candidates');

    assert.ok(listing.stdout.includes('score 3'), listing.stdout);
    const entryId = String(proposed(side.repo, side.rootPath)[0]?.id);

    assert.ok(listing.stdout.includes(entryId), listing.stdout);
    const first = cli(side.home, side.repo, 'accept', entryId);

    assert.ok(first.stdout.includes('stored: rule/repo/'), first.stdout);
    assert.ok(cli(side.home, side.repo, 'candidates').stdout.includes('no proposed candidates'));
    const second = cli(side.home, side.repo, 'accept', entryId);

    assert.equal(second.status, 1);
    assert.ok(second.stdout.includes('no proposed candidate'), second.stdout);
    const records = Store.forScope('repo', side.repo, side.rootPath).records();

    assert.equal(records.length, 1);
    assert.equal(records[0]?.seen_count, 1);
    assert.deepStrictEqual(records[0]?.source, { origin: 'capture' });
  } finally {
    side.cleanup();
  }
});

test('a repeated turn is logged as a resighting, not proposed', () => {
  const side = tempHome();

  try {
    hook(side.home, side.repo, side.root, PROMPT);
    let records = Store.forScope('repo', side.repo, side.rootPath).current();

    assert.equal(records.length, 1);
    assert.equal(records[0]?.seen_count, 1);
    hook(side.home, side.repo, side.root, PROMPT, { turn_id: 't2' });
    const entries = readLog(side.repo, side.rootPath).filter(e => 't2' === e.turn_id);

    assert.deepStrictEqual(entries.map(e => e.verdict), [ RESIGHTING ]);
    assert.deepStrictEqual(entries.map(e => e.action), [ 'resighted' ]);
    records = Store.forScope('repo', side.repo, side.rootPath).current();
    assert.equal(records[0]?.seen_count, 2);
    assert.ok(cli(side.home, side.repo, 'candidates').stdout.includes('no proposed candidates'));
  } finally {
    side.cleanup();
  }
});

test('a subagent turn and bad input log nothing', () => {
  const side = tempHome();

  try {
    hook(side.home, side.repo, side.root, PROMPT, { parent_session_id: 'p1' });
    const bad = spawnSync(process.execPath, [ HOOK ], { input: 'not json', encoding: 'utf8', env: envOf(side.home), cwd: side.repo });

    assert.equal(bad.status, 0);
    assert.equal(bad.stdout, '');
    assert.deepStrictEqual(readLog(side.repo, side.rootPath), []);
  } finally {
    side.cleanup();
  }
});

test('a post_agent event logs nothing', () => {
  const side = tempHome();

  try {
    // The post_agent payload has no prompt field; capture must ignore it.
    const event = {
      hook_event_name: 'post_agent',
      session_id: 's1',
      parent_session_id: null,
      transcript_path: join(side.root, 'transcript.jsonl'),
      cwd: side.repo,
      agent_name: 'default',
      turn_id: 't1',
      response_text: PROMPT,
    };
    const done = spawnSync(process.execPath, [ HOOK ], { input: JSON.stringify(event), encoding: 'utf8', env: envOf(side.home), cwd: side.repo });

    assert.equal(done.status, 0);
    assert.equal(done.stdout, '');
    assert.deepStrictEqual(readLog(side.repo, side.rootPath), []);
  } finally {
    side.cleanup();
  }
});
