/**
 * Rows for the memory store's ladder, ranking and index reader, ported from
 * plugins/python/mistty-memory/tests/test_memory.py. The subprocess surface
 * (recall hook, CLI) is covered by tests/fixtures.test.ts; this file drives
 * lib/memory-store.ts directly with a temp home and repo.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RESIGHTING_JACCARD } from '../constants/ladder.ts';
import { RECALL_CAP } from '../constants/recall.ts';
import { CLOSED, CONTESTED, CURRENT, NEW, RESIGHTING } from '../constants/record.ts';
import {
  RecordError,
  Store,
  decide,
  entry,
  fingerprint,
  flips,
  indexLines,
  makeRecord,
  memoryRoot,
  preview,
  rank,
  recallText,
  repoHash,
  subjectFor,
} from '../lib/memory-store.ts';
import type { MemoryRecord } from '../types/record.ts';
import { jaccard, normalize, words } from '../utils/text.ts';

// 33 distinct words: one word swapped lands at 32/34, three at 30/36.
const LONG = 'run only the targeted tests for each change, never the whole suite, ' +
  'because a complete pass takes ten minutes on this machine and blocks ' +
  'every next step of the batch while nobody reads its output';

const record = (subject: string, statement: string, type_ = 'rule', scope = 'repo'): MemoryRecord =>
  makeRecord({ type_, scope, subject, statement });

/** The lines the admit ladder writes in the ladder test. */
const LOG_LINES = 3;

/** A temp home with a repo that has a .git folder. */
const tempHome = (): { root: string; home: string; repo: string; cleanup: () => void } => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-memory-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');

  mkdirSync(join(repo, '.git'), { recursive: true });

  return { root, home, repo, cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

test('normalize folds case punctuation and whitespace', () => {
  assert.equal(normalize('Tables,  NOT lists!\n(Said twice.)'), 'tables not lists said twice');
  assert.equal(fingerprint('Tables, not lists.'), fingerprint('tables NOT   lists'));
  assert.notEqual(fingerprint('tables not lists'), fingerprint('tables and lists'));
});

test('tier one: same key is a resighting whatever the statement', () => {
  const [ verdict, match ] = decide(record('no-full-suite', 'Something else entirely.'), [ record('no-full-suite', LONG) ]);

  assert.equal(verdict, RESIGHTING);
  assert.equal(match?.subject, 'no-full-suite');
});

test('tier two: same words under another key or scope is a resighting', () => {
  const reworded = `${LONG.toUpperCase().replaceAll(',', ' ;')}.`;

  assert.equal(decide(record('full-suite', reworded, 'preference', 'global'), [ record('no-full-suite', LONG) ])[0], RESIGHTING);
});

test('tier three splits resighting contested and new on jaccard', () => {
  const live = [ record('no-full-suite', LONG) ];
  const close = LONG.replace('this machine', 'this laptop');
  const near = LONG.replace('takes ten minutes', 'needs twelve seconds');

  assert.ok(RESIGHTING_JACCARD <= jaccard(words(close), words(LONG)));
  assert.equal(decide(record('a', close), live)[0], RESIGHTING);
  assert.equal(decide(record('b', near), live)[0], CONTESTED);
  assert.deepStrictEqual(decide(record('c', 'Push with four golden workers, not ten.'), live), [ NEW, null ]);
});

test('tier three skips statements with too few words', () => {
  const live = [ record('short', 'Use tables always.') ];

  assert.equal(decide(record('short-too', 'Use tables always!'), live)[0], RESIGHTING);
  assert.equal(decide(record('short-four', 'Use tables always please.'), live)[0], NEW);
});

test('tier three holds a negation or number flip however close', () => {
  const live = [ record('no-full-suite', LONG) ];

  for (const statement of [
    LONG.replace('never the whole suite', 'not the whole suite'),
    LONG.replace('ten minutes', 'twelve minutes'),
    LONG.replace('ten minutes', '10 minutes'),
  ]) {
    assert.equal(decide(record('flip', statement), live)[0], CONTESTED, statement);
  }

  assert.ok(flips('run it always', 'run it never'));
  assert.ok(!flips('run it on this machine', 'run it on this laptop'));
});

test('a current record outranks a contested one on the same key', () => {
  const contested = { ...record('rule', LONG), status: CONTESTED };
  const current = record('rule', `${LONG} Twice.`);

  for (const live of [ [ contested, current ], [ current, contested ] ]) {
    assert.equal(decide(record('rule', 'x'), live)[1], current);
  }
});

test('a bad subject or type is refused', () => {
  assert.throws(() => record('Not A Slug', 'x'), RecordError);
  assert.throws(() => record('ok', 'x', 'opinion'), RecordError);
});

test('admit stores new, bumps resightings and holds contested', () => {
  const { home, repo, cleanup } = tempHome();

  try {
    const store = Store.forScope('repo', repo, memoryRoot(home));

    assert.equal(store.admit(record('no-full-suite', LONG))[0], NEW);
    assert.equal(store.admit(record('suite-again', LONG.replace('this machine', 'this laptop')))[0], RESIGHTING);
    assert.equal(store.admit(record('suite-flip', LONG.replace('ten minutes', '12 minutes')))[0], CONTESTED);
    const byStatus = new Map(store.records().map(r => [ r.status, r ]));

    assert.equal(byStatus.get(CURRENT)?.seen_count, 2);
    assert.equal(byStatus.get(CONTESTED)?.contested_with, byStatus.get(CURRENT)?.content_hash);
    assert.equal(readFileSync(store.path, 'utf8').split('\n').filter(l => '' !== l).length, LOG_LINES);
  } finally {
    cleanup();
  }
});

test('forget closes the record and refuses it again', () => {
  const { home, repo, cleanup } = tempHome();

  try {
    const store = Store.forScope('repo', repo, memoryRoot(home));

    store.admit(record('tables', 'Answer with tables, not lists, for several items.'));
    const closed = store.forget('rule/repo/tables');

    assert.deepStrictEqual(closed.map(r => r.status), [ 'superseded' ]);
    assert.deepStrictEqual(store.live(), []);
    assert.equal(store.admit(record('tables', 'Answer with tables, not lists, for several items.'))[0], CLOSED);
  } finally {
    cleanup();
  }
});

test('a corrupt line is skipped', () => {
  const { home, repo, cleanup } = tempHome();

  try {
    const store = Store.forScope('repo', repo, memoryRoot(home));

    store.admit(record('tables', 'Answer with tables.'));
    writeFileSync(store.path, '{not json\n', { flag: 'a' });
    assert.equal(store.current().length, 1);
  } finally {
    cleanup();
  }
});

test('a linked worktree shares the main checkout store', () => {
  const { root, repo, cleanup } = tempHome();

  try {
    const worktree = join(root, 'wt');
    const gitdir = join(repo, '.git', 'worktrees', 'wt');

    mkdirSync(gitdir, { recursive: true });
    mkdirSync(worktree);
    writeFileSync(join(worktree, '.git'), `gitdir: ${gitdir}\n`, 'utf8');
    assert.equal(repoHash(worktree), repoHash(repo));
    assert.equal(repoHash(join(repo, 'src')), repoHash(repo));
  } finally {
    cleanup();
  }
});

const RECORDS = [
  record('no-full-suite', 'Run only the targeted tests, never the full suite.'),
  record('tables', 'Answer with tables, not bullet lists.'),
  record('commit-format', 'Commit subjects are one line in the imperative.'),
];

test('the record sharing the prompt words ranks first', () => {
  assert.equal(rank('Can you run the tests for the parser?', RECORDS)[0]?.[1].subject, 'no-full-suite');
});

test('a prompt sharing no content word recalls nothing', () => {
  assert.deepStrictEqual(rank('What is the weather like?', RECORDS), []);
  assert.deepStrictEqual(recallText('Hello there', RECORDS, new Set()), [ null, [] ]);
});

test('a rare term outranks a common one', () => {
  const records = [
    record('a', 'Write the commit and the tests.'),
    record('b', 'Write the docs.'),
    record('c', 'Write the changelog for each release.'),
  ];

  assert.equal(rank('write the changelog', records)[0]?.[1].subject, 'c');
});

test('recall skips records already sent and keeps the cap', () => {
  const sent = new Set([ RECORDS[0]?.content_hash ?? '' ]);
  const [ text, hashes ] = recallText('tests and tables', RECORDS, sent);

  assert.ok(!hashes.includes(RECORDS[0]?.content_hash ?? ''));
  assert.ok((text ?? '').includes('bullet lists'));
  const many = Array.from({ length: 20 }, (_, i) => record(`r-${i}`, `Rule number ${i} about deploys.`));

  assert.equal(recallText('deploys', many, new Set())[1]?.length, RECALL_CAP);
});

test('how to apply rides under the statement', () => {
  const rec = makeRecord({ type_: 'rule', scope: 'repo', subject: 's', statement: 'Run the linter.', how_to_apply: 'Pass the changed paths.' });

  assert.equal(entry(rec), '- Run the linter.\n  How to apply: Pass the changed paths.');
});

const INDEX = [
  '# Made-up index',
  '',
  '- [Tables over lists](tables.md) \u2014 answer several items as a table',
  '- [Short commits](commits.md) - one line, imperative',
  '- Run the linter on changed paths only.',
  '  - an indented line is not a record',
  '```',
  '- a fenced line is not a record',
  '```',
  '- [Tables over lists](tables.md) \u2014 answer several items as a table',
].join('\n');

test('index lines reads links hooks and plain lines', () => {
  assert.deepStrictEqual(indexLines(INDEX), [
    'Tables over lists: answer several items as a table',
    'Short commits: one line, imperative',
    'Run the linter on changed paths only.',
    'Tables over lists: answer several items as a table',
  ]);
});

test('subject is a slug with the statement fingerprint', () => {
  const subject = subjectFor('Tables over lists: answer several items as a table');

  assert.ok(subject.startsWith('tables-over-lists-'));
  assert.notEqual(subject, subjectFor('Tables over lists: never'));
  makeRecord({ type_: 'rule', scope: 'repo', subject, statement: 's' });
});

test('preview decides without writing', () => {
  const { home, repo, cleanup } = tempHome();

  try {
    const store = Store.forScope('repo', repo, memoryRoot(home));
    const candidates = indexLines(INDEX).map(s =>
      makeRecord({ type_: 'rule', scope: 'repo', subject: subjectFor(s), statement: s, origin: 'import' }));
    const rows = preview(candidates, store.records());

    assert.deepStrictEqual(rows.map(r => r[0]), [ NEW, NEW, NEW, RESIGHTING ]);
    assert.deepStrictEqual(store.records(), []);
  } finally {
    cleanup();
  }
});
