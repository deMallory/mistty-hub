/**
 * Puts an 80 by 24 frame in a larger terminal. The frame stays that size.
 * The cells around it are the field band: pit ground, one dim dot where the
 * band would light a square. A smaller terminal gets the terminal's own size
 * and no band, because there is no room around the frame.
 */

import { FIELD, PIT } from '../constants/palette.js';
import { lit } from './field.js';
import { visible } from './screen.js';
import { bgSpan, keepFg } from '../utils/ansi.js';

/** The installer never grows past this. */
export const COLUMNS = 80;

/** The installer never grows past this. */
export const ROWS = 24;

/** The dot the band paints. One cell, the same mark the catalog uses between counts. */
const DOT = '·';

/** The frame size for a terminal of `columns` by `rows`. */
export const contentBox = (columns: number, rows: number): { readonly width: number; readonly height: number } => ({
  width: Math.min(COLUMNS, Math.max(1, columns)),
  height: Math.min(ROWS, Math.max(1, rows)),
});

/** One band row. Width 0 is an empty string, so a flush frame adds nothing. */
const fieldLine = (width: number, y: number, originX: number): string => {
  if (0 >= width) {
    return '';
  }
  let text = '';
  let run = '';
  const flush = (): void => {
    if ('' === run) {
      return;
    }
    text += keepFg(FIELD, run);
    run = '';
  };

  for (let x = 0; x < width; x += 1) {
    if (lit(originX + x, y)) {
      run += DOT;
    } else {
      flush();
      text += ' ';
    }
  }
  flush();

  return bgSpan(PIT, text);
};

/**
 * `frame` centered in `columns` by `rows`. The frame's own lines are copied
 * through, so its colors stay. The band uses terminal coordinates, which
 * keeps the pattern still when the frame is a hole in it.
 */
export const letterbox = (frame: readonly string[], columns: number, rows: number): string[] => {
  const height = frame.length;
  const width = visible(frame[ 0 ] ?? '');

  if (0 === height || columns <= width && rows <= height) {
    return [ ...frame ];
  }
  const padY = Math.max(0, Math.floor((rows - height) / 2));
  const padX = Math.max(0, Math.floor((columns - width) / 2));
  const right = Math.max(0, columns - width - padX);
  const lines: string[] = [];

  for (let y = 0; y < rows; y += 1) {
    const inner = y - padY;

    if (0 > inner || inner >= height) {
      lines.push(fieldLine(columns, y, 0));
      continue;
    }
    lines.push(`${fieldLine(padX, y, 0)}${frame[ inner ] ?? ''}${fieldLine(right, y, padX + width)}`);
  }

  return lines;
};
