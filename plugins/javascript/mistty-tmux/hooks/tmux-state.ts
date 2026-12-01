/**
 * Show the session's agent state in its tmux pane.
 *
 * Sets the pane options @mistty_state (working, blocked or idle) and
 * @mistty_resume (`vibe --resume <session id>`) through the tmux binary, so a
 * pane-border-format can show them. Session end unsets both options.
 *
 * Guards: outside tmux (no TMUX or no TMUX_PANE in env) the script exits at
 * once and never calls tmux; a subagent never writes the pane. Any failure
 * exits 0 with empty stdout, so a pane update can never disturb a turn.
 *
 * process.env is read here, at the entry, and nowhere else.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Event } from '../types/event.ts';
import { parseEvent } from '../utils/event.ts';
import { HANDLERS, loadState, saveState, stateFile } from '../lib/tmux.ts';

/** Reads all of stdin as text, chunk by chunk: a sync read can crash on an async pipe. */
const readStdin = async (): Promise<string> => {
  let stdin = '';

  for await (const chunk of process.stdin) {
    stdin += String(chunk);
  }

  return stdin;
};

/** One event: guards first, then the handler for its name. */
const main = async (): Promise<void> => {
  const paneId = process.env.TMUX_PANE;

  if (!process.env.TMUX || !paneId) {
    return;
  }
  let event: Event | null = null;

  try {
    event = parseEvent(JSON.parse(await readStdin()));
  } catch {
    return;
  }

  if (null === event || !event.is_root) {
    return;
  }
  const handler = HANDLERS[event.name ?? ''];

  if (undefined === handler) {
    return;
  }
  const home = process.env.VIBE_HOME || join(homedir(), '.vibe');
  const path = stateFile(home, paneId);
  const state = loadState(path);

  if (handler(paneId, state, event)) {
    saveState(path, state);
  }
};

try {
  await main();
} catch {
  // Fail open: exit 0 with empty stdout, like the Python twin.
}
