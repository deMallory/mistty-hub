/**
 * Entry for the sandbox-hint post_tool hook: when the sandbox refused a write
 * or a host, tell the model how to get it. The hint goes after the shell's
 * own output; it never retries the command.
 *
 * Like the Python twin, a crash exits nonzero with a stderr line and no
 * stdout reply.
 */

import { nodeFloorMet } from '../_shared/node-floor.ts';
import { readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { eventCommand, hint, realDeps } from '../lib/sandbox.ts';

/** Reads one event and prints the hint as additional context when there is one. */
const main = async (): Promise<void> => {
  if (!nodeFloorMet(process.versions.node)) {
    return;
  }

  const event = await readEvent();
  const text = hint(
    eventCommand(event.tool_input),
    event.tool_output,
    event.tool_output_text,
    realDeps(process.env),
  );

  if (null !== text) {
    writeReply({ hook_specific_output: { additional_context: text } });
  }
};

try {
  await main();
} catch (error) {
  process.stderr.write(`sandbox hint hook failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
