/**
 * pre_agent: map a child to its parent, and hand a root its pending undos.
 *
 * In a child session the hook records child to parent, so the child's
 * decision_log server writes into the root's store. It prints nothing there.
 * In a root session it returns the undo prompt of every line the user reversed
 * since the last turn, as context after the user's message, once each: a
 * plugin cannot start a turn of its own, so the undo rides on the next prompt.
 *
 * A broken hook must never block a turn: every error exits 0 with no output.
 */

import { parentSessionId, readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { currentSessionId, decisionsRoot, noteParent, recordSessionId, rootOf, takeUndoPrompts } from '../lib/decision-store.ts';

/** Reads one event and answers it; VIBE_HOME is read here, once. */
const main = async (): Promise<void> => {
  const event = await readEvent();
  const session = event.session_id;

  if ('pre_agent' !== event.hook_event_name || 'string' !== typeof session || '' === session) {
    return;
  }

  const root = decisionsRoot(process.env.VIBE_HOME);

  // The decision_log server runs without the hook's event, so it reads the
  // session id from here (PLUGIN_DATA carries none since Vibe 3.2.0).
  if (currentSessionId(root) !== session) {
    recordSessionId(root, session);
  }

  const parent = parentSessionId(event);

  if (null !== parent) {
    noteParent(root, session, parent);

    return;
  }

  const prompts = takeUndoPrompts(root, rootOf(root, session));

  if (0 < prompts.length) {
    writeReply({ hook_specific_output: { additional_context: prompts.join('\n') } });
  }
};

try {
  await main();
} catch (error) {
  // An undo must never fail a turn: report on stderr, exit 0, print nothing.
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
}
