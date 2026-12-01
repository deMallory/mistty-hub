/**
 * Entry for the sandbox-wrap pre_tool hook: run bash and process.start
 * commands inside the OS sandbox. Vibe checks approval against the rewritten
 * command, so an allowlisted command asks once wrapped. Silent while the
 * wrap is off, which is the default.
 *
 * A crash of the wrap itself answers with FAILED_NOTICE and lets the command
 * run bare, exactly like the Python twin. Below the Node floor the entry
 * answers the same notice instead of crashing before any check runs.
 */

import { nodeFloorMet } from '../_shared/node-floor.ts';
import { projectDir, readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { decide, isWrapped, loadConfig, realDeps, wrapCommand } from '../lib/sandbox.ts';
import type { SandboxDeps } from '../types/deps.ts';

/** The notice that keeps the run bare when the wrap itself failed. */
const FAILED_NOTICE = 'the sandbox hook failed; the command ran unsandboxed';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** Answers with the sandboxed command, or the notice that keeps the run bare. */
const rewriteOrNotice = (
  toolInput: Record<string, unknown>,
  command: string,
  folder: string,
  deps: SandboxDeps,
): void => {
  const config = loadConfig(deps);

  if (!config.enabled) {
    return;
  }

  let wrap;

  try {
    wrap = wrapCommand(command, folder, decide(folder, config, deps), deps);
  } catch {
    writeReply({ system_message: FAILED_NOTICE });

    return;
  }

  if (wrap.sandboxed) {
    writeReply({
      hook_specific_output: { tool_input: { ...toolInput, command: wrap.command } },
      system_message: wrap.notice,
    });
  } else if (null !== wrap.notice) {
    writeReply({ system_message: wrap.notice });
  }
};

/**
 * Reads one event and rewrites the command when the sandbox is on. VIBE_HOME
 * and PATH are read here, once, through realDeps.
 */
const main = async (): Promise<void> => {
  if (!nodeFloorMet(process.versions.node)) {
    writeReply({ system_message: FAILED_NOTICE });

    return;
  }

  const event = await readEvent();
  const folder = projectDir(event);

  if (null === folder) {
    return;
  }

  const toolInput = event.tool_input;

  if (!isRecord(toolInput)) {
    return;
  }

  const command = toolInput.command;

  if ('string' !== typeof command || '' === command.trim() || isWrapped(command)) {
    return;
  }
  rewriteOrNotice(toolInput, command, folder, realDeps(process.env));
};

try {
  await main();
} catch (error) {
  process.stderr.write(`sandbox wrap hook failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
