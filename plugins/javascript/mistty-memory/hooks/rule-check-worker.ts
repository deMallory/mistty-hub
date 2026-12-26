/**
 * Worker entry for the rule-check hooks: loads checks and runs their regexes
 * off the hook's main thread so the parent can terminate a slow match.
 */

import { parentPort } from 'node:worker_threads';
import { breakingCall, breakingReply } from '../lib/rule-check.ts';
import type { MemoryRecord } from '../types/record.ts';

/** One check request from the hook. */
interface CheckRequest {
  mode: 'call' | 'reply';
  cwd: string;
  root: string;
  leaf?: string;
  toolInput?: unknown;
  reply?: string;
}

const port = parentPort;

port?.on('message', (request: CheckRequest) => {
  const records: MemoryRecord[] = 'call' === request.mode
    ? breakingCall(request.cwd, request.root, request.leaf ?? '', request.toolInput)
    : breakingReply(request.cwd, request.root, request.reply ?? '');

  port.postMessage(records);
  port.close();
});
