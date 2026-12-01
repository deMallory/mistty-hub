/**
 * Entry for the check-edit post_tool hook: check the file an edit just
 * touched, before the model moves on. Reads the event, checks the file,
 * prints the findings as additional_context when there are any.
 *
 * The hook always exits 0, so a broken check never blocks a tool: the only
 * try/catch sits here at the envelope and a crash prints to stderr only.
 * Below the Node floor the entry returns silently for the same reason.
 */

import { nodeFloorMet } from '../_shared/node-floor.ts';
import { leafToolName, projectDir, readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { checkFile, defaultDeps, editedPath } from '../lib/edit-check.ts';
import { pyJoin } from '../utils/py-join.ts';

/**
 * Reads one event, checks the edited file, prints the findings when there
 * are any. The project folder comes from the event's cwd and PATH is read
 * here, once, never the process; both go through the deps.
 */
const main = async (): Promise<void> => {
  if (!nodeFloorMet(process.versions.node)) {
    return;
  }

  const event = await readEvent();
  const tool = leafToolName(event);

  if ('write_file' !== tool && 'edit' !== tool) {
    return;
  }

  const target = editedPath(event.tool_input);

  if (null === target) {
    return;
  }

  const base = projectDir(event) ?? '/';
  const findings = checkFile(pyJoin(base, target), defaultDeps(process.env.PATH));

  if (0 < findings.length) {
    const note = `This edit left a file broken. Fix it before anything else:\n${findings.join('\n')}`;

    writeReply({ hook_specific_output: { additional_context: note } });
  }
};

try {
  await main();
} catch (error) {
  process.stderr.write(`check-edit hook failed: ${error instanceof Error ? error.message : String(error)}\n`);
}
