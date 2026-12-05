/**
 * The per-session ledger state: one JSON file per session under
 * <store root>/sessions/, in the Python twin's exact bytes so either twin
 * reads the other's state. The file is replaced atomically; a missing or
 * corrupt file loads as an empty state, so a resume never fails because the
 * ledger is gone.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DIR_MODE } from '../constants/ledger.ts';
import type { LedgerState } from '../types/ledger.ts';
import { pyDecode, pyDumpsIndent } from '../utils/py.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

export const emptyState = (): LedgerState => ({ active: false, off_noticed: false, entries: [] });

/** The session's state file; unsafe characters in the id become "_". */
export const statePath = (store: string, sessionId: string): string => {
  const safe = sessionId.replace(/[^A-Za-z0-9_.-]/gu, '_') || 'session';

  return join(store, 'sessions', `${safe}.json`);
};

/** The session's state; unreadable or damaged state loads empty. */
export const loadState = (store: string, sessionId: string): LedgerState => {
  let state: unknown;

  try {
    state = JSON.parse(pyDecode(readFileSync(statePath(store, sessionId))));
  } catch {
    return emptyState();
  }

  if (!isRecord(state)) {
    return emptyState();
  }

  if (!('active' in state)) {
    state.active = false;
  }

  if (!('off_noticed' in state)) {
    state.off_noticed = false;
  }

  const entries = state.entries;
  state.entries = Array.isArray(entries) ? entries : [];

  return state as LedgerState;
};

/** Writes the state atomically, json.dumps(state, indent=2) byte for byte. */
export const saveState = (store: string, sessionId: string, state: LedgerState): void => {
  const path = statePath(store, sessionId);
  const folder = join(store, 'sessions');

  if (!existsSync(folder)) {
    // Like Path.mkdir(parents=True, mode=0o700): only the last folder gets the mode.
    mkdirSync(store, { recursive: true });
    mkdirSync(folder, { mode: DIR_MODE });
  }

  writeFileSync(`${path}.tmp`, pyDumpsIndent(state), 'utf8');
  renameSync(`${path}.tmp`, path);
};

/** The next entry index: one past the highest integer index, else 1. */
export const nextIndex = (state: LedgerState): number => {
  const indexes = state.entries
    .filter(isRecord)
    .map(entry => entry.index)
    .map(index => ('boolean' === typeof index ? Number(index) : index))
    .filter((index): index is number => Number.isInteger(index));

  return 0 < indexes.length ? Math.max(...indexes) + 1 : 1;
};
