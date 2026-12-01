/**
 * The vendored unicode-animations data: every set has frames and an interval,
 * and the single-line sets really are one line per frame.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { SPINNERS } from '../dist/constants/spinners.js';

test('all 18 unicode-animations sets are vendored with frames and intervals', () => {
  const names = Object.keys(SPINNERS);

  assert.equal(18, names.length);

  for (const name of names) {
    const set = SPINNERS[ name ];

    assert.ok(set && 0 < set.frames.length, `${name} has frames`);
    assert.ok(0 < set.interval, `${name} has an interval`);
  }
});

test('every frame is single-line, one to four cells wide', () => {
  for (const name of Object.keys(SPINNERS)) {
    for (const frame of SPINNERS[ name ]?.frames ?? []) {
      assert.ok(!frame.includes('\n'), `${name} frame is one line`);
      assert.ok(4 >= frame.length, `${name} frame is at most four cells`);
    }
  }

  assert.equal(1, SPINNERS[ 'braille' ]?.frames[ 0 ]?.length);
  assert.equal(4, Math.max(...(SPINNERS[ 'scan' ]?.frames ?? []).map(frame => frame.length)));
});

test('the default braille set matches the classic ten glyphs at 80ms', () => {
  const braille = SPINNERS[ 'braille' ];

  assert.equal(10, braille?.frames.length);
  assert.equal(80, braille?.interval);
  assert.equal('⠋', braille?.frames[ 0 ]);
});
