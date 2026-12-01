/**
 * The 80 by 24 cap, and the field that fills a larger terminal around it.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { pickerFrame, visible } from '../dist/lib/screen.js';
import { contentBox, letterbox } from '../dist/lib/place.js';
import { lit } from '../dist/lib/field.js';
import type { Row } from '../dist/types/screen.js';

const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, '');

const row = (name: string): Row => ({ name, description: `${name} does one job.`, langs: [ 'python' ] });

test('the frame never grows past 80 by 24, and a small terminal keeps its size', () => {
  assert.deepEqual({ width: 80, height: 24 }, contentBox(200, 60));
  assert.deepEqual({ width: 60, height: 20 }, contentBox(60, 20));
  assert.deepEqual({ width: 80, height: 24 }, contentBox(80, 24));
});

test('a larger terminal centers the frame and fills the margin with the band', () => {
  const frame = pickerFrame({
    rows: [ row('mistty-checks') ],
    cursor: 0,
    selected: new Set(),
    installed: new Set(),
    fullCount: 1,
    query: '',
    typing: false,
    notice: '',
    width: 80,
    height: 24,
  });
  const placed = letterbox(frame, 100, 30);

  assert.equal(30, placed.length);

  for (const line of placed) {
    assert.equal(100, visible(line));
    assert.equal(false, line.includes('\x1b[0m'));
    assert.equal(true, line.endsWith('\x1b[49m'));
  }

  for (let index = 0; index < frame.length; index += 1) {
    assert.equal(plain(frame[ index ] ?? ''), plain(placed[ index + 3 ] ?? '').slice(10, 90));
  }

  const margin = plain(placed[ 0 ] ?? '');
  const bottom = plain(placed[ 29 ] ?? '');

  assert.equal(true, margin.includes('·'));
  assert.equal(true, margin.includes(' '));
  assert.equal(lit(0, 0), '·' === margin[ 0 ]);
  assert.equal(lit(1, 0), '·' === margin[ 1 ]);
  assert.equal(lit(2, 0), '·' === margin[ 2 ]);
  assert.equal(lit(50, 29), '·' === bottom[ 50 ]);
});

test('a terminal the size of the frame leaves the frame alone', () => {
  const frame = pickerFrame({
    rows: [ row('mistty-checks') ],
    cursor: 0,
    selected: new Set(),
    installed: new Set(),
    fullCount: 1,
    query: '',
    typing: false,
    notice: '',
    width: 80,
    height: 24,
  });

  assert.deepEqual(frame, letterbox(frame, 80, 24));
});

test('the band is a regular brick, the same spacing in every region', () => {
  let dots = 0;

  for (let y = 0; 40 > y; y += 1) {
    for (let x = 0; 120 > x; x += 1) {
      const on = 0 === (y & 1) ? 0 === (x & 3) : 2 === (x & 3);

      assert.equal(on, lit(x, y));
      assert.equal(lit(x, y), lit(x + 4, y));
      assert.equal(lit(x, y), lit(x + 2, y + 1));

      if (on) {
        dots += 1;
      }
    }
  }

  assert.equal(dots, 1200);
});
