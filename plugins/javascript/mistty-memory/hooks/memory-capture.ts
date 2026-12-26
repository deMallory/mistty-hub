/**
 * Capture: score the user's prompt for facts worth keeping and log candidates.
 *
 * Runs on pre_agent in main sessions, because that event carries the prompt; a
 * subagent turn is skipped. Each sentence of the prompt that matches a signal
 * (remember, a correction verb, a rule shape, a quoted path or a URL) becomes a
 * candidate and runs the dedup ladder against the live records. With
 * capture_auto_write on (the default) each candidate goes through Store.admit
 * and is logged with its action and verdict; with it off candidates wait for the
 * CLI's accept, which still works for legacy candidates. A summary measure event
 * is appended to measures.jsonl, never the prompt text. When capture_classifier
 * is "shadow", the Stage 3A gate and typed extraction run after the
 * deterministic capture and append predictions to shadow.jsonl only. When
 * dedup_judge is "shadow", the Stage 3B residue judge logs unresolved pair
 * verdicts to shadow.jsonl only.
 *
 * A broken capture must never block a turn: every error exits 0 with no output,
 * and nothing ever goes to stdout, since a pre_agent stdout could reach the model.
 */

import { parentSessionId, projectDir, readEvent } from '../_shared/vibe-hook.ts';
import { appendLog, applyCandidates, scoreTurn } from '../lib/capture.ts';
import { captureShadow } from '../lib/capture-classifier.ts';
import { captureAutoWrite, captureClassifier, dedupJudge } from '../lib/config.ts';
import { dedupShadow } from '../lib/dedup-judge.ts';
import { recordCapture } from '../lib/measures.ts';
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
    const autoWrite = captureAutoWrite(root);

    applyCandidates(cwd, root, entries, autoWrite);
    appendLog(cwd, root, entries);
    recordCapture(cwd, event.session_id, entries, autoWrite, root);
  }

  if ('shadow' === captureClassifier(root)) {
    try {
      await captureShadow(cwd, root, event.session_id, prompt, turnId);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    }
  }

  if ('shadow' === dedupJudge(root)) {
    try {
      await dedupShadow(cwd, root, event.session_id, entries, live, turnId);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    }
  }
};

try {
  await main();
} catch (error) {
  // A capture must never fail a turn: report on stderr, exit 0, print nothing.
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
}
