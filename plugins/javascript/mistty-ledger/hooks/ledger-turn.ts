/**
 * Entry for both ledger hooks; it reads hook_event_name from stdin.
 *
 * post_agent writes one ledger entry for the finished turn through the
 * ledger's own model (its endpoint and model come from plugin config);
 * pre_agent adds the entries that match the new request as turn context.
 * Token counts are estimated from transcript_path. With no ledger endpoint
 * configured the plugin stays off and says so once per session.
 *
 * A broken ledger must never block a turn: every error exits 0 with no
 * output, so the only try/catch sits here at the envelope. Below the Node
 * floor the entry returns silently for the same reason.
 */

import { join, relative } from 'node:path';
import { nodeFloorMet } from '../_shared/node-floor.ts';
import { parentSessionId, projectDir, readEvent, type RawEvent } from '../_shared/vibe-hook.ts';
import { ENV_URL, INJECTION_HEADER, REPLY_RESERVE_TOKENS, STORE_NAME, WRITER_HEADER, offNotice } from '../constants/ledger.ts';
import { loadConfig } from '../lib/config.ts';
import { effectiveThreshold, renderInjection, selectEntries, writeTurnEntry } from '../lib/ledger.ts';
import { completeFor } from '../lib/model.ts';
import { loadState, nextIndex, saveState } from '../lib/store.ts';
import { estimateTokens, turnTranscript } from '../lib/transcript.ts';
import type { LedgerConfig, LedgerEntry, LedgerState } from '../types/ledger.ts';
import { pathlibText, pyDumps, pyStr, pyStrip, pyTruthy } from '../utils/py.ts';
import { storeRoot } from '../utils/store-root.ts';

/** One hook run's fixed inputs. */
interface Run {
  event: RawEvent;
  store: string;
  sessionId: string;
  config: LedgerConfig;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** Writes the one reply object to stdout, as the Python twin's json.dumps does. */
const respond = (payload: unknown): void => {
  process.stdout.write(pyDumps(payload));
};

const readEnv = (name: string): string | undefined => process.env[name];

const transcriptPathOf = (event: RawEvent): string => {
  const path = event.transcript_path;

  return 'string' === typeof path ? path : '';
};

/**
 * The estimated history size and whether the ledger just activated. Below
 * the threshold nothing runs: no model call, no injection.
 */
const gate = (state: LedgerState, config: LedgerConfig, transcriptPath: string): [ number, boolean ] => {
  const tokens = estimateTokens(transcriptPath);

  if (pyTruthy(state.active)) {
    return [ tokens, false ];
  }

  const threshold = effectiveThreshold(config.thresholdTokens, config.contextWindowFraction, config.modelContextWindow);

  if (tokens <= threshold) {
    return [ tokens, false ];
  }

  state.active = true;

  return [ tokens, true ];
};

/** Says once per session that the ledger is off, then stays silent. */
const sayOff = (store: string, sessionId: string, state: LedgerState): void => {
  if (pyTruthy(state.off_noticed)) {
    return;
  }

  state.off_noticed = true;
  saveState(store, sessionId, state);
  // The config path relative to the store root, never an absolute home path.
  respond({ system_message: offNotice(relative(store, join(store, 'config.json'))) });
};

const preAgent = async ({ event, store, sessionId, config }: Run): Promise<void> => {
  const prompt = event.prompt;

  if ('string' !== typeof prompt || '' === pyStrip(prompt)) {
    return;
  }

  const state = loadState(store, sessionId);
  const [ , activated ] = gate(state, config, transcriptPathOf(event));

  if (activated) {
    saveState(store, sessionId, state);
  }

  const entries = state.entries.filter(isRecord) as LedgerEntry[];

  if (0 === entries.length) {
    return;
  }

  const chosen = await selectEntries({ complete: completeFor(config, readEnv), requestText: prompt, entries });
  const injection = renderInjection(chosen, config.injectionBudgetChars);

  if (injection) {
    respond({ hook_specific_output: { additional_context: INJECTION_HEADER + injection } });
  }
};

const postAgent = async ({ event, store, sessionId, config }: Run): Promise<void> => {
  const state = loadState(store, sessionId);
  const transcriptPath = transcriptPathOf(event);
  const [ tokens, activated ] = gate(state, config, transcriptPath);

  if (!pyTruthy(state.active)) {
    if (activated) {
      saveState(store, sessionId, state);
    }

    return;
  }

  const response = event.response_text;
  const cwd = projectDir(event);
  const entry = await writeTurnEntry({
    complete: completeFor(config, readEnv),
    turnIndex: nextIndex(state),
    turnId: pyTruthy(event.turn_id) ? pyStr(event.turn_id) : '',
    transcript: turnTranscript(transcriptPath, 'string' === typeof response ? response : ''),
    workingDirectory: null === cwd ? '' : pathlibText(cwd),
    tokens,
    maxTranscriptBytes: config.modelContextWindow - REPLY_RESERVE_TOKENS - Buffer.byteLength(WRITER_HEADER, 'utf8'),
  });

  if (null !== entry) {
    state.entries.push(entry);
  }

  saveState(store, sessionId, state);
};

/** Reads one event and runs the hook point it names. VIBE_HOME and the ledger env are read here. */
const main = async (): Promise<void> => {
  if (!nodeFloorMet(process.versions.node)) {
    return;
  }

  const event = await readEvent();
  const name = event.hook_event_name;

  if (('pre_agent' !== name && 'post_agent' !== name) || null !== parentSessionId(event)) {
    return;
  }

  const sessionId = event.session_id;

  if ('string' !== typeof sessionId || '' === sessionId) {
    return;
  }

  const store = storeRoot(STORE_NAME, process.env.VIBE_HOME, process.env.PLUGIN_DATA);
  const config = loadConfig(store, process.env[ENV_URL]);

  if (null === config) {
    sayOff(store, sessionId, loadState(store, sessionId));

    return;
  }

  const run = { event, store, sessionId, config };

  await ('pre_agent' === name ? preAgent(run) : postAgent(run));
};

try {
  await main();
} catch (error) {
  // A broken ledger must never fail a turn: the trace goes to stderr, exit stays 0.
  process.stderr.write(`${error instanceof Error ? error.stack ?? String(error) : String(error)}\n`);
}
