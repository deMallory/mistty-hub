/**
 * Loading and validating lib/themes.json, with the Python twin's error
 * strings word for word. Utils import types and constants only.
 */

import fs from 'node:fs';
import { COLOR_COUNT } from '../constants/patcher.ts';
import type { ThemeSpec, Themes } from '../types/patcher.ts';
import { pyRepr } from './bytes.ts';

const HEX_RE = /^[0-9A-Fa-f]{6}$/;

/** Load themes.json and fail like load_themes: wrong count, then bad hex. */
export const loadThemes = (path: string): Themes => {
  const raw = JSON.parse(fs.readFileSync(path, 'utf8')) as Record<string, ThemeSpec>;

  for (const [ key, spec ] of Object.entries(raw)) {
    if (spec.colors.length !== COLOR_COUNT) {
      throw new Error(`${pyRepr(key)} needs ${COLOR_COUNT} colors`);
    }

    for (const hexColor of spec.colors) {
      if (!HEX_RE.test(hexColor)) {
        throw new Error(`bad hex ${pyRepr(hexColor)} in ${pyRepr(key)}`);
      }
    }
  }

  return raw;
};
