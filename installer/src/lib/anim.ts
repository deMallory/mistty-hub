/**
 * The animation prototypes: pure frame generators plus one tiny player. The
 * generators turn indices, fractions and rows into ANSI strings; only the
 * player touches stdout and the clock, and only it sleeps. No dependency,
 * no clear, every redraw rides the cursor-up rewrite.
 */

import {
  CHECK_MARK,
  CHECK_SEED,
  FADE_DIM,
  FADE_MID,
  PROGRESS_EMPTY,
  PROGRESS_FILLED,
  PROGRESS_RAMP,
  ROW_MARKER,
  SPINNER,
  TOGGLE_FRAMES,
  TOGGLE_KNOB,
} from '../constants/anim.js';
import type { Frames } from '../types/anim.js';

/** Wraps text in one SGR color, or returns it bare when the code is empty. */
const color = (code: string, text: string): string => ('' === code ? text : `\x1b[${code}m${text}\x1b[0m`);

/** The reset code on its own, used where a wrap would double the reset. */
const RESET = '\x1b[0m';

/** One spinner frame: the braille glyph at `i`, cycling through the ten. */
export const spinnerFrame = (i: number): string => SPINNER[ (i % SPINNER.length + SPINNER.length) % SPINNER.length ] ?? '';

/**
 * One progress bar: full cells for the whole part, a ramp cell for the
 * fraction, empty cells to the width. frac below 0 reads as 0, above 1 as 1.
 */
export const progressBar = (frac: number, width: number): string => {
  const clamped = Math.min(1, Math.max(0, frac));
  const cells = clamped * width;
  const full = Math.floor(cells);
  const remainder = cells - full;
  const partial = 0 === remainder ? '' : PROGRESS_RAMP[ Math.min(PROGRESS_RAMP.length, Math.ceil(remainder * (PROGRESS_RAMP.length + 1)) - 1) ] ?? '';
  const empty = width - full - partial.length;

  return PROGRESS_FILLED.repeat(full) + partial + PROGRESS_EMPTY.repeat(Math.max(0, empty));
};

/**
 * The fade's color codes, `steps` long: dim first, full (bare text) last,
 * grays between. Three steps read dim, mid, full.
 */
export const fadeRamp = (steps: number): string[] => {
  const count = Math.max(2, steps);

  return [ ...Array.from({ length: count - 1 }, (_, index) => 0 === index ? FADE_DIM : FADE_MID), '' ];
};

/**
 * One frame of the list redraw: the active row carries the marker in
 * inverse video, the row that just lost it shows plain, and every row stays
 * in place, so two frames differ only in the highlight.
 */
export const rowSlide = (rows: readonly string[], activeIndex: number, prevIndex: number): string[] =>
  rows.map((row, index) => {
    if (index === activeIndex) {
      return `\x1b[7m${ROW_MARKER} ${row}${RESET}`;
    }

    if (index === prevIndex) {
      return `  ${color(FADE_DIM, row)}`;
    }

    return `  ${row}`;
  });

/** One toggle frame: the knob sits mid-track on the way, home at the end. */
export const toggleFlip = (on: boolean, frame: number): string => {
  const settled = TOGGLE_FRAMES - 1 <= frame;
  const knob = color(on ? '32' : FADE_DIM, TOGGLE_KNOB);

  if (settled) {
    return on ? `(━━━${knob})` : `(${knob}━━━)`;
  }

  return `(━${knob}━━)`;
};

/** One check frame: a dim seed, a dim mark, then the done mark in `doneCode`. */
export const checkDraw = (frame: number, doneCode: string = '32'): string => {
  if (0 === frame) {
    return color(FADE_DIM, CHECK_SEED);
  }

  return 1 === frame ? color(FADE_MID, CHECK_MARK) : color(doneCode, CHECK_MARK);
};

/**
 * The rewrite that paints `nextLines` over `prevLines` where the cursor sits
 * at the end of the previous frame's last line: cursor-up over the lines
 * above it, carriage returns between, an erase-to-end after every line so a
 * shorter frame never leaves the old tail, no clear, no flicker.
 */
export const swapInPlace = (prevLines: readonly string[], nextLines: readonly string[]): string => {
  const rise = Math.max(0, prevLines.length - 1);

  return `${0 === rise ? '' : `\x1b[${rise}A`}\r${nextLines.map(line => `${line}\x1b[K`).join('\r\n')}`;
};

/** Waits `ms` milliseconds; the one place the library touches time. */
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

/** The same wait, for callers that animate by hand between player frames. */
export const pause = sleep;

/**
 * The player: writes each frame, cursor-up rewriting between them, waiting
 * `msPerFrame` first. Ctrl-C stops between frames and the listener comes
 * off with the last one, so the process answers the next signal normally.
 */
export const play = async (frames: Frames, msPerFrame: number, out: NodeJS.WriteStream = process.stdout): Promise<void> => {
  if (0 === frames.length) {
    return;
  }

  let interrupted = false;
  const onInt = (): void => {
    interrupted = true;
  };

  process.once('SIGINT', onInt);
  out.write(frames[ 0 ] ?? '');

  let previous = frames[ 0 ] ?? '';

  for (let index = 1; index < frames.length; index += 1) {
    await sleep(msPerFrame);

    if (interrupted) {
      break;
    }
    const frame = frames[ index ] ?? '';

    out.write(swapInPlace(previous.split('\n'), frame.split('\n')));
    previous = frame;
  }

  out.write('\n');
  process.removeListener('SIGINT', onInt);
};
