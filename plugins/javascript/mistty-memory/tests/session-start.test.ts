/**
 * Rows for session-start rule recall and the shared sent-hash file, the
 * TypeScript twin of plugins/python/mistty-memory/tests/test_session_start.py.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CONTESTED, CURRENT, SUPERSEDED } from '../constants/record.ts';
import { Store, makeRecord, memoryRoot } from '../lib/memory-store.ts';
import {
  SESSION_START_CAP,
  SESSION_START_CHAR_BUDGET,
  SESSION_START_HEADER,
  sessionStartText,
} from '../lib/session-recall.ts';
import type { MemoryRecord } from '../types/record.ts';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const START_HOOK = join(PLUGIN, 'hooks', 'memory-session-start.ts');
const RECALL_HOOK = join(PLUGIN, 'hooks', 'memory-recall.ts');

const record = (
  subject: string,
  statement: string,
  options: { seen?: number; type_?: string; scope?: string; status?: string; how?: string } = {},
): MemoryRecord => {
  const rec = makeRecord({
    type_: options.type_ ?? 'rule',
    scope: options.scope ?? 'repo',
    subject,
    statement,
    how_to_apply: options.how ?? '',
  });

  rec.seen_count = options.seen ?? 1;
  rec.status = options.status ?? CURRENT;

  return rec;
};

test('rules are ordered by seen_count and only current rules kept', () => {
  const records = [
    record('common', 'Run the targeted tests.', { seen: 3 }),
    record('preferred', 'Answer with tables.', { seen: 99, type_: 'preference' }),
    record('contested', 'Never skip the linter.', { seen: 100, status: CONTESTED }),
    record('rare', 'Commit subjects stay one line.', { seen: 7, scope: 'global' }),
    record('gone', 'Old rule.', { seen: 50, status: SUPERSEDED }),
    record('middle', 'Add a migration line.', { seen: 5, how: 'Name the version.' }),
  ];
  const [ text, hashes ] = sessionStartText(records, new Set());

  assert.deepEqual(hashes, [ records[3]?.content_hash, records[5]?.content_hash, records[0]?.content_hash ]);
  assert.deepEqual(text?.split('\n'), [
    SESSION_START_HEADER,
    '- Commit subjects stay one line.',
    '- Add a migration line.',
    '  How to apply: Name the version.',
    '- Run the targeted tests.',
  ]);
});

test('sixty rule cap holds', () => {
  const records = Array.from({ length: 70 }, (_, i) => record(`r-${i}`, `Rule number ${i} about deploys.`, { seen: i }));
  const [ text, hashes ] = sessionStartText(records, new Set());

  assert.notEqual(text, null);
  assert.equal(hashes.length, SESSION_START_CAP);
  assert.equal((text ?? '').split('\n').length, 1 + SESSION_START_CAP);
  assert.ok((text ?? '').includes('Rule number 69 about deploys.'));
  assert.ok(!(text ?? '').includes('Rule number 9 about deploys.'));
});

test('character cap skips a rule too large and keeps later small ones', () => {
  const first = record('first', 'a '.repeat(12_500), { seen: 3 });
  const tooBig = record('second', 'b '.repeat(12_500), { seen: 2 });
  const small = record('third', 'Keep the small rule.', { seen: 1 });
  const [ text, hashes ] = sessionStartText([ first, tooBig, small ], new Set());

  assert.notEqual(text, null);
  assert.ok((text ?? '').length <= SESSION_START_CHAR_BUDGET);
  assert.deepEqual(hashes, [ first.content_hash, small.content_hash ]);
  assert.ok(!hashes.includes(tooBig.content_hash));
});

test('sent hashes are skipped and empty selection returns none', () => {
  const records = [ record('a', 'First rule.', { seen: 2 }), record('b', 'Second rule.', { seen: 1 }) ];
  const [ text, hashes ] = sessionStartText(records, new Set([ records[0]?.content_hash ?? '' ]));

  assert.deepEqual(hashes, [ records[1]?.content_hash ]);
  assert.ok((text ?? '').includes('Second rule.'));
  assert.ok(!(text ?? '').includes('First rule.'));
  assert.deepEqual(sessionStartText(records, new Set(records.map(r => r.content_hash))), [ null, [] ]);
});

interface Side {
  root: string;
  home: string;
  repo: string;
  cleanup: () => void;
}

const tempSide = (): Side => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-session-start-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');

  mkdirSync(join(repo, '.git'), { recursive: true });

  return { root, home, repo, cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

const withSide = (fn: (side: Side) => void): void => {
  const side = tempSide();

  try {
    fn(side);
  } finally {
    side.cleanup();
  }
};

const envOf = (home: string): Record<string, string> => ({ ...process.env, VIBE_HOME: home, TZ: 'UTC' } as Record<string, string>);

const seed = (side: Side, scope: string, ...records: MemoryRecord[]): void => {
  const store = Store.forScope(scope, side.repo, memoryRoot(side.home));

  for (const rec of records) {
    store.put(rec);
  }
};

const runHook = (side: Side, hook: string, event: Record<string, unknown>): unknown => {
  const done = spawnSync(process.execPath, [ hook ], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    env: envOf(side.home),
    cwd: side.repo,
  });

  assert.equal(done.status, 0, done.stderr);

  return '' === done.stdout.trim() ? null : JSON.parse(done.stdout);
};

const start = (side: Side, session = 's1', extra: Record<string, unknown> = {}): unknown =>
  runHook(side, START_HOOK, {
    hook_event_name: 'session_start',
    session_id: session,
    cwd: side.repo,
    ...extra,
  });

const recall = (side: Side, prompt: string, session = 's1'): unknown =>
  runHook(side, RECALL_HOOK, {
    hook_event_name: 'pre_agent',
    session_id: session,
    cwd: side.repo,
    prompt,
  });

const contextOf = (reply: unknown): string =>
  (reply as { hook_specific_output: { additional_context: string } }).hook_specific_output.additional_context;

test('session_start then pre_agent does not repeat a rule', () => withSide(side => {
  const rec = record('release-notes', 'Every release note names the migration step.');

  seed(side, 'repo', rec);
  const started = start(side);

  assert.ok(contextOf(started).includes('names the migration step'));
  const sentFile = join(side.home, 'mistty-hub', 'memory', 'sessions', 's1.json');

  assert.deepEqual(JSON.parse(readFileSync(sentFile, 'utf8')), [ rec.content_hash ]);
  assert.equal(recall(side, 'Draft the release note'), null);
  assert.equal(start(side), null);
}));

test('pre_agent then session_start shares the sent file', () => withSide(side => {
  const first = record('release-notes', 'Every release note names the migration step.');
  const second = record('tables', 'Answer with tables, not bullet lists.');

  seed(side, 'repo', first, second);
  assert.ok(contextOf(recall(side, 'Draft the release note')).includes('names the migration step'));
  const context = contextOf(start(side));

  assert.ok(!context.includes('names the migration step'));
  assert.ok(context.includes('not bullet lists'));
  const sentFile = join(side.home, 'mistty-hub', 'memory', 'sessions', 's1.json');

  assert.deepEqual(JSON.parse(readFileSync(sentFile, 'utf8')), [ first.content_hash, second.content_hash ].sort());
}));

test('no rules and bad events fail open silently', () => withSide(side => {
  assert.equal(start(side), null);
  const done = spawnSync(process.execPath, [ START_HOOK ], {
    input: 'not json',
    encoding: 'utf8',
    env: envOf(side.home),
    cwd: side.repo,
  });

  assert.equal(done.status, 0);
  assert.equal(done.stdout, '');
  assert.equal(start(side, 's1', { parent_session_id: 'p1' }), null);
}));
