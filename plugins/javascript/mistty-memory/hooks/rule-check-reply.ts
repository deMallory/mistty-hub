/**
 * rule-check-reply: send the turn back when the final reply breaks a checked rule.
 *
 * Runs on post_agent. In a subagent (parent_session_id set) it allows at once,
 * per AGENTS.md: a retry there replaces the report the parent receives. In a
 * main session a breaking reply gets the post_agent retry, with a reason naming
 * the rule's subject and statement. When prose_judge is "shadow", unchecked
 * prose rules are judged against the reply after the deterministic check and
 * logged to shadow.jsonl only.
 *
 * A broken check must never block a turn: every error exits 0 with no output.
 */

import { parentSessionId, projectDir, readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { proseJudge } from '../lib/config.ts';
import { recordRuleDenial } from '../lib/measures.ts';
import { memoryRoot } from '../lib/memory-store.ts';
import { proseShadow } from '../lib/prose-judge.ts';
import { runWithTimeout } from '../lib/regex-guard.ts';
import { reasonFor } from '../lib/rule-check.ts';
import type { MemoryRecord } from '../types/record.ts';

const REGEX_TIMEOUT_MS = 1000;
const WORKER = new URL('./rule-check-worker.ts', import.meta.url);

/** Reads one event and sends the reply back when a checked rule broke; VIBE_HOME is read here, once. */
const main = async (): Promise<void> => {
  const event = await readEvent();

  if ('post_agent' !== event.hook_event_name || null !== parentSessionId(event)) {
    return;
  }

  const reply = event.response_text;
  const cwd = projectDir(event);

  if ('string' !== typeof reply || null === cwd) {
    return;
  }

  const root = memoryRoot(process.env.VIBE_HOME);
  const result = await runWithTimeout<MemoryRecord[]>(WORKER, {
    mode: 'reply',
    cwd,
    root,
    reply,
  }, REGEX_TIMEOUT_MS);
  let broken: MemoryRecord[] = [];

  if (result.timedOut) {
    process.stderr.write(`timeout: regex check exceeded ${REGEX_TIMEOUT_MS / 1000}s\n`);
  } else {
    broken = result.value ?? [];
  }

  if (0 < broken.length) {
    try {
      recordRuleDenial(cwd, event.session_id, broken.map(r => String(r.key ?? r.subject ?? '?')), root);
    } catch (error) {
      // A measure must never fail a turn.
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    }
    writeReply({ decision: 'deny', reason: reasonFor(broken) });
  }

  try {
    if ('shadow' === proseJudge(root)) {
      const rawTurn = 'string' === typeof event.turn_id ? event.turn_id : event.session_id;
      const turnId = 'string' === typeof rawTurn && '' !== rawTurn ? rawTurn : 'turn';

      await proseShadow(cwd, root, event.session_id, reply, turnId);
    }
  } catch (error) {
    // A shadow judge must never fail or change a turn's reply.
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  }
};

try {
  await main();
} catch (error) {
  // A rule check must never fail a turn: report on stderr, exit 0, print nothing.
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
}
