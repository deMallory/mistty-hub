/**
 * Stage 3C prose rule judge shadow pass tests. Node builtins only, no network.
 * Every model call injects a transport or reads a staged cache file.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { configPath, loadConfig, proseJudge } from '../lib/config.ts';
import { evaluate, formatEval, measuresPath, readMeasures } from '../lib/measures.ts';
import { NEW } from '../constants/record.ts';
import { Store, makeRecord, memoryRoot } from '../lib/memory-store.ts';
import { requestHash, type Transport } from '../lib/mistral.ts';
import {
  PROSE_FALLBACK_PROMPT_VERSION,
  PROSE_MAX_CHARS,
  PROSE_PROMPT_VERSION,
  PROSE_SCHEMA,
  boundedText,
  normalizeProseVerdict,
  proseMessages,
  proseShadow,
} from '../lib/prose-judge.ts';
import { appendShadow, readShadow, shadowPath } from '../lib/shadow.ts';
import type { MemoryRecord } from '../types/record.ts';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-memory/mistral/', import.meta.url));
const REPLY_HOOK = join(PLUGIN, 'hooks', 'rule-check-reply.ts');
const RULE = 'Always answer in short sentences.';
const LONG_REPLY =
  'The build is broken because the configuration file has a missing comma '
  + 'and the deployment script cannot parse it.';
const PRIMARY_HASH = 'ed8433338b861f8e6c572b4083009d83b78564f4d3a00d920610c1b3bc5c79f1';
const FALLBACK_VERSION_HASH = '3c1dd35affd74f15104e588e8c93e819226d67ce1951d0a3ac5c6d5791d73400';

interface ChatFixture {
  response: Record<string, unknown>;
  request: Record<string, unknown>;
  schema: unknown;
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
  const root = mkdtempSync(join(tmpdir(), 'mistty-memory-prose-'));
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

const addRule = (
  side: Side,
  statement: string = RULE,
  subject: string = 'short-answers',
  check?: Record<string, string>,
): MemoryRecord => {
  const record = makeRecord({
    type_: 'rule',
    scope: 'repo',
    subject,
    statement,
    origin: 'capture',
    check: check ?? null,
  });

  assert.equal(storeOf(side).admit(record)[0], NEW);

  return record;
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
  version: string,
  messages: unknown,
  schema: unknown,
  value: unknown,
): string => {
  const digest = requestHash(model, version, messages, schema);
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

const hook = (
  side: Side,
  reply: string = LONG_REPLY,
  parent: string | null = null,
  turnId = 't1',
) => spawnSync(process.execPath, [ REPLY_HOOK ], {
  input: JSON.stringify({
    hook_event_name: 'post_agent',
    session_id: 's1',
    parent_session_id: parent,
    cwd: side.repo,
    response_text: reply,
    turn_id: turnId,
  }),
  encoding: 'utf8',
  env: envOf(side.home),
  cwd: side.repo,
});

test('config: prose_judge defaults off and reads shadow', () => withCleanSide(side => {
  assert.equal(proseJudge(side.rootPath), 'off');
  assert.equal(loadConfig(side.rootPath).prose_judge, 'off');
  writeConfig(side, { prose_judge: 'shadow' });
  assert.equal(proseJudge(side.rootPath), 'shadow');

  for (const invalid of [ 'yes', 1, null, [ 'shadow' ] ]) {
    writeConfig(side, { prose_judge: invalid });
    assert.equal(proseJudge(side.rootPath), 'off');
  }
}));

test('bounded text redacts and caps code points', () => {
  const text = `token=SECRET123 ${'\u{1F600}'.repeat(5000)}`;
  const bounded = boundedText(text);

  assert.equal(bounded.includes('SECRET123'), false);
  assert.equal(Array.from(bounded).length, PROSE_MAX_CHARS);
  assert.equal(bounded.endsWith('\u{1F600}'), true);
  const messages = proseMessages(`${RULE} token=SECRET123`, `${LONG_REPLY} token=SECRET456`);

  assert.deepStrictEqual(messages.map(item => item.role), [ 'system', 'user' ]);
  assert.deepStrictEqual(JSON.parse(messages[1].content), {
    rule: 'Always answer in short sentences. token=[REDACTED]',
    reply: `${LONG_REPLY} token=[REDACTED]`,
  });
  assert.equal(messages[1].content.includes('SECRET'), false);
});

test('normalize prose verdict accepts valid values and rejects malformed ones', () => {
  assert.deepStrictEqual(
    normalizeProseVerdict({ violated: true, how_to_apply: '  token=SECRET123  ' }),
    [ true, 'token=[REDACTED]' ],
  );
  assert.deepStrictEqual(normalizeProseVerdict({ violated: false, how_to_apply: '' }), [ false, '' ]);
  assert.deepStrictEqual(normalizeProseVerdict({ violated: false, how_to_apply: 'x'.repeat(400) }), [ false, 'x'.repeat(300) ]);

  for (const invalid of [
    null,
    {},
    { violated: 1, how_to_apply: 'x' },
    { violated: 'true', how_to_apply: 'x' },
    { violated: true, how_to_apply: '' },
    { violated: true, how_to_apply: '   ' },
    { violated: false },
    { violated: false, how_to_apply: 1 },
  ]) {
    assert.equal(normalizeProseVerdict(invalid), null);
  }
});

test('request hashes match shared fixtures and twin contract', () => {
  const messages = proseMessages(RULE, LONG_REPLY);

  assert.equal(requestHash('shieldstral-1-0-3b', PROSE_PROMPT_VERSION, messages, PROSE_SCHEMA), PRIMARY_HASH);
  assert.equal(
    requestHash('shieldstral-1-0-3b', PROSE_FALLBACK_PROMPT_VERSION, messages, PROSE_SCHEMA),
    FALLBACK_VERSION_HASH,
  );

  for (const name of [ 'prose-violated', 'prose-not-violated', 'prose-fallback' ]) {
    const current = fixture(name);

    assert.deepStrictEqual(current.request.messages, messages);
    assert.deepStrictEqual(current.schema, PROSE_SCHEMA);
  }
});

test('unchecked rule is judged and store is unchanged', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    const rule = addRule(side);
    const checked = addRule(side, 'Never write notes.', 'no-notes', { kind: 'reply_regex', value: 'done' });
    const preference = makeRecord({
      type_: 'preference',
      scope: 'repo',
      subject: 'short',
      statement: 'Prefer short answers.',
    });

    storeOf(side).admit(preference);
    const { transport, calls } = transportFor([ 'prose-violated' ]);
    const before = storeOf(side).records();
    const entries = await proseShadow(side.repo, side.rootPath, 's1', LONG_REPLY, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(entries.length, 1);
    assert.equal(calls.length, 1);
    assert.deepStrictEqual(entries[0], {
      event: 'shadow_prose',
      at: '2026-12-26',
      turn_id: 't1',
      rule_key: rule.key,
      rule_hash: rule.content_hash,
      rule_statement: RULE,
      status: 'ok',
      violated: true,
      how_to_apply: 'Answer in short sentences.',
      model: 'shieldstral-1-0-3b',
      prompt_version: 'prose-judge-v1',
      fallback: false,
    });
    assert.notEqual(rule.key, checked.key);
    const path = shadowPath(side.repo, side.rootPath);

    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepStrictEqual(readShadow(side.repo, side.rootPath), entries);
    const body = JSON.parse(calls[0].body) as Record<string, unknown>;

    assert.equal(body.model, 'shieldstral-1-0-3b');
    assert.deepStrictEqual(body.messages, proseMessages(RULE, LONG_REPLY));
    const rows = readMeasures(side.rootPath);

    assert.equal(rows.length, 1);
    assert.equal(rows[0].task, 'prose_judge');
    assert.equal(rows[0].model, 'shieldstral-1-0-3b');
    assert.equal(rows[0].prompt_version, 'prose-judge-v1');
    assert.equal(rows[0].status, 'ok');
    assert.equal(rows[0].prompt_tokens, 61);
    assert.equal(rows[0].completion_tokens, 17);
    assert.ok(0 < Number(rows[0].cost_eur));
    assert.deepStrictEqual(storeOf(side).records(), before);
  });
}));

test('not violated fixture allows empty how_to_apply', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    addRule(side);
    const { transport, calls } = transportFor([ 'prose-not-violated' ]);
    const entries = await proseShadow(side.repo, side.rootPath, 's1', 'Tests pass.', 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(entries.length, 1);
    assert.equal(calls.length, 1);
    assert.equal(entries[0].status, 'ok');
    assert.equal(entries[0].violated, false);
    assert.equal(entries[0].how_to_apply, '');
    assert.equal(entries[0].model, 'shieldstral-1-0-3b');
    assert.equal(entries[0].fallback, false);
  });
}));

test('model failure falls back to dedup model and fallback prompt', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    addRule(side);
    writeConfig(side, { mistral_max_retries: 0 });
    const fallback = fixture('prose-fallback');
    const calls: RecordedCall[] = [];
    const transport: Transport = async (url, headers, body, timeoutSeconds) => {
      calls.push({ url, headers, body, timeoutSeconds });

      if (0 === calls.length - 1) {
        return { status: 500, body: '{}' };
      }

      return { status: 200, body: JSON.stringify(fallback.response) };
    };
    const entries = await proseShadow(side.repo, side.rootPath, 's1', LONG_REPLY, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(entries.length, 1);
    assert.equal(calls.length, 2);
    const first = JSON.parse(calls[0].body) as Record<string, unknown>;
    const second = JSON.parse(calls[1].body) as Record<string, unknown>;

    assert.equal(first.model, 'shieldstral-1-0-3b');
    assert.equal(second.model, 'ministral-8b-latest');
    assert.deepStrictEqual(first.messages, second.messages);
    assert.equal(entries[0].status, 'ok');
    assert.equal(entries[0].violated, true);
    assert.equal(entries[0].how_to_apply, 'Answer in short sentences.');
    assert.equal(entries[0].model, 'ministral-8b-latest');
    assert.equal(entries[0].prompt_version, 'prose-judge-v1-fallback');
    assert.equal(entries[0].fallback, true);
    const rows = readMeasures(side.rootPath);

    assert.deepStrictEqual(rows.map(row => [ row.status, row.model, row.prompt_version ]), [
      [ 'error', 'shieldstral-1-0-3b', 'prose-judge-v1' ],
      [ 'ok', 'ministral-8b-latest', 'prose-judge-v1-fallback' ],
    ]);
    assert.equal(rows[0].error, 'http_500');
  });
}));

test('schema invalid or empty reason when violated falls back', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    addRule(side);
    const bad = { ...fixture('prose-violated').response };

    bad.choices = [ { message: { role: 'assistant', content: '{"violated": false}' }, finish_reason: 'stop' } ];
    const fallback = fixture('prose-fallback');
    const payloads = [ bad, fallback.response ];
    const calls: RecordedCall[] = [];
    const transport: Transport = async (url, headers, body, timeoutSeconds) => {
      calls.push({ url, headers, body, timeoutSeconds });

      return { status: 200, body: JSON.stringify(payloads[calls.length - 1]) };
    };
    const entries = await proseShadow(side.repo, side.rootPath, 's1', LONG_REPLY, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(calls.length, 2);
    assert.equal(entries[0].model, 'ministral-8b-latest');
    assert.equal(entries[0].fallback, true);
    assert.equal(entries[0].status, 'ok');
    assert.equal(readMeasures(side.rootPath)[0].error, 'schema');
  });
}));

test('both models failing logs error entry and no store change', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    addRule(side);
    writeConfig(side, { mistral_max_retries: 0 });
    const replies: Array<{ status: number; body: string }> = [
      { status: 500, body: '{}' },
      { status: 400, body: '{}' },
    ];
    const calls: RecordedCall[] = [];
    const transport: Transport = async (url, headers, body, timeoutSeconds) => {
      calls.push({ url, headers, body, timeoutSeconds });

      return replies[calls.length - 1];
    };
    const before = storeOf(side).records();
    const entries = await proseShadow(side.repo, side.rootPath, 's1', LONG_REPLY, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(calls.length, 2);
    assert.equal(entries[0].status, 'error');
    assert.equal(entries[0].violated, null);
    assert.equal(entries[0].how_to_apply, '');
    assert.equal(entries[0].model, 'ministral-8b-latest');
    assert.equal(entries[0].prompt_version, 'prose-judge-v1-fallback');
    assert.equal(entries[0].fallback, true);
    assert.equal(readMeasures(side.rootPath).at(-1)?.error, 'http_400');
    assert.deepStrictEqual(storeOf(side).records(), before);
  });
}));

test('three rule cap per turn and same turn skip', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    const statements = [
      'Always answer in short sentences.',
      'Never include long logs in replies.',
      'Prefer active voice in final summaries.',
      'Keep explanations focused on changed files.',
    ];

    statements.forEach((statement, index) => addRule(side, statement, `short-${String(index)}`));
    const { transport, calls } = transportFor(new Array(6).fill('prose-violated'));
    const first = await proseShadow(side.repo, side.rootPath, 's1', LONG_REPLY, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(first.length, 3);
    assert.equal(calls.length, 3);
    assert.equal(new Set(first.map(entry => String(entry.rule_key))).size, 3);
    const second = await proseShadow(side.repo, side.rootPath, 's1', LONG_REPLY, 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.deepStrictEqual(second, []);
    assert.equal(calls.length, 3);
    const third = await proseShadow(side.repo, side.rootPath, 's1', `${LONG_REPLY} Again.`, 't2', {
      at: '2026-12-27',
      transport,
    });

    assert.equal(third.length, 3);
    assert.equal(calls.length, 6);
  });
}));

test('error row skips rest of turn and retries next turn', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    addRule(side);
    writeConfig(side, { mistral_max_retries: 0 });
    const failing: Transport = async () => ({ status: 500, body: '{}' });
    const first = await proseShadow(side.repo, side.rootPath, 's1', LONG_REPLY, 't1', {
      at: '2026-12-26',
      transport: failing,
    });

    assert.equal(first[0].status, 'error');
    assert.equal(first[0].fallback, true);
    const sameTurn = await proseShadow(side.repo, side.rootPath, 's1', LONG_REPLY, 't1', {
      at: '2026-12-26',
      transport: failing,
    });

    assert.deepStrictEqual(sameTurn, []);
    const { transport, calls } = transportFor([ 'prose-violated' ]);
    const nextTurn = await proseShadow(side.repo, side.rootPath, 's1', LONG_REPLY, 't2', {
      at: '2026-12-27',
      transport,
    });

    assert.equal(calls.length, 1);
    assert.equal(nextTurn[0].status, 'ok');
    assert.equal(nextTurn[0].violated, true);
    assert.equal(readShadow(side.repo, side.rootPath).length, 2);
  });
}));

test('redaction covers prompt and shadow log', () => withCleanSide(async side => {
  await withEnvKey('test-key', async () => {
    addRule(side, 'Always keep token=SECRET123 hidden.', 'secret-rule');
    const response = { ...fixture('prose-violated').response };

    response.choices = [ {
      message: { role: 'assistant', content: '{"violated": true, "how_to_apply": "Use token=SECRET789."}' },
      finish_reason: 'stop',
    } ];
    const calls: RecordedCall[] = [];
    const transport: Transport = async (url, headers, body, timeoutSeconds) => {
      calls.push({ url, headers, body, timeoutSeconds });

      return { status: 200, body: JSON.stringify(response) };
    };
    const entries = await proseShadow(side.repo, side.rootPath, 's1', 'Reply token=SECRET456.', 't1', {
      at: '2026-12-26',
      transport,
    });

    assert.equal(entries[0].rule_statement, 'Always keep token=[REDACTED] hidden.');
    assert.equal(entries[0].how_to_apply, 'Use token=[REDACTED]');
    assert.equal(calls[0].body.includes('SECRET'), false);
    assert.equal(readFileSync(shadowPath(side.repo, side.rootPath), 'utf8').includes('SECRET'), false);
    assert.equal(readFileSync(measuresPath(side.rootPath), 'utf8').includes('SECRET'), false);
  });
}));

test('hook shadow judges rule from cache', () => withCleanSide(side => {
  const rule = addRule(side);

  writeConfig(side, { prose_judge: 'shadow' });
  writeCache(
    side,
    'shieldstral-1-0-3b',
    PROSE_PROMPT_VERSION,
    proseMessages(RULE, LONG_REPLY),
    PROSE_SCHEMA,
    { violated: true, how_to_apply: 'Answer in short sentences.' },
  );
  const before = storeOf(side).records();
  const run = hook(side);

  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
  const entries = readShadow(side.repo, side.rootPath);

  assert.equal(entries.length, 1);
  assert.equal(entries[0].event, 'shadow_prose');
  assert.equal(entries[0].rule_key, rule.key);
  assert.equal(entries[0].status, 'ok');
  assert.equal(entries[0].violated, true);
  const rows = readMeasures(side.rootPath);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, 'model_call');
  assert.equal(rows[0].cache_hit, true);
  assert.equal(rows[0].task, 'prose_judge');
  assert.deepStrictEqual(storeOf(side).records(), before);
}));

test('hook default off and subagent skip prose judge', () => withCleanSide(side => {
  addRule(side);
  let run = hook(side);

  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
  assert.equal(existsSync(shadowPath(side.repo, side.rootPath)), false);
  assert.deepStrictEqual(readMeasures(side.rootPath), []);
  writeConfig(side, { prose_judge: 'shadow' });
  run = hook(side, LONG_REPLY, 'parent-1');
  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
  assert.equal(existsSync(shadowPath(side.repo, side.rootPath)), false);
  assert.deepStrictEqual(readMeasures(side.rootPath), []);
}));

test('hook deterministic deny still prints and shadow logs', () => withCleanSide(side => {
  addRule(side, 'Never use an em dash.', 'no-emdash', { kind: 'reply_regex', value: '\u2014' });
  addRule(side);
  writeConfig(side, { prose_judge: 'shadow' });
  writeCache(
    side,
    'shieldstral-1-0-3b',
    PROSE_PROMPT_VERSION,
    proseMessages(RULE, 'All done \u2014 now.'),
    PROSE_SCHEMA,
    { violated: false, how_to_apply: '' },
  );
  const run = hook(side, 'All done \u2014 now.');

  assert.equal(run.status, 0);
  assert.deepStrictEqual(JSON.parse(run.stdout), {
    decision: 'deny',
    reason: 'broke the rule \'no-emdash\': Never use an em dash.',
  });
  const entries = readShadow(side.repo, side.rootPath);

  assert.equal(entries.length, 1);
  assert.equal(entries[0].rule_key, 'rule/repo/short-answers');
  assert.equal(entries[0].violated, false);
  assert.deepStrictEqual(readMeasures(side.rootPath).map(row => row.event), [ 'rule_denial', 'model_call' ]);
}));

test('eval scores prose shadow agreement false blocks and retries', () => withCleanSide(side => {
  const shadowEntry = (ruleKey: string, turnId: string, status: string, violated: boolean | null): void => {
    appendShadow(side.repo, side.rootPath, {
      event: 'shadow_prose',
      at: '2026-12-26',
      turn_id: turnId,
      rule_key: ruleKey,
      rule_hash: 'a',
      rule_statement: 'Rule.',
      status,
      violated,
      how_to_apply: '',
      model: 'shieldstral-1-0-3b',
      prompt_version: 'prose-judge-v1',
      fallback: false,
    });
  };

  shadowEntry('rule/repo/a', 't1', 'ok', true);
  shadowEntry('rule/repo/b', 't2', 'ok', false);
  shadowEntry('rule/repo/c', 't3', 'error', null);
  shadowEntry('rule/repo/d', 't4', 'ok', true);
  const labels = join(side.root, 'prose.jsonl');

  writeFileSync(labels, [
    { rule: 'rule/repo/a', turn_id: 't1', violated: false },
    { rule_key: 'rule/repo/b', turn_id: 't2', violated: false },
    { rule_key: 'rule/repo/c', turn_id: 't3', violated: true },
    { rule_key: 'rule/repo/d', turn_id: 't4', violated: true, how_to_apply: 'Fix it.' },
    { rule_key: 'rule/repo/e', turn_id: 't5', violated: false },
  ].map(row => `${JSON.stringify(row)}\n`).join(''), 'utf8');
  const result = evaluate(side.repo, side.rootPath, { prose: labels });

  assert.deepStrictEqual(result.prose_judge, { total: 5, agreed: 2, false_blocks: 1, retries: 2 });
  assert.equal(result.prose_judge_agreement, 0.4);
  const human = formatEval(result);

  assert.equal(human.includes('prose judge agreement: 0.4000 (agreed 2/5)'), true);
  assert.equal(human.includes('prose judge false blocks: 1'), true);
  assert.equal(human.includes('prose judge retries: 2'), true);
}));
