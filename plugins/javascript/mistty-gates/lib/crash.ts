/**
 * The crash path: what the envelope answers when the gate itself failed.
 * Denies unless the mode is off or dev, so a crash never fails open.
 */

import type { GateState } from '../types/gate-state.ts';
import type { HookEvent } from '../types/hook-event.ts';

/** The error's class name, the way Python's type(error).__name__ reports it. */
const errorName = (error: unknown): string =>
  error instanceof Error ? error.constructor.name : 'Error';

/**
 * The refusal reason for a crashed call, or null when the crash may pass:
 * no cwd on the event, an unreadable state, or a state that is off or dev.
 */
export const crashReason = (
  event: HookEvent,
  error: unknown,
  loadState: (cwd: string) => GateState | null,
): string | null => {
  const reason = `Refused: the gate failed on this call (${errorName(error)}).`;
  const cwd = event.cwd;

  if ('string' !== typeof cwd || '' === cwd) {
    return null;
  }

  let state: GateState | null;

  try {
    state = loadState(cwd);
  } catch {
    return reason;
  }

  if (null === state || 'dev' === state.gate.mode) {
    return null;
  }

  return reason;
};
