/**
 * Rows for the decision store and its verdicts, ported from
 * plugins/python/mistty-decisions/tests/test_decisions.py. The subprocess
 * surface (hook, MCP server, CLI) is covered by tests/fixtures.test.ts; this
 * file drives lib/decision-store.ts directly with a temp decisions root.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { EVIDENCE_MAX, FIELD_MAX, MAX_LINES, SUMMARY_MAX, VIEW_OPEN_MAX, VIEW_SETTLED_MAX } from '../constants/store.ts';
import { OPEN, RATIFIED, REVERSED, UNDO_ASKED, UNDO_NONE, UNDO_PENDING } from '../constants/verdicts.ts';
import {
  appendLine,
  checkArgs,
  cut,
  findLine,
  loadStore,
  newestRoot,
  noteParent,
  openCount,
  ratifyLine,
  reverseLine,
  rootOf,
  saveStore,
  storePath,
  takeUndoPrompts,
  undoPrompt,
  update,
  view,
  write,
} from '../lib/decision-store.ts';
import { safeId } from '../utils/safe-id.ts';
import type { DecisionLine, Store } from '../types/store.ts';
import * as store from '../lib/decision-store.ts';

const ARGS = { kind: 'direction', summary: 'Keep the parser in one module.' };
const NOW = '2026-11-26T10:00:00.000000+00:00';
const EXTRA_LINES = 5;
const LONG_TEXT = 300;
const SAMPLES = 60;
const OLD_MTIME = 1000;
const THREE = 3;
const FOUR = 4;

/** A temp decisions root, cleaned up with the test. */
const tempRoot = (): { root: string; cleanup: () => void } => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-decisions-'));

  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

/** One line as the Python tests build it. */
const line = (id: string, verdict: string): DecisionLine => ({
  id,
  session_id: 's',
  kind: 'direction',
  summary: 'x',
  created_at: 't',
  evidence: [],
  rejected: '',
  undo: '',
  author: 'model',
  verdict,
  verdict_note: '',
  verdict_at: '',
  undo_state: 'none',
});

test('a write stores D1 in the root store', () => {
  const { root, cleanup } = tempRoot();

  try {
    assert.deepStrictEqual(write(root, 'root', ARGS, () => NOW), { id: 'D1', open: 1 });
    const loaded = loadStore(storePath(root, 'root'));

    assert.equal(loaded.unreadable, false);
    assert.deepStrictEqual(
      loaded.store.lines.map(l => [ l.id, l.session_id, l.author ]),
      [ [ 'D1', 'root', 'model' ] ],
    );
  } finally {
    cleanup();
  }
});

test('ids are never reused after a trim', () => {
  const { root, cleanup } = tempRoot();

  try {
    const store: Store = { next_id: 1, lines: [] };

    for (let n = 0; n < MAX_LINES; n += 1) {
      appendLine(store, line(`D${n + 1}`, RATIFIED));
    }

    saveStore(storePath(root, 'root'), store);
    assert.equal(write(root, 'root', ARGS, () => NOW).id, `D${MAX_LINES + 1}`);
    assert.equal(loadStore(storePath(root, 'root')).store.lines.length, MAX_LINES);
  } finally {
    cleanup();
  }
});

test('open lines survive the trim', () => {
  const store: Store = { next_id: 1, lines: [] };

  for (let n = 0; n < MAX_LINES + EXTRA_LINES; n += 1) {
    appendLine(store, line(`D${n + 1}`, 0 === n % 2 ? OPEN : RATIFIED));
  }

  assert.equal(store.lines.length, MAX_LINES);
  assert.equal(openCount(store), (MAX_LINES + EXTRA_LINES + 1) / 2);
  assert.equal(store.lines[0]?.id, 'D1');
});

test('a corrupt store loads empty, keeps the bad file and writes on', () => {
  const { root, cleanup } = tempRoot();

  try {
    const path = storePath(root, 'root');

    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{not json', 'utf8');
    assert.deepStrictEqual(loadStore(path), { store: { next_id: 1, lines: [] }, unreadable: true });
    assert.deepStrictEqual(write(root, 'root', ARGS, () => NOW), { id: 'D1', open: 1 });
    assert.equal(readFileSync(join(root, 'root', 'decisions.json.bad'), 'utf8'), '{not json');
    assert.deepStrictEqual(loadStore(path).store.lines.map(l => l.id), [ 'D1' ]);
  } finally {
    cleanup();
  }
});

test('over-long fields are cut with an ellipsis', () => {
  const { root, cleanup } = tempRoot();

  try {
    const long = 'e'.repeat(LONG_TEXT);
    const overLong = {
      ...ARGS,
      summary: 's'.repeat(LONG_TEXT),
      rejected: 'r'.repeat(LONG_TEXT),
      evidence: Array.from({ length: EXTRA_LINES }, () => long),
    };

    write(root, 'root', overLong, () => NOW);
    const stored = loadStore(storePath(root, 'root')).store.lines[0];

    assert.equal(stored?.summary.length, SUMMARY_MAX);
    assert.ok(stored?.summary.endsWith('…'));
    assert.equal(stored?.rejected.length, FIELD_MAX);
    assert.deepStrictEqual(stored?.evidence.map(e => e.length), new Array(EVIDENCE_MAX).fill(FIELD_MAX));
  } finally {
    cleanup();
  }
});

test('unknown keys in a stored line are ignored', () => {
  const { root, cleanup } = tempRoot();

  try {
    const path = storePath(root, 'root');

    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({
      next_id: 2,
      lines: [ { id: 'D1', session_id: 's', kind: 'direction', summary: 'x', created_at: 't', author: 'harness', harness_key: 'k', hits: 3 } ],
    }), 'utf8');
    assert.equal(loadStore(path).store.lines[0]?.author, 'harness');
  } finally {
    cleanup();
  }
});

test('a view holds the newest 50 open then the newest 20 settled', () => {
  const store: Store = { next_id: 1, lines: [] };

  for (let n = 0; SAMPLES > n; n += 1) {
    appendLine(store, line(`O${n}`, OPEN));
    appendLine(store, line(`S${n}`, RATIFIED));
  }

  const ids = view(store).map(l => l.id);

  assert.deepStrictEqual(
    [ ids[0], ...ids.slice(VIEW_OPEN_MAX - 1, VIEW_OPEN_MAX + 1), ids[ids.length - 1] ],
    [ 'O10', 'O59', 'S40', 'S59' ],
  );
  assert.equal(ids.length, VIEW_OPEN_MAX + VIEW_SETTLED_MAX);
});

test('checkArgs refuses the same arguments with the same texts', () => {
  assert.throws(() => checkArgs(null), /the arguments are not an object\./);
  assert.throws(() => checkArgs({ kind: 'opinion', summary: 'x' }), /kind must be irreversible or direction, not 'opinion'\./);
  assert.throws(() => checkArgs({ kind: 'direction', summary: '  ' }), /summary is empty\./);
  assert.throws(() => checkArgs({ ...ARGS, evidence: 'x' }), /evidence must be a list of strings\./);
  assert.throws(() => checkArgs({ ...ARGS, rejected: 5 }), /rejected must be a string\./);
  assert.throws(() => checkArgs({ ...ARGS, undo: 5 }), /undo must be a string\./);
});

test('reverse sets pending and the next root turn gets the undo once', () => {
  const { root, cleanup } = tempRoot();

  try {
    write(root, 'root', ARGS, () => NOW);
    write(root, 'root', { ...ARGS, summary: 'Push the branch.' }, () => NOW);
    const message = update(root, 'root', store => {
      const found = findLine(store, 'd2');

      assert.ok(null !== found);
      reverseLine(found, 'wrong branch', () => NOW);

      return 'reversed';
    }, () => NOW);

    assert.equal(message, 'reversed');
    assert.deepStrictEqual(takeUndoPrompts(root, 'root'), [
      'The user reversed D2 (Push the branch.): wrong branch. Undo it, or name what blocks the undo.',
    ]);
    assert.deepStrictEqual(takeUndoPrompts(root, 'root'), []);
    assert.equal(loadStore(storePath(root, 'root')).store.lines[1]?.undo_state, UNDO_ASKED);
  } finally {
    cleanup();
  }
});

test('a pending reversal takes the newer note and asks nothing new', () => {
  const found = line('D1', 'reversed');

  found.undo_state = UNDO_PENDING;
  found.verdict_note = 'first';
  assert.equal(reverseLine(found, 'second', () => NOW), false);
  assert.equal(found.verdict_note, 'second');
  assert.equal(reverseLine(line('D2', OPEN), 'note', () => NOW), true);
});

test('undoPrompt puts the note after a fixed prefix', () => {
  const found = { ...line('D2', 'reversed'), summary: 'Push the branch.', verdict_note: 'wrong branch' };

  assert.equal(undoPrompt(found), 'The user reversed D2 (Push the branch.): wrong branch. Undo it, or name what blocks the undo.');
  assert.equal(undoPrompt(line('D1', 'reversed')), 'The user reversed D1 (x). Undo it, or name what blocks the undo.');
});

test('a child resolves to its root, a grandchild through the chain, a cycle stops', () => {
  const { root, cleanup } = tempRoot();

  try {
    noteParent(root, 'child-1', 'root');
    noteParent(root, 'child-2', 'child-1');
    assert.equal(rootOf(root, 'child-2'), 'root');
    assert.equal(rootOf(root, 'root'), 'root');
    noteParent(root, 'a', 'b');
    noteParent(root, 'b', 'a');
    assert.equal(rootOf(root, 'a'), 'a');
  } finally {
    cleanup();
  }
});

test('ratify marks the line with the note and the time', () => {
  const found = line('D1', OPEN);

  ratifyLine(found, 'fine', () => NOW);
  assert.equal(found.verdict, RATIFIED);
  assert.equal(found.verdict_note, 'fine');
  assert.equal(found.verdict_at, NOW);
});

test('newestRoot is the store that changed last', () => {
  const { root, cleanup } = tempRoot();

  try {
    write(root, 'older', ARGS, () => NOW);
    write(root, 'newer', ARGS, () => NOW);
    utimesSync(storePath(root, 'older'), OLD_MTIME, OLD_MTIME);
    assert.equal(newestRoot(root), 'newer');
  } finally {
    cleanup();
  }
});

test('safeId keeps alphanumerics, dash, dot and underscore', () => {
  assert.equal(safeId('a b/c:d'), 'a_b_c_d');
  assert.equal(safeId('Session-1.2_x'), 'Session-1.2_x');
});

test('cut leaves a text at its bound alone and cuts past it', () => {
  assert.equal(cut('abc', THREE), 'abc');
  assert.equal(cut('abcd', THREE), 'ab…');
  assert.equal(cut('abcd', FOUR), 'abcd');
});

test('takeUndoPrompts on a missing store is empty', () => {
  const { root, cleanup } = tempRoot();

  try {
    assert.deepStrictEqual(takeUndoPrompts(root, 'root'), []);
    assert.ok(!existsSync(storePath(root, 'root')));
  } finally {
    cleanup();
  }
});

test('ratifyLine on a reversed line clears the undo state, so one ratify fixes a wrong reverse', () => {
  const found = line('D1', REVERSED);

  found.undo_state = UNDO_PENDING;
  ratifyLine(found, 'fixed', () => NOW);
  assert.equal(found.verdict, RATIFIED);
  assert.equal(found.undo_state, UNDO_NONE);
  assert.equal(found.verdict_note, 'fixed');
});

/** resolveLine lands with the source change; read through the namespace so this file still runs red. */
type Resolved = { line: DecisionLine | null; ambiguous: string[] };
const resolveLine = (s: Store, id: string): Resolved =>
  (store as unknown as { resolveLine: (s: Store, id: string) => Resolved }).resolveLine(s, id);

test('resolveLine takes an exact id, a unique prefix capped at 8 chars, and names ambiguous matches', () => {
  const mk = (id: string): DecisionLine => line(id, OPEN);

  assert.equal(resolveLine({ next_id: 1, lines: [ mk('D20') ] }, 'D20').line?.id, 'D20');
  assert.equal(resolveLine({ next_id: 1, lines: [ mk('D20') ] }, 'd2').line?.id, 'D20');
  assert.deepStrictEqual(
    resolveLine({ next_id: 1, lines: [ mk('D20'), mk('D21') ] }, 'D2'),
    { line: null, ambiguous: [ 'D20', 'D21' ] },
  );
  assert.equal(resolveLine({ next_id: 1, lines: [ mk('D12345678') ] }, 'D12345678').line?.id, 'D12345678');
});

test('a released lock lets the next process write at once', () => {
  const { root, cleanup } = tempRoot();
  const storeModule = new URL('../lib/decision-store.ts', import.meta.url).href;
  const child = `import { write } from ${JSON.stringify(storeModule)};\n` +
    `write(${JSON.stringify(root)}, 'root', ${JSON.stringify(ARGS)});`;

  try {
    write(root, 'root', ARGS, () => NOW);
    assert.ok(!existsSync(join(dirname(storePath(root, 'root')), 'decisions.lock')));

    // A lock file left behind makes this child wait out the deadline and throw.
    const done = spawnSync(process.execPath, [ '--input-type=module', '-e', child ], { encoding: 'utf8' });

    assert.equal(done.status, 0, done.stderr);
    assert.equal(loadStore(storePath(root, 'root')).store.lines.length, 2);
  } finally {
    cleanup();
  }
});
