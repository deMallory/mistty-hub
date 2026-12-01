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
import { memoryRoot } from '../lib/memory-store.ts';
import { breakingCall, reasonFor } from '../lib/rule-check.ts';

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
  const broken = breakingCall(cwd, memoryRoot(process.env.VIBE_HOME), leaf, event.tool_input);

  if (0 < broken.length) {
    writeReply({ decision: 'deny', reason: reasonFor(broken) });
  }
};

try {
  await main();
} catch (error) {
  // A rule check must never fail a turn: report on stderr, exit 0, print nothing.
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
}
