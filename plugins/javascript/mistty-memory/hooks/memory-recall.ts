/**
 * Recall: add the memory records that match the user's message as context.
 *
 * Runs on pre_agent in main sessions. The repo's and the user's global records
 * are ranked against the prompt with BM25, and the best few go to the model as
 * additional context after the message. That context stays in the conversation,
 * so a record given once in a session is not given again: the hashes already
 * sent are kept per session under the memory folder.
 *
 * A broken recall must never block a turn: every error exits 0 with no output.
 */

import { parentSessionId, projectDir, readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { recordRecall } from '../lib/measures.ts';
import { Store, memoryRoot, recallText } from '../lib/memory-store.ts';
import { loadSent, saveSent, sentPath } from '../lib/session-recall.ts';

/** Reads one event and answers it; VIBE_HOME is read here, once. */
const main = async (): Promise<void> => {
  const event = await readEvent();

  if ('pre_agent' !== event.hook_event_name || null !== parentSessionId(event)) {
    return;
  }

  const prompt = event.prompt;
  const cwd = projectDir(event);

  if ('string' !== typeof prompt || '' === prompt.trim() || null === cwd) {
    return;
  }

  const root = memoryRoot(process.env.VIBE_HOME);
  const records = Store.forScope('repo', cwd, root).current().concat(Store.forScope('global', cwd, root).current());
  const session = event.session_id;
  const file = 'string' === typeof session && '' !== session ? sentPath(root, session) : null;
  const sent = null !== file ? loadSent(file) : new Set<string>();
  const [ text, hashes ] = recallText(prompt, records, sent);

  if (null === text) {
    return;
  }

  if (null !== file) {
    saveSent(file, new Set([ ...sent, ...hashes ]));
  }

  try {
    recordRecall(cwd, event.session_id, hashes.length, root);
  } catch (error) {
    // A measure must never fail a turn.
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  }

  writeReply({ hook_specific_output: { additional_context: text } });
};

try {
  await main();
} catch (error) {
  // A recall must never fail a turn: report on stderr, exit 0, print nothing.
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
}
