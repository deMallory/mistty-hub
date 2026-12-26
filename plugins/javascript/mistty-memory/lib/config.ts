/**
 * Mistty memory config: <memory root>/config.json, fail-open to defaults.
 * The TypeScript twin of plugins/python/mistty-memory/lib/config.py.
 *
 *     {"capture_auto_write": true}
 *
 * capture_auto_write defaults to true: the capture hook admits every scored
 * candidate through Store.admit during the soak. Set it to false to keep the
 * legacy log-only behavior, where candidates wait for `accept`.
 */

import fs from 'node:fs';
import path from 'node:path';

/** The config file name under the memory root. */
export const CONFIG_FILE = 'config.json';

/** The Stage 1 defaults. */
export const DEFAULT_CONFIG: { capture_auto_write: boolean } = { capture_auto_write: true };

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** The config path under a memory root. */
export const configPath = (root: string): string => path.join(root, CONFIG_FILE);

/** The merged config: defaults plus valid boolean keys from config.json. */
export const loadConfig = (root: string): { capture_auto_write: boolean } => {
  const config = { ...DEFAULT_CONFIG };
  let raw: unknown;

  try {
    raw = JSON.parse(fs.readFileSync(configPath(root), 'utf8'));
  } catch {
    return config;
  }

  if (!isRecord(raw)) {
    return config;
  }

  if ('boolean' === typeof raw.capture_auto_write) {
    config.capture_auto_write = raw.capture_auto_write;
  }

  return config;
};

/** Whether the capture hook auto-writes through Store.admit. */
export const captureAutoWrite = (root: string): boolean => loadConfig(root).capture_auto_write;
