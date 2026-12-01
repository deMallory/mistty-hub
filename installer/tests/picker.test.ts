/**
 * The picker keys. Directions differ, Escape means one thing at a time,
 * and a button caption is not a second focus.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { SELECT_ONE } from '../dist/constants/messages.js';
import { initialPicker, matchAt, matching, reduce } from '../dist/lib/picker.js';
import type { Card, Row } from '../dist/types/screen.js';

const CARDS: readonly Card[] = [
  { lang: 'python', count: 2 },
  { lang: 'javascript', count: 2 },
];

const ROWS: readonly Row[] = [
  { name: 'mistty-checks', description: 'checks', langs: [ 'python', 'javascript' ] },
  { name: 'mistty-style', description: 'style', langs: [ 'python', 'javascript' ] },
];

test('a query lands on letters in order, as a subsequence', () => {
  assert.deepEqual([ 3, 10 ], matchAt('mistty-theme-patcher', 'tm'));
  assert.deepEqual([ 3, 8 ], matchAt('mistty-tmux', 'tm'));
  assert.deepEqual([], matchAt('mistty-tmux', ''));
  assert.equal(null, matchAt('mistty-tmux', 'zz'));
  assert.equal(null, matchAt('mistty-tmux', 'xt'));
});

test('matching keeps the catalog order', () => {
  const rows: readonly Row[] = [
    { name: 'mistty-checks', description: 'checks', langs: [ 'python' ] },
    { name: 'mistty-theme-patcher', description: 'themes', langs: [ 'python' ] },
    { name: 'mistty-tmux', description: 'tmux', langs: [ 'python' ] },
  ];

  assert.deepEqual([ 'mistty-theme-patcher', 'mistty-tmux' ], matching(rows, 'tm').map(row => row.name));
  assert.deepEqual([ 'mistty-checks', 'mistty-theme-patcher', 'mistty-tmux' ], matching(rows, '').map(row => row.name));
});

test('up and down move the language radio in opposite directions', () => {
  const start = { ...initialPicker(), phase: 'language' as const, twin: 0 };
  const down = reduce(start, { kind: 'down' }, ROWS, CARDS);
  const up = reduce(down.state, { kind: 'up' }, ROWS, CARDS);
  const stuck = reduce(start, { kind: 'up' }, ROWS, CARDS);

  assert.equal(1, down.state.twin);
  assert.equal(0, up.state.twin);
  assert.equal(0, stuck.state.twin);
  assert.equal('stay', down.effect);
});

test('down on the last card stays there', () => {
  const start = { ...initialPicker(), phase: 'language' as const, twin: 1 };
  const down = reduce(start, { kind: 'down' }, ROWS, CARDS);

  assert.equal(1, down.state.twin);
});

test('escape clears a filter before it quits', () => {
  const open = reduce(initialPicker(), { kind: 'slash' }, ROWS, CARDS);
  const typing = reduce(open.state, { kind: 'char', char: 'q' }, ROWS, CARDS);
  const cleared = reduce(typing.state, { kind: 'esc' }, ROWS, CARDS);
  const quit = reduce(cleared.state, { kind: 'esc' }, ROWS, CARDS);

  assert.equal(true, open.state.typing);
  assert.equal('q', typing.state.query);
  assert.equal(0, typing.state.cursor);
  assert.equal('', cleared.state.query);
  assert.equal(false, cleared.state.typing);
  assert.equal('stay', cleared.effect);
  assert.equal('quit', quit.effect);
});

test('letters wait for the slash, and the slash resets the cursor', () => {
  const moved = reduce(reduce(initialPicker(), { kind: 'down' }, ROWS, CARDS).state, { kind: 'down' }, ROWS, CARDS);
  const idle = reduce(moved.state, { kind: 'char', char: 'q' }, ROWS, CARDS);
  const erased = reduce(moved.state, { kind: 'backspace' }, ROWS, CARDS);

  assert.equal('', idle.state.query);
  assert.equal('', erased.state.query);
  assert.equal(1, idle.state.cursor);

  const open = reduce(moved.state, { kind: 'slash' }, ROWS, CARDS);

  assert.equal(true, open.state.typing);
  assert.equal(0, open.state.cursor);
});

test('enter keeps the matches and leaves typing, then escape clears the kept filter', () => {
  const open = reduce(initialPicker(), { kind: 'slash' }, ROWS, CARDS);
  const typed = reduce(open.state, { kind: 'char', char: 's' }, ROWS, CARDS);
  const kept = reduce(typed.state, { kind: 'enter' }, ROWS, CARDS);
  const moved = reduce(kept.state, { kind: 'down' }, ROWS, CARDS);
  const cleared = reduce(moved.state, { kind: 'esc' }, ROWS, CARDS);
  const quit = reduce(cleared.state, { kind: 'esc' }, ROWS, CARDS);

  assert.equal(false, kept.state.typing);
  assert.equal('s', kept.state.query);
  assert.equal(1, moved.state.cursor);
  assert.equal('', cleared.state.query);
  assert.equal(0, cleared.state.cursor);
  assert.equal('stay', cleared.effect);
  assert.equal('quit', quit.effect);
});

test('i with nothing selected explains itself and stays', () => {
  const next = reduce(initialPicker(), { kind: 'install' }, ROWS, CARDS);

  assert.equal(SELECT_ONE, next.state.notice);
  assert.equal('plugins', next.state.phase);
  assert.equal('stay', next.effect);
});

test('enter reads the cursor row, and escape closes the sheet', () => {
  const moved = reduce(initialPicker(), { kind: 'down' }, ROWS, CARDS);
  const read = reduce(moved.state, { kind: 'enter' }, ROWS, CARDS);
  const toggled = reduce(read.state, { kind: 'space' }, ROWS, CARDS);
  const movedOn = reduce(toggled.state, { kind: 'down' }, ROWS, CARDS);
  const closed = reduce(movedOn.state, { kind: 'esc' }, ROWS, CARDS);

  assert.equal('detail', read.state.phase);
  assert.equal(1, read.state.cursor);
  assert.equal(true, toggled.state.selected.has('mistty-style'));
  assert.equal('detail', movedOn.state.phase);
  assert.equal(1, movedOn.state.cursor);
  assert.equal('plugins', closed.state.phase);
  assert.equal(1, closed.state.cursor);
  assert.equal(true, closed.state.selected.has('mistty-style'));
});

test('o on the sheet opens the page, and o while typing is a filter letter', () => {
  const read = reduce(initialPicker(), { kind: 'enter' }, ROWS, CARDS);
  const opened = reduce(read.state, { kind: 'browse' }, ROWS, CARDS);
  const catalog = reduce(initialPicker(), { kind: 'browse' }, ROWS, CARDS);
  const typing = reduce(initialPicker(), { kind: 'slash' }, ROWS, CARDS);
  const letter = reduce(typing.state, { kind: 'browse' }, ROWS, CARDS);

  assert.equal('browse', opened.effect);
  assert.equal('detail', opened.state.phase);
  assert.equal('stay', catalog.effect);
  assert.equal('plugins', catalog.state.phase);
  assert.equal('o', letter.state.query);
  assert.equal('stay', letter.effect);
});

test('letters and the slash do nothing on the sheet', () => {
  const read = reduce(initialPicker(), { kind: 'enter' }, ROWS, CARDS);
  const typed = reduce(read.state, { kind: 'char', char: 'q' }, ROWS, CARDS);
  const slashed = reduce(read.state, { kind: 'slash' }, ROWS, CARDS);
  const stayed = reduce(read.state, { kind: 'enter' }, ROWS, CARDS);

  assert.equal('', typed.state.query);
  assert.equal(false, slashed.state.typing);
  assert.equal('detail', stayed.state.phase);
});

test('space selects, and i then opens the language card', () => {
  const picked = reduce(initialPicker(), { kind: 'space' }, ROWS, CARDS);
  const opened = reduce(picked.state, { kind: 'install' }, ROWS, CARDS);

  assert.equal(true, picked.state.selected.has('mistty-checks'));
  assert.equal('', picked.state.notice);
  assert.equal('language', opened.state.phase);

  const dropped = reduce(picked.state, { kind: 'space' }, ROWS, CARDS);

  assert.equal(false, dropped.state.selected.has('mistty-checks'));
});

test('i while typing is a filter character', () => {
  const open = reduce(initialPicker(), { kind: 'slash' }, ROWS, CARDS);
  const typed = reduce(open.state, { kind: 'install' }, ROWS, CARDS);

  assert.equal('i', typed.state.query);
  assert.equal('plugins', typed.state.phase);
});

test('up stops at the first row and down stops at the last', () => {
  const top = reduce(initialPicker(), { kind: 'up' }, ROWS, CARDS);
  const bottom = reduce(reduce(initialPicker(), { kind: 'down' }, ROWS, CARDS).state, { kind: 'down' }, ROWS, CARDS);

  assert.equal(0, top.state.cursor);
  assert.equal(1, bottom.state.cursor);
});

test('review enters the copy and escape returns to the language card', () => {
  const review = { ...initialPicker(), phase: 'review' as const };
  const install = reduce(review, { kind: 'enter' }, ROWS, CARDS);
  const back = reduce(review, { kind: 'esc' }, ROWS, CARDS);

  assert.equal('install', install.effect);
  assert.equal('review', install.state.phase);
  assert.equal('language', back.state.phase);
});

test('done closes on enter and on escape', () => {
  const done = { ...initialPicker(), phase: 'done' as const };

  assert.equal('close', reduce(done, { kind: 'enter' }, ROWS, CARDS).effect);
  assert.equal('close', reduce(done, { kind: 'esc' }, ROWS, CARDS).effect);
  assert.equal('stay', reduce(done, { kind: 'up' }, ROWS, CARDS).effect);
});

test('a shared language skips the language step', () => {
  const rows: readonly Row[] = [
    { name: 'mistty-checks', description: 'checks', langs: [ 'python' ] },
    { name: 'mistty-style', description: 'style', langs: [ 'python', 'javascript' ] },
  ];
  const first = reduce(initialPicker(), { kind: 'space' }, rows, CARDS);
  const moved = reduce(first.state, { kind: 'down' }, rows, CARDS);
  const both = reduce(moved.state, { kind: 'space' }, rows, CARDS);
  const opened = reduce(both.state, { kind: 'install' }, rows, CARDS);
  const back = reduce(opened.state, { kind: 'esc' }, rows, CARDS);

  assert.equal('review', opened.state.phase);
  assert.equal(0, opened.state.twin);
  assert.equal('plugins', back.state.phase);
});

test('a javascript-only selection installs that twin', () => {
  const rows: readonly Row[] = [
    { name: 'mistty-hub', description: 'hub', langs: [ 'javascript' ] },
  ];
  const picked = reduce(initialPicker(), { kind: 'space' }, rows, CARDS);
  const opened = reduce(picked.state, { kind: 'install' }, rows, CARDS);

  assert.equal('review', opened.state.phase);
  assert.equal(1, opened.state.twin);
});
