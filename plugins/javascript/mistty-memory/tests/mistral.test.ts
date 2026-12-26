/**
 * Stage 2 Mistral client tests: config, schema validation, request hashing,
 * the call flow with an injected transport, cache, budget, retries and the
 * secret-free model_call rows. No network in these tests: every call injects
 * a transport. One opt-in live smoke test runs only with
 * MISTTY_MEMORY_LIVE_MISTRAL=1 and MISTRAL_API_KEY set.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIG,
  configPath,
  loadConfig,
  modelFor,
  mistralApiKey,
} from '../lib/config.ts';
import { appendMeasure, measuresPath, readMeasures, recordModelCall } from '../lib/measures.ts';
import {
  callMistral,
  requestHash,
  validateSchema,
  type CallMistralOptions,
  type Sleep,
  type Transport,
} from '../lib/mistral.ts';
import { memoryRoot, repoHash, today } from '../lib/memory-store.ts';

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-memory/mistral/', import.meta.url));
const PYTHON_HASH = '634c9b535f27c51aa8207bf84d69640d4f4f27441fab878196fd8db0329a7007';

/** One recorded Mistral fixture: request, response envelope and schema. */
interface ChatFixture {
  request: {
    model: string;
    messages: unknown[];
    max_tokens: number;
    response_format: unknown;
  };
  response: Record<string, unknown>;
  schema: Record<string, unknown>;
}

/** Reads one recorded fixture. */
const loadFixture = (name: string): ChatFixture =>
  JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')) as ChatFixture;

interface Side {
  root: string;
  home: string;
  repo: string;
  rootPath: string;
  cleanup: () => void;
}

/** A temp home with a repo that has a .git folder. */
const tempSide = (): Side => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-memory-mistral-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');

  mkdirSync(join(repo, '.git'), { recursive: true });

  return { root, home, repo, rootPath: memoryRoot(home), cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

/** Runs one async test body with cleanup. */
const withSide = async (fn: (side: Side) => Promise<void> | void): Promise<void> => {
  const side = tempSide();

  try {
    await fn(side);
  } finally {
    side.cleanup();
  }
};

/** Runs fn with MISTRAL_API_KEY set to value, or deleted, then restores it. */
const withEnvKey = async (value: string | undefined, fn: () => Promise<void>): Promise<void> => {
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

/** A temp side with no ambient MISTRAL_API_KEY. */
const withCleanSide = (fn: (side: Side) => Promise<void> | void): Promise<void> =>
  withEnvKey(undefined, () => withSide(fn));

/** Writes config.json under the side's memory root. */
const writeConfig = (side: Side, value: unknown): void => {
  mkdirSync(side.rootPath, { recursive: true });
  writeFileSync(configPath(side.rootPath), JSON.stringify(value), 'utf8');
};

/** One transport call as the recorder saw it. */
interface RecordedCall {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutSeconds: number;
}

/** A transport reply: an HTTP answer or an error to throw. */
type Reply = { status: number; body: string } | Error;

/** A transport that records every call and answers from the handler. */
const recordingTransport = (handler: (call: RecordedCall, index: number) => Reply) => {
  const calls: RecordedCall[] = [];
  const transport: Transport = async (url, headers, body, timeoutSeconds) => {
    const call = { url, headers, body, timeoutSeconds };

    calls.push(call);
    const reply = handler(call, calls.length - 1);

    if (reply instanceof Error) {
      throw reply;
    }

    return reply;
  };

  return { calls, transport };
};

/** A sleep recorder: the seconds it was asked to wait. */
const recordingSleep = () => {
  const seconds: number[] = [];
  const sleep: Sleep = async s => {
    seconds.push(s);
  };

  return { seconds, sleep };
};

/** A transport error that reads as a timeout. */
const timeoutError = (): Error => {
  const error = new Error('the request timed out');

  error.name = 'TimeoutError';

  return error;
};

/** The 200 reply of one fixture's recorded response. */
const fixtureReply = (fixture: ChatFixture): Reply => ({ status: 200, body: JSON.stringify(fixture.response) });

/** A minimal ok envelope body for hand-made transports. */
const okEnvelope = (content: string, promptTokens = 1, completionTokens = 1): Reply => ({
  status: 200,
  body: JSON.stringify({
    id: 'cmpl_test',
    object: 'chat.completion',
    created: 1766774400,
    model: 'mistral-5-nano',
    choices: [ { message: { role: 'assistant', content }, finish_reason: 'stop' } ],
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
  }),
});

/** The base call options for one side and fixture. */
const baseOptions = (side: Side, fixture: ChatFixture, extra: Partial<CallMistralOptions> = {}): CallMistralOptions => ({
  cwd: side.repo,
  sessionId: 's1',
  task: 'triage',
  promptVersion: 'v1',
  messages: fixture.request.messages,
  schema: fixture.schema,
  root: side.rootPath,
  ...extra,
});

/** The UTC date one day before today. */
const yesterday = (): string => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

/** The last measure row of a side. */
const lastRow = (side: Side): Record<string, unknown> => {
  const rows = readMeasures(side.rootPath);

  assert.ok(0 < rows.length, 'expected at least one measure row');

  return rows[rows.length - 1] as Record<string, unknown>;
};

test('config: defaults, partial, invalid and bad JSON fall back per key', () => withCleanSide(async side => {
  assert.deepStrictEqual(loadConfig(side.rootPath), DEFAULT_CONFIG);
  assert.equal(loadConfig(side.rootPath).mistral_model, 'mistral-5-nano');
  assert.equal(loadConfig(side.rootPath).mistral_max_tokens, 512);

  writeConfig(side, {
    capture_auto_write: false,
    mistral_model: 'mistral-5-flash',
    mistral_max_tokens: 64,
    mistral_models: { triage: 'mistral-5-flash' },
    mistral_prices_eur: { 'my-model': { input: 0.5, output: 0.25 } },
  });
  const partial = loadConfig(side.rootPath);

  assert.equal(partial.capture_auto_write, false);
  assert.equal(partial.mistral_model, 'mistral-5-flash');
  assert.equal(partial.mistral_max_tokens, 64);
  assert.equal(partial.mistral_models.triage, 'mistral-5-flash');
  assert.equal(partial.mistral_models.capture, 'ministral-8b-latest');
  assert.equal(partial.mistral_models.curator, 'ministral-8b-latest');
  assert.equal(partial.mistral_base_url, 'https://api.eu.mistral.ai/v1');
  assert.equal(partial.mistral_batch_base_url, 'https://api.mistral.ai/v1');
  assert.deepStrictEqual(partial.mistral_prices_eur['my-model'], { input: 0.5, output: 0.25 });
  assert.deepStrictEqual(partial.mistral_prices_eur['mistral-5-nano'], { input: 0.105, output: 0.3 });

  writeConfig(side, {
    capture_auto_write: 'no',
    mistral_base_url: '',
    mistral_batch_base_url: '',
    mistral_model: 42,
    mistral_timeout_seconds: 0,
    mistral_max_tokens: 0,
    mistral_max_retries: -1,
    mistral_retry_backoff_seconds: -1,
    mistral_daily_budget_eur: -1,
    mistral_api_key: 42,
    mistral_models: { triage: '', capture: 5, dedup: 'dedup-x', prose: 'prose-x', curator: 7, extra: 'ignored' },
    mistral_prices_eur: {
      'mistral-5-nano': { input: -1, output: 0.3 },
      'my-model': { input: 0.5, output: 0.25 },
      bad: { input: true, output: 1 },
      worse: 'x',
    },
  });
  const invalid = loadConfig(side.rootPath);

  assert.equal(invalid.capture_auto_write, true);
  assert.equal(invalid.mistral_base_url, 'https://api.eu.mistral.ai/v1');
  assert.equal(invalid.mistral_batch_base_url, 'https://api.mistral.ai/v1');
  assert.equal(invalid.mistral_model, 'mistral-5-nano');
  assert.equal(invalid.mistral_timeout_seconds, 15);
  assert.equal(invalid.mistral_max_tokens, 512);
  assert.equal(invalid.mistral_max_retries, 2);
  assert.equal(invalid.mistral_retry_backoff_seconds, 0.5);
  assert.equal(invalid.mistral_daily_budget_eur, 30);
  assert.equal(invalid.mistral_api_key, '');
  assert.deepStrictEqual(invalid.mistral_models, {
    triage: 'mistral-5-nano',
    capture: 'ministral-8b-latest',
    dedup: 'dedup-x',
    prose: 'prose-x',
    curator: 'ministral-8b-latest',
  });
  assert.deepStrictEqual(invalid.mistral_prices_eur['mistral-5-nano'], { input: 0.105, output: 0.3 });
  assert.deepStrictEqual(invalid.mistral_prices_eur['my-model'], { input: 0.5, output: 0.25 });
  assert.equal(invalid.mistral_prices_eur.bad, undefined);
  assert.equal(invalid.mistral_prices_eur.worse, undefined);

  writeConfig(side, {
    mistral_timeout_seconds: true,
    mistral_max_tokens: true,
    mistral_max_retries: false,
    mistral_retry_backoff_seconds: '0.5',
    mistral_daily_budget_eur: null,
  });
  const bools = loadConfig(side.rootPath);

  assert.equal(bools.mistral_timeout_seconds, 15);
  assert.equal(bools.mistral_max_tokens, 512);
  assert.equal(bools.mistral_max_retries, 2);
  assert.equal(bools.mistral_retry_backoff_seconds, 0.5);
  assert.equal(bools.mistral_daily_budget_eur, 30);

  writeFileSync(configPath(side.rootPath), '{not json', 'utf8');
  assert.deepStrictEqual(loadConfig(side.rootPath), DEFAULT_CONFIG);
  writeFileSync(configPath(side.rootPath), '[1, 2]', 'utf8');
  assert.deepStrictEqual(loadConfig(side.rootPath), DEFAULT_CONFIG);
  writeFileSync(configPath(side.rootPath), '"text"', 'utf8');
  assert.deepStrictEqual(loadConfig(side.rootPath), DEFAULT_CONFIG);
}));

test('modelFor maps the task names and falls back to the default model', () => withCleanSide(async side => {
  assert.equal(modelFor('triage', side.rootPath), 'mistral-5-nano');
  assert.equal(modelFor('capture', side.rootPath), 'ministral-8b-latest');
  assert.equal(modelFor('dedup', side.rootPath), 'ministral-8b-latest');
  assert.equal(modelFor('prose', side.rootPath), 'shieldstral-1-0-3b');
  assert.equal(modelFor('unknown', side.rootPath), 'mistral-5-nano');

  writeConfig(side, { mistral_model: 'base-x', mistral_models: { triage: 'triage-x' } });
  assert.equal(modelFor('triage', side.rootPath), 'triage-x');
  assert.equal(modelFor('capture', side.rootPath), 'ministral-8b-latest');
  assert.equal(modelFor('other', side.rootPath), 'base-x');
}));

test('mistralApiKey prefers the env var, checks it stripped, and falls back to config', () => withSide(async side => {
  writeConfig(side, { mistral_api_key: 'config-key' });

  await withEnvKey('env-key', async () => {
    assert.equal(mistralApiKey(side.rootPath), 'env-key');
  });
  await withEnvKey('  env-key  ', async () => {
    assert.equal(mistralApiKey(side.rootPath), '  env-key  ');
  });
  await withEnvKey('   ', async () => {
    assert.equal(mistralApiKey(side.rootPath), 'config-key');
  });
  await withEnvKey(undefined, async () => {
    assert.equal(mistralApiKey(side.rootPath), 'config-key');
    writeConfig(side, { mistral_api_key: '' });
    assert.equal(mistralApiKey(side.rootPath), '');
    writeConfig(side, {});
    assert.equal(mistralApiKey(side.rootPath), '');
  });
}));

test('validateSchema: object required, properties and additionalProperties', () => {
  const schema = loadFixture('chat-ok').schema;

  assert.equal(validateSchema({ ok: true }, schema), true);
  assert.equal(validateSchema({ ok: false }, schema), true);
  assert.equal(validateSchema({}, schema), false);
  assert.equal(validateSchema({ ok: true, extra: 1 }, schema), false);
  assert.equal(validateSchema({ ok: 'yes' }, schema), false);
  assert.equal(validateSchema('text', schema), false);
  assert.equal(validateSchema(null, schema), false);
});

test('validateSchema: array items, minItems and maxItems', () => {
  const integers = { type: 'array', items: { type: 'integer' } };

  assert.equal(validateSchema([ 1, 2 ], integers), true);
  assert.equal(validateSchema([], integers), true);
  assert.equal(validateSchema([ 1, 'a' ], integers), false);
  assert.equal(validateSchema([ 1.5 ], integers), false);
  assert.equal(validateSchema('text', { items: { type: 'integer' } }), true);
  assert.equal(validateSchema([], { type: 'array', minItems: 1 }), false);
  assert.equal(validateSchema([ 1 ], { type: 'array', minItems: 1 }), true);
  assert.equal(validateSchema([ 1, 2, 3 ], { type: 'array', maxItems: 2 }), false);
  assert.equal(validateSchema([ 1, 2 ], { type: 'array', maxItems: 2 }), true);
});

test('validateSchema: enum uses exact JSON equality, true is not 1', () => {
  assert.equal(validateSchema(true, { enum: [ 1 ] }), false);
  assert.equal(validateSchema(1, { enum: [ true ] }), false);
  assert.equal(validateSchema(1, { enum: [ 1, 2 ] }), true);
  assert.equal(validateSchema('a', { enum: [ 'a', 'b' ] }), true);
  assert.equal(validateSchema('c', { enum: [ 'a', 'b' ] }), false);
  assert.equal(validateSchema(null, { enum: [ null ] }), true);
  assert.equal(validateSchema({ a: 1 }, { enum: [ { a: 1 } ] }), true);
  assert.equal(validateSchema({ a: 1 }, { enum: [ { a: 2 } ] }), false);
  assert.equal(validateSchema({ a: 1, b: 2 }, { enum: [ { a: 1 } ] }), false);
  assert.equal(validateSchema([ 1, 2 ], { enum: [ [ 1, 2 ] ] }), true);
  assert.equal(validateSchema([ 2, 1 ], { enum: [ [ 1, 2 ] ] }), false);
});

test('validateSchema: integer excludes booleans and fractions', () => {
  assert.equal(validateSchema(1, { type: 'integer' }), true);
  assert.equal(validateSchema(-3, { type: 'integer' }), true);
  assert.equal(validateSchema(1.5, { type: 'integer' }), false);
  assert.equal(validateSchema(true, { type: 'integer' }), false);
  assert.equal(validateSchema('1', { type: 'integer' }), false);
  assert.equal(validateSchema(1.5, { type: 'number' }), true);
  assert.equal(validateSchema(true, { type: 'number' }), false);
  assert.equal(validateSchema(1, { type: 'boolean' }), false);
  assert.equal(validateSchema(true, { type: 'boolean' }), true);
  assert.equal(validateSchema(null, { type: 'null' }), true);
  assert.equal(validateSchema(0, { type: 'null' }), false);
});

test('validateSchema: string minLength and maxLength apply to strings only', () => {
  const sized = { type: 'string', minLength: 2, maxLength: 3 };

  assert.equal(validateSchema('ab', sized), true);
  assert.equal(validateSchema('abc', sized), true);
  assert.equal(validateSchema('a', sized), false);
  assert.equal(validateSchema('abcd', sized), false);
  assert.equal(validateSchema(42, { minLength: 5 }), true);
  assert.equal(validateSchema('a', { maxLength: 0 }), false);
  assert.equal(validateSchema('😀', { type: 'string', maxLength: 1 }), true);
});

test('validateSchema: type lists, unknown keywords and invalid shapes', () => {
  assert.equal(validateSchema('a', { type: [ 'string', 'null' ] }), true);
  assert.equal(validateSchema(null, { type: [ 'string', 'null' ] }), true);
  assert.equal(validateSchema(1, { type: [ 'string', 'null' ] }), false);
  assert.equal(validateSchema({}, { type: 'object', description: 'd', $schema: 's' }), true);

  const invalidShapes: unknown[] = [
    null,
    'x',
    42,
    { type: 'strng' },
    { type: [] },
    { type: [ 1 ] },
    { type: [ 'string', 'strng' ] },
    { properties: 'x' },
    { properties: { a: 42 } },
    { required: 'ok' },
    { required: [ 1 ] },
    { items: 5 },
    { enum: 'x' },
    { minLength: -1 },
    { maxLength: 1.5 },
    { minItems: '1' },
    { additionalProperties: 'no' },
    { properties: { a: { type: 42 } } },
  ];

  for (const schema of invalidShapes) {
    assert.equal(validateSchema({}, schema), false, `schema ${JSON.stringify(schema)} must be invalid`);
    assert.equal(validateSchema(1, schema), false, `schema ${JSON.stringify(schema)} must be invalid for 1`);
  }
});

test('requestHash is deterministic, key-order stable and matches Python', () => {
  const fixture = loadFixture('chat-ok');
  const hash = requestHash('mistral-5-nano', 'v1', fixture.request.messages, fixture.schema);

  assert.equal(hash, requestHash('mistral-5-nano', 'v1', fixture.request.messages, fixture.schema));
  assert.equal(hash, PYTHON_HASH);

  const shuffledMessages = [
    { content: 'Return JSON with the boolean field ok.', role: 'system' },
    { content: 'ping', role: 'user' },
  ];
  const shuffledSchema = {
    additionalProperties: false,
    properties: { ok: { type: 'boolean' } },
    required: [ 'ok' ],
    type: 'object',
  };

  assert.equal(requestHash('mistral-5-nano', 'v1', shuffledMessages, shuffledSchema), hash);

  const nested = { type: 'object', properties: { a: { type: 'object', properties: { x: { type: 'integer' }, y: { type: 'string' } } } } };
  const nestedShuffled = { properties: { a: { properties: { y: { type: 'string' }, x: { type: 'integer' } }, type: 'object' } }, type: 'object' };

  assert.equal(
    requestHash('m', 'v', [], nested),
    requestHash('m', 'v', [], nestedShuffled),
  );
  assert.notEqual(requestHash('mistral-5-nano', 'v2', fixture.request.messages, fixture.schema), hash);
  assert.notEqual(requestHash('other-model', 'v1', fixture.request.messages, fixture.schema), hash);

  const py = spawnSync('python3', [
    '-c',
    [
      'import json, hashlib, sys',
      'fx = json.load(open(sys.argv[1]))',
      'canon = {"model": fx["request"]["model"], "prompt_version": "v1", "messages": fx["request"]["messages"], "schema": fx["schema"]}',
      'text = json.dumps(canon, sort_keys=True, separators=(",", ":"), ensure_ascii=False)',
      'print(hashlib.sha256(text.encode("utf-8")).hexdigest())',
    ].join('\n'),
    join(FIXTURES, 'chat-ok.json'),
  ], { encoding: 'utf8' });

  assert.equal(py.status, 0, py.stderr);
  assert.equal(hash, py.stdout.trim());
});

test('callMistral success: result, request, measure row and cache modes', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');

  writeConfig(side, { mistral_api_key: 'test-key' });
  const { calls, transport } = recordingTransport(() => fixtureReply(fixture));
  const { seconds, sleep } = recordingSleep();
  const value = await callMistral(baseOptions(side, fixture, { transport, sleep }));

  assert.deepStrictEqual(value, { ok: true });
  assert.equal(calls.length, 1);
  assert.deepStrictEqual(seconds, []);
  const call = calls[0] as RecordedCall;

  assert.equal(call.url, 'https://api.eu.mistral.ai/v1/chat/completions');
  assert.equal(call.timeoutSeconds, 15);
  assert.deepStrictEqual(call.headers, {
    Authorization: 'Bearer test-key',
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  assert.deepStrictEqual(JSON.parse(call.body), fixture.request);

  const row = lastRow(side);

  assert.equal(row.event, 'model_call');
  assert.equal(row.date, today());
  assert.equal(row.repo, repoHash(side.repo));
  assert.equal(row.session_id, 's1');
  assert.equal(row.task, 'triage');
  assert.equal(row.model, 'mistral-5-nano');
  assert.equal(row.prompt_version, 'v1');
  assert.equal(row.status, 'ok');
  assert.equal(row.prompt_tokens, 12);
  assert.equal(row.completion_tokens, 7);
  assert.equal(row.cost_eur, Number(((12 * 0.105 + 7 * 0.3) / 1_000_000).toFixed(6)));
  assert.equal(row.cache_hit, false);
  assert.equal(row.attempts, 1);
  assert.ok('number' === typeof row.latency_ms && 0 <= row.latency_ms && Number.isInteger(row.latency_ms));
  assert.ok(!('error' in row));
  assert.equal(statSync(measuresPath(side.rootPath)).mode & 0o777, 0o600);

  const hash = requestHash('mistral-5-nano', 'v1', fixture.request.messages, fixture.schema);
  const dir = join(side.rootPath, 'cache', 'mistral');
  const file = join(dir, `${hash}.json`);

  assert.ok(existsSync(file), 'cache file must exist');
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepStrictEqual(JSON.parse(readFileSync(file, 'utf8')), { value: { ok: true } });
}));

test('callMistral reads text blocks from content lists', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');

  writeConfig(side, { mistral_api_key: 'test-key' });
  const payload = {
    choices: [ {
      message: {
        content: [
          { type: 'thinking', thinking: [ { type: 'text', text: 'hidden' } ] },
          { type: 'text', text: '{"ok": true}' },
        ],
      },
    } ],
    usage: { prompt_tokens: 12, completion_tokens: 9 },
  };
  const { calls, transport } = recordingTransport(() => ({ status: 200, body: JSON.stringify(payload) }));
  const value = await callMistral(baseOptions(side, fixture, { transport }));

  assert.deepStrictEqual(value, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(lastRow(side).prompt_tokens, 12);
  assert.equal(lastRow(side).completion_tokens, 9);
}));

test('callMistral cache hit skips the transport, the key and the budget', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');

  writeConfig(side, { mistral_api_key: 'test-key' });
  const first = recordingTransport(() => fixtureReply(fixture));

  assert.deepStrictEqual(await callMistral(baseOptions(side, fixture, { transport: first.transport })), { ok: true });
  assert.equal(first.calls.length, 1);

  writeConfig(side, { mistral_daily_budget_eur: 0 });
  const second = recordingTransport(() => new Error('the transport must not be called'));
  const { seconds, sleep } = recordingSleep();
  const value = await callMistral(baseOptions(side, fixture, { transport: second.transport, sleep }));

  assert.deepStrictEqual(value, { ok: true });
  assert.equal(second.calls.length, 0);
  assert.deepStrictEqual(seconds, []);
  const row = lastRow(side);

  assert.equal(row.status, 'ok');
  assert.equal(row.cache_hit, true);
  assert.equal(row.prompt_tokens, 0);
  assert.equal(row.completion_tokens, 0);
  assert.equal(row.cost_eur, 0);
  assert.equal(row.attempts, 0);
  assert.equal(row.latency_ms, 0);
  assert.equal(readMeasures(side.rootPath).length, 2);
}));

test('callMistral treats a corrupt or schema-invalid cache file as a miss', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');

  writeConfig(side, { mistral_api_key: 'test-key' });
  const { calls, transport } = recordingTransport(() => fixtureReply(fixture));
  const options = baseOptions(side, fixture, { transport });
  const hash = requestHash('mistral-5-nano', 'v1', fixture.request.messages, fixture.schema);
  const file = join(side.rootPath, 'cache', 'mistral', `${hash}.json`);

  assert.deepStrictEqual(await callMistral(options), { ok: true });
  assert.equal(calls.length, 1);

  writeFileSync(file, 'not json', 'utf8');
  assert.deepStrictEqual(await callMistral(options), { ok: true });
  assert.equal(calls.length, 2);

  writeFileSync(file, JSON.stringify({ value: { ok: 'yes' } }), 'utf8');
  assert.deepStrictEqual(await callMistral(options), { ok: true });
  assert.equal(calls.length, 3);

  writeFileSync(file, JSON.stringify({ nope: 1 }), 'utf8');
  assert.deepStrictEqual(await callMistral(options), { ok: true });
  assert.equal(calls.length, 4);
}));

test('callMistral maps the recorded fixtures to error codes without retry', () => withCleanSide(async side => {
  writeConfig(side, { mistral_api_key: 'test-key' });

  for (const [ name, code ] of [
    [ 'chat-bad-json', 'bad_json' ],
    [ 'chat-schema-invalid', 'schema' ],
    [ 'chat-empty', 'bad_envelope' ],
  ] as const) {
    const fixture = loadFixture(name);
    const { calls, transport } = recordingTransport(() => fixtureReply(fixture));
    const { seconds, sleep } = recordingSleep();
    const value = await callMistral(baseOptions(side, fixture, { transport, sleep }));

    assert.equal(value, null, `${name} must fail`);
    assert.equal(calls.length, 1, `${name} must not retry`);
    assert.deepStrictEqual(seconds, [], `${name} must not sleep`);
    const row = lastRow(side);

    assert.equal(row.status, 'error');
    assert.equal(row.error, code);
    assert.equal(row.attempts, 1);
    assert.equal(row.prompt_tokens, 0);
    assert.equal(row.completion_tokens, 0);
    assert.equal(row.cost_eur, 0);
    assert.equal(row.cache_hit, false);
  }
}));

test('callMistral maps bad envelopes to bad_envelope without retry', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');

  writeConfig(side, { mistral_api_key: 'test-key' });

  for (const body of [
    'not json',
    '[1, 2]',
    '{"choices": "x"}',
    '{"choices": [{"message": {"content": 42}}]}',
    '{"choices": [{"message": {}}]}',
    '{"no_choices": true}',
  ]) {
    const { calls, transport } = recordingTransport(() => ({ status: 200, body }));
    const value = await callMistral(baseOptions(side, fixture, { transport }));

    assert.equal(value, null, `body ${body} must fail`);
    assert.equal(calls.length, 1);
    assert.equal(lastRow(side).error, 'bad_envelope');
  }
}));

test('callMistral retries timeouts and network errors with backoff', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');

  writeConfig(side, { mistral_api_key: 'test-key' });

  const flaky = recordingTransport((call, index) => (2 > index ? timeoutError() : fixtureReply(fixture)));
  const flakySleep = recordingSleep();

  assert.deepStrictEqual(
    await callMistral(baseOptions(side, fixture, { transport: flaky.transport, sleep: flakySleep.sleep })),
    { ok: true },
  );
  assert.equal(flaky.calls.length, 3);
  assert.deepStrictEqual(flakySleep.seconds, [ 0.5, 1 ]);
  assert.equal(lastRow(side).attempts, 3);
  assert.equal(lastRow(side).status, 'ok');

  const down = recordingTransport(() => new Error('socket hang up'));
  const downSleep = recordingSleep();
  const value = await callMistral(baseOptions(side, fixture, { transport: down.transport, sleep: downSleep.sleep, promptVersion: 'v-down' }));

  assert.equal(value, null);
  assert.equal(down.calls.length, 3);
  assert.deepStrictEqual(downSleep.seconds, [ 0.5, 1 ]);
  const row = lastRow(side);

  assert.equal(row.status, 'error');
  assert.equal(row.error, 'network');
  assert.equal(row.attempts, 3);

  const slow = recordingTransport(() => timeoutError());
  const slowValue = await callMistral(baseOptions(side, fixture, { transport: slow.transport, promptVersion: 'v-slow' }));

  assert.equal(slowValue, null);
  assert.equal(slow.calls.length, 3);
  assert.equal(lastRow(side).error, 'timeout');
  assert.equal(lastRow(side).attempts, 3);
}));

test('callMistral retries 408, 429 and 5xx with backoff', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');

  writeConfig(side, { mistral_api_key: 'test-key' });

  for (const status of [ 408, 429, 500, 503 ]) {
    const flaky = recordingTransport((call, index) => (0 === index ? { status, body: '{}' } : fixtureReply(fixture)));
    const flakySleep = recordingSleep();
    const value = await callMistral(baseOptions(side, fixture, {
      transport: flaky.transport,
      sleep: flakySleep.sleep,
      promptVersion: `v-${status}`,
    }));

    assert.deepStrictEqual(value, { ok: true }, `status ${status} must recover`);
    assert.equal(flaky.calls.length, 2);
    assert.deepStrictEqual(flakySleep.seconds, [ 0.5 ]);
    assert.equal(lastRow(side).attempts, 2);
    assert.equal(lastRow(side).status, 'ok');
  }

  const down = recordingTransport(() => ({ status: 500, body: '{}' }));
  const downSleep = recordingSleep();
  const value = await callMistral(baseOptions(side, fixture, { transport: down.transport, sleep: downSleep.sleep, promptVersion: 'v-500-down' }));

  assert.equal(value, null);
  assert.equal(down.calls.length, 3);
  assert.deepStrictEqual(downSleep.seconds, [ 0.5, 1 ]);
  assert.equal(lastRow(side).error, 'http_500');
  assert.equal(lastRow(side).attempts, 3);
}));

test('callMistral with backoff 0 or max_retries 0 never sleeps', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');

  writeConfig(side, { mistral_api_key: 'test-key', mistral_retry_backoff_seconds: 0 });
  const flaky = recordingTransport((call, index) => (0 === index ? { status: 500, body: '{}' } : fixtureReply(fixture)));
  const flakySleep = recordingSleep();

  assert.deepStrictEqual(
    await callMistral(baseOptions(side, fixture, { transport: flaky.transport, sleep: flakySleep.sleep })),
    { ok: true },
  );
  assert.equal(flaky.calls.length, 2);
  assert.deepStrictEqual(flakySleep.seconds, []);
  assert.equal(lastRow(side).attempts, 2);

  writeConfig(side, { mistral_api_key: 'test-key', mistral_max_retries: 0 });
  const once = recordingTransport(() => ({ status: 500, body: '{}' }));
  const onceSleep = recordingSleep();
  const value = await callMistral(baseOptions(side, fixture, { transport: once.transport, sleep: onceSleep.sleep, promptVersion: 'v-once' }));

  assert.equal(value, null);
  assert.equal(once.calls.length, 1);
  assert.deepStrictEqual(onceSleep.seconds, []);
  assert.equal(lastRow(side).error, 'http_500');
  assert.equal(lastRow(side).attempts, 1);
}));

test('callMistral does not retry 400 or other client statuses', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');

  writeConfig(side, { mistral_api_key: 'test-key' });

  for (const status of [ 400, 401, 404 ]) {
    const { calls, transport } = recordingTransport(() => ({ status, body: '{"message": "no"}' }));
    const { seconds, sleep } = recordingSleep();
    const value = await callMistral(baseOptions(side, fixture, { transport, sleep, promptVersion: `v-${status}` }));

    assert.equal(value, null);
    assert.equal(calls.length, 1, `status ${status} must not retry`);
    assert.deepStrictEqual(seconds, []);
    assert.equal(lastRow(side).error, `http_${status}`);
    assert.equal(lastRow(side).attempts, 1);
  }
}));

test('callMistral with no key logs missing_key and never calls the transport', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');
  const { calls, transport } = recordingTransport(() => fixtureReply(fixture));
  const value = await callMistral(baseOptions(side, fixture, { transport }));

  assert.equal(value, null);
  assert.equal(calls.length, 0);
  const row = lastRow(side);

  assert.equal(row.status, 'error');
  assert.equal(row.error, 'missing_key');
  assert.equal(row.attempts, 0);
  assert.ok('number' === typeof row.latency_ms && 0 <= row.latency_ms);

  await withEnvKey('   ', async () => {
    const again = recordingTransport(() => fixtureReply(fixture));

    assert.equal(await callMistral(baseOptions(side, fixture, { transport: again.transport, promptVersion: 'v-blank' })), null);
    assert.equal(again.calls.length, 0);
    assert.equal(lastRow(side).error, 'missing_key');
  });
}));

test('callMistral enforces the daily budget from earlier rows', () => withCleanSide(async side => {
  const fixture = loadFixture('chat-ok');

  writeConfig(side, { mistral_api_key: 'test-key', mistral_daily_budget_eur: 30 });
  const seed = (costEur: number, at: string): void => recordModelCall(side.repo, 's1', side.rootPath, {
    task: 'triage',
    model: 'mistral-5-nano',
    promptVersion: 'v0',
    status: 'ok',
    latencyMs: 1,
    costEur,
    at,
  });

  seed(20, today());
  seed(15, today());
  const exceeded = recordingTransport(() => fixtureReply(fixture));

  assert.equal(await callMistral(baseOptions(side, fixture, { transport: exceeded.transport, promptVersion: 'v-a' })), null);
  assert.equal(exceeded.calls.length, 0);
  assert.equal(lastRow(side).error, 'budget_exceeded');
  assert.equal(lastRow(side).attempts, 0);

  const under = tempSide();

  try {
    writeConfig(under, { mistral_api_key: 'test-key', mistral_daily_budget_eur: 30 });
    recordModelCall(under.repo, 's1', under.rootPath, {
      task: 'triage', model: 'mistral-5-nano', promptVersion: 'v0', status: 'ok', latencyMs: 1, costEur: 20, at: today(),
    });
    recordModelCall(under.repo, 's1', under.rootPath, {
      task: 'triage', model: 'mistral-5-nano', promptVersion: 'v0', status: 'ok', latencyMs: 1, costEur: 5, at: today(),
    });
    const underTransport = recordingTransport(() => fixtureReply(fixture));

    assert.deepStrictEqual(await callMistral(baseOptions(under, fixture, { transport: underTransport.transport })), { ok: true });
    assert.equal(underTransport.calls.length, 1);
  } finally {
    under.cleanup();
  }

  const old = tempSide();

  try {
    writeConfig(old, { mistral_api_key: 'test-key', mistral_daily_budget_eur: 30 });
    recordModelCall(old.repo, 's1', old.rootPath, {
      task: 'triage', model: 'mistral-5-nano', promptVersion: 'v0', status: 'ok', latencyMs: 1, costEur: 30, at: yesterday(),
    });
    const oldTransport = recordingTransport(() => fixtureReply(fixture));

    assert.deepStrictEqual(await callMistral(baseOptions(old, fixture, { transport: oldTransport.transport })), { ok: true });
    assert.equal(oldTransport.calls.length, 1, 'yesterday spend must not block today');
  } finally {
    old.cleanup();
  }

  const dated = tempSide();

  try {
    writeConfig(dated, { mistral_api_key: 'test-key', mistral_daily_budget_eur: 30 });
    recordModelCall(dated.repo, 's1', dated.rootPath, {
      task: 'triage', model: 'mistral-5-nano', promptVersion: 'v0', status: 'ok', latencyMs: 1, costEur: 30, at: today(),
    });
    appendMeasure({ event: 'capture', date: today(), cost_eur: 100 }, dated.rootPath);
    const day = yesterday();
    const datedTransport = recordingTransport(() => fixtureReply(fixture));

    assert.deepStrictEqual(
      await callMistral(baseOptions(dated, fixture, { transport: datedTransport.transport, at: day })),
      { ok: true },
    );
    assert.equal(datedTransport.calls.length, 1, 'the at date moves the budget window');
    assert.equal(lastRow(dated).date, day);
  } finally {
    dated.cleanup();
  }
}));

test('callMistral stays fail-open when logging and caching fail', () => withSide(async side => {
  const fixture = loadFixture('chat-ok');
  const blocked = join(side.root, 'blocked');

  writeFileSync(blocked, 'a file, not a directory', 'utf8');
  const badRoot = join(blocked, 'sub');
  const { calls, transport } = recordingTransport(() => fixtureReply(fixture));

  await withEnvKey('env-key', async () => {
    const value = await callMistral(baseOptions(side, fixture, { root: badRoot, transport }));

    assert.deepStrictEqual(value, { ok: true });
    assert.equal(calls.length, 1);
    assert.deepStrictEqual(readMeasures(badRoot), []);
  });
}));

test('callMistral never writes the API key or prompt text to disk', () => withCleanSide(async side => {
  writeConfig(side, { mistral_api_key: 'test-key' });
  const messages = [ { role: 'user', content: 'SECRET-PROMPT-TEXT' } ];
  const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: [ 'ok' ], additionalProperties: false };
  const ok = recordingTransport(() => okEnvelope('{"ok": true}', 3, 2));

  assert.deepStrictEqual(
    await callMistral({ cwd: side.repo, sessionId: 's1', task: 'triage', promptVersion: 'v1', messages, schema, root: side.rootPath, transport: ok.transport }),
    { ok: true },
  );
  const bad = recordingTransport(() => ({ status: 400, body: '{"message": "SECRET-PROMPT-TEXT"}' }));

  assert.equal(
    await callMistral({ cwd: side.repo, sessionId: 's1', task: 'triage', promptVersion: 'v2', messages, schema, root: side.rootPath, transport: bad.transport }),
    null,
  );

  const measuresText = readFileSync(measuresPath(side.rootPath), 'utf8');
  const cacheDir = join(side.rootPath, 'cache', 'mistral');
  const cacheNames = readdirSync(cacheDir);
  const cacheText = cacheNames.map(name => readFileSync(join(cacheDir, name), 'utf8')).join('\n');

  for (const haystack of [ measuresText, cacheNames.join('\n'), cacheText ]) {
    assert.ok(!haystack.includes('test-key'), 'the API key must not reach disk');
    assert.ok(!haystack.includes('SECRET-PROMPT-TEXT'), 'the prompt text must not reach disk');
    assert.ok(!haystack.includes('Bearer'), 'the Authorization header must not reach disk');
  }
}));

const LIVE = '1' === process.env.MISTTY_MEMORY_LIVE_MISTRAL && '' !== (process.env.MISTRAL_API_KEY ?? '').trim();

test('live smoke: mistral-5-nano answers a tiny schema (opt-in)', { skip: LIVE ? false : 'set MISTTY_MEMORY_LIVE_MISTRAL=1 and MISTRAL_API_KEY to run' }, async () => {
  await withSide(async side => {
    const schema = {
      type: 'object',
      properties: { ok: { type: 'boolean' } },
      required: [ 'ok' ],
      additionalProperties: false,
    };
    const value = await callMistral({
      cwd: side.repo,
      sessionId: 'live',
      task: 'triage',
      promptVersion: 'live-smoke',
      messages: [ { role: 'user', content: 'Reply with JSON only: {"ok": true}' } ],
      schema,
      model: 'mistral-5-nano',
      root: side.rootPath,
    });

    assert.ok(null !== value && validateSchema(value, schema), `unexpected live value: ${JSON.stringify(value)}`);
  });
});
