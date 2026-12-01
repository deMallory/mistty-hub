/**
 * The herdr self-report contract: plan one report (or release) per hook
 * event and mutate the pane's state exactly like the Python twin, byte for
 * byte. Pure decision path: the entry owns env, stdin, the herdr subprocess
 * and the state file; the clock arrives as a parameter.
 */

import { AGENT, SAFE_SESSION_ID, SOURCE } from '../constants/report.ts';
import type { Event } from '../types/event.ts';
import type { PaneState } from '../types/state.ts';
import { nextSeq } from '../utils/state.ts';

/** Builds the report-agent argv, mutating the state exactly like the Python twin. */
const report = (
  binPath: string,
  paneId: string,
  state: PaneState,
  agentState: string,
  nowMs: number,
  message: string | null,
  sessionId: string | null,
): string[] => {
  const argv = [
    binPath, 'pane', 'report-agent', paneId,
    '--source', SOURCE, '--agent', AGENT,
    '--state', agentState, '--seq', String(nextSeq(state, nowMs)),
  ];

  if (message) {
    argv.push('--message', message);
  }

  if (null !== sessionId && '' !== sessionId && sessionId !== state.resume_session_id && SAFE_SESSION_ID.test(sessionId)) {
    state.resume_session_id = sessionId;
    argv.push('--agent-session-id', sessionId, '--', 'vibe', '--resume', sessionId);
  }

  state.status = agentState;

  return argv;
};

/** Builds the release-agent argv and clears the pane's hold on the session. */
const release = (binPath: string, paneId: string, state: PaneState, nowMs: number): string[] => {
  const argv = [
    binPath, 'pane', 'release-agent', paneId,
    '--source', SOURCE, '--agent', AGENT,
    '--seq', String(nextSeq(state, nowMs)),
  ];

  delete state.status;
  delete state.resume_session_id;

  return argv;
};

/** One event handler: the argv to run, or null when the event changes nothing. */
type Handler = (event: Event, binPath: string, paneId: string, state: PaneState, nowMs: number) => string[] | null;

/** Only the root session moves the pane between working and idle; a subagent's turns end inside its parent's turn. */
const handlePreAgent: Handler = (event, binPath, paneId, state, nowMs) =>
  event.isRoot ? report(binPath, paneId, state, 'working', nowMs, null, event.sessionId) : null;

/** The only sign an approval or question was answered: the tool ran. */
const handlePostTool: Handler = (event, binPath, paneId, state, nowMs) =>
  'blocked' === state.status ? report(binPath, paneId, state, 'working', nowMs, null, null) : null;

const handleNotification: Handler = (event, binPath, paneId, state, nowMs) => {
  // A subagent's ask blocks the user as much as the root's.
  if ('approval_requested' === event.notificationType || 'question_asked' === event.notificationType) {
    return report(binPath, paneId, state, 'blocked', nowMs, event.message, null);
  }

  if (('turn_completed' === event.notificationType || 'turn_failed' === event.notificationType) && event.isRoot) {
    return report(binPath, paneId, state, 'idle', nowMs, null, null);
  }

  return null;
};

const handleSessionEnd: Handler = (event, binPath, paneId, state, nowMs) =>
  event.isRoot && 'exit' === event.reason ? release(binPath, paneId, state, nowMs) : null;

/** The handler table, keyed by hook event name. */
const HANDLERS: Record<string, Handler> = {
  pre_agent: handlePreAgent,
  post_tool: handlePostTool,
  notification: handleNotification,
  session_end: handleSessionEnd,
};

/**
 * Plans one event: the argv to run, or null when the event changes nothing.
 * Mutates the state when it returns argv, exactly like the Python handlers.
 */
export const handle = (
  event: Event,
  binPath: string,
  paneId: string,
  state: PaneState,
  nowMs: number,
): string[] | null => {
  const handler = null === event.name ? undefined : HANDLERS[event.name];

  return undefined === handler ? null : handler(event, binPath, paneId, state, nowMs);
};
