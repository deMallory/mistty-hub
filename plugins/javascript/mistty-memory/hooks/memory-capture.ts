/**
 * Capture: score the user's prompt for facts worth keeping and log candidates.
 *
 * Runs on pre_agent in main sessions, because that event carries the prompt; a
 * subagent turn is skipped. Each sentence of the prompt that matches a signal
 * (remember, a correction verb, a rule shape, a quoted path or a URL) becomes a
 * candidate and runs the dedup ladder against the live records. Candidates
 * append to candidates.jsonl next to the repo's store; the store itself is never
 * written here. The user confirms one with the CLI's accept, which goes through
 * the add path.
 *
 * A broken capture must never block a turn: every error exits 0 with no output,
 * and nothing ever goes to stdout, since a pre_agent stdout could reach the model.
 */

import { parentSessionId, projectDir, readEvent } from '../_shared/vibe-hook.ts';
import { appendLog, scoreTurn } from '../lib/capture.ts';
import { Store, memoryRoot } from '../lib/memory-store.ts';

/** Reads one event and logs its candidates; VIBE_HOME is read here, once. */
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

  const turnRaw = 'string' === typeof event.turn_id ? event.turn_id : event.session_id;
  const turnId = 'string' === typeof turnRaw && '' !== turnRaw ? turnRaw : 'turn';
  const root = memoryRoot(process.env.VIBE_HOME);
  const live = [ ...Store.forScope('repo', cwd, root).records(), ...Store.forScope('global', cwd, root).records() ];
  const entries = scoreTurn(prompt, live, turnId);

  if (0 < entries.length) {
    appendLog(cwd, root, entries);
  }
};

try {
  await main();
} catch (error) {
  // A capture must never fail a turn: report on stderr, exit 0, print nothing.
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
}
