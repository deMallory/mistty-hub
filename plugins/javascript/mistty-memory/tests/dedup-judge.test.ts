/**
 * Stage 3B dedup residue judge shadow pass tests. Node builtins only, no network.
 * Every model call injects a transport or reads a staged cache file.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyCandidates, scoreTurn } from '../lib/capture.ts';
import { configPath, dedupJudge, loadConfig } from '../lib/config.ts';
import {
  DEDUP_MAX_CHARS,
  DEDUP_PROMPT_VERSION,
  DEDUP_SCHEMA,
  boundedStatement,
  dedupMessages,
  dedupShadow,
  normalizeVerdict,
  pairId,
  statementsKey,
} from '../lib/dedup-judge.ts';
import { evaluate, formatEval, measuresPath, readMeasures } from '../lib/measures.ts';
import { CONTESTED, NEW, SUPERSEDED } from '../constants/record.ts';
import { Store, makeRecord, memoryRoot, subjectFor } from '../lib/memory-store.ts';
import { requestHash, type Transport } from '../lib/mistral.ts';
import { appendShadow, readShadow, shadowPath } from '../lib/shadow.ts';
import type { MemoryRecord } from '../types/record.ts';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-memory/mistral/', import.meta.url));
const CAPTURE_HOOK = join(PLUGIN, 'hooks', 'memory-capture.ts');
const BASE_STATEMENT = 'Always alpha beta gamma delta epsilon zeta';
const CANDIDATE_STATEMENT = 'Always alpha beta gamma delta epsilon eta';
const SAMPLE_CANDIDATE = 'Run only the targeted tests for each change, never the whole suite.';
const SAMPLE_RECORD = 'Run only the targeted tests for each change, but always run the whole suite.';

interface ChatFixture {
  response: Record<string, unknown>;
}

const fixture = (name: string): ChatFixture =>
  JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')) as ChatFixture;

interface Side {
  root: string;
  home: string;
  repo: string;
  rootPath: string;
  cleanup: () => void;
}

const tempSide = (): Side => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-memory-dedup-'));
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

const storeOf = (side: Side): Store => Store.forScope('repo', side.repo, side.rootPath);

const makeRule = (statement: string): MemoryRecord => makeRecord({
  type_: 'rule',
  scope: 'repo',
  subject: subjectFor(statement),
  statement,
  origin: 'capture',
});

const addContestedPair = (side: Side): [MemoryRecord, MemoryRecord] => {
  const store = storeOf(side);
  const base = makeRule(BASE_STATEMENT);
  const candidate = makeRule(CANDIDATE_STATEMENT);

  assert.equal(store.admit(base)[0], NEW);
  const [ verdict, match ] = store.admit(candidate);

  assert.equal(verdict, CONTESTED);
  assert.notEqual(match, null);

  return [ base, candidate ];
};

interface RecordedCall {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutSeconds: number;
}

const transportFor = (names: string[]): { transport: Transport; calls: RecordedCall[] } => {
  const namesList = [ ...names ];
  const calls: RecordedCall[] = [];
  const transport: Transport = async (url, headers, body, timeoutSeconds) => {
    const index = calls.length;

    calls.push({ url, headers, body, timeoutSeconds });

    return { status: 200, body: JSON.stringify(fixture(namesList[index]).response) };
  };

  return { transport, calls };
};

const writeCache = (
  side: Side,
  model: string,
  messages: unknown,
  schema: unknown,
  value: unknown,
): string => {
  const digest = requestHash(model, DEDUP_PROMPT_VERSION, messages, schema);
  const directory = join(side.rootPath, 'cache', 'mistral');

  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, `${digest}.json`);

  writeFileSync(file, JSON.stringify({ value }), { encoding: 'utf8', mode: 0o600 });
  chmodSync(file, 0o600);

  return file;
};

const envOf = (home: string): Record<string, string> => {
  const env = { ...process.env, VIBE_HOME: home, TZ: 'UTC' } as Record<string, string>;

  delete env.MISTRAL_API_KEY;

  return env;
};

const hook = (side: Side, prompt: string) =>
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
    }),
    encoding: 'utf8',
    env: envOf(side.home),
    cwd: side.repo,
  });

test('config: dedup_judge defaults off and reads shadow', () => withCleanSide(side => {
  assert.equal(dedupJudge(side.rootPath), 'off');
  assert.equal(loadConfig(side.rootPath).dedup_judge, 'off');
  writeConfig(side, { dedup_judge: 'shadow' });
  assert.equal(dedupJudge(side.rootPath), 'shadow');

  for (const invalid of [ 'yes', 1, null, [ 'shadow' ] ]) {
    writeConfig(side, { dedup_judge: invalid });
    assert.equal(dedupJudge(side.rootPath), 'off');
  }
}));

test('bounded statement redacts and caps code points', () => {
  const statement = `token=SECRET123 ${'\u{1F600}'.repeat(5000)}`;
  const bounded = boundedStatement(statement);

  assert.equal(bounded.includes('SECRET123'), false);
  assert.equal(Array.from(bounded).length, DEDUP_MAX_CHARS);
  assert.equal(bounded.endsWith('\u{1F600}'), true);
  const messages = dedupMessages(statement, 'right token=SECRET456');

  assert.deepStrictEqual(messages.map(item => item.role), [ 'system', 'user' ]);
  assert.deepStrictEqual(JSON.parse(messages[1].content), {
    candidate: bounded,
    record: 'right token=[REDACTED]',
  });
  assert.equal(messages[1].content.includes('SECRET'), false);
});

test('normalize verdict redacts and trims reason', () => {
  assert.deepStrictEqual(normalizeVerdict({ verdict: 'same', reason: '  token=SECRET123  ' }), [ 'same', 'token=[REDACTED]' ]);
  assert.deepStrictEqual(normalizeVerdict({ verdict: 'unsure', reason: 'x'.repeat(400) }), [ 'unsure', 'x'.repeat(300) ]);

  for (const invalid of [
    null,
    {},
    { verdict: 'maybe', reason: '' },
    { verdict: 'same' },
    { verdict: 'same', reason: 1 },
    { verdict: [ 'same' ], reason: '' },
  ]) {
    assert.equal(normalizeVerdict(invalid), null);
  }
});

test('pair id, statements key and request hash match twin contract', () => {
  const candidate = makeRule(SAMPLE_CANDIDATE);
  const record = makeRule(SAMPLE_RECORD);

  assert.equal(pairId(candidate.content_hash, record.content_hash), '998cd14ce719ad01');
  assert.equal(pairId(record.content_hash, candidate.content_hash), '998cd14ce719ad01');
  assert.equal(statementsKey(SAMPLE_RECORD, SAMPLE_CANDIDATE), statementsKey(SAMPLE_CANDIDATE, SAMPLE_RECORD));
  assert.equal(
    requestHash('ministral-8b-latest', DEDUP_PROMPT_VERSION, dedupMessages(SAMPLE_CANDIDATE, SAMPLE_RECORD), DEDUP_SCHEMA),
    '7f14fafe72f4342bc606ead7a396d28e8512337d34f8b9c85d6b8741804d508c',
  );
});

test('store contested pair is judged without changing store', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    const [ base, candidate ] = addContestedPair(side);
    const { transport, calls } = transportFor([ 'dedup-contradicts' ]);
    const before = storeOf(side).records();
    const entries = await dedupShadow(side.repo, side.rootPath, 's1', [], before, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(entries.length, 1);
    assert.equal(calls.length, 1);
    const entry = entries[0];

    assert.equal(entry.event, 'shadow_dedup');
    assert.equal(entry.at, '2026-12-26');
    assert.equal(entry.turn_id, 't1');
    assert.equal(entry.pair_id, pairId(base.content_hash, candidate.content_hash));
    assert.equal(entry.source, 'store');
    assert.equal(entry.candidate_id, null);
    assert.equal(entry.candidate_hash, candidate.content_hash);
    assert.equal(entry.record_hash, base.content_hash);
    assert.equal(entry.candidate_statement, CANDIDATE_STATEMENT);
    assert.equal(entry.record_statement, BASE_STATEMENT);
    assert.equal(entry.jaccard, 0.75);
    assert.equal(entry.status, 'ok');
    assert.equal(entry.verdict, 'contradicts');
    assert.equal(entry.reason, 'One skips the full suite and the other requires it.');
    assert.equal(entry.model, 'ministral-8b-latest');
    const path = shadowPath(side.repo, side.rootPath);

    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepStrictEqual(readShadow(side.repo, side.rootPath), entries);
    const body = JSON.parse(calls[0].body) as Record<string, unknown>;

    assert.equal(body.model, 'ministral-8b-latest');
    assert.deepStrictEqual(body.messages, dedupMessages(CANDIDATE_STATEMENT, BASE_STATEMENT));
    const rows = readMeasures(side.rootPath);

    assert.equal(rows.length, 1);
    assert.equal(rows[0].task, 'dedup_judge');
    assert.equal(rows[0].model, 'ministral-8b-latest');
    assert.equal(rows[0].prompt_version, 'dedup-judge-v1');
    assert.equal(rows[0].status, 'ok');
    assert.equal(rows[0].prompt_tokens, 64);
    assert.equal(rows[0].completion_tokens, 19);
    assert.ok(0 < Number(rows[0].cost_eur));
    assert.equal(readFileSync(measuresPath(side.rootPath), 'utf8').includes('SECRET'), false);
    assert.deepStrictEqual(storeOf(side).records(), before);
    assert.equal(storeOf(side).current().length, 1);
    assert.equal(storeOf(side).live().length, 2);
  });
}));

test('store pair with superseded target is skipped', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    const [ base ] = addContestedPair(side);
    const store = storeOf(side);

    store.put({ ...base, status: SUPERSEDED, superseded_by: 'other' });
    const { transport, calls } = transportFor([ 'dedup-same' ]);
    const entries = await dedupShadow(side.repo, side.rootPath, 's1', [], store.records(), 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.deepStrictEqual(entries, []);
    assert.deepStrictEqual(calls, []);
  });
}));

test('logged pair is skipped on next call', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    addContestedPair(side);
    const { transport, calls } = transportFor([ 'dedup-same' ]);
    const live = storeOf(side).records();
    const first = await dedupShadow(side.repo, side.rootPath, 's1', [], live, 't1', {
      at: '2026-12-26',
      transport,
    });
    const second = await dedupShadow(side.repo, side.rootPath, 's1', [], live, 't2', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(first.length, 1);
    assert.deepStrictEqual(second, []);
    assert.equal(calls.length, 1);
  });
}));

test('candidate pair is judged after deterministic capture', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    const base = makeRule(BASE_STATEMENT);

    assert.equal(storeOf(side).admit(base)[0], NEW);
    const live = storeOf(side).records();
    const entries = scoreTurn(CANDIDATE_STATEMENT, live, 't1', '2026-12-26');

    assert.equal(entries.length, 1);
    assert.equal(entries[0].verdict, CONTESTED);
    applyCandidates(side.repo, side.rootPath, entries, true);
    assert.equal(entries[0].verdict, CONTESTED);
    const { transport, calls } = transportFor([ 'dedup-same' ]);
    const shadowEntries = await dedupShadow(side.repo, side.rootPath, 's1', entries, live, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(shadowEntries.length, 1);
    assert.equal(calls.length, 1);
    const entry = shadowEntries[0];

    assert.equal(entry.source, 'candidate');
    assert.equal(entry.candidate_id, entries[0].id);
    assert.equal(entry.status, 'ok');
    assert.equal(entry.verdict, 'same');
    assert.equal(entry.jaccard, 0.75);
    assert.equal(entry.candidate_hash, makeRule(CANDIDATE_STATEMENT).content_hash);
    assert.equal(entry.record_hash, base.content_hash);
    assert.equal(storeOf(side).records().length, 2);
    assert.equal(storeOf(side).records()[1].status, CONTESTED);
  });
}));

test('auto-write off still judges candidate preview', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    const base = makeRule(BASE_STATEMENT);

    assert.equal(storeOf(side).admit(base)[0], NEW);
    const live = storeOf(side).records();
    const entries = scoreTurn(CANDIDATE_STATEMENT, live, 't1', '2026-12-26');

    applyCandidates(side.repo, side.rootPath, entries, false);
    assert.equal(entries[0].verdict, CONTESTED);
    assert.equal(storeOf(side).records().length, 1);
    const { transport, calls } = transportFor([ 'dedup-unsure' ]);
    const shadowEntries = await dedupShadow(side.repo, side.rootPath, 's1', entries, live, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(shadowEntries.length, 1);
    assert.equal(calls.length, 1);
    assert.equal(shadowEntries[0].source, 'candidate');
    assert.equal(shadowEntries[0].verdict, 'unsure');
  });
}));

test('five pair cap per turn and remaining pair next turn', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    const store = storeOf(side);

    for (let index = 0; 6 > index; index += 1) {
      const base = makeRule(`Rule ${String(index)} alpha beta gamma delta`);
      const contested: MemoryRecord = {
        ...makeRule(`Rule ${String(index)} alpha beta gamma epsilon`),
        status: CONTESTED,
        contested_with: base.content_hash,
      };

      store.put(base);
      store.put(contested);
    }

    const live = store.records();
    const { transport, calls } = transportFor(new Array(6).fill('dedup-unsure'));
    const first = await dedupShadow(side.repo, side.rootPath, 's1', [], live, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(first.length, 5);
    assert.equal(calls.length, 5);
    assert.equal(new Set(first.map(entry => String(entry.pair_id))).size, 5);
    const second = await dedupShadow(side.repo, side.rootPath, 's1', [], live, 't2', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(second.length, 1);
    assert.equal(calls.length, 6);
    assert.equal(new Set([ ...first, ...second ].map(entry => String(entry.pair_id))).size, 6);
  });
}));

test('error is logged and pair retries next turn', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    addContestedPair(side);
    writeConfig(side, { mistral_max_retries: 0 });
    const failing: Transport = async () => ({ status: 500, body: '{}' });
    const live = storeOf(side).records();
    const first = await dedupShadow(side.repo, side.rootPath, 's1', [], live, 't1', {
      at: '2026-12-26',
      transport: failing,
    });

    assert.equal(first.length, 1);
    assert.equal(first[0].status, 'error');
    assert.equal(first[0].verdict, null);
    assert.equal(first[0].reason, '');
    assert.equal(readMeasures(side.rootPath).at(-1)?.error, 'http_500');
    const { transport, calls } = transportFor([ 'dedup-different' ]);
    const second = await dedupShadow(side.repo, side.rootPath, 's1', [], live, 't2', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(second.length, 1);
    assert.equal(calls.length, 1);
    assert.equal(second[0].status, 'ok');
    assert.equal(second[0].verdict, 'different');
    assert.equal(readShadow(side.repo, side.rootPath).length, 2);
  });
}));

test('hook shadow judges store pair from cache', () => withCleanSide(side => {
  const [ base, candidate ] = addContestedPair(side);

  writeConfig(side, { dedup_judge: 'shadow' });
  writeCache(
    side,
    'ministral-8b-latest',
    dedupMessages(candidate.statement, base.statement),
    DEDUP_SCHEMA,
    { verdict: 'same', reason: 'Both say the same rule.' },
  );
  const before = storeOf(side).records();
  const run = hook(side, 'hello there');

  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
  const entries = readShadow(side.repo, side.rootPath);

  assert.equal(entries.length, 1);
  assert.equal(entries[0].event, 'shadow_dedup');
  assert.equal(entries[0].status, 'ok');
  assert.equal(entries[0].verdict, 'same');
  assert.equal(entries[0].source, 'store');
  const rows = readMeasures(side.rootPath);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, 'model_call');
  assert.equal(rows[0].cache_hit, true);
  assert.deepStrictEqual(storeOf(side).records(), before);
}));

test('hook default off skips dedup judge', () => withCleanSide(side => {
  addContestedPair(side);
  hook(side, 'hello there');
  assert.equal(existsSync(shadowPath(side.repo, side.rootPath)), false);
  assert.deepStrictEqual(readMeasures(side.rootPath), []);
}));

test('eval scores dedup shadow and false supersedes', () => withCleanSide(side => {
  const shadowEntry = (pair: string, left: string, right: string, status: string, verdict: string | null): void => {
    appendShadow(side.repo, side.rootPath, {
      event: 'shadow_dedup',
      at: '2026-12-26',
      turn_id: 't1',
      pair_id: pair,
      source: 'store',
      candidate_id: null,
      candidate_hash: 'a',
      record_hash: 'b',
      candidate_statement: left,
      record_statement: right,
      jaccard: 0.75,
      status,
      verdict,
      reason: '',
      model: 'ministral-8b-latest',
    });
  };

  shadowEntry('pair-a', 'Left A rule.', 'Right A rule.', 'ok', 'contradicts');
  shadowEntry('pair-b', 'Left B rule.', 'Right B rule.', 'ok', 'same');
  shadowEntry('pair-c', 'Left C rule.', 'Right C rule.', 'error', null);
  const labels = join(side.root, 'dedup.jsonl');

  writeFileSync(labels, [
    { pair_id: 'pair-a', verdict: 'same' },
    { left: 'Right B rule.', right: 'Left B rule.', verdict: 'same' },
    { pair_id: 'pair-c', verdict: 'different' },
    { pair_id: 'missing', left: 'Other left.', right: 'Other right.', verdict: 'unsure' },
  ].map(row => `${JSON.stringify(row)}\n`).join(''), 'utf8');
  const result = evaluate(side.repo, side.rootPath, { dedup: labels });

  assert.deepStrictEqual(result.dedup_judge, { total: 4, agreed: 1, false_supersedes: 1 });
  assert.equal(result.dedup_judge_agreement, 0.25);
  const human = formatEval(result);

  assert.equal(human.includes('dedup judge agreement: 0.2500 (agreed 1/4)'), true);
  assert.equal(human.includes('dedup judge false supersedes: 1'), true);
}));
