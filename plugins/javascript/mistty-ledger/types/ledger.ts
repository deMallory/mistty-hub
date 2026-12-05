/**
 * The ledger's shapes: its resolved config, its per-session state, one
 * transcript message and the model call the engine is handed.
 */

/** A second endpoint; the key is read from the environment at call time. */
export interface Endpoint {
  url: string;
  model: string;
  apiKeyEnvVar: string | null;
}

/** One resolved config. url and model are never defaulted to a host. */
export interface LedgerConfig {
  url: string;
  model: string;
  thresholdTokens: number;
  contextWindowFraction: number;
  modelContextWindow: number;
  injectionBudgetChars: number;
  requestTimeoutS: number;
  fallback: Endpoint | null;
  /** The variable naming the endpoint's bearer key, else null. */
  apiKeyEnvVar: string | null;
}

/** One ledger entry as the store holds it; any field may be damaged on disk. */
export type LedgerEntry = Record<string, unknown>;

/** The per-session state file, keys in file order: active, off_noticed, entries. */
export type LedgerState = Record<string, unknown> & { entries: unknown[] };

/** One transcript message part: role, text, tool marker. */
export type MessagePart = [ role: string, text: string, marker: string ];

/** One chat completion: the prompt in, the reply text out. */
export type CompleteFn = (prompt: string) => Promise<string>;
