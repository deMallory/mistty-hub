/**
 * The ledger's fixed values: the store name, the config keys and defaults,
 * the prompts sent to the model and the texts the hook prints. Every string
 * here matches the Python twin byte for byte.
 */

/** The store folder under <vibe home>/mistty-hub/. */
export const STORE_NAME = 'mistty-ledger';

/** The environment variable that overrides the config's url. */
export const ENV_URL = 'MISTTY_LEDGER_URL';

/** The model name used when config.json sets no model. A name, never a host. */
export const DEFAULT_MODEL = 'ministral-small-latest';

/** The tuning keys and their defaults, in the Python twin's order. */
export const DEFAULTS = {
  threshold_tokens: 50_000,
  context_window_fraction: 0.5,
  model_context_window: 128_000,
  injection_budget_chars: 4_000,
  request_timeout_s: 30,
} as const;

/** Rough chars per token; the estimate only gates the threshold. */
export const CHARS_PER_TOKEN = 4;

/** Room for the chat template and the JSON reply. */
export const REPLY_RESERVE_TOKENS = 1024;

/** The selector falls back to at most this many keyword-ranked entries. */
export const FALLBACK_MAX_ENTRIES = 3;

/** A ledger this small answers whole, with no selector call. */
export const SELECT_ALL_MAX_ENTRIES = 3;

/** The state folder is private to the user. */
export const DIR_MODE = 0o700;

export const WRITER_PROMPT = `Summarize the completed agent turn below as a ledger entry for later recall.
Reply with only a JSON object:
{"summary": "one or two sentences on what was decided or done",
 "file_paths": ["paths this turn touched"],
 "tool_names": ["tools this turn used"]}
`;

export const WRITER_HEADER = `${WRITER_PROMPT}\n## Turn Transcript\n`;

/** The selector prompt; request and ledger are filled in by selectorPrompt. */
export const selectorPrompt = (request: string, ledger: string): string => `The ledger below summarizes the earlier turns of this session. Select the
entries relevant to the request. Reply with only a JSON object:
{"turn_indices": [turn numbers], "file_paths": ["paths the request depends on"]}

## Request
${request}

## Ledger
${ledger}
`;

/** Marks the cut when a turn is too big for the ledger model. */
export const CUT_MARKER = '\n\n[... middle of the turn cut to fit the ledger model ...]\n\n';

/** The once-per-session notice; the config path is relative to the store root. */
export const offNotice = (config: string): string =>
  `ledger off: no endpoint configured (set MISTTY_LEDGER_URL or add url to ${config})`;

export const INJECTION_HEADER = '## Session ledger (earlier turns)\n';
