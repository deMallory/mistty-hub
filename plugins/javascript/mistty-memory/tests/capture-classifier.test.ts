/**
 * Stage 3A capture classifier shadow pass tests. Node builtins only, no network.
 * Every model call injects a transport or reads a staged cache file.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { candidateId } from '../lib/capture.ts';
import {
  CLASSIFIER_MAX_CHARS,
  EXTRACT_PROMPT_VERSION,
  EXTRACT_SCHEMA,
  GATE_PROMPT_VERSION,
  GATE_SCHEMA,
  boundedInput,
  captureShadow,
  extractMessages,
  gateMessages,
  messageContent,
  normalizeCandidates,
} from '../lib/capture-classifier.ts';
import { captureClassifier, configPath, loadConfig } from '../lib/config.ts';
import { evaluate, formatEval, measuresPath, readMeasures } from '../lib/measures.ts';
import { Store, memoryRoot, subjectFor, today } from '../lib/memory-store.ts';
import { requestHash, type Transport } from '../lib/mistral.ts';
import { SHADOW_MAX_ENTRIES, appendShadow, readShadow, shadowPath } from '../lib/shadow.ts';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-memory/mistral/', import.meta.url));
const CAPTURE_HOOK = join(PLUGIN, 'hooks', 'memory-capture.ts');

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
  const root = mkdtempSync(join(tmpdir(), 'mistty-memory-classifier-'));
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
  promptVersion: string,
  messages: unknown,
  schema: unknown,
  value: unknown,
): string => {
  const digest = requestHash(model, promptVersion, messages, schema);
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

test('config: capture_classifier defaults off and reads shadow', () => withCleanSide(side => {
  assert.equal(captureClassifier(side.rootPath), 'off');
  assert.equal(loadConfig(side.rootPath).capture_classifier, 'off');
  writeConfig(side, { capture_classifier: 'shadow' });
  assert.equal(captureClassifier(side.rootPath), 'shadow');

  for (const invalid of [ 'yes', 1, null, [ 'shadow' ] ]) {
    writeConfig(side, { capture_classifier: invalid });
    assert.equal(captureClassifier(side.rootPath), 'off');
  }
}));

test('bounded input redacts and caps code points', () => {
  const prompt = `token=SECRET123 ${'\u{1F600}'.repeat(5000)}`;
  const bounded = boundedInput(prompt);

  assert.equal(bounded.includes('SECRET123'), false);
  assert.equal(Array.from(bounded).length, CLASSIFIER_MAX_CHARS);
  assert.equal(bounded.endsWith('\u{1F600}'), true);
  const messages = gateMessages(prompt);

  assert.deepStrictEqual(messages.map(item => item.role), [ 'system', 'user' ]);
  assert.deepStrictEqual(JSON.parse(messages[1].content), { message: bounded });
  assert.equal(messages[1].content.includes('SECRET123'), false);
  assert.equal(messageContent('a "b"\n'), '{"message":"a \\"b\\"\\n"}');
});

test('request hash matches twin contract', () => {
  const prompt = 'Remember: this repo indents with tabs, never spaces. Answer in French when I write in French.';

  assert.equal(
    requestHash('mistral-5-nano', GATE_PROMPT_VERSION, gateMessages(prompt), GATE_SCHEMA),
    '190b2afc3c0ce351cb88d2b7efc626107c562f595f604743c0bc96865f2ec461',
  );
  assert.equal(
    requestHash('ministral-8b-latest', EXTRACT_PROMPT_VERSION, extractMessages(prompt), EXTRACT_SCHEMA),
    'eb121bf475d55d4b550d7adb6f2fd5d5f3c935e7d86761d1d6dca14f04f7186a',
  );
});

test('normalize candidates cleans, redacts, dedups and caps at five', () => {
  const result = {
    candidates: [
      {
        type: 'rule',
        scope: 'repo',
        subject: 'Bad Slug!',
        statement: '  Keep token=SECRET123 in the rule.  ',
        why: 'why token=SECRET123',
        how_to_apply: 'use token=SECRET123',
      },
      {
        type: 'rule',
        scope: 'repo',
        subject: 'duplicate',
        statement: 'Keep token=[REDACTED] in the rule.',
        why: '',
        how_to_apply: '',
      },
      { type: 'rule', scope: 'repo', subject: 'blank', statement: '   ', why: '', how_to_apply: '' },
      { type: 'bogus', scope: 'repo', subject: 'x', statement: 'Dropped type.', why: '', how_to_apply: '' },
      { type: 'rule', scope: 'repo', subject: 'good-slug', statement: 'Second kept rule.', why: '', how_to_apply: '' },
      { type: 'preference', scope: 'global', subject: 'third', statement: 'Third kept rule.', why: '', how_to_apply: '' },
      { type: 'decision', scope: 'repo', subject: 'fourth', statement: 'Fourth kept rule.', why: '', how_to_apply: '' },
      { type: 'rule', scope: 'repo', subject: 'fifth', statement: 'Fifth kept rule.', why: '', how_to_apply: '' },
      { type: 'rule', scope: 'repo', subject: 'sixth', statement: 'Sixth kept rule.', why: '', how_to_apply: '' },
    ],
  };
  const out = normalizeCandidates(result, 't1');

  assert.equal(out.length, 5);
  assert.equal(out[0].statement, 'Keep token=[REDACTED] in the rule.');
  assert.equal(out[0].subject, subjectFor(String(out[0].statement)));
  assert.equal(out[0].id, candidateId('t1', String(out[0].statement)));
  assert.equal(out[0].why, 'why token=[REDACTED]');
  assert.equal(out[0].how_to_apply, 'use token=[REDACTED]');
  assert.equal(out[1].subject, 'good-slug');
  assert.equal(new Set(out.map(item => String(item.statement))).size, 5);
});

test('gate false skips extraction and logs shadow and measure', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    const { transport, calls } = transportFor([ 'capture-gate-false' ]);
    const prompt = 'ok thanks token=SECRET123';
    const entry = await captureShadow(side.repo, side.rootPath, 's1', prompt, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(calls.length, 1);
    assert.deepStrictEqual(entry, {
      event: 'shadow_capture',
      at: '2026-12-26',
      turn_id: 't1',
      status: 'gate_false',
      gate: false,
      model_gate: 'mistral-5-nano',
      model_extract: 'ministral-8b-latest',
      candidates: [],
    });
    assert.equal(calls[0].body.includes('SECRET123'), false);
    assert.equal(calls[0].body.includes('token=[REDACTED]'), true);
    const path = shadowPath(side.repo, side.rootPath);

    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepStrictEqual(readShadow(side.repo, side.rootPath), [ entry ]);
    assert.equal(
      readFileSync(path, 'utf8'),
      '{"event": "shadow_capture", "at": "2026-12-26", "turn_id": "t1", "status": "gate_false", '
      + '"gate": false, "model_gate": "mistral-5-nano", "model_extract": "ministral-8b-latest", "candidates": []}\n',
    );
    assert.equal(readFileSync(path, 'utf8').includes('SECRET123'), false);
    const rows = readMeasures(side.rootPath);

    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, 'model_call');
    assert.equal(rows[0].task, 'capture_gate');
    assert.equal(rows[0].model, 'mistral-5-nano');
    assert.equal(rows[0].prompt_version, 'capture-gate-v1');
    assert.equal(rows[0].status, 'ok');
    assert.equal(rows[0].prompt_tokens, 25);
    assert.equal(rows[0].completion_tokens, 5);
    assert.equal(rows[0].cache_hit, false);
    assert.equal(rows[0].attempts, 1);
    assert.ok(0 < Number(rows[0].cost_eur));
    assert.equal(readFileSync(measuresPath(side.rootPath), 'utf8').includes('SECRET123'), false);
  });
}));

test('gate true extracts candidates and logs two calls', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    const { transport, calls } = transportFor([ 'capture-gate-true', 'capture-extract' ]);
    const prompt = 'Remember: this repo indents with tabs, never spaces. Answer in French when I write in French.';
    const entry = await captureShadow(side.repo, side.rootPath, 's1', prompt, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(calls.length, 2);
    assert.equal(entry.status, 'ok');
    assert.equal(entry.gate, true);
    const candidates = entry.candidates as Array<Record<string, unknown>>;

    assert.equal(candidates.length, 2);
    assert.equal(candidates[0].id, candidateId('t1', 'This repo indents with tabs, never spaces.'));
    assert.equal(candidates[0].subject, 'indent-with-tabs');
    assert.equal(candidates[0].how_to_apply, 'Use tabs for indentation.');
    assert.equal(candidates[1].scope, 'global');
    const first = JSON.parse(calls[0].body) as Record<string, unknown>;
    const second = JSON.parse(calls[1].body) as Record<string, unknown>;

    assert.equal(first.model, 'mistral-5-nano');
    assert.equal(second.model, 'ministral-8b-latest');
    assert.deepStrictEqual(first.messages, gateMessages(prompt));
    assert.deepStrictEqual(second.messages, extractMessages(prompt));
    assert.deepStrictEqual(first.response_format, { type: 'json_object' });
    const rows = readMeasures(side.rootPath);

    assert.deepStrictEqual(rows.map(row => row.task), [ 'capture_gate', 'capture_extract' ]);
    assert.deepStrictEqual(rows.map(row => row.prompt_version), [ 'capture-gate-v1', 'capture-extract-v1' ]);
    assert.deepStrictEqual(rows.map(row => row.model), [ 'mistral-5-nano', 'ministral-8b-latest' ]);
    assert.deepStrictEqual(readShadow(side.repo, side.rootPath), [ entry ]);
  });
}));

test('gate error and extract error are fail-open', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    writeConfig(side, { mistral_max_retries: 0 });
    const failing: Transport = async () => ({ status: 500, body: '{}' });
    let entry = await captureShadow(side.repo, side.rootPath, 's1', 'Remember: something.', 't1', {
      at: '2026-12-26',
      transport: failing,
    });

    assert.equal(entry.status, 'error');
    assert.equal(entry.gate, false);
    assert.deepStrictEqual(entry.candidates, []);
    let rows = readMeasures(side.rootPath);

    assert.equal(rows.at(-1)?.status, 'error');
    assert.equal(rows.at(-1)?.error, 'http_500');
    const gateFixture = fixture('capture-gate-true');
    let count = 0;
    const extractBad: Transport = async () => {
      count += 1;

      if (1 === count) {
        return { status: 200, body: JSON.stringify(gateFixture.response) };
      }

      return { status: 200, body: JSON.stringify({ choices: [ { message: { content: 'not json' } } ] }) };
    };

    entry = await captureShadow(side.repo, side.rootPath, 's1', 'Remember: something.', 't2', {
      at: '2026-12-26',
      transport: extractBad,
    });
    assert.equal(entry.status, 'error');
    assert.equal(entry.gate, true);
    assert.deepStrictEqual(entry.candidates, []);
    rows = readMeasures(side.rootPath);
    assert.equal(rows.at(-1)?.error, 'bad_json');
  });
}));

test('hook shadow uses cache and keeps deterministic capture', () => withCleanSide(side => {
  const prompt = 'Remember: purge the deploy cache every Friday morning.';

  writeConfig(side, { capture_classifier: 'shadow' });
  writeCache(side, 'mistral-5-nano', GATE_PROMPT_VERSION, gateMessages(prompt), GATE_SCHEMA, { has_memory: true });
  writeCache(side, 'ministral-8b-latest', EXTRACT_PROMPT_VERSION, extractMessages(prompt), EXTRACT_SCHEMA, {
    candidates: [ {
      type: 'decision',
      scope: 'repo',
      subject: 'deploy-cache',
      statement: 'Purge the deploy cache every Friday morning.',
      why: '',
      how_to_apply: '',
    } ],
  });
  const run = hook(side, prompt);

  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
  const entries = readShadow(side.repo, side.rootPath);

  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, 'ok');
  assert.equal(entries[0].gate, true);
  assert.equal((entries[0].candidates as Array<Record<string, unknown>>)[0].statement, 'Purge the deploy cache every Friday morning.');
  const store = Store.forScope('repo', side.repo, side.rootPath);

  assert.equal(store.current().length, 1);
  const rows = readMeasures(side.rootPath);

  assert.equal(rows.length, 3);
  assert.equal(rows.at(-2)?.event, 'model_call');
  assert.equal(rows.at(-2)?.cache_hit, true);
  assert.equal(rows.at(-1)?.event, 'model_call');
  assert.equal(rows.at(-1)?.cache_hit, true);
  assert.equal(statSync(shadowPath(side.repo, side.rootPath)).mode & 0o777, 0o600);
}));

test('hook default off writes no shadow log', () => withCleanSide(side => {
  hook(side, 'Remember: purge the deploy cache every Friday morning.');
  assert.equal(existsSync(shadowPath(side.repo, side.rootPath)), false);
  assert.equal(readMeasures(side.rootPath).length, 1);
}));

test('eval scores shadow capture', () => withCleanSide(side => {
  const entry = {
    event: 'shadow_capture',
    at: '2026-12-26',
    turn_id: 't1',
    status: 'ok',
    gate: true,
    model_gate: 'mistral-5-nano',
    model_extract: 'ministral-8b-latest',
    candidates: [
      { id: 'a', type: 'rule', scope: 'repo', subject: 'a', statement: 'Keep alpha rule.', why: '', how_to_apply: '' },
      { id: 'b', type: 'rule', scope: 'repo', subject: 'b', statement: 'Keep beta rule.', why: '', how_to_apply: '' },
    ],
  };

  appendShadow(side.repo, side.rootPath, entry);
  appendShadow(side.repo, side.rootPath, { ...entry, status: 'gate_false', candidates: [] });
  const labels = join(side.root, 'capture.jsonl');

  writeFileSync(labels, [
    { id: 'a', keep: true },
    { statement: 'Keep beta rule.', keep: false },
    { statement: 'Keep gamma rule.', keep: true },
    { statement: 'Keep delta rule.', keep: false },
  ].map(row => `${JSON.stringify(row)}\n`).join(''), 'utf8');
  const result = evaluate(side.repo, side.rootPath, { capture: labels });

  assert.deepStrictEqual(result.capture_shadow, { true_positive: 1, false_positive: 1, false_negative: 1, true_negative: 1 });
  assert.equal(result.shadow_capture_precision, 0.5);
  assert.equal(result.shadow_capture_recall, 0.5);
  const human = formatEval(result);

  assert.equal(human.includes('shadow capture precision: 0.5000 (tp 1, fp 1)'), true);
  assert.equal(human.includes('shadow capture recall: 0.5000 (tp 1, fn 1)'), true);
}));

test('shadow log prunes old entries and caps at 200', () => withCleanSide(side => {
  for (let index = 0; 205 > index; index += 1) {
    appendShadow(side.repo, side.rootPath, { event: 'shadow_capture', at: today(), turn_id: `t${index}` });
  }

  assert.equal(readShadow(side.repo, side.rootPath).length, SHADOW_MAX_ENTRIES);
  appendShadow(side.repo, side.rootPath, { event: 'shadow_capture', at: '2000-01-01', turn_id: 'old' });
  const entries = readShadow(side.repo, side.rootPath);

  assert.equal(entries.length, SHADOW_MAX_ENTRIES);
  assert.equal(entries.some(item => 'old' === item.turn_id), false);
}));
