/**
 * Session start: add the current repo and global rules as context.
 *
 * Runs on session_start in main sessions. The repo's and the user's global
 * current rule records go to the model as additional context, ordered by
 * seen_count and capped at 60 rules, 200 lines and 40,000 characters. The
 * hashes share the per-session sent file with pre_agent recall, so no rule is
 * given twice.
 *
 * A broken session start must never block a session: every error exits 0.
 */

import { parentSessionId, projectDir, readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { recordRecall } from '../lib/measures.ts';
import { Store, memoryRoot } from '../lib/memory-store.ts';
import { loadSent, saveSent, sentPath, sessionStartText } from '../lib/session-recall.ts';

/** Reads one session_start event and adds the rule block; VIBE_HOME is read here, once. */
const main = async (): Promise<void> => {
  const event = await readEvent();

  if ('session_start' !== event.hook_event_name || null !== parentSessionId(event)) {
    return;
  }

  const cwd = projectDir(event);

  if (null === cwd) {
    return;
  }

  const root = memoryRoot(process.env.VIBE_HOME);
  const records = Store.forScope('repo', cwd, root).current().concat(Store.forScope('global', cwd, root).current());
  const session = event.session_id;
  const file = 'string' === typeof session && '' !== session ? sentPath(root, session) : null;
  const sent = null !== file ? loadSent(file) : new Set<string>();
  const [ text, hashes ] = sessionStartText(records, sent);

  if (null === text) {
    return;
  }

  if (null !== file) {
    saveSent(file, new Set([ ...sent, ...hashes ]));
  }

  try {
    recordRecall(cwd, event.session_id, hashes.length, root);
  } catch (error) {
    // A measure must never fail a session.
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  }

  writeReply({ hook_specific_output: { additional_context: text } });
};

try {
  await main();
} catch (error) {
  // Session-start recall must never fail a session: report on stderr, exit 0, print nothing.
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
}
