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

import fs from 'node:fs';
import path from 'node:path';
import { parentSessionId, projectDir, readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { pyJson } from '../_shared/py-json.ts';
import { SESSIONS_DIR } from '../constants/store.ts';
import { Store, memoryRoot, recallText } from '../lib/memory-store.ts';

/** Session ids become file names: anything outside [A-Za-z0-9_.-] turns to _. */
const SAFE = /[^A-Za-z0-9_.-]/g;

/** The sent-hashes file of one session. */
const sentPath = (root: string, sessionId: string): string =>
  path.join(root, SESSIONS_DIR, `${sessionId.replace(SAFE, '_')}.json`);

/** The hashes already sent this session, or the empty set. */
const loadSent = (file: string): Set<string> => {
  let data: unknown;

  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return new Set();
  }

  return Array.isArray(data) ? new Set(data.filter((h): h is string => 'string' === typeof h)) : new Set();
};

/** One file per session would grow forever: drop those untouched for 30 days. */
const STALE_DAYS = 30;
const HOURS_PER_DAY = 24;
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;
const STALE_SECONDS = STALE_DAYS * HOURS_PER_DAY * MINUTES_PER_HOUR * SECONDS_PER_MINUTE;

/** Writes the sent hashes, then prunes session files untouched for 30 days. */
const saveSent = (file: string, hashes: Set<string>): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file.replace(/\.json$/, '.tmp');

  fs.writeFileSync(temporary, pyJson([ ...hashes ].sort()), 'utf8');
  fs.renameSync(temporary, file);

  const cutoff = Date.now() / MS_PER_SECOND - STALE_SECONDS;
  const folder = path.dirname(file);

  for (const old of fs.readdirSync(folder)) {
    if (!old.endsWith('.json')) {
      continue;
    }

    const oldPath = path.join(folder, old);

    if (oldPath === file) {
      continue;
    }

    try {
      if (fs.statSync(oldPath).mtimeMs / MS_PER_SECOND < cutoff) {
        fs.unlinkSync(oldPath);
      }
    } catch {
      // Vanished meanwhile: nothing to prune.
    }
  }
};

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

  writeReply({ hook_specific_output: { additional_context: text } });
};

try {
  await main();
} catch (error) {
  // A recall must never fail a turn: report on stderr, exit 0, print nothing.
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
}
