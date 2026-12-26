/**
 * Rows for capture auto-write, config, measures, report and eval, plus the
 * cross-twin parity of report/eval output.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NEW, RESIGHTING } from '../constants/record.ts';
import { appendLog, findCandidate, proposed, readLog } from '../lib/capture.ts';
import { captureAutoWrite, configPath, loadConfig } from '../lib/config.ts';
import {
  buildReport,
  evaluate,
  measuresPath,
  readMeasures,
  recordCapture,
  recordModelCall,
  recordRecall,
  recordRuleDenial,
} from '../lib/measures.ts';
import { Store, makeRecord, memoryRoot, repoHash, today } from '../lib/memory-store.ts';
import type { MemoryRecord } from '../types/record.ts';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const CAPTURE_HOOK = join(PLUGIN, 'hooks', 'memory-capture.ts');
const CLI = join(PLUGIN, 'bin', 'mistty-memory.ts');
const PY_ROOT = fileURLToPath(new URL('../../../python/mistty-memory/', import.meta.url));
const PY_CAPTURE_HOOK = join(PY_ROOT, 'hooks', 'memory_capture.py');
const PY_CLI = join(PY_ROOT, 'bin', 'mistty-memory.py');

const SECRET_PROMPT = 'Remember: token=SECRET123 is the deploy key, never print it.';
const PLAIN_PROMPT = 'Remember: purge the deploy cache every Friday morning.';

interface Side {
  root: string;
  home: string;
  repo: string;
  rootPath: string;
  cleanup: () => void;
}

/** A temp home with a repo that has a .git folder. */
const tempSide = (): Side => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-memory-measures-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');

  mkdirSync(join(repo, '.git'), { recursive: true });

  return { root, home, repo, rootPath: memoryRoot(home), cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

/** Runs one test body with cleanup. */
const withSide = (fn: (side: Side) => void): void => {
  const side = tempSide();

  try {
    fn(side);
  } finally {
    side.cleanup();
  }
};

/** The subprocess env with a temp VIBE_HOME and UTC. */
const envOf = (home: string): Record<string, string> => ({ ...process.env, VIBE_HOME: home, TZ: 'UTC' } as Record<string, string>);

/** Runs the CLI in a temp side. */
const cli = (side: Side, ...args: string[]) =>
  spawnSync(process.execPath, [ CLI, '--cwd', side.repo, ...args ], { encoding: 'utf8', env: envOf(side.home), cwd: side.repo });

/** Runs the capture hook with one pre_agent event. */
const hook = (side: Side, prompt: string, extra: Record<string, unknown> = {}) =>
  spawnSync(process.execPath, [ CAPTURE_HOOK ], {
    input: JSON.stringify({
      hook_event_name: 'pre_agent',
      session_id: 's1',
      parent_session_id: null,
      transcript_path: join(side.root, 'transcript.jsonl'),
      cwd: side.repo,
      agent_name: 'default',
      turn_id: 't1',
      prompt,
      ...extra,
    }),
    encoding: 'utf8',
    env: envOf(side.home),
    cwd: side.repo,
  });

/** The repo store of one side. */
const storeOf = (side: Side): Store => Store.forScope('repo', side.repo, side.rootPath);

/** Writes config.json under the side's memory root. */
const writeConfig = (side: Side, value: unknown): void => {
  mkdirSync(side.rootPath, { recursive: true });
  writeFileSync(configPath(side.rootPath), JSON.stringify(value), 'utf8');
};

/** Writes a label JSONL file under the temp root. */
const writeLabels = (side: Side, name: string, rows: Record<string, unknown>[]): string => {
  const file = join(side.root, name);

  writeFileSync(file, rows.map(row => `${JSON.stringify(row)}\n`).join(''), 'utf8');

  return file;
};

test('config: capture_auto_write defaults on and reads false', () => withSide(side => {
  assert.equal(captureAutoWrite(side.rootPath), true);
  assert.deepStrictEqual(loadConfig(side.rootPath), {
    capture_auto_write: true,
    capture_classifier: 'off',
    dedup_judge: 'off',
    prose_judge: 'off',
    curator: 'off',
    mistral_base_url: 'https://api.eu.mistral.ai/v1',
    mistral_batch_base_url: 'https://api.mistral.ai/v1',
    mistral_model: 'mistral-5-nano',
    mistral_models: {
      triage: 'mistral-5-nano',
      capture: 'ministral-8b-latest',
      dedup: 'ministral-8b-latest',
      prose: 'shieldstral-1-0-3b',
      curator: 'ministral-8b-latest',
    },
    mistral_timeout_seconds: 15,
    mistral_max_tokens: 512,
    mistral_max_retries: 2,
    mistral_retry_backoff_seconds: 0.5,
    mistral_daily_budget_eur: 30,
    mistral_api_key: '',
    mistral_prices_eur: {
      'mistral-5-nano': { input: 0.105, output: 0.3 },
      'ministral-3b-latest': { input: 0.1, output: 0.1 },
      'ministral-8b-latest': { input: 0.15, output: 0.15 },
      'mistral-5-flash': { input: 0.21, output: 0.6 },
      'shieldstral-1-0-3b': { input: 0.1, output: 0.1 },
    },
  });
  writeConfig(side, { capture_auto_write: false });
  assert.equal(captureAutoWrite(side.rootPath), false);
  writeConfig(side, { capture_auto_write: 'no' });
  assert.equal(captureAutoWrite(side.rootPath), true);
  writeFileSync(configPath(side.rootPath), '{not json', 'utf8');
  assert.equal(captureAutoWrite(side.rootPath), true);
}));

test('default hook admits new, logs action and verdict, and writes secret-free measures', () => withSide(side => {
  const run = hook(side, SECRET_PROMPT);

  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
  const records = storeOf(side).current();

  assert.equal(records.length, 1);
  assert.deepStrictEqual(records[0]?.source, { origin: 'capture' });
  const entries = readLog(side.repo, side.rootPath);

  assert.equal(entries[0]?.verdict, NEW);
  assert.equal(entries[0]?.action, 'stored');
  assert.deepStrictEqual(proposed(side.repo, side.rootPath), []);
  const rows = readMeasures(side.rootPath);

  assert.equal(rows.length, 1);
  const row = rows[0];

  assert.equal(row?.event, 'capture');
  assert.equal(row?.session_id, 's1');
  assert.equal(row?.repo, repoHash(side.repo));
  assert.equal(row?.count, 1);
  assert.equal(row?.auto_write, true);
  assert.deepStrictEqual(row?.actions, { stored: 1 });
  assert.deepStrictEqual(row?.verdicts, { new: 1 });
  const text = readFileSync(measuresPath(side.rootPath), 'utf8');

  assert.ok(!text.includes('SECRET123'));
  assert.ok(!text.includes('deploy key'));
  assert.equal(statSync(measuresPath(side.rootPath)).mode & 0o777, 0o600);
}));

test('repeat turn resights and a close flip is contested', () => withSide(side => {
  hook(side, PLAIN_PROMPT);
  hook(side, PLAIN_PROMPT, { turn_id: 't2' });
  let rows = readMeasures(side.rootPath);

  assert.deepStrictEqual(rows.at(-1)?.actions, { resighted: 1 });
  assert.deepStrictEqual(rows.at(-1)?.verdicts, { resighting: 1 });
  assert.equal(storeOf(side).current()[0]?.seen_count, 2);
  hook(side, 'Remember: purge the deploy cache every Monday morning.', { turn_id: 't3' });
  rows = readMeasures(side.rootPath);
  assert.deepStrictEqual(rows.at(-1)?.actions, { contested: 1 });
  assert.equal(storeOf(side).live().length, 2);
}));

test('config off keeps the legacy accept path', () => withSide(side => {
  writeConfig(side, { capture_auto_write: false });
  hook(side, PLAIN_PROMPT);
  assert.deepStrictEqual(storeOf(side).records(), []);
  const entry = readLog(side.repo, side.rootPath)[0];

  assert.equal(entry?.verdict, NEW);
  assert.equal(entry?.action, 'proposed');
  assert.deepStrictEqual(readMeasures(side.rootPath)[0]?.actions, { proposed: 1 });
  const pending = proposed(side.repo, side.rootPath);

  assert.deepStrictEqual(pending.map(item => item.id), [ entry?.id ]);
  const accepted = cli(side, 'accept', String(entry?.id));

  assert.equal(accepted.status, 0, accepted.stderr);
  assert.ok(accepted.stdout.includes('stored: rule/repo/'));
  assert.equal(storeOf(side).current().length, 1);
  assert.ok(cli(side, 'candidates').stdout.includes('no proposed candidates'));
}));

test('a legacy candidate without an action is still accepted', () => withSide(side => {
  const entry = {
    id: 'abcd1234',
    at: today(),
    turn_id: 't1',
    score: 1,
    signals: [ 'remember' ],
    verdict: NEW,
    subject: 'remember-this-fact',
    statement: 'Remember this fact for the project.',
  };

  appendLog(side.repo, side.rootPath, [ entry ]);
  assert.notEqual(findCandidate(side.repo, side.rootPath, 'abcd1234'), null);
  const run = cli(side, 'accept', 'abcd1234');

  assert.equal(run.status, 0, run.stderr);
  assert.equal(storeOf(side).current().length, 1);
}));

test('measure helpers keep 0600, skip corrupt lines and tally in report', () => withSide(side => {
  const file = measuresPath(side.rootPath);

  mkdirSync(side.rootPath, { recursive: true });
  writeFileSync(file, '', 'utf8');
  chmodSync(file, 0o644);
  recordCapture(side.repo, 's1', [
    { verdict: 'new', action: 'stored' },
    { verdict: RESIGHTING, action: 'resighted' },
  ], true, side.rootPath, '2026-12-26');
  recordRecall(side.repo, 's1', 3, side.rootPath, '2026-12-26');
  recordRuleDenial(side.repo, 's1', [ 'rule/repo/no-full-suite' ], side.rootPath, '2026-12-26');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  writeFileSync(file, `${readFileSync(file, 'utf8')}{not json\n`, 'utf8');
  const report = buildReport(side.repo, side.rootPath);
  const capture = report.capture as Record<string, unknown>;

  assert.equal(capture.events, 1);
  assert.equal(capture.candidates, 2);
  assert.deepStrictEqual(capture.actions, { resighted: 1, stored: 1 });
  assert.deepStrictEqual(capture.verdicts, { new: 1, resighting: 1 });
  assert.deepStrictEqual(report.recalls, { events: 1, records: 3 });
  assert.deepStrictEqual(report.rule_denials, { events: 1, count: 1 });
}));

test('recordModelCall writes the exact row shape, clamps counts and keeps 0600', () => withSide(side => {
  const file = measuresPath(side.rootPath);

  recordModelCall(side.repo, 's1', side.rootPath, {
    task: 'triage',
    model: 'mistral-5-nano',
    promptVersion: 'v1',
    status: 'ok',
    latencyMs: 42,
    promptTokens: 12,
    completionTokens: 7,
    costEur: 0.000003,
    cacheHit: false,
    attempts: 1,
    at: '2026-12-26',
  });
  recordModelCall(side.repo, 42, side.rootPath, {
    task: 'dedup',
    model: 'ministral-8b-latest',
    promptVersion: 'v2',
    status: 'error',
    latencyMs: -5,
    error: 'timeout',
    attempts: 3,
    at: '2026-12-26',
  });
  const rows = readMeasures(side.rootPath);

  assert.equal(rows.length, 2);
  assert.deepStrictEqual(rows[0], {
    event: 'model_call',
    date: '2026-12-26',
    repo: repoHash(side.repo),
    session_id: 's1',
    task: 'triage',
    model: 'mistral-5-nano',
    prompt_version: 'v1',
    status: 'ok',
    latency_ms: 42,
    prompt_tokens: 12,
    completion_tokens: 7,
    cost_eur: 0.000003,
    cache_hit: false,
    attempts: 1,
  });
  assert.deepStrictEqual(rows[1], {
    event: 'model_call',
    date: '2026-12-26',
    repo: repoHash(side.repo),
    session_id: '',
    task: 'dedup',
    model: 'ministral-8b-latest',
    prompt_version: 'v2',
    status: 'error',
    latency_ms: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    cost_eur: 0,
    cache_hit: false,
    attempts: 3,
    error: 'timeout',
  });
  assert.equal(statSync(file).mode & 0o777, 0o600);
}));

test('report counts store statuses and prints human and JSON', () => withSide(side => {
  const store = storeOf(side);

  store.admit(makeRecord({ type_: 'rule', scope: 'repo', subject: 'a', statement: 'Always run the linter before every commit.' }));
  store.admit(makeRecord({ type_: 'rule', scope: 'repo', subject: 'b', statement: 'Always run the linter before every single commit.' }));
  store.admit(makeRecord({ type_: 'rule', scope: 'repo', subject: 'c', statement: 'Never skip the linter before every commit.' }));
  store.put({ ...makeRecord({ type_: 'rule', scope: 'repo', subject: 'd', statement: 'Run docs checks too.' }), status: 'superseded' });
  hook(side, PLAIN_PROMPT);
  const human = cli(side, 'report');

  assert.equal(human.status, 0, human.stderr);
  assert.ok(human.stdout.includes('store counts:'));
  assert.ok(human.stdout.includes('actions: stored 1'));
  assert.ok(human.stdout.includes('recalls:'));
  assert.ok(human.stdout.includes('rule denials:'));
  const data = JSON.parse(cli(side, 'report', '--json').stdout) as Record<string, Record<string, Record<string, number>>>;

  assert.equal(data.store?.repo?.total, 5);
  assert.equal(data.store?.repo?.current, 3);
  assert.equal(data.store?.repo?.contested, 1);
  assert.equal(data.store?.repo?.superseded, 1);
  assert.equal(data.store?.repo?.live, 4);
  assert.deepStrictEqual(data.capture?.actions, { stored: 1 });
}));

test('eval computes capture precision/recall, duplicates and rule adherence', () => withSide(side => {
  hook(side, PLAIN_PROMPT);
  const entryId = String(readLog(side.repo, side.rootPath)[0]?.id);
  const captureLabels = writeLabels(side, 'capture.jsonl', [
    { id: entryId, keep: true },
    { statement: PLAIN_PROMPT, keep: true },
    { statement: 'Remember: this was never captured at all.', keep: true },
    { statement: PLAIN_PROMPT, keep: false },
  ]);
  const duplicateLabels = writeLabels(side, 'duplicates.jsonl', [
    { id: 'a', duplicate: true },
    { id: 'b', duplicate: false },
    { id: 'c', duplicate: false },
    { id: 'd', duplicate: false },
  ]);
  const ruleLabels = writeLabels(side, 'rules.jsonl', [
    { rule: 'rule/repo/a', adhered: true },
    { rule: 'rule/repo/b', followed: 'yes' },
    { rule: 'rule/repo/c', adhered: false },
    { rule: 'rule/repo/d', ok: true },
  ]);
  const args = [ 'eval', '--capture-labels', captureLabels, '--duplicate-labels', duplicateLabels, '--rule-labels', ruleLabels ];
  const human = cli(side, ...args);

  assert.equal(human.status, 0, human.stderr);
  assert.ok(human.stdout.includes('duplicate rate: 0.2500 (1/4, labels)'), human.stdout);
  assert.ok(human.stdout.includes('capture precision: 0.6667 (tp 2, fp 1)'), human.stdout);
  assert.ok(human.stdout.includes('capture recall: 0.6667 (tp 2, fn 1)'), human.stdout);
  assert.ok(human.stdout.includes('rule adherence: 0.7500 (3/4)'), human.stdout);
  const data = JSON.parse(cli(side, ...args, '--json').stdout) as Record<string, unknown>;

  assert.equal(data.duplicate_rate, 0.25);
  assert.equal(data.capture_precision, 0.6667);
  assert.equal(data.capture_recall, 0.6667);
  assert.equal(data.rule_adherence, 0.75);
  assert.deepStrictEqual(data.capture, { true_positive: 2, false_positive: 1, false_negative: 1, true_negative: 0 });
}));

test('eval duplicate rate defaults to capture verdicts', () => withSide(side => {
  hook(side, PLAIN_PROMPT);
  hook(side, PLAIN_PROMPT, { turn_id: 't2' });
  const data = JSON.parse(cli(side, 'eval', '--json').stdout) as Record<string, unknown>;

  assert.deepStrictEqual(data.duplicates, { source: 'candidates', total: 2, duplicates: 1 });
  assert.equal(data.duplicate_rate, 0.5);
  assert.equal(data.capture_precision, null);
  assert.equal(data.capture_recall, null);
  assert.equal(data.rule_adherence, null);
}));

test('eval tolerates non-string verdict and action', () => withSide(side => {
  appendLog(side.repo, side.rootPath, [ { id: 'x', at: today(), verdict: [ 'weird' ], action: { a: 1 } } ] as unknown as Parameters<typeof appendLog>[2]);
  const run = cli(side, 'eval', '--json');

  assert.equal(run.status, 0, run.stderr);
  const data = JSON.parse(run.stdout) as Record<string, unknown>;

  assert.deepStrictEqual(data.duplicates, { source: 'candidates', total: 1, duplicates: 0 });
}));

test('eval missing label file is refused', () => withSide(side => {
  const run = cli(side, 'eval', '--capture-labels', join(side.root, 'missing.jsonl'));

  assert.equal(run.status, 2);
  assert.ok(run.stderr.includes('refused:'));
}));

test('direct evaluate mirrors the CLI result', () => withSide(side => {
  hook(side, PLAIN_PROMPT);
  const captureLabels = writeLabels(side, 'capture.jsonl', [ { statement: PLAIN_PROMPT, keep: true } ]);
  const result = evaluate(side.repo, side.rootPath, { capture: captureLabels });

  assert.equal(result.capture_precision, 1);
  assert.equal(result.capture_recall, 1);
  assert.equal(result.duplicate_rate, 0);
}));

test('parity: report and eval output match Python byte for byte', () => {
  const pySide = tempSide();
  const tsSide = tempSide();

  try {
    const rootPy = memoryRoot(pySide.home);
    const pyStore = Store.forScope('repo', pySide.repo, rootPy);

    pyStore.admit(makeRecord({ type_: 'rule', scope: 'repo', subject: 'a', statement: 'Always run the linter before every commit.' }) as MemoryRecord);
    Store.forScope('repo', tsSide.repo, tsSide.rootPath).admit(
      makeRecord({ type_: 'rule', scope: 'repo', subject: 'a', statement: 'Always run the linter before every commit.' }),
    );
    const pyHook = spawnSync('python3', [ PY_CAPTURE_HOOK ], {
      input: JSON.stringify({
        hook_event_name: 'pre_agent', session_id: 's1', parent_session_id: null,
        cwd: pySide.repo, turn_id: 't1', prompt: PLAIN_PROMPT,
      }),
      encoding: 'utf8',
      env: envOf(pySide.home),
      cwd: pySide.repo,
    });
    const tsHook = hook(tsSide, PLAIN_PROMPT);

    assert.equal(pyHook.status, 0, pyHook.stderr);
    assert.equal(tsHook.status, 0, tsHook.stderr);
    recordRecall(pySide.repo, 's1', 2, pySide.rootPath);
    recordRecall(tsSide.repo, 's1', 2, tsSide.rootPath);
    recordRuleDenial(pySide.repo, 's1', [ 'rule/repo/a' ], pySide.rootPath);
    recordRuleDenial(tsSide.repo, 's1', [ 'rule/repo/a' ], tsSide.rootPath);
    const pyCaptureLabels = join(pySide.root, 'capture.jsonl');
    const tsCaptureLabels = join(tsSide.root, 'capture.jsonl');
    const labelRows = [
      { statement: PLAIN_PROMPT, keep: true },
      { statement: 'Remember: never captured here at all.', keep: true },
      { statement: PLAIN_PROMPT, keep: false },
    ];

    writeFileSync(pyCaptureLabels, labelRows.map(row => `${JSON.stringify(row)}\n`).join(''), 'utf8');
    writeFileSync(tsCaptureLabels, labelRows.map(row => `${JSON.stringify(row)}\n`).join(''), 'utf8');

    for (const args of [
      [ 'report' ],
      [ 'report', '--json' ],
      [ 'eval', '--capture-labels', 'LABELS' ],
      [ 'eval', '--capture-labels', 'LABELS', '--json' ],
    ]) {
      const pyArgs = args.map(arg => 'LABELS' === arg ? pyCaptureLabels : arg);
      const tsArgs = args.map(arg => 'LABELS' === arg ? tsCaptureLabels : arg);
      const py = spawnSync('python3', [ PY_CLI, '--cwd', pySide.repo, ...pyArgs ], {
        encoding: 'utf8',
        env: envOf(pySide.home),
        cwd: pySide.repo,
      });
      const ts = spawnSync(process.execPath, [ CLI, '--cwd', tsSide.repo, ...tsArgs ], {
        encoding: 'utf8',
        env: envOf(tsSide.home),
        cwd: tsSide.repo,
      });

      assert.equal(py.status, ts.status, `${args.join(' ')} status`);
      assert.equal(py.stdout, ts.stdout, `${args.join(' ')} stdout`);
    }
  } finally {
    pySide.cleanup();
    tsSide.cleanup();
  }
});
