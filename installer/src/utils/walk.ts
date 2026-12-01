/**
 * Hub source resolution: pure walk logic over an injected probe, so tests run
 * it against a fake tree without touching the real checkout.
 */

import { dirname, join } from 'node:path';
import type { Probe } from '../types/probe.js';

/** Whether a folder looks like the hub checkout: plugins/ and scripts/install.py. */
export const hubAt = (dir: string, probe: Probe): boolean =>
  probe.isDir(join(dir, 'plugins')) && probe.isFile(join(dir, 'scripts', 'install.py'));

/**
 * The hub root above or at `start`, or null when the walk reaches the
 * filesystem root without finding one.
 */
export const walkUpForHub = (start: string, probe: Probe): string | null => {
  let current = start;

  for (;;) {
    if (hubAt(current, probe)) {
      return current;
    }

    const parent = dirname(current);

    if (parent === current) {
      return null;
    }
    current = parent;
  }
};
