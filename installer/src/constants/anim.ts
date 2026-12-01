/**
 * The animation data: glyph tables, cadences and sizes. Every number the
 * generators and the demo share lives here, nothing computed.
 */

import { SPINNERS } from './spinners.js';

/** The default spinner's glyphs, in spin order: unicode-animations' braille set. */
export const SPINNER: readonly string[] = SPINNERS[ 'braille' ]?.frames ?? [];

/** The cadence the braille set itself ships with, kept here so the fallback is named. */
const BRAILLE_CADENCE_MS = 80;

/** The spinner turns one frame every this many milliseconds. */
export const SPINNER_CADENCE_MS = SPINNERS[ 'braille' ]?.interval ?? BRAILLE_CADENCE_MS;

/** The progress bar's empty cell. */
export const PROGRESS_EMPTY = '░';

/** The progress bar's full cell. */
export const PROGRESS_FILLED = '█';

/** The progress bar's partial cells, from an eighth to seven eighths. */
export const PROGRESS_RAMP: readonly string[] = [ '▏', '▎', '▍', '▌', '▋', '▊', '▉' ];

/** The progress bar's default width, in cells. */
export const PROGRESS_WIDTH = 24;

/** The row highlight's marker. */
export const ROW_MARKER = '❯';

/** The row highlight moves one row every this many milliseconds. */
export const ROW_SLIDE_CADENCE_MS = 70;

/** The fade's first color: the dimmest gray the ramp starts from. */
export const FADE_DIM = '38;5;240';

/** The fade's middle color, between dim and full. */
export const FADE_MID = '38;5;248';

/** A fade steps through its colors every this many milliseconds. */
export const FADE_CADENCE_MS = 90;

/** The toggle's knob. */
export const TOGGLE_KNOB = '●';

/** The toggle settles across this many frames. */
export const TOGGLE_FRAMES = 2;

/** The check draws across this many frames. */
export const CHECK_FRAMES = 3;

/** The check's leading glyph while it is still drawing. */
export const CHECK_SEED = '.';

/** The check's final glyph. */
export const CHECK_MARK = '✓';

/** One check frame every this many milliseconds. */
export const CHECK_CADENCE_MS = 90;
