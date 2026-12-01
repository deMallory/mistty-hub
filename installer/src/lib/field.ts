/**
 * The surround behind the installer frame. One dot every four columns.
 * The next row shifts by two, so the brick is the same in every region
 * and never opens a hole. Time does not move it.
 */

/** Columns between dots, from the brick pattern above. */
const DOT_PERIOD = 4;

/** True when this cell carries a dot. */
export const lit = (x: number, y: number): boolean => {
  const col = ((x % DOT_PERIOD) + DOT_PERIOD) % DOT_PERIOD;
  const row = ((y % 2) + 2) % 2;

  return 0 === row ? 0 === col : 2 === col;
};
