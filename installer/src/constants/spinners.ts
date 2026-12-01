/**
 * All 18 unicode-animations spinner sets, vendored as raw frame data from
 * gunnargray-dev/unicode-animations v1.0.3 (MIT): github.com/gunnargray-dev/unicode-animations.
 * Data only, no dependency. Every frame is one line, one to four cells wide.
 */

/** One spinner set: raw frames plus the per-frame interval in ms. */
export type SpinnerSet = { readonly frames: readonly string[]; readonly interval: number };

/** Every spinner by name. */
export const SPINNERS: Readonly<Record<string, SpinnerSet>> = {
  braille: { frames: [ '⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏' ], interval: 80 },
  braillewave: { frames: [ '⠁⠂⠄⡀', '⠂⠄⡀⢀', '⠄⡀⢀⠠', '⡀⢀⠠⠐', '⢀⠠⠐⠈', '⠠⠐⠈⠁', '⠐⠈⠁⠂', '⠈⠁⠂⠄' ], interval: 100 },
  dna: { frames: [ '⠋⠉⠙⠚', '⠉⠙⠚⠒', '⠙⠚⠒⠂', '⠚⠒⠂⠂', '⠒⠂⠂⠒', '⠂⠂⠒⠲', '⠂⠒⠲⠴', '⠒⠲⠴⠤', '⠲⠴⠤⠄', '⠴⠤⠄⠋', '⠤⠄⠋⠉', '⠄⠋⠉⠙' ], interval: 80 },
  scan: { frames: [ '⠀⠀⠀⠀', '⡇⠀⠀⠀', '⣿⠀⠀⠀', '⢸⡇⠀⠀', '⠀⣿⠀⠀', '⠀⢸⡇⠀', '⠀⠀⣿⠀', '⠀⠀⢸⡇', '⠀⠀⠀⣿', '⠀⠀⠀⢸' ], interval: 70 },
  rain: { frames: [ '⢁⠂⠔⠈', '⠂⠌⡠⠐', '⠄⡐⢀⠡', '⡈⠠⠀⢂', '⠐⢀⠁⠄', '⠠⠁⠊⡀', '⢁⠂⠔⠈', '⠂⠌⡠⠐', '⠄⡐⢀⠡', '⡈⠠⠀⢂', '⠐⢀⠁⠄', '⠠⠁⠊⡀' ], interval: 100 },
  scanline: { frames: [ '⠉⠉⠉', '⠓⠓⠓', '⠦⠦⠦', '⣄⣄⣄', '⠦⠦⠦', '⠓⠓⠓' ], interval: 120 },
  pulse: { frames: [ '⠀⠶⠀', '⠰⣿⠆', '⢾⣉⡷', '⣏⠀⣹', '⡁⠀⢈' ], interval: 180 },
  snake: { frames: [ '⣁⡀', '⣉⠀', '⡉⠁', '⠉⠉', '⠈⠙', '⠀⠛', '⠐⠚', '⠒⠒', '⠖⠂', '⠶⠀', '⠦⠄', '⠤⠤', '⠠⢤', '⠀⣤', '⢀⣠', '⣀⣀' ], interval: 80 },
  sparkle: { frames: [ '⡡⠊⢔⠡', '⠊⡰⡡⡘', '⢔⢅⠈⢢', '⡁⢂⠆⡍', '⢔⠨⢑⢐', '⠨⡑⡠⠊' ], interval: 150 },
  cascade: {
    frames: [ '⠀⠀⠀⠀', '⠀⠀⠀⠀', '⠁⠀⠀⠀', '⠋⠀⠀⠀', '⠞⠁⠀⠀', '⡴⠋⠀⠀', '⣠⠞⠁⠀', '⢀⡴⠋⠀',
      '⠀⣠⠞⠁', '⠀⢀⡴⠋', '⠀⠀⣠⠞', '⠀⠀⢀⡴', '⠀⠀⠀⣠', '⠀⠀⠀⢀' ],
    interval: 60,
  },
  columns: {
    frames: [ '⡀⠀⠀', '⡄⠀⠀', '⡆⠀⠀', '⡇⠀⠀', '⣇⠀⠀', '⣧⠀⠀', '⣷⠀⠀', '⣿⠀⠀',
      '⣿⡀⠀', '⣿⡄⠀', '⣿⡆⠀', '⣿⡇⠀', '⣿⣇⠀', '⣿⣧⠀', '⣿⣷⠀', '⣿⣿⠀',
      '⣿⣿⡀', '⣿⣿⡄', '⣿⣿⡆', '⣿⣿⡇', '⣿⣿⣇', '⣿⣿⣧', '⣿⣿⣷', '⣿⣿⣿',
      '⣿⣿⣿', '⠀⠀⠀' ],
    interval: 60,
  },
  orbit: { frames: [ '⠃', '⠉', '⠘', '⠰', '⢠', '⣀', '⡄', '⠆' ], interval: 100 },
  breathe: { frames: [ '⠀', '⠂', '⠌', '⡑', '⢕', '⢝', '⣫', '⣟', '⣿', '⣟', '⣫', '⢝', '⢕', '⡑', '⠌', '⠂', '⠀' ], interval: 100 },
  waverows: {
    frames: [ '⠖⠉⠉⠑', '⡠⠖⠉⠉', '⣠⡠⠖⠉', '⣄⣠⡠⠖', '⠢⣄⣠⡠', '⠙⠢⣄⣠', '⠉⠙⠢⣄', '⠊⠉⠙⠢',
      '⠜⠊⠉⠙', '⡤⠜⠊⠉', '⣀⡤⠜⠊', '⢤⣀⡤⠜', '⠣⢤⣀⡤', '⠑⠣⢤⣀', '⠉⠑⠣⢤', '⠋⠉⠑⠣' ],
    interval: 90,
  },
  checkerboard: { frames: [ '⢕⢕⢕', '⡪⡪⡪', '⢊⠔⡡', '⡡⢊⠔' ], interval: 250 },
  helix: {
    frames: [ '⢌⣉⢎⣉', '⣉⡱⣉⡱', '⣉⢎⣉⢎', '⡱⣉⡱⣉', '⢎⣉⢎⣉', '⣉⡱⣉⡱', '⣉⢎⣉⢎', '⡱⣉⡱⣉',
      '⢎⣉⢎⣉', '⣉⡱⣉⡱', '⣉⢎⣉⢎', '⡱⣉⡱⣉', '⢎⣉⢎⣉', '⣉⡱⣉⡱', '⣉⢎⣉⢎', '⡱⣉⡱⣉' ],
    interval: 80,
  },
  fillsweep: { frames: [ '⣀⣀', '⣤⣤', '⣶⣶', '⣿⣿', '⣿⣿', '⣿⣿', '⣶⣶', '⣤⣤', '⣀⣀', '⠀⠀', '⠀⠀' ], interval: 100 },
  diagswipe: { frames: [ '⠁⠀', '⠋⠀', '⠟⠁', '⡿⠋', '⣿⠟', '⣿⡿', '⣿⣿', '⣿⣿', '⣾⣿', '⣴⣿', '⣠⣾', '⢀⣴', '⠀⣠', '⠀⢀', '⠀⠀', '⠀⠀' ], interval: 60 },
};
