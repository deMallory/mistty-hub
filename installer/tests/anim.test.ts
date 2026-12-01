/**
 * The animation generators' suite: pure functions only, no stdout, no
 * timers. The player is the one impure part of lib/anim.ts and stays
 * outside these tests; the demo command exercises it live.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkDraw,
  fadeRamp,
  progressBar,
  rowSlide,
  spinnerFrame,
  swapInPlace,
  toggleFlip,
} from '../dist/lib/anim.js';
import { SPINNER } from '../dist/constants/anim.js';

test('spinnerFrame returns the glyph at the index', () => {
  assert.equal(spinnerFrame(0), '⠋');
  assert.equal(spinnerFrame(4), SPINNER[ 4 ]);
});

test('spinnerFrame cycles through the ten glyphs', () => {
  assert.equal(spinnerFrame(10), spinnerFrame(0));
  assert.equal(spinnerFrame(11), spinnerFrame(1));
  assert.equal(spinnerFrame(-1), spinnerFrame(9));
});

test('progressBar fills at 0, half and full', () => {
  assert.equal(progressBar(0, 10), '░░░░░░░░░░');
  assert.equal(progressBar(0.5, 10), '█████░░░░░');
  assert.equal(progressBar(1, 10), '██████████');
  assert.equal(progressBar(2, 4), '████');
});

test('fadeRamp steps from the dim code to bare full text', () => {
  const ramp = fadeRamp(3);

  assert.equal(3, ramp.length);
  assert.equal(ramp[ 0 ], '38;5;240');
  assert.equal(ramp[ 2 ], '');
  assert.ok(ramp[ 1 ].startsWith('38;5;'));
});

test('toggleFlip frames differ and settle per state', () => {
  assert.notEqual(toggleFlip(true, 0), toggleFlip(true, 1));
  assert.notEqual(toggleFlip(true, 1), toggleFlip(false, 1));
  assert.ok(toggleFlip(true, 1).startsWith('(━━━'));
  assert.ok(toggleFlip(true, 1).includes('●'));
  assert.ok(toggleFlip(false, 1).endsWith('━━━)'));
});

test('checkDraw completes: the last frame is the green check', () => {
  assert.ok(checkDraw(0).includes('.'));
  assert.notEqual(checkDraw(0), checkDraw(1));
  assert.ok(checkDraw(1).includes('✓'));
  const done = checkDraw(2);

  assert.ok(done.includes('✓'));
  assert.ok(done.includes('\x1b[32m'));
});

test('rowSlide marks the active row and unmarks the previous one', () => {
  const rows = [ 'mistty-checks', 'mistty-style', 'mistty-hub' ];
  const frame = rowSlide(rows, 2, 1);

  assert.equal(3, frame.length);
  assert.ok(frame[ 2 ]?.includes('❯'));
  assert.ok(!frame[ 1 ]?.includes('❯'));
  assert.ok(frame[ 1 ]?.includes('mistty-style'));
  assert.ok(frame[ 0 ]?.startsWith('  '));
});

test('swapInPlace rides the cursor up and rewrites without clearing', () => {
  const swap = swapInPlace([ 'a', 'b' ], [ 'c', 'd' ]);

  assert.ok(swap.startsWith('\x1b[1A\r'));
  assert.ok(swap.includes('c'));
  assert.ok(swap.includes('d'));
  assert.ok(!swap.includes('\x1b[2J'));
  const single = swapInPlace([ 'a' ], [ 'b' ]);

  assert.ok(single.startsWith('\r'));
  assert.ok(!single.includes('A'));
});
