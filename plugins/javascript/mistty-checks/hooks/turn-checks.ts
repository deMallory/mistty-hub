/**
 * Entry for the three turn hooks (pre_agent reset, post_tool record,
 * post_agent check): read the event, answer it, print the reply. Nothing
 * else lives here.
 *
 * A broken check never blocks a turn: every error exits 0 with no output,
 * so the only try/catch sits here at the envelope and a crash is silent on
 * stdout. Below the Node floor the entry returns silently for the same
 * reason.
 */

import { nodeFloorMet } from '../_shared/node-floor.ts';
import { readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { answerTurnEvent, parseEvent, RecordStore, recordHome, recordPath } from '../lib/checks.ts';

/**
 * Reads one event, answers it against the session's record, prints the
 * reply when there is one. VIBE_HOME is read here, once, and nowhere else.
 */
const main = async (): Promise<void> => {
  if (!nodeFloorMet(process.versions.node)) {
    return;
  }

  const event = parseEvent(await readEvent());

  if (null === event.sessionId) {
    return;
  }

  const store = new RecordStore({ home: recordHome(process.env.VIBE_HOME) });
  const reply = answerTurnEvent(event, store, recordPath(store.home, event.sessionId));

  if (null !== reply) {
    writeReply(reply);
  }
};

try {
  await main();
} catch (error) {
  process.stderr.write(`turn-checks hook failed: ${error instanceof Error ? error.message : String(error)}\n`);
}
