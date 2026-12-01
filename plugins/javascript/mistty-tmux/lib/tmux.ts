/**
 * The pane's state file and the tmux calls that show it. One handler per
 * hook event decides what the pane says; every tmux call is bounded by
 * TMUX_TIMEOUT_MS and swallowed on failure, so a pane update never disturbs
 * a turn.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SAFE_SESSION_ID, TMUX_TIMEOUT_MS } from '../constants/tmux.ts';
import type { Event } from '../types/event.ts';
import type { PaneState } from '../types/state.ts';
import { isRecord } from '../utils/event.ts';

/** One tmux call's handler: pane id, stored state, the event. */
type Handler = (paneId: string, state: PaneState, event: Event) => boolean;

/** The state file for a pane id, under the Vibe home's mistty-hub folder. */
export const stateFile = (home: string, paneId: string): string => {
  const safePane = paneId.replace(/[^A-Za-z0-9._-]/g, '_');

  return join(home, 'mistty-hub', 'mistty-tmux', `${safePane}.json`);
};

/** The stored state, or an empty one when the file is missing or damaged. */
export const loadState = (path: string): PaneState => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));

    if (!isRecord(parsed)) {
      return {};
    }
    const status = parsed.status;

    return 'string' === typeof status ? { status } : {};
  } catch {
    return {};
  }
};

/** Writes the state file; a failure must never disturb a turn. */
export const saveState = (path: string, state: PaneState): void => {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(state));
  } catch {
    // Fail open: the pane keeps its last value.
  }
};

/** One tmux call; every failure is swallowed for the same reason. */
const tmux = (args: string[]): void => {
  try {
    spawnSync('tmux', args, { stdio: 'ignore', timeout: TMUX_TIMEOUT_MS });
  } catch {
    // Fail open.
  }
};

const setOption = (paneId: string, name: string, value: string): void => {
  tmux([ 'set-option', '-p', '-t', paneId, name, value ]);
};

const unsetOption = (paneId: string, name: string): void => {
  tmux([ 'set-option', '-p', '-u', '-t', paneId, name ]);
};

const setState = (paneId: string, state: PaneState, agentState: string): void => {
  setOption(paneId, '@mistty_state', agentState);
  state.status = agentState;
};

const handlePreAgent: Handler = (paneId, state, event) => {
  setState(paneId, state, 'working');

  if (null !== event.session_id && SAFE_SESSION_ID.test(event.session_id)) {
    setOption(paneId, '@mistty_resume', `vibe --resume ${event.session_id}`);
  }

  return true;
};

const handlePostTool: Handler = (paneId, state) => {
  // The only sign an approval or question was answered: the tool ran.
  if ('blocked' !== state.status) {
    return false;
  }
  setState(paneId, state, 'working');

  return true;
};

const handleNotification: Handler = (paneId, state, event) => {
  if ('approval_requested' === event.notification_type || 'question_asked' === event.notification_type) {
    setState(paneId, state, 'blocked');

    return true;
  }

  if ('turn_completed' === event.notification_type || 'turn_failed' === event.notification_type) {
    setState(paneId, state, 'idle');

    return true;
  }

  return false;
};

const handleSessionEnd: Handler = (paneId, state, event) => {
  if ('exit' !== event.reason) {
    return false;
  }
  unsetOption(paneId, '@mistty_state');
  unsetOption(paneId, '@mistty_resume');
  delete state.status;

  return true;
};

/** The handler table, keyed by hook event name. */
export const HANDLERS: Partial<Record<string, Handler>> = {
  pre_agent: handlePreAgent,
  post_tool: handlePostTool,
  notification: handleNotification,
  session_end: handleSessionEnd,
};
