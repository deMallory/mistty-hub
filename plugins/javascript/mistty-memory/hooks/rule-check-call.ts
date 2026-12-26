/**
 * rule-check-call: deny a tool call that breaks a checked rule.
 *
 * Runs on pre_tool for every tool, subagents included. tool_pattern rules test
 * the leaf tool name plus its JSON input; path_glob rules test the input fields
 * path, file_path and file with fnmatch. A match means the rule broke: deny, and
 * the reason names the rule's subject and statement.
 *
 * A broken check must never block a call: every error exits 0 with no output.
 */

import { leafToolName, projectDir, readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { recordRuleDenial } from '../lib/measures.ts';
import { memoryRoot } from '../lib/memory-store.ts';
import { runWithTimeout } from '../lib/regex-guard.ts';
import { reasonFor } from '../lib/rule-check.ts';
import type { MemoryRecord } from '../types/record.ts';

const REGEX_TIMEOUT_MS = 1000;
const WORKER = new URL('./rule-check-worker.ts', import.meta.url);

/** Reads one event and denies the call when a checked rule broke; VIBE_HOME is read here, once. */
const main = async (): Promise<void> => {
  const event = await readEvent();

  if ('pre_tool' !== event.hook_event_name) {
    return;
  }

  const cwd = projectDir(event);

  if (null === cwd) {
    return;
  }

  const leaf = leafToolName(event) ?? '';
  const result = await runWithTimeout<MemoryRecord[]>(WORKER, {
    mode: 'call',
    cwd,
    root: memoryRoot(process.env.VIBE_HOME),
    leaf,
    toolInput: event.tool_input,
  }, REGEX_TIMEOUT_MS);

  if (result.timedOut) {
    process.stderr.write(`timeout: regex check exceeded ${REGEX_TIMEOUT_MS / 1000}s\n`);

    return;
  }

  const broken = result.value ?? [];

  if (0 < broken.length) {
    try {
      recordRuleDenial(cwd, event.session_id, broken.map(r => String(r.key ?? r.subject ?? '?')), memoryRoot(process.env.VIBE_HOME));
    } catch (error) {
      // A measure must never fail a call.
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    }
    writeReply({ decision: 'deny', reason: reasonFor(broken) });
  }
};

try {
  await main();
} catch (error) {
  // A rule check must never fail a turn: report on stderr, exit 0, print nothing.
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
}
