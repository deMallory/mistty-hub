/**
 * Shadow classifier log for mistty-memory. Node builtins only.
 * The TypeScript twin of plugins/python/mistty-memory/lib/shadow.py: same path,
 * same 0600 append under the repo folder lock, same 30-day and 200-entry prune.
 * A shadow entry never changes store records or the candidate log.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pyJson } from '../_shared/py-json.ts';
import { repoHash, withDirectoryLock } from './memory-store.ts';

/** The shadow log file, next to the repo's records.jsonl. */
const SHADOW_FILE = 'shadow.jsonl';

/** Old shadow lines and lines beyond this cap are pruned on append. */
export const SHADOW_MAX_AGE_DAYS = 30;
export const SHADOW_MAX_ENTRIES = 200;

/** One line of the shadow log. */
export type ShadowEntry = Record<string, unknown>;

/** The shadow log path for the repo holding cwd. */
export const shadowPath = (cwd: string, root: string): string => path.join(root, repoHash(cwd), SHADOW_FILE);

const isRecord = (value: unknown): value is ShadowEntry =>
  'object' === typeof value && null !== value && !Array.isArray(value);

const rewriteAtomic = (file: string, text: string): void => {
  const folder = path.dirname(file);
  const temporary = path.join(folder, `.shadow.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);

  try {
    fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // Never created.
    }

    throw error;
  }
};

const pruneLocked = (file: string): void => {
  let original: string;

  try {
    original = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }

  const cutoff = new Date(Date.now() - SHADOW_MAX_AGE_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  let kept: string[] = [];

  for (const line of original.split('\n')) {
    if ('' === line.trim()) {
      continue;
    }

    let entry: unknown;

    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (!isRecord(entry)) {
      continue;
    }

    const at = entry.at;

    if ('string' === typeof at && 10 <= at.length && at.slice(0, 10) < cutoff) {
      continue;
    }

    kept.push(line);
  }

  if (SHADOW_MAX_ENTRIES < kept.length) {
    kept = kept.slice(-SHADOW_MAX_ENTRIES);
  }

  const text = kept.map(line => `${line}\n`).join('');

  if (text !== original) {
    rewriteAtomic(file, text);
  }
};

/** Append one shadow entry under the repo folder lock, then prune the log. */
export const appendShadow = (cwd: string, root: string, entry: ShadowEntry): void => {
  const file = shadowPath(cwd, root);

  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  withDirectoryLock(path.dirname(file), () => {
    fs.appendFileSync(file, `${pyJson(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(file, 0o600);
    pruneLocked(file);
  });
};

/** Every parseable shadow entry; blank and corrupt lines are skipped. */
export const readShadow = (cwd: string, root: string): ShadowEntry[] => {
  let lines: string[];

  try {
    lines = fs.readFileSync(shadowPath(cwd, root), 'utf8').split('\n');
  } catch {
    return [];
  }

  const out: ShadowEntry[] = [];

  for (const line of lines) {
    if ('' === line.trim()) {
      continue;
    }

    let entry: unknown;

    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (isRecord(entry)) {
      out.push(entry);
    }
  }

  return out;
};
