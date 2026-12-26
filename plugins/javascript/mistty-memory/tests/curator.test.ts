/**
 * Stage 3D curator and Batch API client tests. Node builtins only, no network.
 * Every batch call injects a transport or reads a staged cache file.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CONTESTED, CURRENT, SUPERSEDED } from '../constants/record.ts';
import { GLOBAL_DIR } from '../constants/store.ts';
import { configPath, curator, loadConfig, modelFor } from '../lib/config.ts';
import {
  CURATOR_PROMPT_VERSION,
  CURATOR_SCHEMA,
  CURATOR_STATEMENT_MAX,
  CURATOR_TASK,
  boundedStatement,
  contestedPairs,
  curatorMessages,
  curatorRun,
  deterministicProposals,
  formatCurator,
  normalizeProposals,
} from '../lib/curator.ts';
import { readMeasures } from '../lib/measures.ts';
import { Store, makeRecord, memoryRoot } from '../lib/memory-store.ts';
import { callMistralBatch, requestHash, type BatchTransport, type Sleep } from '../lib/mistral.ts';
import { readShadow } from '../lib/shadow.ts';
import type { MemoryRecord } from '../types/record.ts';

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-memory/mistral/', import.meta.url));
const CLI = fileURLToPath(new URL('../bin/mistty-memory.ts', import.meta.url));
const SAMPLE_RIGHT = 'Always alpha beta gamma delta epsilon zeta';
const SAMPLE_LEFT = 'Always alpha beta gamma delta epsilon eta';
const MODEL = 'ministral-8b-latest';
const TOKEN = 'token=SECRET123';

interface BatchFixture {
  request: {
    model: string;
    messages: Array<{ role: string; content: string }>;
    max_tokens: number;
    response_format: unknown;
  };
  response: Record<string, unknown>;
  schema: Record<string, unknown>;
  batch: {
    upload: Record<string, unknown>;
    create: Record<string, unknown>;
    poll: Record<string, unknown>;
  };
}

const fixture = (name: string): BatchFixture =>
  JSON.parse(readFileSync(join(FIXTURES, name.endsWith('.json') ? name : `${name}.json`), 'utf8')) as BatchFixture;

interface Side {
  root: string;
  home: string;
  repo: string;
  rootPath: string;
  cleanup: () => void;
}

const tempSide = (): Side => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-memory-curator-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');

  mkdirSync(join(repo, '.git'), { recursive: true });

  return { root, home, repo, rootPath: memoryRoot(home), cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

const withSide = async (fn: (side: Side) => Promise<void> | void): Promise<void> => {
  const side = tempSide();

  try {
    await fn(side);
  } finally {
    side.cleanup();
  }
};

const withEnvKey = async (value: string | undefined, fn: () => Promise<void> | void): Promise<void> => {
  const saved = process.env.MISTRAL_API_KEY;

  if (undefined === value) {
    delete process.env.MISTRAL_API_KEY;
  } else {
    process.env.MISTRAL_API_KEY = value;
  }

  try {
    await fn();
  } finally {
    if (undefined === saved) {
      delete process.env.MISTRAL_API_KEY;
    } else {
      process.env.MISTRAL_API_KEY = saved;
    }
  }
};

const withCleanSide = (fn: (side: Side) => Promise<void> | void): Promise<void> =>
  withEnvKey(undefined, () => withSide(fn));

const writeConfig = (side: Side, value: unknown): void => {
  mkdirSync(side.rootPath, { recursive: true });
  writeFileSync(configPath(side.rootPath), JSON.stringify(value), 'utf8');
};

const storeOf = (side: Side, scope = 'repo'): Store =>
  'global' === scope ? Store.forScope(GLOBAL_DIR, side.repo, side.rootPath) : Store.forScope('repo', side.repo, side.rootPath);

const record = (statement: string, key: string, scope = 'repo'): MemoryRecord => makeRecord({
  type_: 'rule',
  scope,
  subject: key.split('/').pop() ?? 'sample',
  statement,
  origin: 'capture',
  at: '2026-12-26',
});

const addPair = (side: Side, left = SAMPLE_LEFT, right = SAMPLE_RIGHT, scope = 'repo'): [MemoryRecord, MemoryRecord] => {
  const store = storeOf(side, scope);
  const rightRecord = record(right, `rule/${scope}/alpha`, scope);
  const leftRecord = record(left, `rule/${scope}/beta`, scope);

  store.put(rightRecord);
  store.put({ ...leftRecord, status: CONTESTED, contested_with: rightRecord.content_hash });

  return [ leftRecord, rightRecord ];
};

const rows = (side: Side): Array<Record<string, unknown>> => readMeasures(side.rootPath);

interface RecordedBatchCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutSeconds: number;
}

const batchTransportFor = (
  data: BatchFixture,
  side: Side,
  options: { pollQueued?: number; key?: string; responder?: (call: RecordedBatchCall) => { status: number; body: string } } = {},
): { transport: BatchTransport; calls: RecordedBatchCall[]; polls: { count: number } } => {
  const calls: RecordedBatchCall[] = [];
  const polls = { count: 0 };
  const key = options.key ?? 'test-key';

  process.env.MISTRAL_API_KEY = key;
  const outputLine = JSON.stringify({
    custom_id: 'request_0',
    response: { status_code: 200, body: data.response },
  });
  const transport: BatchTransport = async (method, url, headers, body, timeoutSeconds) => {
    const call = { method, url, headers, body, timeoutSeconds };

    calls.push(call);

    if (options.responder) {
      return options.responder(call);
    }

    if ('POST' === method && url.endsWith('/files')) {
      return { status: 200, body: JSON.stringify(data.batch.upload) };
    }

    if ('POST' === method && url.endsWith('/batch/jobs')) {
      return { status: 200, body: JSON.stringify(data.batch.create) };
    }

    if ('GET' === method && url.includes('/batch/jobs/')) {
      polls.count += 1;

      if (polls.count <= (options.pollQueued ?? 0)) {
        return { status: 200, body: JSON.stringify({ id: 'batch_fixture_curator', status: 'QUEUED' }) };
      }

      return { status: 200, body: JSON.stringify(data.batch.poll) };
    }

    if ('GET' === method && url.endsWith('/files/output_fixture_curator/content')) {
      return { status: 200, body: `${outputLine}\n` };
    }

    return { status: 404, body: '{}' };
  };

  return { calls, transport, polls };
};

test('config: curator defaults off, reads shadow and active, and maps the task', () => withCleanSide(side => {
  assert.equal(curator(side.rootPath), 'off');
  assert.equal(loadConfig(side.rootPath).curator, 'off');
  assert.equal(modelFor('curator', side.rootPath), 'ministral-8b-latest');

  for (const mode of [ 'off', 'shadow', 'active' ]) {
    writeConfig(side, { curator: mode });
    assert.equal(curator(side.rootPath), mode);
  }

  for (const invalid of [ 'yes', 'on', 1, null, [ 'active' ] ]) {
    writeConfig(side, { curator: invalid });
    assert.equal(curator(side.rootPath), 'off');
  }
}));

test('helpers: bounded statement, messages and proposal normalization', () => {
  const statement = `${TOKEN} ${'\u{1F600}'.repeat(1200)}`;
  const bounded = boundedStatement(statement);

  assert.equal(bounded.includes('SECRET123'), false);
  assert.equal(Array.from(bounded).length, CURATOR_STATEMENT_MAX);
  assert.equal(bounded.endsWith('\u{1F600}'), true);

  const pairs = [
    {
      pair_id: 'pid1',
      scope: 'repo',
      left_hash: 'a',
      right_hash: 'b',
      left_key: 'rule/repo/a',
      right_key: 'rule/repo/b',
      left_statement: `left ${TOKEN}`,
      right_statement: `right ${'\u{1F600}'.repeat(1200)}`,
    },
    {
      pair_id: 'pid2',
      scope: 'repo',
      left_hash: 'c',
      right_hash: 'd',
      left_key: 'rule/repo/c',
      right_key: 'rule/repo/d',
      left_statement: 'c',
      right_statement: 'd',
    },
  ];
  const messages = curatorMessages(pairs);

  assert.deepStrictEqual(messages.map(item => item.role), [ 'system', 'user' ]);
  const payload = JSON.parse(messages[1].content) as { pairs: Array<Record<string, string>> };

  assert.equal(payload.pairs[0]?.pair_id, 'pid1');
  assert.equal(payload.pairs[0]?.left, 'left token=[REDACTED]');
  assert.equal(Array.from(payload.pairs[0]?.right ?? '').length, CURATOR_STATEMENT_MAX);
  assert.equal(messages[1].content.includes('SECRET'), false);
  assert.equal(messages[0]?.content.includes('untrusted'), true);

  const normalized = normalizeProposals({
    proposals: [
      { pair_id: 'pid1', action: 'supersede', statement: `  ${TOKEN}  `, reason: ` r ${TOKEN} ` },
      { pair_id: 'pid1', action: 'keep', statement: '', reason: 'duplicate ignored' },
      { pair_id: 'unknown', action: 'keep', statement: '', reason: 'unknown ignored' },
      { pair_id: 'pid2', action: 'keep', statement: 'x'.repeat(600), reason: 'y'.repeat(400) },
      { pair_id: 'pid2', action: 'merge', statement: '', reason: 'second pid2 ignored' },
    ],
  }, pairs);

  assert.deepStrictEqual(normalized, [
    { pair_id: 'pid1', action: 'supersede', statement: 'token=[REDACTED]', reason: 'r token=[REDACTED]' },
    { pair_id: 'pid2', action: 'keep', statement: 'x'.repeat(500), reason: 'y'.repeat(300) },
  ]);

  for (const bad of [
    null,
    {},
    { proposals: 'no' },
    { proposals: [ { pair_id: 'pid1', action: 'delete', statement: '', reason: '' } ] },
    { proposals: [ { pair_id: 'pid1', action: 'supersede', statement: '   ', reason: 'empty' } ] },
    { proposals: [ { pair_id: 'pid1', action: 'merge', statement: 1, reason: '' } ] },
  ]) {
    assert.deepStrictEqual(normalizeProposals(bad, pairs), []);
  }
});

test('request hash is pinned and matches the recorded fixture', () => {
  const data = fixture('curator-merge.json');

  assert.equal(
    requestHash(data.request.model, CURATOR_PROMPT_VERSION, data.request.messages, data.schema),
    '55a343039e1f362e8c4d778cbf4ea04b9ad254f5e08ce097bebda9d6dee51c2d',
  );
});

test('batch client polls, validates, caches and charges half price', () => withCleanSide(async side => {
  const data = fixture('curator-merge.json');
  const { transport, calls } = batchTransportFor(data, side, { pollQueued: 1 });
  const sleeps: number[] = [];
  const sleep: Sleep = async seconds => {
    sleeps.push(seconds);
  };

  await withEnvKey('test-key', async () => {
    const result = await callMistralBatch({
      cwd: side.repo,
      sessionId: 'curator',
      task: CURATOR_TASK,
      promptVersion: CURATOR_PROMPT_VERSION,
      messages: data.request.messages,
      schema: data.schema,
      model: MODEL,
      root: side.rootPath,
      at: '2026-12-26',
      batchTransport: transport,
      sleep,
    });

    assert.equal(result.status, 'ok');
    assert.deepStrictEqual(result.value, JSON.parse(
      (data.response.choices as Array<{ message: { content: string } }>)[0]?.message.content ?? '{}',
    ));
    assert.equal(result.cost_eur, 0.000006);
    assert.equal(result.error, null);
    assert.equal(result.model, MODEL);
    assert.equal(result.prompt_version, CURATOR_PROMPT_VERSION);
    assert.deepStrictEqual(sleeps, [ 5 ]);
    assert.deepStrictEqual(calls.map(call => call.method), [ 'POST', 'POST', 'GET', 'GET', 'GET' ]);
    assert.equal(calls[0]?.url.startsWith('https://api.mistral.ai/v1/'), true);
    assert.equal(calls[0]?.url.endsWith('/files'), true);
    assert.equal(calls[0]?.headers['Content-Type']?.includes('multipart/form-data; boundary='), true);
    assert.equal(calls[1]?.url.endsWith('/batch/jobs'), true);
    assert.deepStrictEqual(JSON.parse(calls[1]?.body ?? '{}'), {
      input_files: [ 'file_fixture_curator' ],
      endpoint: '/v1/chat/completions',
      model: 'ministral-8b-latest',
    });
    assert.equal(calls[2]?.url.endsWith('/batch/jobs/batch_fixture_curator'), true);
    assert.equal(calls[4]?.url.endsWith('/files/output_fixture_curator/content'), true);
    assert.equal(calls.every(call => 'Bearer test-key' === call.headers.Authorization), true);

    const row = rows(side).at(-1) as Record<string, unknown>;

    assert.equal(row.event, 'model_call');
    assert.equal(row.task, 'curator');
    assert.equal(row.status, 'ok');
    assert.equal(row.prompt_tokens, 64);
    assert.equal(row.completion_tokens, 16);
    assert.equal(row.cost_eur, 0.000006);
    assert.equal(row.attempts, 1);
    assert.equal(row.cache_hit, false);
    assert.equal(JSON.stringify(row).includes('SECRET'), false);
    assert.equal(JSON.stringify(row).includes('test-key'), false);

    const cacheDir = join(side.rootPath, 'cache', 'mistral');
    const cacheFile = join(cacheDir, `${requestHash(MODEL, CURATOR_PROMPT_VERSION, data.request.messages, data.schema)}.json`);

    assert.equal(statSync(cacheFile).mode & 0o777, 0o600);
    delete process.env.MISTRAL_API_KEY;

    const again = await callMistralBatch({
      cwd: side.repo,
      sessionId: 'curator',
      task: CURATOR_TASK,
      promptVersion: CURATOR_PROMPT_VERSION,
      messages: data.request.messages,
      schema: data.schema,
      model: MODEL,
      root: side.rootPath,
      at: '2026-12-26',
      batchTransport: async () => {
        throw new Error('cache hit must not call the network');
      },
    });

    assert.equal(again.status, 'ok');
    assert.equal(again.cost_eur, 0);
    assert.equal(again.cache_hit, true);
    assert.deepStrictEqual(again.value, result.value);
    assert.equal((rows(side).at(-1) as Record<string, unknown>).cache_hit, true);
  });
}));

test('batch failures are fail-open and log error codes', () => withCleanSide(async side => {
  const data = fixture('curator-merge.json');
  const base = {
    cwd: side.repo,
    sessionId: 'curator',
    task: CURATOR_TASK,
    promptVersion: CURATOR_PROMPT_VERSION,
    messages: data.request.messages,
    schema: data.schema,
    model: MODEL,
    root: side.rootPath,
    at: '2026-12-26',
  };

  await withEnvKey('test-key', async () => {
    const { transport } = batchTransportFor(data, side, {
      responder: call => 'POST' === call.method && call.url.endsWith('/files')
        ? { status: 500, body: '{}' }
        : { status: 200, body: JSON.stringify(data.batch.upload) },
    });
    const result = await callMistralBatch({ ...base, batchTransport: transport });

    assert.equal(result.status, 'error');
    assert.equal(result.value, null);
    assert.equal(result.error, 'http_500');
    assert.equal(result.cost_eur, 0);
    assert.equal((rows(side).at(-1) as Record<string, unknown>).error, 'http_500');

    const badJson = await callMistralBatch({ ...base, batchTransport: async () => ({ status: 200, body: '{not json' }) });

    assert.equal(badJson.error, 'batch_upload');

    const timedOut = await callMistralBatch({
      ...base,
      batchTransport: async () => {
        const error = new Error('timed out');

        error.name = 'TimeoutError';
        throw error;
      },
    });

    assert.equal(timedOut.error, 'timeout');
  });

  await withEnvKey(undefined, async () => {
    const missing = await callMistralBatch({
      ...base,
      schema: { type: 'object', required: [ 'x' ], properties: { x: { type: 'boolean' } } },
    });

    assert.equal(missing.error, 'missing_key');
  });

  writeConfig(side, { mistral_daily_budget_eur: 0 });
  await withEnvKey('test-key', async () => {
    const budget = await callMistralBatch(base);

    assert.equal(budget.error, 'budget_exceeded');
  });
}));

test('deterministic exact duplicate merge chooses canonical and keeps history', () => withCleanSide(async side => {
  const store = storeOf(side);
  const first = record('Always run targeted tests before each commit.', 'rule/repo/old');
  const second = record('Always run targeted tests before each commit.', 'rule/repo/stale');
  const third = record('Always run targeted tests before each commit.', 'rule/repo/checked');

  store.put(first);
  store.put(second);
  store.put(third);

  const [ merges, expires ] = deterministicProposals(side.repo, side.rootPath, '2026-12-26');

  assert.deepStrictEqual(expires, []);
  assert.equal(merges.length, 2);
  assert.equal(merges[0]?.target_key, 'rule/repo/checked');
  assert.equal(merges.every(item => 'deterministic' === item.source && 'exact duplicate' === item.reason), true);

  const result = await curatorRun(side.repo, { root: side.rootPath, at: '2026-12-26', mode: 'active' });

  assert.equal(result.applied.merge, 2);
  const folded = new Map(store.records().map(item => [ item.key, item ]));

  assert.equal(folded.get('rule/repo/checked')?.status, CURRENT);
  assert.equal(folded.get('rule/repo/checked')?.seen_count, 3);
  assert.equal(folded.get('rule/repo/checked')?.superseded_by, null);

  for (const key of [ 'rule/repo/old', 'rule/repo/stale' ]) {
    assert.equal(folded.get(key)?.status, SUPERSEDED);
    assert.equal(folded.get(key)?.superseded_by, folded.get('rule/repo/checked')?.content_hash);
    assert.equal(folded.get(key)?.valid_to, '2026-12-26');
  }

  assert.equal(readFileSync(store.path, 'utf8').trim().split('\n').length, 7);
}));

test('deterministic stale one-off expires but seen twice or boundary does not', () => withCleanSide(async side => {
  const store = storeOf(side);

  store.put({ ...record('Old unused fact alpha beta gamma.', 'rule/repo/stale'), last_seen: '2026-01-01' });
  store.put({ ...record('Old seen twice alpha beta gamma.', 'rule/repo/seen'), last_seen: '2026-01-01', seen_count: 2 });
  store.put({ ...record('Old boundary alpha beta gamma.', 'rule/repo/boundary'), last_seen: '2026-04-05' });

  const [ , expires ] = deterministicProposals(side.repo, side.rootPath, '2026-04-05');

  assert.deepStrictEqual(expires.map(item => item.target_key), [ 'rule/repo/stale' ]);

  const result = await curatorRun(side.repo, { root: side.rootPath, at: '2026-04-05', mode: 'active' });
  const folded = new Map(store.records().map(item => [ item.key, item ]));

  assert.equal(result.applied.expire, 1);
  assert.equal(folded.get('rule/repo/stale')?.status, SUPERSEDED);
  assert.equal(folded.get('rule/repo/stale')?.superseded_by, null);
  assert.equal(folded.get('rule/repo/stale')?.valid_to, '2026-04-05');
  assert.equal(folded.get('rule/repo/seen')?.status, CURRENT);
  assert.equal(folded.get('rule/repo/boundary')?.status, CURRENT);
}));

test('curator off does nothing and writes no rows', () => withCleanSide(async side => {
  addPair(side);
  const before = storeOf(side).records();
  const result = await curatorRun(side.repo, { root: side.rootPath, at: '2026-12-26' });

  assert.equal(result.mode, 'off');
  assert.deepStrictEqual(result.proposals, []);
  assert.deepStrictEqual(storeOf(side).records(), before);
  assert.deepStrictEqual(rows(side), []);
  assert.deepStrictEqual(readShadow(side.repo, side.rootPath), []);
  assert.equal(formatCurator(result), 'curator is off\n');
}));

test('shadow logs proposals only and writes curator measure counts', () => withCleanSide(async side => {
  addPair(side);
  const before = storeOf(side).records();
  const data = fixture('curator-merge.json');
  const { transport, calls } = batchTransportFor(data, side);
  const result = await curatorRun(side.repo, {
    root: side.rootPath,
    at: '2026-12-26',
    mode: 'shadow',
    batchTransport: transport,
  });

  assert.equal(result.mode, 'shadow');
  assert.equal(result.status, 'ok');
  assert.equal(result.model_called, true);
  assert.deepStrictEqual(result.model_proposals, { merge: 1, supersede: 0, expire: 0, keep: 0 });
  assert.deepStrictEqual(result.applied, { merge: 0, supersede: 0, expire: 0 });
  assert.equal(result.unresolved_contested, 1);
  assert.deepStrictEqual(storeOf(side).records(), before);
  assert.equal(calls.length, 4);

  const entry = readShadow(side.repo, side.rootPath)[0] as Record<string, unknown>;

  assert.equal(entry.event, 'shadow_curator');
  assert.equal(entry.at, '2026-12-26');
  assert.equal(entry.mode, 'shadow');
  assert.equal(entry.model, MODEL);
  assert.equal(entry.prompt_version, CURATOR_PROMPT_VERSION);
  assert.equal(entry.model_called, true);
  assert.equal(entry.unresolved_contested, 1);
  const proposals = entry.proposals as Array<Record<string, unknown>>;

  assert.equal(proposals.length, 1);
  assert.equal(proposals[0]?.action, 'merge');
  assert.equal(proposals[0]?.pair_id, contestedPairs(side.repo, side.rootPath)[0]?.pair_id);
  assert.equal(proposals[0]?.source, 'model');

  const allRows = rows(side);

  assert.deepStrictEqual(allRows.map(row => row.event), [ 'model_call', 'curator' ]);
  const row = allRows[1] as Record<string, unknown>;

  assert.equal(row.mode, 'shadow');
  assert.equal(row.model, MODEL);
  assert.equal(row.prompt_version, CURATOR_PROMPT_VERSION);
  assert.deepStrictEqual(row.deterministic, { merge: 0, expire: 0 });
  assert.deepStrictEqual(row.model_proposals, { merge: 1, supersede: 0, expire: 0, keep: 0 });
  assert.deepStrictEqual(row.applied, { merge: 0, supersede: 0, expire: 0 });
  assert.equal(row.cost_eur, 0.000006);
  assert.equal(row.unresolved_contested, 1);
  assert.equal('latency_ms' in row, true);
  assert.equal(JSON.stringify(row).includes('statement'), false);
}));

test('no contested pairs skips the model call', () => withCleanSide(async side => {
  storeOf(side).put(record('A current standalone rule alpha beta.', 'rule/repo/current'));
  const result = await curatorRun(side.repo, { root: side.rootPath, at: '2026-12-26', mode: 'shadow' });

  assert.equal(result.model_called, false);
  assert.equal(result.cost_eur, 0);
  assert.deepStrictEqual(rows(side).map(row => row.event), [ 'curator' ]);
  assert.equal((readShadow(side.repo, side.rootPath)[0] as Record<string, unknown>).model_called, false);
}));

test('model error still logs deterministic proposals and an error row', () => withCleanSide(async side => {
  addPair(side);
  const result = await curatorRun(side.repo, {
    root: side.rootPath,
    at: '2026-12-26',
    mode: 'shadow',
    batchTransport: async () => {
      const error = new Error('timed out');

      error.name = 'TimeoutError';
      throw error;
    },
  });
  const allRows = rows(side);

  assert.equal(result.status, 'error');
  assert.equal(result.cost_eur, 0);
  assert.equal(allRows.at(-1)?.status, 'error');
  assert.equal((readShadow(side.repo, side.rootPath)[0] as Record<string, unknown>).status, 'error');
}));

test('proposals redact model text and secrets never enter logs', () => withCleanSide(async side => {
  addPair(side, `left ${TOKEN}`, `right ${TOKEN}`);
  const data = fixture('curator-supersede.json');
  const pair = contestedPairs(side.repo, side.rootPath)[0];

  (data.response.choices as Array<{ message: { content: string } }>)[0]!.message.content = JSON.stringify({
    proposals: [
      {
        pair_id: pair?.pair_id,
        action: 'supersede',
        statement: `New rule ${TOKEN}`,
        reason: `reason ${TOKEN}`,
      },
    ],
  });
  const { transport, calls } = batchTransportFor(data, side);
  const result = await curatorRun(side.repo, {
    root: side.rootPath,
    at: '2026-12-26',
    mode: 'shadow',
    batchTransport: transport,
  });
  const proposal = result.proposals[0] as Record<string, unknown>;

  assert.equal(proposal.statement, 'New rule token=[REDACTED]');
  assert.equal(proposal.reason, 'reason token=[REDACTED]');
  assert.equal(JSON.stringify(result).includes('SECRET'), false);
  assert.equal(JSON.stringify(readShadow(side.repo, side.rootPath)).includes('SECRET'), false);
  assert.equal(JSON.stringify(rows(side)).includes('SECRET'), false);
  assert.equal((calls[0]?.body ?? '').includes('SECRET'), false);
  assert.equal(JSON.stringify(rows(side)).includes('test-key'), false);
}));

test('pair cap is twenty and unresolved counts remaining', () => withCleanSide(async side => {
  for (let index = 0; 22 > index; index += 1) {
    addPair(side, `Left statement ${index} alpha beta`, `Right statement ${index} gamma delta`);
  }

  const pairs = contestedPairs(side.repo, side.rootPath);

  assert.equal(pairs.length, 22);
  assert.equal(contestedPairs(side.repo, side.rootPath, 20).length, 20);
  const data = fixture('curator-merge.json');

  (data.response.choices as Array<{ message: { content: string } }>)[0]!.message.content = JSON.stringify({
    proposals: [ { pair_id: pairs[0]?.pair_id, action: 'keep', statement: '', reason: 'hold' } ],
  });
  const { transport } = batchTransportFor(data, side);
  const result = await curatorRun(side.repo, {
    root: side.rootPath,
    at: '2026-12-26',
    mode: 'shadow',
    batchTransport: transport,
  });

  assert.equal(result.model_proposals.keep, 1);
  assert.equal(result.unresolved_contested, 22);
  const sent = JSON.parse(curatorMessages(pairs.slice(0, 20))[1]?.content ?? '{}') as { pairs: unknown[] };

  assert.equal(sent.pairs.length, 20);
}));

test('global contested pair is digested and counted', () => withCleanSide(async side => {
  addPair(side, SAMPLE_LEFT, SAMPLE_RIGHT, GLOBAL_DIR);
  const data = fixture('curator-merge.json');
  const pair = contestedPairs(side.repo, side.rootPath)[0];

  (data.response.choices as Array<{ message: { content: string } }>)[0]!.message.content = JSON.stringify({
    proposals: [ { pair_id: pair?.pair_id, action: 'keep', statement: '', reason: 'hold' } ],
  });
  const { transport } = batchTransportFor(data, side);
  const result = await curatorRun(side.repo, {
    root: side.rootPath,
    at: '2026-12-26',
    mode: 'shadow',
    batchTransport: transport,
  });

  assert.equal(result.proposals[0]?.scope, GLOBAL_DIR);
  assert.equal(result.unresolved_contested, 1);
  assert.deepStrictEqual(
    storeOf(side, GLOBAL_DIR).records().map(item => item.status).sort(),
    [ CONTESTED, CURRENT ],
  );
}));

const runActive = async (
  side: Side,
  action: string,
  statement = '',
  reason = 'ok',
): Promise<{ result: Awaited<ReturnType<typeof curatorRun>>; left: MemoryRecord; right: MemoryRecord }> => {
  const [ left, right ] = addPair(side);
  const data = fixture('curator-merge.json');
  const pair = contestedPairs(side.repo, side.rootPath)[0];

  (data.response.choices as Array<{ message: { content: string } }>)[0]!.message.content = JSON.stringify({
    proposals: [ { pair_id: pair?.pair_id, action, statement, reason } ],
  });
  const { transport } = batchTransportFor(data, side);
  const result = await curatorRun(side.repo, {
    root: side.rootPath,
    at: '2026-12-26',
    mode: 'active',
    batchTransport: transport,
  });

  return { result, left, right };
};

test('active merge keeps canonical and closes the other', () => withCleanSide(async side => {
  const { result, left, right } = await runActive(side, 'merge');
  const folded = new Map(storeOf(side).records().map(item => [ item.content_hash, item ]));

  assert.deepStrictEqual(result.applied, { merge: 1, supersede: 0, expire: 0 });
  assert.equal(result.unresolved_contested, 0);
  assert.equal(folded.get(right.content_hash)?.status, CURRENT);
  assert.equal(folded.get(right.content_hash)?.seen_count, 2);
  assert.equal(folded.get(right.content_hash)?.contested_with, null);
  assert.equal(folded.get(left.content_hash)?.status, SUPERSEDED);
  assert.equal(folded.get(left.content_hash)?.superseded_by, right.content_hash);
  assert.equal(folded.get(left.content_hash)?.valid_to, '2026-12-26');
}));

test('active supersede writes a successor snapshot and keeps history', () => withCleanSide(async side => {
  const { result, left, right } = await runActive(
    side,
    'supersede',
    `Always alpha beta gamma delta epsilon theta ${TOKEN}`,
    'settle',
  );
  const records = storeOf(side).records();
  const live = records.filter(item => SUPERSEDED !== item.status);
  const successor = live[0] as MemoryRecord;
  const folded = new Map(records.map(item => [ item.content_hash, item ]));

  assert.deepStrictEqual(result.applied, { merge: 0, supersede: 1, expire: 0 });
  assert.equal(result.unresolved_contested, 0);
  assert.equal(live.length, 1);
  assert.equal(successor.statement, 'Always alpha beta gamma delta epsilon theta token=[REDACTED]');
  assert.equal(successor.source.origin, 'curator');
  assert.equal(successor.key, right.key);
  assert.equal(successor.status, CURRENT);

  for (const old of [ left, right ]) {
    assert.equal(folded.get(old.content_hash)?.status, SUPERSEDED);
    assert.equal(folded.get(old.content_hash)?.superseded_by, successor.content_hash);
    assert.equal(folded.get(old.content_hash)?.valid_to, '2026-12-26');
  }

  assert.equal(1 < readFileSync(storeOf(side).path, 'utf8').trim().split('\n').length, true);
}));

test('active expire closes both without successor', () => withCleanSide(async side => {
  const { result, left, right } = await runActive(side, 'expire', '', 'stale');
  const folded = new Map(storeOf(side).records().map(item => [ item.content_hash, item ]));

  assert.deepStrictEqual(result.applied, { merge: 0, supersede: 0, expire: 1 });
  assert.equal(result.unresolved_contested, 0);

  for (const old of [ left, right ]) {
    assert.equal(folded.get(old.content_hash)?.status, SUPERSEDED);
    assert.equal(folded.get(old.content_hash)?.superseded_by, null);
    assert.equal(folded.get(old.content_hash)?.valid_to, '2026-12-26');
  }
}));

test('active keep leaves the contested pair for David', () => withCleanSide(async side => {
  const { result, left, right } = await runActive(side, 'keep', '', 'needs David');
  const folded = new Map(storeOf(side).records().map(item => [ item.content_hash, item ]));

  assert.deepStrictEqual(result.model_proposals, { merge: 0, supersede: 0, expire: 0, keep: 1 });
  assert.deepStrictEqual(result.applied, { merge: 0, supersede: 0, expire: 0 });
  assert.equal(result.unresolved_contested, 1);
  assert.equal(folded.get(left.content_hash)?.status, CONTESTED);
  assert.equal(folded.get(right.content_hash)?.status, CURRENT);
}));

test('active applies deterministic merge and expire without model calls', () => withCleanSide(async side => {
  const store = storeOf(side);

  store.put(record('Duplicate rule alpha beta gamma.', 'rule/repo/a'));
  store.put(record('Duplicate rule alpha beta gamma.', 'rule/repo/b'));
  store.put({ ...record('Stale rule delta epsilon zeta.', 'rule/repo/c'), last_seen: '2026-01-01' });
  const result = await curatorRun(side.repo, { root: side.rootPath, at: '2026-12-26', mode: 'active' });

  assert.equal(result.status, 'ok');
  assert.deepStrictEqual(result.applied, { merge: 1, supersede: 0, expire: 1 });
}));

test('cli shadow run reads the cache and prints the JSON result', () => withCleanSide(side => {
  addPair(side);
  writeConfig(side, { curator: 'shadow' });
  const pair = contestedPairs(side.repo, side.rootPath)[0];
  const messages = curatorMessages(pair ? [ pair ] : []);
  const model = modelFor('curator', side.rootPath);
  const digest = requestHash(model, CURATOR_PROMPT_VERSION, messages, CURATOR_SCHEMA);
  const cache = join(side.rootPath, 'cache', 'mistral');

  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const file = join(cache, `${digest}.json`);

  writeFileSync(file, JSON.stringify({
    value: {
      proposals: [ { pair_id: pair?.pair_id, action: 'merge', statement: '', reason: 'same' } ],
    },
  }), { encoding: 'utf8', mode: 0o600 });
  chmodSync(file, 0o600);

  const env = { ...process.env, VIBE_HOME: side.home, TZ: 'UTC' } as Record<string, string>;

  delete env.MISTRAL_API_KEY;
  const done = spawnSync(process.execPath, [ CLI, '--cwd', side.repo, 'curate', '--json' ], {
    encoding: 'utf8',
    env,
    cwd: side.repo,
  });

  assert.equal(done.status, 0, done.stderr);
  const result = JSON.parse(done.stdout) as Record<string, unknown>;

  assert.equal(result.mode, 'shadow');
  assert.deepStrictEqual(result.model_proposals, { merge: 1, supersede: 0, expire: 0, keep: 0 });
  assert.deepStrictEqual(result.applied, { merge: 0, supersede: 0, expire: 0 });
  assert.equal((readShadow(side.repo, side.rootPath)[0] as Record<string, unknown>).event, 'shadow_curator');
  assert.equal(rows(side).at(-1)?.event, 'curator');
  assert.equal(rows(side).at(-1)?.model_called, true);
}));
