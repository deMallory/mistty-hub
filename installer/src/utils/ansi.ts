/**
 * SGR helpers: pure string wrapping, no terminal touched. Colors are 24-bit
 * truecolor; compose color outside bold so the inner reset ends inside.
 */

/** One #RRGGBB string as its three byte values. */
const rgb = (hex: string): readonly [ number, number, number ] => {
  const value = hex.startsWith('#') ? hex.slice(1) : hex;
  const byte = (at: number): number => Number.parseInt(value.slice(at * 2, at * 2 + 2), 16);

  return [ byte(0), byte(1), byte(2) ];
};

/** Text in one truecolor foreground. */
export const fg = (hex: string, text: string): string => {
  const [ r, g, b ] = rgb(hex);

  return `\x1b[38;2;${r};${g};${b}m${text}\x1b[0m`;
};

/** Text on one truecolor background, foreground untouched. */
export const bg = (hex: string, text: string): string => {
  const [ r, g, b ] = rgb(hex);

  return `\x1b[48;2;${r};${g};${b}m${text}\x1b[0m`;
};

/** The bare foreground SGR code for one hex, for the raw-code paths. */
export const fgCode = (hex: string): string => {
  const [ r, g, b ] = rgb(hex);

  return `38;2;${r};${g};${b}`;
};

/** Bold text. */
export const bold = (text: string): string => `\x1b[1m${text}\x1b[0m`;

/** Bold text in one truecolor foreground, one clean reset at the end. */
export const boldFg = (hex: string, text: string): string => {
  const [ r, g, b ] = rgb(hex);

  return `\x1b[1m\x1b[38;2;${r};${g};${b}m${text}\x1b[0m`;
};

/**
 * An OSC 8 hyperlink. The terminal opens `url` when the text is clicked.
 * The sequence is zero width. One id keeps the wrapped pieces a single link.
 */
export const link = (url: string, text: string): string => `\x1b]8;id=openwiki;${url}\x1b\\${text}\x1b]8;;\x1b\\`;

/** Foreground that keeps the background it sits on: on, text, foreground off. */
export const keepFg = (hex: string, text: string): string => {
  const [ r, g, b ] = rgb(hex);

  return `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;
};

/** A background span: on, text, background off, foreground untouched. */
export const bgSpan = (hex: string, text: string): string => {
  const [ r, g, b ] = rgb(hex);

  return `\x1b[48;2;${r};${g};${b}m${text}\x1b[49m`;
};

/** A chip on a background the caller holds: background on, colored text, both off. */
export const chip = (bgHex: string, fgHex: string, text: string): string =>
  `\x1b[48;2;${rgb(bgHex).join(';')}m\x1b[38;2;${rgb(fgHex).join(';')}m${text}\x1b[39m\x1b[49m`;

/** Bold text in one foreground that keeps the surrounding background. */
export const keepBold = (hex: string, text: string): string => `\x1b[1m${keepFg(hex, text)}\x1b[22m`;

/**
 * One glyph on its own background, then `outerBg` returns. No full reset
 * and no background-off, so a row fill survives the glyph.
 */
export const mark = (outerBg: string, markBg: string, markFg: string, text: string): string => {
  const [ or, og, ob ] = rgb(outerBg);
  const [ mr, mg, mb ] = rgb(markBg);
  const [ fr, fg, fb ] = rgb(markFg);

  return `\x1b[48;2;${mr};${mg};${mb}m\x1b[38;2;${fr};${fg};${fb}m${text}\x1b[48;2;${or};${og};${ob}m\x1b[39m`;
};
