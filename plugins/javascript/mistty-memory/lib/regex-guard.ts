/**
 * Boundary for stored regular expressions: run the matcher in a worker so a
 * catastrophic pattern can be terminated after a deadline instead of hanging
 * the hook. Node builtins only.
 */

import { Worker } from 'node:worker_threads';

/** The worker's answer, or null when it timed out or failed. */
export interface GuardResult<T> {
  value: T | null;
  timedOut: boolean;
}

/** Runs one worker request with a wall-clock deadline. */
export const runWithTimeout = <T>(workerUrl: URL, payload: unknown, timeoutMs: number): Promise<GuardResult<T>> =>
  new Promise(resolve => {
    let settled = false;
    const worker = new Worker(workerUrl);

    const finish = (value: T | null, timedOut: boolean): void => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      resolve({ value, timedOut });
    };

    const timer = setTimeout(() => finish(null, true), timeoutMs);

    worker.once('message', (message: T) => finish(message, false));
    worker.once('error', () => finish(null, false));
    worker.once('exit', () => {
      if (!settled) {
        finish(null, false);
      }
    });
    worker.postMessage(payload);
  });
