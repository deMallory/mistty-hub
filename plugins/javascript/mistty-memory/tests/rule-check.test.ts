/**
 * Rows for the check field, the three matchers and the two rule-check hooks,
 * ported from plugins/python/mistty-memory/tests/test_rule_check.py, plus the
 * haystack and fnmatch parity rows that run the same inputs through python3.
 * Node builtins only: node --test
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RecordError, Store, makeRecord, memoryRoot } from '../lib/memory-store.ts';
import {
  CheckError,
  fnmatchcase,
  matchPath,
  matchReply,
  matchTool,
  parseCheck,
  portabilityRefusal,
  toolHaystack,
} from '../lib/rule-check.ts';
import type { MemoryRecord } from '../types/record.ts';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const CALL_HOOK = join(PLUGIN, 'hooks', 'rule-check-call.ts');
const REPLY_HOOK = join(PLUGIN, 'hooks', 'rule-check-reply.ts');

const REPLY_RULE = { kind: 'reply_regex', value: 'full (test )?suite' };
const TOOL_RULE = { kind: 'tool_pattern', value: 'rm\\s+-rf' };
const PATH_RULE = { kind: 'path_glob', value: '*/secrets/*' };

const rule = (subject: string, statement: string, check: unknown): MemoryRecord =>
  makeRecord({ type_: 'rule', scope: 'repo', subject, statement, check });

/** One temp home with a temp repo that has a .git folder. */
interface Side {
  root: string;
  home: string;
  repo: string;
  cleanup: () => void;
}

const tempSide = (): Side => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-rule-check-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');

  mkdirSync(join(repo, '.git'), { recursive: true });

  return { root, home, repo, cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

/** Runs fn inside one temp side, cleaning up after. */
const withSide = (fn: (side: Side) => void): void => {
  const side = tempSide();

  try {
    fn(side);
  } finally {
    side.cleanup();
  }
};

/** Appends records to the repo store of one side. */
const seed = (side: Side, ...records: MemoryRecord[]): void => {
  const store = Store.forScope('repo', side.repo, memoryRoot(side.home));

  for (const record of records) {
    store.put(record);
  }
};

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs one hook in a subprocess with the real wire shape, VIBE_HOME set to the side. */
const runHook = (hook: string, event: Record<string, unknown>, side: Side, stdin?: string): Run => {
  const base = {
    session_id: 's1',
    parent_session_id: null,
    transcript_path: join(side.root, 'transcript.jsonl'),
    cwd: side.repo,
  };
  const done = spawnSync(process.execPath, [ hook ], {
    input: stdin ?? JSON.stringify({ ...base, ...event }),
    encoding: 'utf8',
    env: { ...process.env, VIBE_HOME: side.home, TZ: 'UTC' } as Record<string, string>,
    cwd: side.repo,
  });

  return { status: done.status, stdout: done.stdout, stderr: done.stderr };
};

const preTool = (side: Side, toolName: string, toolInput: unknown, extra: Record<string, unknown> = {}): Run =>
  runHook(CALL_HOOK, {
    hook_event_name: 'pre_tool',
    tool_name: toolName,
    tool_call_id: 'call_1',
    tool_input: toolInput,
    ...extra,
  }, side);

const postAgent = (side: Side, responseText: string, extra: Record<string, unknown> = {}): Run =>
  runHook(REPLY_HOOK, {
    hook_event_name: 'post_agent',
    agent_name: 'default',
    turn_id: 't1',
    response_text: responseText,
    ...extra,
  }, side);

test('parse: each kind parses', () => {
  for (const check of [ REPLY_RULE, TOOL_RULE, PATH_RULE ]) {
    assert.deepEqual(parseCheck(check), check);
  }
});

test('parse: a bad regex is refused', () => {
  assert.throws(() => parseCheck({ kind: 'reply_regex', value: '([' }), CheckError);
  assert.throws(() => rule('bad-regex', 'Never do this.', { kind: 'tool_pattern', value: '([' }), RecordError);
});

test('parse: a bad shape or kind is refused', () => {
  for (const bad of [ 'x', { kind: 'nope', value: 'x' }, { kind: 'reply_regex', value: '' }, { kind: 'reply_regex' } ]) {
    assert.throws(() => parseCheck(bad), CheckError);
  }
});

test('parse: a construct whose meaning differs between the twins is refused with a one-line reason', () => {
  assert.equal(
    portabilityRefusal('\\Afoo'),
    '\\A means different things in the Python and JavaScript twins; use ^.',
  );
  assert.throws(() => parseCheck({ kind: 'reply_regex', value: '\\Afoo' }), CheckError);
  assert.throws(() => parseCheck({ kind: 'tool_pattern', value: 'a++' }), CheckError);
  assert.equal(portabilityRefusal('full (test )?suite'), null);
});

test('parse: the lookbehinds stay allowed', () => {
  for (const value of [ '(?<=a)b', '(?<!a)b' ]) {
    assert.deepEqual(parseCheck({ kind: 'reply_regex', value }), { kind: 'reply_regex', value });
  }
});

test('parse: only rule records carry a check', () => {
  assert.throws(
    () => makeRecord({ type_: 'preference', scope: 'repo', subject: 's', statement: 'Prefer tea.', check: REPLY_RULE }),
    RecordError,
  );

  const record = rule('no-full-suite', 'Never run the full test suite.', REPLY_RULE);

  assert.deepEqual(record.check, REPLY_RULE);

  const plain = makeRecord({ type_: 'rule', scope: 'repo', subject: 's', statement: 'Run the linter.' });

  assert.ok(!('check' in plain));
});

test('match: reply_regex searches the reply', () => {
  assert.ok(matchReply(REPLY_RULE, 'I ran the full suite today.'));
  assert.ok(!matchReply(REPLY_RULE, 'I ran the targeted tests.'));
});

test('match: tool_pattern searches the leaf name plus the JSON input', () => {
  const hay = toolHaystack('bash', { command: 'rm -rf /tmp/x' });

  assert.ok(hay.includes('bash'));
  assert.ok(matchTool(TOOL_RULE, 'bash', { command: 'rm -rf /tmp/x' }));
  assert.ok(!matchTool(TOOL_RULE, 'bash', { command: 'ls' }));
});

test('match: path_glob fnmatches the path fields', () => {
  assert.ok(matchPath(PATH_RULE, { file_path: 'config/secrets/a.env' }));
  assert.ok(matchPath(PATH_RULE, { path: 'x/secrets/b' }));
  assert.ok(matchPath(PATH_RULE, { file: 'cfg/secrets/c' }));
  assert.ok(!matchPath(PATH_RULE, { file_path: 'src/main.py' }));
  assert.ok(!matchPath(PATH_RULE, { command: 'touch x/secrets/y' }));
  assert.ok(!matchPath(PATH_RULE, null));
});

/** The haystack values, run through python3's json.dumps in one spawn. */
const NUMBERS = { three: 3, float: 2.5, negFloat: -0.5, exp: 1e21, hundred: 100, answer: 42, thousand: 1e3 };

const HAYSTACK_VALUES: unknown[] = [
  { command: 'rm -rf /tmp/x' },
  { nested: { b: 1, a: [ 2, 1, { z: 'é', y: null } ], '': true } },
  [ 'b', 'a', [ 1, 2, { k: 'ünïcode ✓ 😀', u2028: '\u2028', u2029: '\u2029' } ] ],
  { numbers: [ 0, -1, ...Object.values(NUMBERS) ] },
  { keys: { b: 1, a: 2, B: 3, 10: 4, 2: 5, '\u{1F600}': 6, '\uFFFF': 7, é: 8, e: 9 } },
  'plain string with "quotes" and \\backslash',
  NUMBERS.answer,
  true,
  null,
  { empty: {}, arr: [] },
  { mixed: [ null, true, 'x', { deep: { deeper: [ { z: 1, a: 2 } ] } } ] },
];

/** The one-liner that dumps one JSON value the way the Python twin does. */
const PY_DUMPS = 'import json, sys; print(json.dumps(json.loads(sys.stdin.read()), ensure_ascii=False, sort_keys=True, default=str))';

test('haystack: the same haystack string python3 builds, byte for byte', () => {
  const py = spawnSync('python3', [ '-c', [
    'import json, sys',
    'values = json.loads(sys.stdin.read())',
    'print(json.dumps([json.dumps(v, ensure_ascii=False, sort_keys=True, default=str) for v in values]))',
  ].join('\n') ], { input: JSON.stringify(HAYSTACK_VALUES), encoding: 'utf8' });

  assert.equal(py.status, 0, py.stderr);

  const expected = JSON.parse(py.stdout) as string[];

  HAYSTACK_VALUES.forEach((value, i) => {
    assert.equal(toolHaystack('bash', value), `bash\n${expected[i]}`, JSON.stringify(value));
  });
});

test('haystack: an integral float keeps its .0 in Python only', () => {
  // json.loads('1e3') is the float 1000.0, so Python dumps '1000.0'; JSON.parse
  // gives the number 1000, so this twin dumps '1000'. Named for PORT.md.
  const py = spawnSync('python3', [ '-c', PY_DUMPS ], { input: '1e3', encoding: 'utf8' });

  assert.equal(py.stdout.trim(), '1000.0');
  assert.equal(toolHaystack('bash', NUMBERS.thousand), 'bash\n1000');
});

/** The (name, pattern) pairs, run through python3's fnmatchcase in one spawn. */
const GLOB_PAIRS: [string, string][] = [
  [ 'config/secrets/a.env', '*/secrets/*' ],
  [ 'src/main.py', '*/secrets/*' ],
  [ 'x/secrets/b', '*' ],
  [ 'a/b/c', 'a/*/c' ],
  [ 'abc', 'a?c' ],
  [ 'ac', 'a?c' ],
  [ 'aBc', 'a?c' ],
  [ 'b', '[!a]' ],
  [ 'a', '[!a]' ],
  [ ']', '[]]' ],
  [ 'x', '[]]' ],
  [ '[', '[' ],
  [ 'a-b', '[a-c]' ],
  [ 'd', '[a-c]' ],
  [ '-', '[a-c]' ],
  [ 'file.txt', '*.txt' ],
  [ 'dir/file.txt', '*.txt' ],
  [ 'a\nb', '*' ],
  [ '\n', '?' ],
  [ '^', '[^a]' ],
  [ 'a', '[^a]' ],
  [ 'hello', 'h*o' ],
  [ '', '*' ],
  [ '', '?' ],
  [ 'abc', 'abc' ],
  [ 'a\\b', 'a\\b' ],
  [ 'x', '[!]' ],
];

test('fnmatch: fnmatchcase matches python3 on the same pairs', () => {
  const py = spawnSync('python3', [ '-c', [
    'import fnmatch, json, sys',
    'pairs = json.loads(sys.stdin.read())',
    'print(json.dumps([fnmatch.fnmatchcase(name, pattern) for name, pattern in pairs]))',
  ].join('\n') ], { input: JSON.stringify(GLOB_PAIRS), encoding: 'utf8' });

  assert.equal(py.status, 0, py.stderr);

  const expected = JSON.parse(py.stdout) as boolean[];

  GLOB_PAIRS.forEach(([ name, pattern ], i) => {
    assert.equal(fnmatchcase(name, pattern), expected[i], `${JSON.stringify(name)} vs ${JSON.stringify(pattern)}`);
  });
});

test('call hook: a breaking pre_tool call denies with subject and statement', () => withSide(side => {
  seed(side, rule('no-rm-rf', 'Never run rm -rf on a path.', TOOL_RULE));
  const run = preTool(side, 'file_system.bash', { command: 'rm -rf /tmp/x' });

  assert.equal(run.status, 0);

  const payload = JSON.parse(run.stdout) as { decision: string; reason: string };

  assert.equal(payload.decision, 'deny');
  assert.ok(payload.reason.includes('no-rm-rf'));
  assert.ok(payload.reason.includes('Never run rm -rf on a path.'));
}));

test('call hook: pre_tool checks subagent calls too', () => withSide(side => {
  seed(side, rule('no-rm-rf', 'Never run rm -rf on a path.', TOOL_RULE));
  const run = preTool(side, 'file_system.bash', { command: 'rm -rf /tmp/x' }, { parent_session_id: 'p1' });
  const payload = JSON.parse(run.stdout) as { decision: string };

  assert.equal(payload.decision, 'deny');
}));

test('call hook: a path_glob rule denies on a matching file_path', () => withSide(side => {
  seed(side, rule('no-secrets', 'Never touch files under secrets.', PATH_RULE));
  const run = preTool(side, 'file_system.read_file', { file_path: 'config/secrets/a.env' });
  const payload = JSON.parse(run.stdout) as { decision: string; reason: string };

  assert.equal(payload.decision, 'deny');
  assert.ok(payload.reason.includes('no-secrets'));
}));

test('call hook: a clean call is silent', () => withSide(side => {
  seed(
    side,
    rule('no-rm-rf', 'Never run rm -rf on a path.', TOOL_RULE),
    rule('no-secrets', 'Never touch files under secrets.', PATH_RULE),
    rule('no-full-suite', 'Never run the full test suite.', REPLY_RULE),
  );

  const calls: [string, unknown][] = [
    [ 'file_system.bash', { command: 'ls' } ],
    [ 'file_system.read_file', { file_path: 'src/main.py' } ],
    [ 'file_system.write_file', { path: 'notes.txt', content: 'hello' } ],
  ];

  for (const [ toolName, toolInput ] of calls) {
    const run = preTool(side, toolName, toolInput);

    assert.equal(run.status, 0, toolName);
    assert.equal(run.stdout, '', toolName);
  }
}));

test('call hook: a rule without a check never denies', () => withSide(side => {
  seed(side, makeRecord({ type_: 'rule', scope: 'repo', subject: 'plain', statement: 'Never run rm -rf on a path.' }));
  const run = preTool(side, 'file_system.bash', { command: 'rm -rf /tmp/x' });

  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
}));

test('call hook: a global-scope checked rule denies too', () => withSide(side => {
  const globalRule = makeRecord({
    type_: 'rule',
    scope: 'global',
    subject: 'no-rm-rf',
    statement: 'Never run rm -rf on a path.',
    check: TOOL_RULE,
  });

  Store.forScope('global', side.repo, memoryRoot(side.home)).put(globalRule);

  const run = preTool(side, 'file_system.bash', { command: 'rm -rf /tmp/x' });
  const payload = JSON.parse(run.stdout) as { decision: string };

  assert.equal(payload.decision, 'deny');
}));

test('reply hook: a breaking main reply gets the retry', () => withSide(side => {
  seed(side, rule('no-full-suite', 'Never say you ran the full test suite.', REPLY_RULE));
  const run = postAgent(side, 'Done, I ran the full suite to be sure.');

  assert.equal(run.status, 0);

  const payload = JSON.parse(run.stdout) as { decision: string; reason: string };

  assert.equal(payload.decision, 'deny');
  assert.ok(payload.reason.includes('no-full-suite'));
  assert.ok(payload.reason.includes('Never say you ran the full test suite.'));
}));

test('reply hook: a clean reply is silent', () => withSide(side => {
  seed(side, rule('no-full-suite', 'Never say you ran the full test suite.', REPLY_RULE));
  const run = postAgent(side, 'Done, I ran the targeted tests.');

  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
}));

test('reply hook: a subagent reply is allowed at once', () => withSide(side => {
  seed(side, rule('no-full-suite', 'Never say you ran the full test suite.', REPLY_RULE));
  const run = postAgent(side, 'I ran the full suite.', { parent_session_id: 'p1' });

  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
}));

test('reply hook: a closed rule never enforces', () => withSide(side => {
  const record = rule('no-full-suite', 'Never say you ran the full test suite.', REPLY_RULE);
  const store = Store.forScope('repo', side.repo, memoryRoot(side.home));

  store.put(record);
  store.forget(record.key);

  const reply = postAgent(side, 'I ran the full suite.');

  assert.equal(reply.status, 0);
  assert.equal(reply.stdout, '');

  const call = preTool(side, 'file_system.bash', { command: 'rm -rf /tmp/x' });

  assert.equal(call.status, 0);
  assert.equal(call.stdout, '');
}));

test('reply hook: a stored check this twin cannot parse is skipped, the rest still enforce', () => withSide(side => {
  seed(side, rule('no-full-suite', 'Never say you ran the full test suite.', REPLY_RULE));

  const store = Store.forScope('repo', side.repo, memoryRoot(side.home));

  appendFileSync(store.path, `${JSON.stringify({
    content_hash: 'zz',
    key: 'rule/repo/bad',
    type: 'rule',
    status: 'current',
    subject: 'bad',
    statement: 'bad',
    check: { kind: 'reply_regex', value: 42 },
  })}\n`);

  const run = postAgent(side, 'I ran the full suite.');

  assert.equal(run.status, 0);

  const payload = JSON.parse(run.stdout) as { decision: string; reason: string };

  assert.equal(payload.decision, 'deny');
  assert.ok(payload.reason.includes('no-full-suite'));
  assert.ok(run.stderr.includes('skipped'));
}));

test('reply hook: a stored non-portable pattern is skipped, never thrown', () => withSide(side => {
  seed(side, rule('no-full-suite', 'Never say you ran the full test suite.', REPLY_RULE));

  const store = Store.forScope('repo', side.repo, memoryRoot(side.home));

  appendFileSync(store.path, `${JSON.stringify({
    content_hash: 'yy',
    key: 'rule/repo/legacy',
    type: 'rule',
    status: 'current',
    subject: 'legacy',
    statement: 'Stored before the refusal existed.',
    check: { kind: 'reply_regex', value: '\\Afull suite' },
  })}\n`);

  const run = postAgent(side, 'I ran the full suite.');

  assert.equal(run.status, 0);

  const payload = JSON.parse(run.stdout) as { decision: string; reason: string };

  assert.equal(payload.decision, 'deny');
  assert.ok(payload.reason.includes('no-full-suite'));
  assert.ok(run.stderr.includes('skipped'));
  assert.ok(run.stderr.includes('\\A'));
}));

test('reply hook: a non-matching event is silent', () => withSide(side => {
  seed(side, rule('no-full-suite', 'Never say you ran the full test suite.', REPLY_RULE));

  const run = runHook(REPLY_HOOK, { hook_event_name: 'pre_agent', prompt: 'I ran the full suite.' }, side);

  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');

  const bad = runHook(REPLY_HOOK, {}, side, 'not json');

  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, '');
}));
