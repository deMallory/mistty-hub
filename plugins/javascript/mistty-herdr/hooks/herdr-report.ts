/**
 * Entry: report the session's agent state to its herdr pane. Every hook runs
 * this script; it reads hook_event_name from stdin. Outside a herdr pane the
 * script exits at once. A report must never disturb a turn: every failure
 * exits 0 with empty stdout.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { readEvent } from '../_shared/vibe-hook.ts';
import { REPORT_TIMEOUT_MS } from '../constants/report.ts';
import { handle } from '../lib/herdr.ts';
import type { PaneState } from '../types/state.ts';
import { parseEvent } from '../utils/event.ts';
import { dumpState, loadState, stateFilePath } from '../utils/state.ts';

/** Reads the pane's state file; an unreadable file reads as {}. */
const readStateFile = (path: string): PaneState => {
  try {
    return loadState(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
};

/** Writes the state file atomically; a failure is swallowed, never raised. */
const saveStateFile = (path: string, state: PaneState): void => {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, dumpState(state), 'utf8');
    renameSync(`${path}.tmp`, path);
  } catch {
    // A report must never disturb a turn.
  }
};

/** Runs the herdr binary with all streams devnull'd and a bounded timeout; never throws. */
const run = (argv: string[]): void => {
  try {
    spawnSync(argv[0], argv.slice(1), { stdio: 'ignore', timeout: REPORT_TIMEOUT_MS });
  } catch {
    // A report must never disturb a turn.
  }
};

/**
 * Reads the env and stdin, plans the report, runs it and saves the state.
 * HERDR_ENV, HERDR_BIN_PATH, HERDR_PANE_ID and VIBE_HOME are read here, once,
 * and nowhere else.
 */
const main = async (): Promise<void> => {
  if ('1' !== process.env.HERDR_ENV) {
    return;
  }

  const binPath = process.env.HERDR_BIN_PATH;
  const paneId = process.env.HERDR_PANE_ID;

  if (!binPath || !paneId) {
    return;
  }

  const event = parseEvent(await readEvent());
  const path = stateFilePath(process.env.VIBE_HOME, paneId);
  const state = readStateFile(path);
  const argv = handle(event, binPath, paneId, state, Date.now());

  if (null === argv) {
    return;
  }

  run(argv);
  saveStateFile(path, state);
};

try {
  await main();
} catch (error) {
  // A report must never fail a turn: the trace goes to stderr, exit stays 0.
  process.stderr.write(`${error instanceof Error ? error.stack ?? String(error) : String(error)}\n`);
}
